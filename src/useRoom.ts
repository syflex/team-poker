import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from './supabase'

/**
 * How it works
 * ------------
 * There is no database and no server of our own. Every browser in a room joins
 * the same Supabase Realtime channel and publishes its own state with Presence.
 *
 * - Before the reveal, a player only publishes *whether* they voted, never the
 *   value. The chosen card stays in their own browser, so nobody can peek.
 * - When anyone reveals, every browser publishes its card value.
 * - Each round has a number. A browser that sees a higher round number, or a
 *   revealed player in its own round, catches up. So a missed message or a late
 *   joiner fixes itself on the next presence sync.
 */

type Meta = {
  name: string
  joinedAt: number
  round: number
  revealed: boolean
  voted: boolean
  card: string | null
}

export type Player = {
  id: string
  name: string
  joinedAt: number
  voted: boolean
  card: string | null
  isMe: boolean
}

export type ConnectionStatus = 'connecting' | 'online' | 'offline'

type Local = { round: number; revealed: boolean; vote: string | null }

export function useRoom(roomId: string, playerId: string, name: string) {
  const channelRef = useRef<RealtimeChannel | null>(null)
  const local = useRef<Local>({ round: 0, revealed: false, vote: null })
  const joinedAt = useRef(Date.now())
  const nameRef = useRef(name)
  const [metas, setMetas] = useState<Record<string, Meta>>({})
  const [status, setStatus] = useState<ConnectionStatus>('connecting')
  const [, rerender] = useReducer((n: number) => n + 1, 0)

  const publish = useCallback(() => {
    const l = local.current
    rerender()
    const ch = channelRef.current
    if (!ch) return
    const meta: Meta = {
      name: nameRef.current,
      joinedAt: joinedAt.current,
      round: l.round,
      revealed: l.revealed,
      voted: l.vote !== null,
      card: l.revealed ? l.vote : null,
    }
    void ch.track(meta)
  }, [])

  useEffect(() => {
    nameRef.current = name
    publish()
  }, [name, publish])

  useEffect(() => {
    if (!supabase) return
    const client = supabase
    const ch = client.channel(`poker:${roomId}`, {
      config: { presence: { key: playerId } },
    })
    channelRef.current = ch

    ch.on('presence', { event: 'sync' }, () => {
      const state = ch.presenceState<Meta>()
      const next: Record<string, Meta> = {}
      for (const [id, entries] of Object.entries(state)) {
        // Same player in two tabs shows up twice under one key; keep the newest.
        const latest = entries[entries.length - 1]
        if (latest) next[id] = latest
      }

      const l = local.current
      let changed = false
      const others = Object.entries(next).filter(([id]) => id !== playerId).map(([, m]) => m)

      const maxRound = Math.max(l.round, ...others.map((m) => m.round))
      if (maxRound > l.round) {
        local.current = { round: maxRound, revealed: false, vote: null }
        changed = true
      }
      const cur = local.current
      if (!cur.revealed && others.some((m) => m.round === cur.round && m.revealed)) {
        cur.revealed = true
        changed = true
      }

      setMetas(next)
      if (changed) publish()
    })

    ch.subscribe((s) => {
      if (s === 'SUBSCRIBED') {
        setStatus('online')
        publish()
      } else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') {
        setStatus('offline')
      } else if (s === 'CLOSED') {
        setStatus('connecting')
      }
    })

    return () => {
      channelRef.current = null
      void client.removeChannel(ch)
    }
  }, [roomId, playerId, publish])

  const vote = useCallback(
    (card: string) => {
      const l = local.current
      if (l.revealed) return
      l.vote = l.vote === card ? null : card
      publish()
    },
    [publish],
  )

  const reveal = useCallback(() => {
    local.current.revealed = true
    publish()
  }, [publish])

  const newRound = useCallback(() => {
    local.current = { round: local.current.round + 1, revealed: false, vote: null }
    publish()
  }, [publish])

  const l = local.current
  const players: Player[] = Object.entries(metas)
    .map(([id, m]) => {
      const isMe = id === playerId
      const inRound = m.round === l.round
      return {
        id,
        isMe,
        name: isMe ? name : m.name,
        joinedAt: m.joinedAt,
        voted: isMe ? l.vote !== null : inRound && m.voted,
        card: isMe ? (l.revealed ? l.vote : null) : inRound && l.revealed ? m.card : null,
      }
    })
    .sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id))

  // Show ourselves straight away, before the first presence sync arrives.
  if (!players.some((p) => p.isMe)) {
    players.push({
      id: playerId,
      isMe: true,
      name,
      joinedAt: joinedAt.current,
      voted: l.vote !== null,
      card: l.revealed ? l.vote : null,
    })
  }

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
