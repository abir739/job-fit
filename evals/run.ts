// Live eval: asks Gemini about every case in evals/cases, EVAL_RUNS times,
// with the same prompt, schema and validator as the Edge Function (no
// database, no cache, no retry: the first answer of each run is what counts).
// The profile and rules are synthetic (evals/profile.md, evals/rules.md).
//
//   GEMINI_EVAL_KEY=... deno run --allow-read=evals --allow-write=evals/out \
//     --allow-env --allow-net=generativelanguage.googleapis.com evals/run.ts
//
// Env: GEMINI_EVAL_KEY (required), EVAL_MODELS (comma-separated, default:
// the app's models), EVAL_RUNS (default 3), EVAL_PAUSE_MS between calls
// (default 4000, for free-tier rate limits).
// Writes evals/out/results.json; `dart run tool/eval_report.dart` reads it.

import {
  DEFAULT_FALLBACK_MODELS,
  DEFAULT_MODEL,
  geminiClient,
} from "../supabase/functions/analyze-job/gemini.ts";
import { analysisPrompt } from "../supabase/functions/analyze-job/prompts.ts";
import { RESPONSE_SCHEMA } from "../supabase/functions/analyze-job/schema.ts";
import { validateAnalysis } from "../supabase/functions/analyze-job/validate.ts";

type Case = { id: string; job: string };

export type RunResult = {
  case: string;
  run: number;
  /** answered and valid / answered but invalid / no answer (quota, outage). */
  status: "valid" | "invalid" | "failed";
  model?: string;
  ms?: number;
  error?: string;
  analysis?: unknown;
};

const env = (name: string, fallback = "") => Deno.env.get(name) ?? fallback;

const key = env("GEMINI_EVAL_KEY");
if (!key) {
  console.error("GEMINI_EVAL_KEY is not set: nothing to do.");
  Deno.exit(2);
}
const models = env("EVAL_MODELS", `${DEFAULT_MODEL},${DEFAULT_FALLBACK_MODELS}`)
  .split(",").map((m) => m.trim()).filter(Boolean);
const runs = Number(env("EVAL_RUNS", "3"));
const pauseMs = Number(env("EVAL_PAUSE_MS", "4000"));

const read = (path: string) =>
  Deno.readTextFile(new URL(path, import.meta.url));
const [rules, profile] = await Promise.all([
  read("./rules.md"),
  read("./profile.md"),
]);
const cases: Case[] = [];
for await (const entry of Deno.readDir(new URL("./cases/", import.meta.url))) {
  if (entry.name.endsWith(".json")) {
    cases.push(JSON.parse(await read(`./cases/${entry.name}`)));
  }
}
cases.sort((a, b) => a.id.localeCompare(b.id));

const ask = geminiClient({
  apiKey: () => key,
  models,
  thinkingLevel: env("EVAL_THINKING", "low"),
  log: (level, event, fields) =>
    console.error(JSON.stringify({ level, event, ...fields })),
});

const results: RunResult[] = [];
for (let run = 1; run <= runs; run++) {
  for (const c of cases) {
    const [system, user] = analysisPrompt(rules, profile, c.job);
    let model: string | undefined;
    let ms: number | undefined;
    const answer = await ask(system, user, {
      responseMimeType: "application/json",
      responseJsonSchema: RESPONSE_SCHEMA,
    }, {
      onAnswer: (m, t) => {
        model = m;
        ms = t;
      },
    });

    let result: RunResult;
    if (answer instanceof Response) {
      const body = await answer.text();
      result = { case: c.id, run, status: "failed", error: body.slice(0, 200) };
    } else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(answer);
      } catch {
        parsed = undefined;
      }
      const checked = parsed === undefined
        ? { ok: false as const, error: "not JSON" }
        : validateAnalysis(parsed);
      result = checked.ok
        ? { case: c.id, run, status: "valid", model, ms, analysis: checked.analysis }
        : { case: c.id, run, status: "invalid", model, ms, error: checked.error };
    }
    results.push(result);
    console.error(`${c.id} run ${run}: ${result.status} ${model ?? ""}`);
    await new Promise((r) => setTimeout(r, pauseMs));
  }
}

await Deno.mkdir(new URL("./out/", import.meta.url), { recursive: true });
await Deno.writeTextFile(
  new URL("./out/results.json", import.meta.url),
  JSON.stringify(
    { date: new Date().toISOString(), models, runs, results },
    null,
    2,
  ) + "\n",
);
console.error(`Wrote evals/out/results.json (${results.length} answers).`);
