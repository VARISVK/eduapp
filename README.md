# Flox

A quiz app for ACCA students. Two players are matched over Supabase Realtime, talk over
peer-to-peer WebRTC audio and answer the same questions. If nobody is online, a simulated
partner stands in.

## Setup

Requires Node.js 22 or later.

```sh
npm install
cp .env.example .env.local   # then fill in the values
npm run dev
```

## Environment variables

| Name                     | Description              |
| ------------------------ | ------------------------ |
| `VITE_SUPABASE_URL`      | Supabase project URL     |
| `VITE_SUPABASE_ANON_KEY` | Supabase anon public key |

Both are built into the client bundle. Set them in Vercel under Project Settings >
Environment Variables. Never expose the `service_role` key.

## Database

Accounts and scores live in a `study_buddy_users` table with these columns: `id`, `name`,
`gmail`, `phone`, `paper`, `last_score`, `institute`, `gender`, `final_score`. Row-level
security should be enabled on it.

## Commands

| Command          | What it does                  |
| ---------------- | ----------------------------- |
| `npm run dev`    | Start the development server  |
| `npm run build`  | Build for production          |
| `npm test`       | Run the unit tests            |
| `npm run lint`   | Run ESLint and Prettier check |
| `npm run format` | Apply Prettier                |

## Layout

- `src/main.js`: views, matchmaking and quiz flow
- `src/lib/`: Supabase access, validation of peer messages, scoring, WebRTC voice
- `src/data/`: question pools and simulated partners

Voice chat uses public STUN servers only, so it may fail to connect on restrictive networks.
