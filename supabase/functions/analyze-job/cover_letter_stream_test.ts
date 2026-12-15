import { assert, assertEquals } from "jsr:@std/assert@1";
import { handle } from "./app.ts";
import { json } from "./http.ts";
import {
  argsOf,
  deps,
  fakeDb,
  fakeStreamGemini,
  logLines,
  methods,
  type Query,
  request,
} from "./test_helpers.ts";

const settingsRows = [
  { key: "instructions", value: "MY RULES" },
  { key: "profile", value: "MY PROFILE" },
];

/** Saved job 7 with its text, settings, and every update recorded. */
function letterDb() {
  return fakeDb((q: Query) => {
    if (q.table === "private_settings") return { data: settingsRows };
    if (methods(q).includes("update")) return {};
    return { data: { job_text: "We hire a Flutter developer." } };
  });
}

const updates = (queries: Query[]) =>
  queries.filter((q) => methods(q).includes("update"))
    .map((q) => argsOf(q, "update"));

const ask = (id: unknown = 7) =>
  request("POST", { coverLetterFor: id, stream: true });

/** Every NDJSON line of a response, parsed. */
async function lines(res: Response) {
  const text = await res.text();
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

Deno.test("stream: pieces as NDJSON, then done; the trimmed letter is saved", async () => {
  const { db, queries } = letterDb();
  const gemini = fakeStreamGemini([[" Dear Acme,", "\n\nI build", " apps. "]]);
  const res = await handle(deps({ db, streamGemini: gemini.streamGemini }), ask());

  assertEquals(res.status, 200);
  assertEquals(res.headers.get("Content-Type"), "application/x-ndjson; charset=utf-8");
  assertEquals(res.headers.get("Access-Control-Allow-Origin"), "*");
  assertEquals(await lines(res), [
    { text: " Dear Acme," },
    { text: "\n\nI build" },
    { text: " apps. " },
    { done: true },
  ]);
  assertEquals(updates(queries), [[{ cover_letter: "Dear Acme,\n\nI build apps." }]]);
  assert(gemini.calls[0].system.includes("MY PROFILE"));
  assert(gemini.calls[0].user.includes("We hire a Flutter developer."));
});

Deno.test("stream breaks part-way → error line, nothing saved", async () => {
  const { db, queries } = letterDb();
  const { lines: logged, writeLog } = logLines();
  const gemini = fakeStreamGemini([["Dear ", "Ac", new Error("reset")]]);
  const res = await handle(
    deps({ db, streamGemini: gemini.streamGemini, writeLog }),
    ask(),
  );
  assertEquals(await lines(res), [
    { text: "Dear " },
    { text: "Ac" },
    { error: "The AI stopped part-way. Please try again." },
  ]);
  assertEquals(updates(queries), []);
  assert(logged.some((l) => l.event === "cover_letter_stream_failed" && l.chars === 7));
});

Deno.test("reader stops (Stop button) → model call cancelled, nothing saved", async () => {
  const { db, queries } = letterDb();
  const gemini = fakeStreamGemini([["Dear ", "Acme", "..."]]);
  const res = await handle(deps({ db, streamGemini: gemini.streamGemini }), ask());
  const reader = res.body!.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  assertEquals(JSON.parse(first), { text: "Dear " });
  await reader.cancel();
  assertEquals(gemini.cancelled, [true]);
  assertEquals(updates(queries), []);
});

Deno.test("empty stream → error line, nothing saved", async () => {
  const { db, queries } = letterDb();
  const gemini = fakeStreamGemini([["", "  "]]);
  const res = await handle(deps({ db, streamGemini: gemini.streamGemini }), ask());
  assertEquals(await lines(res), [
    { text: "  " },
    { error: "AI returned an empty letter" },
  ]);
  assertEquals(updates(queries), []);
});

Deno.test("AI busy before the first piece → plain JSON error, as without streaming", async () => {
  const gemini = fakeStreamGemini([json({ error: "AI is busy right now (503)" }, 502)]);
  const res = await handle(
    deps({ db: letterDb().db, streamGemini: gemini.streamGemini }),
    ask(),
  );
  assertEquals(res.status, 502);
  assertEquals(await res.json(), { error: "AI is busy right now (503)" });
});

Deno.test("stream: bad id → 400 and daily cap → 429, before any AI call", async () => {
  const gemini = fakeStreamGemini([["never"]]);
  const bad = await handle(deps({ streamGemini: gemini.streamGemini }), ask("x"));
  assertEquals(bad.status, 400);
  await bad.body?.cancel();

  const capped = await handle(
    deps({
      db: letterDb().db,
      streamGemini: gemini.streamGemini,
      dailyLimits: () => ({ ai: 0, searches: 20 }),
    }),
    ask(),
  );
  assertEquals(capped.status, 429);
  await capped.body?.cancel();
  assertEquals(gemini.calls, []);
});
