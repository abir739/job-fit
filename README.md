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
- **Resilient AI calls.** If a model fails, the next one is tried at once; if it is just slow, a second model is started in parallel and the first answer wins (a "hedged request").
- **Job search in two steps.** A job API returns real, open ads; the AI then ranks them against my rules. The AI never invents postings or links.

## How this is tested

Every pull request runs the checks below on GitHub Actions. A push to `main` runs them again before building, and nothing is deployed if one fails, so the live demo only ever gets tested code.

| Level | What it checks | Where |
|---|---|---|
| **Unit** (Dart) | Score and verdict rules, including the boundaries (44 SKIP, 45 CAUTION, 59 CAUTION, 60 APPLY) and blockers; strict JSON parsing of the AI answer (unknown values are rejected, never guessed); history, cover letter and job search clients against a fake HTTP server | `test/` |
| **Widget** | Paste a job → score, verdict and skill groups; demo mode vs owner login; history filters, status changes and delete; long skill names wrap on a phone | `test/ui/`, `test/history/`, `test/owner/` |
| **Edge Function** (Deno) | Every route of the server (evaluate, cover letter, find jobs, history, status, delete) with fake Gemini, JSearch and database: bad input is refused before any AI call, a saved job is never sent to the AI twice. Model fallback, hedged requests and timeouts with short real delays. Passphrase check: missing, empty, almost-right or too-short secret | `supabase/functions/analyze-job/*_test.ts` |
| **Integration** | The compiled web app in headless Chrome: a wrong passphrase is refused, owner login, paste a job → the request carries the passphrase header, the screen shows score, verdict, CV tip and the saved job in the history. The fake answer sits exactly on the APPLY threshold, so a change to the rules breaks it | `integration_test/` |
| **Golden** | Pixel comparison of the result screen and the home page at phone size, with real fonts | `test/golden/` |

**Gates in CI**

- `dart format`, `flutter analyze`, `deno lint` and `deno check` must be clean.
- Dart line coverage must stay at or above **85 %** (`tool/coverage_gate.dart`), and every file in `lib/` must be loaded by a test, so a new untested file cannot slip through. The per-file table goes to the run summary.
- Edge Function line coverage has its own minimum, checked from `deno coverage`.
- Golden images are made and compared on Linux only (text renders a little differently on Windows and macOS). A failing comparison uploads the expected, actual and diff images. New reference images come from the manual **Update goldens** workflow.

<p align="center">
  <img src="test/golden/goldens/result_view_apply.png" width="30%" alt="Golden image: result screen">
  <img src="test/golden/goldens/home_page_history.png" width="30%" alt="Golden image: home page with history">
  <br><sub>The two golden reference images, as compared in CI.</sub>
</p>

**Run the tests locally**

```bash
flutter test --exclude-tags golden          # unit and widget tests (goldens are Linux-only)
deno test supabase/functions                # Edge Function
flutter drive --driver=test_driver/integration_test.dart \
  --target=integration_test/main_flow_test.dart -d chrome   # integration (needs chromedriver)
```

## Tech stack

| Part | Tech |
|---|---|
| App (web, works on phone) | Flutter 3, Dart, Riverpod 3 |
| Backend | Supabase Edge Function (Deno, TypeScript), Postgres with Row Level Security |
| AI | Google Gemini, structured JSON output, behind a provider interface |
| Job search | JSearch API (RapidAPI), ranked by Gemini |
| Tests | `flutter_test`, `integration_test` (headless Chrome), golden tests, Deno test, `MockClient` and fakes for every external service |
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
  setup.sql                tables and permissions
test/             unit, widget and golden tests
integration_test/ end-to-end test in a real browser
tool/             coverage gate used by CI
```

## Run locally

```bash
flutter pub get
flutter test --exclude-tags golden
flutter run -d chrome          # runs with fake sample data, no server needed
```

To use a real backend, pass `--dart-define=SUPABASE_URL=...` and `--dart-define=JOB_FUNCTION=...`.

## License

Copyright (c) 2026 Abir Cherif. All rights reserved. The code is public to view as part of my portfolio; it may not be copied, reused or presented as someone else's work without my permission. See [LICENSE](LICENSE).
