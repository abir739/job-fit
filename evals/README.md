# Evals

20 short, **synthetic** job ads (`cases/`), each with the verdict and blockers I expect.
They are written for this suite, not copied from real ads, and are judged against a
synthetic profile and rules (`profile.md`, `rules.md`), not my real CV.

The cases cover: a clear APPLY, a SKIP for each of the 7 blockers, scores near the
45 and 60 lines, a French ad, non-mobile roles, a very long ad, an unknown location,
and an ad that tries a prompt injection.

## Labels
`"label": "draft"` = proposed, not yet confirmed by me. Change `expected` if you
disagree, then set `"label": "confirmed"`. The report marks draft labels with `*`.

## Offline (every PR, no AI call)
- the case files are well-formed and cover every blocker;
- `schema.json` (what Gemini must follow) uses the same names as the Dart enums and the validator;
- every recorded answer in `recordings/` passes the validator and gets its labelled verdict from the app's rules.

This proves the contract and the rules, not the model.

## Live (weekly and by hand: workflow "Live eval")
The real model, 3 runs per case, with the server's prompt, schema and validator
(`run.ts`), then the app's rules turn each answer into a verdict (`tool/eval_report.dart`):
- **schema-valid rate** (first answer, no retry): must be 100 %;
- **verdict accuracy** against the labels: must stay within 5 points of `baseline.json`;
- **stability**: cases where all 3 runs agree (reported, not enforced);
- which model answered.

Needs the secret `GEMINI_EVAL_KEY` (a separate free-tier key). Run it locally with:

```bash
GEMINI_EVAL_KEY=... deno run --allow-read=evals --allow-write=evals/out \
  --allow-env --allow-net=generativelanguage.googleapis.com evals/run.ts
dart run tool/eval_report.dart --record   # report in evals/out/report.md
dart run tool/eval_report.dart --set-baseline   # once the labels are confirmed
```

`--record` saves one matching answer per case to `recordings/` for the offline check.

## Results
No live run yet.
