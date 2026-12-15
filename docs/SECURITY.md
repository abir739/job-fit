# Security

Job Fit is a personal tool with one user (me) and a public demo. The goal is simple: visitors can use the demo, but nobody else can read my data or spend my AI and job search quotas.

## What runs where

| Where | What | Secrets |
|---|---|---|
| Browser / Android app | UI, score and verdict rules, demo data | none (only the public server URL) |
| Supabase Edge Function | every call to Gemini and JSearch, history | `GEMINI_API_KEY`, `JSEARCH_API_KEY`, `OWNER_PASSPHRASE` |
| Postgres | my profile and rules, history, rate-limit counters | none: tables have Row Level Security on and no policies |

The demo makes no server calls at all: it uses sample data built into the app.

## Checks on every request

In order, in `supabase/functions/analyze-job/app.ts`:

1. **Origin.** A browser page from a site not in `ALLOWED_ORIGINS` gets 403. Only browsers send an Origin, so this stops other websites, not scripts.
2. **Passphrase tries.** An address with 10 wrong passphrases in 15 minutes gets 429, and so does everyone after 50 in an hour. Addresses are stored hashed.
3. **Passphrase.** Header `x-owner-key`, compared with the `OWNER_PASSPHRASE` secret through SHA-256 hashes in constant time. Missing, wrong, or a secret shorter than 12 characters: 401.
4. **Body.** At most 64 KB (413), a JSON object (400), a job ad of at most 20,000 characters.
5. **Daily caps.** Gemini calls (`AI_DAILY_LIMIT`, default 150) and job searches (`JSEARCH_DAILY_LIMIT`, default 20): 429 with `Retry-After`.
6. **AI answer.** Checked field by field (`validate.ts`) before it is saved or returned. A bad answer gets one retry on another model, then 502. Unknown fields are dropped.

The counters live in Postgres (`take_token`, a `security definer` function only the server role may call). If they cannot be reached, requests go through and an error is logged: availability over strictness, since the passphrase is the real lock.

## What is never sent out

- **Logs** (Edge Function): one JSON line per request with the route, status, time and model. Never the job text, the CV, the rules or the passphrase; a test checks this.
- **Sentry** (app crashes): the request body and headers, the user and the query strings are removed before sending (`lib/monitoring/sentry.dart`). Off unless a DSN is set at build time.

## Known trade-offs

- **On the web, the passphrase is kept in `localStorage`**, so I don't type it on each visit. Any script running on the page could read it. The page runs only its own code and Flutter's renderer (CanvasKit, from Google's CDN; `--no-web-resources-cdn` would serve it from the site instead). Sentry runs without its browser SDK. On Android it is in the encrypted secure storage (Keystore).
- **One shared passphrase, no accounts.** Enough for one user; a second user would need real auth (Supabase Auth) and per-user rows.
- **Rate limits by address** can be dodged with many addresses; the global cap of 50 wrong tries per hour bounds that, at the cost of locking me out during an attack.

## Supply chain

GitHub Actions are pinned by commit SHA. Dependabot proposes weekly updates for the actions, and CI must pass before any merge. Dart package updates are checked by hand for now: Dependabot resolves them with the newest Flutter, which does not match the Flutter version pinned here.

## Database

`supabase/migrations/` creates every table, grant and function; `supabase db push` applies them. CI applies them twice on Postgres 17 and checks that the browser roles can read no table and cannot call `take_token`.
