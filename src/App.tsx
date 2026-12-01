import { useEffect, useState, type FormEvent } from 'react'
import { supabase } from './supabase'
import { useRoom, type Player } from './useRoom'

export const DECK = ['0', '1', '2', '3', '5', '8', '13', '21', '?', '☕']

// ---------- small helpers ----------

function randomId(length: number) {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789'
  const bytes = crypto.getRandomValues(new Uint8Array(length))
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')
}

function storageGet(store: 'local' | 'session', key: string): string | null {
  try {
    return (store === 'local' ? localStorage : sessionStorage).getItem(key)
  } catch {
    return null
  }
}

function storageSet(store: 'local' | 'session', key: string, value: string) {
  try {
    ;(store === 'local' ? localStorage : sessionStorage).setItem(key, value)
  } catch {
    /* private mode etc. — fine, we just won't remember */
  }
}

/** One id per browser tab, kept across refreshes so you keep your seat. */
function getPlayerId() {
  let id = storageGet('session', 'tp-player-id')
  if (!id) {
    id = randomId(12)
    storageSet('session', 'tp-player-id', id)
  }
  return id
}

function readRoomFromUrl() {
  const room = new URLSearchParams(window.location.search).get('room')
  return room && /^[a-z0-9-]{3,40}$/i.test(room) ? room.toLowerCase() : null
}

function goToRoom(room: string | null) {
  const url = room ? `?room=${room}` : window.location.pathname
  window.history.pushState(null, '', url)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

function hue(text: string) {
  let h = 0
  for (const ch of text) h = (h * 31 + ch.codePointAt(0)!) % 360
  return h
}

// ---------- app ----------

export default function App() {
  const [room, setRoom] = useState(readRoomFromUrl)
  const [name, setName] = useState(() => storageGet('local', 'tp-name') ?? '')
  const [playerId] = useState(getPlayerId)

  useEffect(() => {
    const onPop = () => setRoom(readRoomFromUrl())
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  if (!supabase) return <SetupNeeded />
  if (!room) return <Home />
  const saveName = (n: string) => {
    storageSet('local', 'tp-name', n)
    setName(n)
  }
  if (!name) {
    return (
      <main className="center-screen">
        <NameForm initial="" onSubmit={saveName} />
      </main>
    )
  }
  return <Room roomId={room} playerId={playerId} name={name} onRename={saveName} />
}

// ---------- screens ----------

function Logo() {
  return (
    <a className="logo" href="/" onClick={(e) => { e.preventDefault(); goToRoom(null) }}>
      <img src="/favicon.svg" alt="" width={28} height={28} />
      <span>Team Poker</span>
    </a>
  )
}

function Home() {
  return (
    <main className="center-screen">
      <div className="hero">
        <Logo />
        <h1>Estimate together, reveal at once</h1>
        <p className="muted">
          Start a game, share the link, and everyone picks a card in private. Nobody sees a vote until you reveal.
        </p>
        <button className="btn btn-primary btn-lg" onClick={() => goToRoom(randomId(8))}>
          Start new game
        </button>
      </div>
    </main>
  )
}

function NameForm({
  initial,
  onSubmit,
  onCancel,
}: {
  initial: string
  onSubmit: (name: string) => void
  onCancel?: () => void
}) {
  const [value, setValue] = useState(initial)
  const trimmed = value.trim()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (trimmed) onSubmit(trimmed.slice(0, 24))
  }
  return (
    <form className="panel name-form" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onCancel?.()}>
      {!onCancel && <Logo />}
      <label htmlFor="name">Your name</label>
      <input
        id="name"
        autoFocus
        maxLength={24}
        value={value}
        placeholder="e.g. Simon"
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="form-actions">
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button className="btn btn-primary" disabled={!trimmed}>
          {onCancel ? 'Save' : 'Join game'}
        </button>
      </div>
    </form>
  )
}

function SetupNeeded() {
  return (
    <main className="center-screen">
      <div className="panel">
        <Logo />
        <h2>Supabase isn't connected yet</h2>
        <p className="muted">
          Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> (locally in <code>.env.local</code>,
          or in Vercel under Settings → Environment Variables), then rebuild. The README has the steps.
        </p>
      </div>
    </main>
  )
}

function Room({
  roomId,
  playerId,
  name,
  onRename,
}: {
  roomId: string
  playerId: string
  name: string
  onRename: (name: string) => void
}) {
  const { status, players, revealed, myVote, vote, reveal, newRound } = useRoom(roomId, playerId, name)
  const [copied, setCopied] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const votedCount = players.filter((p) => p.voted).length

  const copyLink = async () => {
    const link = `${window.location.origin}${window.location.pathname}?room=${roomId}`
    try {
      await navigator.clipboard.writeText(link)
    } catch {
      window.prompt('Copy this link:', link)
      return
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  // Split seats between the top and bottom of the table.
  const top = players.filter((_, i) => i % 2 === 0)
  const bottom = players.filter((_, i) => i % 2 === 1)

  return (
    <div className="room">
      <header className="topbar">
        <Logo />
        <div className="topbar-right">
          <span className={`status status-${status}`} title={status}>
            {status === 'online' ? 'Live' : status === 'offline' ? 'Reconnecting…' : 'Connecting…'}
          </span>
          <button className="btn btn-ghost" onClick={() => setRenaming(true)} title="Change your name">
            {name}
          </button>
          <button className="btn" onClick={copyLink}>
            {copied ? 'Link copied' : 'Invite'}
          </button>
        </div>
      </header>

      {renaming && (
        <div className="overlay" onClick={(e) => e.target === e.currentTarget && setRenaming(false)}>
          <NameForm
            initial={name}
            onCancel={() => setRenaming(false)}
            onSubmit={(n) => {
              onRename(n)
              setRenaming(false)
            }}
          />
        </div>
      )}

      {status === 'offline' && (
        <div className="notice" role="status">
          Connection lost. Reconnecting… Anything you do now will sync once you're back.
        </div>
      )}

      <main className="table-area">
        <Seats players={top} revealed={revealed} />
        <div className="table">
          {revealed ? (
            <button className="btn btn-primary btn-lg" onClick={newRound}>
              Start new round
            </button>
          ) : votedCount === 0 ? (
            <p className="muted">Pick your cards!</p>
          ) : (
            <button className="btn btn-primary btn-lg" onClick={reveal}>
              Reveal cards
            </button>
          )}
          {!revealed && votedCount > 0 && (
            <p className="muted small">
              {votedCount} of {players.length} voted
            </p>
          )}
        </div>
        <Seats players={bottom} revealed={revealed} />
      </main>

      <footer className="bottom">
        {revealed ? (
          <Results players={players} />
        ) : (
          <>
            <p className="muted small">Choose your card 👇</p>
            <div className="deck" role="group" aria-label="Your estimate">
              {DECK.map((card) => (
                <button
                  key={card}
                  aria-pressed={myVote === card}
                  className={`card card-pick ${myVote === card ? 'selected' : ''}`}
                  onClick={() => vote(card)}
                >
                  {card}
                </button>
              ))}
            </div>
          </>
        )}
      </footer>
    </div>
  )
}

function Seats({ players, revealed }: { players: Player[]; revealed: boolean }) {
  return (
    <div className="seats">
      {players.map((p) => {
        const name = p.name ?? 'Joining…'
        return (
          <div key={p.id} className={`seat ${p.isMe ? 'me' : ''}`}>
            <div
              className={`card seat-card ${revealed && p.card ? 'face-up' : p.voted ? 'face-down' : 'empty'}`}
              aria-label={
                revealed ? `${name}: ${p.card ?? 'no vote'}` : `${name}: ${p.voted ? 'voted' : 'not voted yet'}`
              }
            >
              {revealed ? (p.card ?? '–') : ''}
            </div>
            <div className="avatar" style={{ ['--h' as string]: hue(name) }}>
              {p.name ? p.name.slice(0, 1).toUpperCase() : '…'}
            </div>
            <div className={`seat-name ${p.name ? '' : 'muted'}`} title={p.isMe ? `${name} (you)` : name}>
              {name}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function Results({ players }: { players: Player[] }) {
  const cards = players.map((p) => p.card).filter((c): c is string => c !== null)
  const numbers = cards.map(Number).filter((n) => Number.isFinite(n))
  const average = numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null
  const counts = DECK.map((card) => ({ card, count: cards.filter((c) => c === card).length })).filter((c) => c.count > 0)
  const max = Math.max(1, ...counts.map((c) => c.count))
  const consensus = cards.length > 1 && counts.length === 1

  if (cards.length === 0) return <p className="muted">Nobody voted this round.</p>

  return (
    <div className="results">
      <div className="stat">
        <div className="muted small">Average</div>
        <div className="stat-value">{average === null ? '–' : Math.round(average * 10) / 10}</div>
        {consensus && <div className="badge">Everyone agreed 🎉</div>}
      </div>
      <div className="bars">
        {counts.map(({ card, count }) => (
          <div key={card} className="bar-col">
            <div className="bar-track">
              <div className="bar" style={{ height: `${(count / max) * 100}%` }} />
            </div>
            <div className="card card-mini">{card}</div>
            <div className="muted small">
              {count} vote{count === 1 ? '' : 's'}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
