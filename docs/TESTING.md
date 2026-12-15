# How Job Fit is tested

Every pull request runs the checks below on GitHub Actions. A push to `main` runs them again before building, and nothing is deployed if one fails, so the live demo only ever gets tested code.

## Test levels

| Level | What it checks | Where |
|---|---|---|
| **Unit** (Dart) | Score and verdict rules, including the boundaries (44 SKIP, 45 CAUTION, 59 CAUTION, 60 APPLY) and blockers; strict JSON parsing of the AI answer (unknown values are rejected, never guessed); history, cover letter and job search clients against a fake HTTP server | `test/` |
| **Widget** | Paste a job → score, verdict and skill groups; demo mode vs owner login; history filters, status changes and delete; long skill names wrap on a phone | `test/ui/`, `test/history/`, `test/owner/` |
| **Edge Function** (Deno) | Every route of the server (evaluate, cover letter, find jobs, history, status, delete) with fake Gemini, JSearch and database: bad input is refused before any AI call, a saved job is never sent to the AI twice. Model fallback, hedged requests and timeouts with short real delays. Passphrase check: missing, empty, almost-right or too-short secret. Rate limits: blocked after 10 wrong passphrases, daily AI and search caps, requests still served if the counter is down. CORS: only listed sites, refused before the passphrase is checked. The AI's answer is validated (one retry on another model), bodies over 64 KB get 413. Find jobs with function calling: a valid call, bad arguments and an unknown tool refused with the reason, at most 2 turns and 4 searches, thought signatures sent back on the same model, fallback to fixed searches, jobs I applied to hidden. Streamed cover letter: a fake SSE upstream; hedging only until the first piece; saved only when complete; a reader that stops cancels the model call. Logs: one JSON line per request (route, status, time, model), and no line ever holds the job text, the CV or the passphrase | `supabase/functions/analyze-job/*_test.ts` |
| **Database** (Postgres 17 in CI) | The migrations apply on an empty database and again without error; `take_token` takes, refuses and resets tokens as it should; the browser roles cannot call it or read any table | `supabase/tests/rate_limits_test.sql` |
| **Evals** | Offline on every PR: the 20 case files, the shared `schema.json` against the Dart enums and the validator, recorded model answers through the validator and the app's rules. Live weekly (workflow "Live eval"): the real model, 3 runs per case | `evals/`, `test/evals/`, `tool/eval_report.dart` |
| **Integration** | The compiled app in headless Chrome (every push) and on an Android 14 emulator (main and nightly): a wrong passphrase is refused, owner login, paste a job → the request carries the passphrase header, the screen shows score, verdict, CV tip and the saved job in the history. The fake answer sits exactly on the APPLY threshold, so a change to the rules breaks it | `integration_test/` |
| **Golden** | Pixel comparison of the result screen and the home page at phone size, with real fonts | `test/golden/` |

## Gates in CI

- `dart format`, `flutter analyze`, `deno lint` and `deno check` must be clean.
- Dart line coverage must stay at or above **85 %** (`tool/coverage_gate.dart`), and every file in `lib/` must be loaded by a test, so a new untested file cannot slip through. The per-file table goes to the run summary.
- Edge Function line coverage must stay at or above **95 %**, read from `deno coverage`; the measured value shows as an annotation on the run.
- Golden images are made and compared on Linux only (text renders a little differently on Windows and macOS). A failing comparison uploads the expected, actual and diff images. New reference images come from the manual **Update goldens** workflow. The reference images are in [`test/golden/goldens/`](../test/golden/goldens/).

## Run the tests locally

```bash
flutter test --exclude-tags golden          # unit and widget tests (goldens are Linux-only)
deno test supabase/functions                # Edge Function
flutter drive --driver=test_driver/integration_test.dart \
  --target=integration_test/main_flow_test.dart -d chrome   # integration (needs chromedriver)
flutter test integration_test/main_flow_test.dart -d emulator-5554   # same test on Android
```
