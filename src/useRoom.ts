import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from './supabase'

/**
 * How it works
 * ------------
 * There is no database and no server of our own. Every browser in a room joins
 * the same Supabase Realtime channel.
 *
 * - Presence answers "who is here". Each browser tracks itself once per
 *   connection. (Supabase rate-limits presence updates per client to a few per
 *   30 seconds and drops the connection beyond that, so we never use presence
 *   for anything that changes often.)
 * - Broadcast carries game state. Each browser broadcasts its own state
 *   whenever it changes, and again when someone new joins, so they catch up.
 * - Before the reveal a browser only says *whether* it voted. The card value
 *   stays in that browser until the round is revealed, so nobody can peek.
 * - Rounds are numbered. A browser that hears about a higher round, or that
 *   someone revealed its current round, catches up. A missed message fixes
 *   itself the next time anyone sends their state.
 */

type PlayerState = {
  id: string
  name: string
  round: number
  revealed: boolean
  voted: boolean
  card: string | null
}

type PresenceMeta = { joinedAt: number }

export type Player = {
  id: string
  name: string | null
  joinedAt: number
  voted: boolean
  card: string | null
  isMe: boolean
}

export type ConnectionStatus = 'connecting' | 'online' | 'offline'

type Local = { round: number; revealed: boolean; vote: string | null }

const STATE_EVENT = 'state'

export function useRoom(roomId: string, playerId: string, name: string) {
  const channelRef = useRef<RealtimeChannel | null>(null)
  const subscribedRef = useRef(false)
  const local = useRef<Local>({ round: 0, revealed: false, vote: null })
  const nameRef = useRef(name)
  const joinedAt = useRef(Date.now())
  const sendTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const others = useRef(new Map<string, PlayerState>())

  const [present, setPresent] = useState<Record<string, number>>({})
  const [status, setStatus] = useState<ConnectionStatus>('connecting')
  const [, rerender] = useReducer((n: number) => n + 1, 0)

  const myState = (): PlayerState => {
    const l = local.current
    return {
      id: playerId,
      name: nameRef.current,
      round: l.round,
      revealed: l.revealed,
      voted: l.vote !== null,
      card: l.revealed ? l.vote : null,
    }
  }

  /** Broadcast our state, coalescing bursts (e.g. several people joining at once) into one message. */
  const sendState = useCallback(() => {
    if (sendTimer.current) return
    sendTimer.current = setTimeout(() => {
      sendTimer.current = null
      const ch = channelRef.current
      // While disconnected we don't send; we always send again once (re)subscribed.
      if (!ch || !subscribedRef.current) return
      void ch.send({ type: 'broadcast', event: STATE_EVENT, payload: myState() })
    }, 30)
    // myState only reads refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerId])

  /** Apply a local change: re-render and tell everyone. */
  const changed = useCallback(() => {
    rerender()
    sendState()
  }, [sendState])

  /** Catch up with what others say: a newer round, or a reveal of our round. */
  const reconcile = useCallback(() => {
    const l = local.current
    let didChange = false
    const maxRound = Math.max(l.round, ...[...others.current.values()].map((s) => s.round))
    if (maxRound > l.round) {
      local.current = { round: maxRound, revealed: false, vote: null }
      didChange = true
    }
    const cur = local.current
    if (!cur.revealed && [...others.current.values()].some((s) => s.round === cur.round && s.revealed)) {
      cur.revealed = true
      didChange = true
    }
    if (didChange) changed()
    else rerender()
  }, [changed])

  useEffect(() => {
    nameRef.current = name
    sendState()
    rerender()
  }, [name, sendState])

  useEffect(() => {
    if (!supabase) return
    const client = supabase
    const ch = client.channel(`poker:${roomId}`, {
      config: { presence: { key: playerId }, broadcast: { self: false } },
    })
    channelRef.current = ch

    ch.on('broadcast', { event: STATE_EVENT }, ({ payload }) => {
      const s = payload as PlayerState
      if (!s || typeof s.id !== 'string' || s.id === playerId) return
      others.current.set(s.id, s)
      reconcile()
    })

    ch.on('presence', { event: 'sync' }, () => {
      const next: Record<string, number> = {}
      for (const [id, metas] of Object.entries(ch.presenceState<PresenceMeta>())) {
        next[id] = Math.min(...metas.map((m) => m.joinedAt ?? Date.now()))
      }
      // Forget the state of people who left, so it can't steer rounds any more.
      for (const id of others.current.keys()) if (!(id in next)) others.current.delete(id)
      setPresent(next)
    })

    // Someone (re)joined: send them our state so they catch up.
    ch.on('presence', { event: 'join' }, ({ key }) => {
      if (key !== playerId) sendState()
    })

    ch.subscribe((s) => {
      if (s === 'SUBSCRIBED') {
        // Fires on the first join and again after every automatic reconnect.
        subscribedRef.current = true
        setStatus('online')
        void ch.track({ joinedAt: joinedAt.current } satisfies PresenceMeta)
        sendState()
      } else {
        subscribedRef.current = false
        setStatus(s === 'CHANNEL_ERROR' || s === 'TIMED_OUT' ? 'offline' : 'connecting')
      }
    })

    return () => {
      subscribedRef.current = false
      channelRef.current = null
      if (sendTimer.current) clearTimeout(sendTimer.current)
      sendTimer.current = null
      void client.removeChannel(ch)
    }
  }, [roomId, playerId, reconcile, sendState])

  const vote = useCallback(
    (card: string) => {
      const l = local.current
      if (l.revealed) return
      const wasVoted = l.vote !== null
      l.vote = l.vote === card ? null : card
      // Switching from one card to another looks the same to others, so only send when that changes.
      if (wasVoted !== (l.vote !== null)) changed()
      else rerender()
    },
    [changed],
  )

  const reveal = useCallback(() => {
    if (local.current.revealed) return
    local.current.revealed = true
    changed()
  }, [changed])

  const newRound = useCallback(() => {
    local.current = { round: local.current.round + 1, revealed: false, vote: null }
    changed()
  }, [changed])

  const l = local.current
  const ids = new Set(Object.keys(present))
  ids.add(playerId) // show ourselves straight away, before presence arrives
  const players: Player[] = [...ids]
    .map((id) => {
      if (id === playerId) {
        return {
          id,
          isMe: true,
          name,
          joinedAt: present[id] ?? joinedAt.current,
          voted: l.vote !== null,
          card: l.revealed ? l.vote : null,
        }
      }
      const s = others.current.get(id)
      const inRound = !!s && s.round === l.round
      return {
        id,
        isMe: false,
        name: s?.name ?? null,
        joinedAt: present[id],
        voted: inRound && s.voted,
        card: inRound && l.revealed ? s.card : null,
      }
    })
    .sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id))

  return {
    status,
    players,
    round: l.round,
    revealed: l.revealed,
    myVote: l.vote,
    vote,
    reveal,
    newRound,
  }
}
