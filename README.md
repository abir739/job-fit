# Job Fit

[![CI and deploy](https://github.com/abir739/job-fit/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/abir739/job-fit/actions/workflows/deploy.yml)
[![Coverage](https://codecov.io/gh/abir739/job-fit/graph/badge.svg)](https://codecov.io/gh/abir739/job-fit)
[![Live demo](https://img.shields.io/badge/live%20demo-GitHub%20Pages-1E6F5C)](https://abir739.github.io/job-fit/)
![Flutter](https://img.shields.io/badge/Flutter-3.41-02569B?logo=flutter)

Paste a job description and get a clear answer: **apply or not**.

Job Fit compares a job ad with my CV, like an ATS check. It shows a match score, a verdict, the skills that match or are missing, tips to adapt my CV, and a ready-to-copy cover letter. It can also find open jobs that fit me, and it keeps a small application tracker.

**Live demo:** https://abir739.github.io/job-fit/ (demo mode: sample data, no real AI, so you can try every screen)

<p align="center">
  <img src="docs/screenshots/home.png" width="19%" alt="Paste a job description; history below">
  <img src="docs/screenshots/result.png" width="19%" alt="Match score and verdict">
  <img src="docs/screenshots/skills.png" width="19%" alt="CV tips and matched / partial skills">
  <img src="docs/screenshots/cover-letter.png" width="19%" alt="Generated cover letter with copy button">
  <img src="docs/screenshots/find-jobs.png" width="19%" alt="Find jobs: open ads to evaluate in one tap">
</p>

## Features

- **Match score and verdict:** a 0–100% score and APPLY / APPLY WITH CAUTION / SKIP, plus the reasons and any blockers (seniority, location, visa…).
- **Skills breakdown:** matched, partly matched and missing skills, each with the evidence from the CV.
- **CV tips:** concrete keywords and experience to highlight for this specific job.
- **Cover letter:** a short cover letter written from real CV facts only, with one-tap copy.
- **Find jobs:** searches open job ads (optionally by country or "remote"), keeps the ones that fit my rules, and explains why. One tap evaluates an ad with its full text.
- **Demo mode and owner login:** visitors get a full demo with sample data; I log in once per device with a passphrase to use the real AI and my history.
- **History and tracker:** every evaluated job is saved, and synced between phone and computer. Mark each one Saved, Applied, Interview, Rejected or Offer, filter by status, or delete it. Evaluating the same job twice returns the saved result.

## How it works

```
Flutter web app ──► Supabase Edge Function ──► Gemini API
      ▲                     │      └─────────► JSearch API (job ads)
      │                     ▼
 score + verdict      Postgres (history)
 (pure Dart rules)
```

- **The AI only extracts facts.** It returns structured JSON (requirements, match level, blockers) that follows a strict schema.
- **The decision is plain code.** The score and verdict are computed in pure Dart with fixed rules, so the same facts always give the same answer, and the rules are unit tested.
- **Private data stays on the server.** The CV and the evaluation rules live in a locked database table that only the Edge Function can read. The AI key is a server secret, never shipped to the browser.
- **The server is owner-only.** Every request must carry my passphrase, checked on the server against a secret (constant-time compare); anything else gets 401. Without a passphrase the app never calls the server, so visitors cannot spend my AI quota or read my history.
- **Limits against abuse.** 10 wrong passphrases from one address block it for 15 minutes. Gemini and job search calls have daily caps, counted in Postgres. Only my site may call it from a browser (CORS allowlist). Bodies over 64 KB are refused, and the AI's answer is checked field by field before it is saved.
  Details and trade-offs: [docs/SECURITY.md](docs/SECURITY.md).
- **Resilient AI calls.** If a model fails, the next one is tried at once; if it is just slow, a second model is started in parallel and the first answer wins (a "hedged request"). The cover letter streams in as the AI writes it, with a Stop button; it is saved only when complete.
- **Errors are monitored, not the user.** Crashes on web and Android go to Sentry with readable stack traces. A filter strips every request body and header first, so no job text, CV or passphrase ever leaves the device.
- **Job search with bounded function calling.** The AI chooses up to 4 searches from my profile (one `search_jobs` tool, at most 2 rounds, every argument checked in code); a job API returns real, open ads; the AI then ranks them against my rules, and can only pick ads that code fetched. The app shows which searches ran. Not an agent: code owns the loop and every limit.

## How this is tested

Every pull request runs these on GitHub Actions; a push to `main` runs them again, and nothing is deployed if one fails.

- **Unit and widget tests:** the score rules at every boundary, strict parsing of the AI answer, every screen's main flow.
- **Edge Function tests (Deno):** every server route, with fake Gemini, job API and database, including model fallback and hedged requests.
- **Integration test:** the compiled app from owner login to score and verdict, in headless Chrome on every push and on an Android emulator on main and nightly.
- **Eval suite:** 20 synthetic job ads with labelled verdicts. Offline checks on every PR; the real model weekly, measuring schema validity, verdict accuracy and run-to-run stability. See [evals/](evals/README.md).
- **Golden tests:** pixel comparison of two screens, on Linux CI.
- **Gates:** format, analyze, lint, 85 % Dart coverage, 95 % Edge Function coverage.

Details and commands: [docs/TESTING.md](docs/TESTING.md).

## Tech stack

| Part | Tech |
|---|---|
| App (web, works on phone) | Flutter 3, Dart, Riverpod 3 |
| Backend | Supabase Edge Function (Deno, TypeScript), Postgres with Row Level Security |
| AI | Google Gemini, structured JSON output, behind a provider interface |
| Job search | JSearch API (RapidAPI), ranked by Gemini |
| Tests | `flutter_test`, `integration_test` (headless Chrome, Android emulator), golden tests, Deno test, `MockClient` and fakes for every external service |
| Monitoring | Sentry (web and Android), source maps and debug symbols uploaded by CI |
| CI/CD | GitHub Actions: format, analyze, lint, tests, coverage gates, build, deploy to GitHub Pages |

## Project structure

```
lib/
  scoring/        score and verdict rules (pure Dart)
  ai/             analyzer interface, Edge Function client, fake for tests
  evaluation/     Riverpod controller
  history/        saved jobs and application status
  cover_letter/   cover letter client
  search/         job search client
  owner/          demo mode, owner login, passphrase storage
  ui/             pages and widgets
supabase/
  functions/analyze-job/   Edge Function and its Deno tests
  migrations/              tables, permissions, rate limits (supabase db push)
  tests/                   SQL checks run by CI on a real Postgres
test/             unit, widget and golden tests
integration_test/ end-to-end test (Chrome and Android)
tool/             coverage gate used by CI
```

## Run locally

```bash
flutter pub get
flutter test --exclude-tags golden
flutter run -d chrome          # runs with fake sample data, no server needed
```

To use a real backend, pass `--dart-define=SUPABASE_URL=...` and `--dart-define=JOB_FUNCTION=...`.

## Deploy

Every push to `main` runs the checks, then deploys the Edge Function to Supabase and the web app to GitHub Pages. New SQL files in `supabase/migrations/` are run by hand in the Supabase SQL Editor, before merging the code that needs them.

## License

Copyright (c) 2026 Abir Cherif. All rights reserved. The code is public to view as part of my portfolio; it may not be copied, reused or presented as someone else's work without my permission. See [LICENSE](LICENSE).
