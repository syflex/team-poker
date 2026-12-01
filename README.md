# Team Poker

A small real-time planning poker app for estimating tickets as a team.

1. Start a game and share the link.
2. Everyone picks a card in private. The table shows who has voted, not what.
3. Anyone clicks **Reveal cards**: all votes flip at once, with the average and the spread.
4. **Start new round** for the next ticket.

Deck: `0 1 2 3 5 8 13 21 ? ☕`. No accounts, no database.

## How it works

- **Frontend:** React + Vite, hosted on Vercel.
- **Real-time:** [Supabase Realtime](https://supabase.com/docs/guides/realtime). Every browser
  in a room joins the same channel:
  - **Presence** answers "who is here". Each browser updates it once per connection, because
    Supabase's Realtime server limits presence updates per client (by default 5 per 30
    seconds) and drops the connection beyond that.
  - **Broadcast** carries the game. Each browser sends its own state (name, round, voted or
    not) whenever it changes, and again when someone joins, so newcomers catch up.
- **Votes stay private until the reveal.** Before then a browser only sends *that* it voted.
  The card value never leaves it until someone reveals.
- **It heals itself.** Rounds are numbered. A browser that missed messages, for example after a
  network drop, catches up to the newest round and any reveal as soon as it hears from anyone.
- Rooms only live while people are in them. Nothing is stored.

The logic lives in `src/useRoom.ts`, the UI in `src/App.tsx`.

## Setup (one time, about 10 minutes, all free)

### 1. Create a Supabase project

1. Sign up at [supabase.com](https://supabase.com) and click **New project** (free plan).
   Pick any name, region close to your team, and any database password — the app doesn't use the database.
2. When it's ready, click **Connect** at the top of the dashboard (or go to
   **Project Settings → API Keys**) and copy:
   - the **Project URL**, like `https://abcdefgh.supabase.co`
   - the **anon / publishable key**, the public key. **Not** the `service_role` or secret key.

These two values are safe to ship in the frontend.

### 2. Deploy on Vercel

1. Sign in at [vercel.com](https://vercel.com) with GitHub (Hobby plan is free).
2. **Add New… → Project**, then import the `team-poker` repository.
   If it isn't listed, use **Adjust GitHub App Permissions** to give Vercel access to it.
3. Vercel detects Vite. Before clicking Deploy, open **Environment Variables** and add:

   | Name | Value |
   |---|---|
   | `VITE_SUPABASE_URL` | your Project URL |
   | `VITE_SUPABASE_ANON_KEY` | your anon / publishable key |

   (`VITE_SUPABASE_PUBLISHABLE_KEY` also works as the key's name.)

4. Click **Deploy**. You'll get a URL like `team-poker.vercel.app`.

Every push to `main` redeploys automatically. If you add or change the environment variables
later, redeploy (**Deployments → ⋯ → Redeploy**) since they're baked in at build time.

## Run locally

```bash
cp .env.example .env.local   # then paste your two Supabase values
npm install
npm run dev
```

Open the room link in two browser windows to try it with yourself.

## Good to know

- **Free Supabase projects can be paused after a period of no use.** If the status stays on
  "Reconnecting…", open the Supabase dashboard and restore the project.
- **Status never reaches "Live"?** Check the two environment variables in Vercel, redeploy, and
  make sure you used the anon / publishable key. The app uses public channels, so if your
  project's Realtime settings only allow private channels, turn public access back on.
- Two tabs in the same browser count as two players, which is handy for testing.
- Anyone with the link can join, so room ids are random and hard to guess. Don't use it for secrets.

## Tests

`e2e/run.sh` runs an end-to-end test against a real Supabase Realtime server in Docker, with
several players in separate browser sessions. It needs Docker, Node 20+, and Playwright with
Chromium (`npm i -g playwright && npx playwright install chromium`).

```bash
npm install
./e2e/run.sh
```

It checks joining, that card values never reach other browsers before the reveal (by
inspecting the WebSocket traffic), lots of card changes without being rate-limited, reveal and
averages, late joiners, new rounds, renaming, leaving, refreshing, a dropped connection catching
up, two people clicking at once, phone width and dark mode.

## Ideas for later

- A shared "what are we estimating" title per round
- A spectator role (for the facilitator / PO)
- Other decks (T-shirt sizes)
- A countdown before the reveal
