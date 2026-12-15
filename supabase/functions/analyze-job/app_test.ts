import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { handle, MAX_JOB_CHARS } from "./app.ts";
import { likeLiteral } from "./history.ts";
import { json } from "./http.ts";
import { RANK_SCHEMA, RESPONSE_SCHEMA } from "./schema.ts";
import {
  argsOf,
  deps,
  fakeDb,
  fakeGemini,
  fakeSearch,
  job,
  PASSPHRASE,
  methods,
  type Query,
  request,
} from "./test_helpers.ts";

const settingsRows = [
  { key: "instructions", value: "MY RULES" },
  { key: "profile", value: "MY PROFILE" },
];

const analysis = {
  title: "Flutter Developer",
  company: "Acme",
  location: "Remote · Germany",
  requirements: [
    { name: "Flutter", type: "must", match: "strong", evidence: "3 years" },
  ],
  blockers: [],
  eligibility: "yes",
  reasons: ["Strong Flutter match"],
  cvTips: ["Mention Riverpod"],
};

/** Database for POST { jobText }: settings, empty history, insert → id 7. */
function evaluationDb(found: { sameText?: unknown; sameJob?: unknown } = {}) {
  return fakeDb((q: Query) => {
    if (q.table === "private_settings") return { data: settingsRows };
    const m = methods(q);
    if (m.includes("insert")) return { data: { id: 7 } };
    if (m.includes("ilike")) return { data: found.sameJob ? [found.sameJob] : [] };
    return { data: found.sameText ? [found.sameText] : [] };
  });
}

// ---------- Access ----------

Deno.test("OPTIONS (CORS preflight) → ok without a passphrase", async () => {
  const { db, queries } = fakeDb();
  const res = await handle(deps({ db }), request("OPTIONS", undefined, null));
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("Access-Control-Allow-Headers"), "content-type, x-owner-key");
  await res.body?.cancel();
  assertEquals(queries, []);
});

Deno.test("missing or wrong passphrase → 401, nothing read, no AI call", async () => {
  for (const key of [null, "", "wrong passphrase!!"]) {
    const { db, queries } = fakeDb();
    const gemini = fakeGemini();
    const res = await handle(
      deps({ db, askGemini: gemini.askGemini }),
      request("POST", { jobText: "a job" }, key),
    );
    assertEquals(res.status, 401, `key ${key}`);
    assertEquals(await res.json(), { error: "Wrong or missing passphrase" });
    assertEquals(queries, []);
    assertEquals(gemini.calls, []);
  }
});

Deno.test("server without a passphrase secret → refuses everyone", async () => {
  const res = await handle(
    deps({ ownerPassphrase: () => "" }),
    request("GET", undefined, ""),
  );
  assertEquals(res.status, 401);
  await res.body?.cancel();
});

Deno.test("other methods → 405", async () => {
  const res = await handle(deps(), request("PUT", {}));
  assertEquals(res.status, 405);
  await res.body?.cancel();
});

// ---------- History, status, delete ----------

Deno.test("GET → the 50 most recent entries, newest first", async () => {
  const rows = [{ id: 2 }, { id: 1 }];
  const { db, queries } = fakeDb(() => ({ data: rows }));
  const res = await handle(deps({ db }), request("GET"));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), rows);
  assertEquals(queries[0].table, "job_history");
  assertEquals(argsOf(queries[0], "order"), ["created_at", { ascending: false }]);
  assertEquals(argsOf(queries[0], "limit"), [50]);
});

Deno.test("GET with a database error → 500", async () => {
  const { db } = fakeDb(() => ({ error: { message: "down" } }));
  const res = await handle(deps({ db }), request("GET"));
  assertEquals(res.status, 500);
  assertEquals(await res.json(), { error: "History not readable" });
});

Deno.test("PATCH { id, status } → status saved", async () => {
  const { db, queries } = fakeDb();
  const res = await handle(deps({ db }), request("PATCH", { id: 3, status: "applied" }));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { id: 3, status: "applied" });
  assertEquals(argsOf(queries[0], "update"), [{ status: "applied" }]);
  assertEquals(argsOf(queries[0], "eq"), ["id", 3]);
});

Deno.test("PATCH with a bad id, an unknown status or bad JSON → 400, nothing saved", async () => {
  for (const body of [{ id: "3", status: "applied" }, { id: 3, status: "hired" }, "{not json"]) {
    const { db, queries } = fakeDb();
    const res = await handle(deps({ db }), request("PATCH", body));
    assertEquals(res.status, 400, JSON.stringify(body));
    await res.body?.cancel();
    assertEquals(queries, []);
  }
});

Deno.test("DELETE { id } → entry removed; bad id → 400", async () => {
  const { db, queries } = fakeDb();
  const ok = await handle(deps({ db }), request("DELETE", { id: 4 }));
  assertEquals(await ok.json(), { id: 4, deleted: true });
  assertEquals(methods(queries[0]), ["delete", "eq"]);
  assertEquals(argsOf(queries[0], "eq"), ["id", 4]);

  const bad = await handle(deps({ db }), request("DELETE", { id: 4.5 }));
  assertEquals(bad.status, 400);
  await bad.body?.cancel();
  assertEquals(queries.length, 1);
});

// ---------- Evaluate a job ----------

Deno.test("POST with bad JSON, or JSON that is not an object → 400", async () => {
  for (const body of ["{oops", "[1, 2]", "null", "42"]) {
    const res = await handle(deps(), request("POST", body));
    assertEquals(res.status, 400, body);
    await res.body?.cancel();
  }
});

Deno.test("body over 64 KB → 413 before any query or AI call", async () => {
  const big = JSON.stringify({ jobText: "x".repeat(70_000) });
  // With a Content-Length header, and streamed without one.
  const streamed = (method: string) =>
    new Request("http://localhost/functions/v1/analyze-job", {
      method,
      headers: { "x-owner-key": PASSPHRASE },
      body: new Blob([big]).stream(),
    });
  for (
    const req of [
      new Request("http://localhost/functions/v1/analyze-job", {
        method: "POST",
        headers: { "x-owner-key": PASSPHRASE, "content-length": `${big.length}` },
        body: big,
      }),
      request("POST", big),
      request("PATCH", big),
      streamed("POST"),
      streamed("DELETE"),
    ]
  ) {
    const { db, queries } = fakeDb();
    const gemini = fakeGemini();
    const res = await handle(deps({ db, askGemini: gemini.askGemini }), req);
    assertEquals(res.status, 413);
    await res.body?.cancel();
    assertEquals(queries, []);
    assertEquals(gemini.calls.length, 0);
  }
});

Deno.test("empty or too long job text → refused before any query or AI call", async () => {
  for (
    const [text, status] of [["   ", 400], ["x".repeat(MAX_JOB_CHARS + 1), 413]] as const
  ) {
    const { db, queries } = fakeDb();
    const gemini = fakeGemini();
    const res = await handle(
      deps({ db, askGemini: gemini.askGemini }),
      request("POST", { jobText: text }),
    );
    assertEquals(res.status, status);
    await res.body?.cancel();
    assertEquals(queries, []);
    assertEquals(gemini.calls, []);
  }
});

Deno.test("new job → AI gets rules + profile + job, answer saved, history id returned", async () => {
  const { db, queries } = evaluationDb();
  const gemini = fakeGemini([JSON.stringify(analysis)]);
  const res = await handle(
    deps({ db, askGemini: gemini.askGemini }),
    request("POST", { jobText: "  We hire a Flutter developer.  " }),
  );

  assertEquals(res.status, 200);
  assertEquals(await res.json(), { ...analysis, historyId: 7 });

  assertEquals(gemini.calls.length, 1);
  const { system, user, config } = gemini.calls[0];
  assertStringIncludes(system, "MY RULES");
  assertStringIncludes(system, "MY PROFILE");
  assertStringIncludes(system, "Do NOT compute a score or verdict");
  assertStringIncludes(user, "We hire a Flutter developer.");
  assertEquals(config.responseJsonSchema, RESPONSE_SCHEMA);

  const insert = queries.find((q) => methods(q).includes("insert"));
  assertEquals(argsOf(insert!, "insert"), [
    { job_text: "We hire a Flutter developer.", analysis, model: "fake-model" },
  ]);
});

Deno.test("same text as a saved job → saved answer, no AI call", async () => {
  const saved = {
    id: 5,
    created_at: "2026-12-01T10:00:00Z",
    cover_letter: "Dear team",
    analysis,
  };
  const { db, queries } = evaluationDb({ sameText: saved });
  const gemini = fakeGemini();
  const res = await handle(
    deps({ db, askGemini: gemini.askGemini }),
    request("POST", { jobText: "same ad" }),
  );
  assertEquals(await res.json(), {
    ...analysis,
    historyId: 5,
    alreadySaved: true,
    savedAt: "2026-12-01T10:00:00Z",
    coverLetter: "Dear team",
  });
  assertEquals(gemini.calls, []);
  assertEquals(argsOf(queries[0], "eq"), ["job_text", "same ad"]);
});

Deno.test("same title + company pasted differently → saved answer, nothing inserted", async () => {
  const saved = { id: 9, created_at: "2026-12-02T10:00:00Z", cover_letter: null, analysis };
  const { db, queries } = evaluationDb({ sameJob: saved });
  const gemini = fakeGemini([JSON.stringify(analysis)]);
  const res = await handle(
    deps({ db, askGemini: gemini.askGemini }),
    request("POST", { jobText: "reworded ad" }),
  );
  const body = await res.json();
  assertEquals(body.historyId, 9);
  assertEquals(body.alreadySaved, true);
  assert(!queries.some((q) => methods(q).includes("insert")), "nothing inserted");
});

Deno.test("title and company are matched literally (LIKE wildcards escaped)", () => {
  assertEquals(likeLiteral("100% Flutter_Dev"), "100\\% Flutter\\_Dev");
  assertEquals(likeLiteral(" a\\b "), "a\\\\b");
  assertEquals(likeLiteral(undefined), "");
});

Deno.test("bad AI answer twice (not JSON, then an unknown value) → 502, nothing saved", async () => {
  const { db, queries } = evaluationDb();
  const gemini = fakeGemini([
    "Sure! Here is the analysis: {",
    JSON.stringify({ ...analysis, eligibility: "maybe" }),
  ]);
  const res = await handle(
    deps({ db, askGemini: gemini.askGemini }),
    request("POST", { jobText: "a job" }),
  );
  assertEquals(res.status, 502);
  assertEquals(await res.json(), { error: "AI returned an invalid answer" });
  assertEquals(gemini.calls.length, 2);
  assert(!queries.some((q) => methods(q).includes("insert")));
});

Deno.test("bad AI answer → retried without that model; the good answer is saved", async () => {
  const { db, queries } = evaluationDb();
  const gemini = fakeGemini([
    JSON.stringify({ ...analysis, blockers: ["somethingNew"] }),
    JSON.stringify({ ...analysis, title: "  Flutter Developer  ", extra: "x" }),
  ]);
  const res = await handle(
    deps({ db, askGemini: gemini.askGemini }),
    request("POST", { jobText: "a job" }),
  );
  assertEquals(res.status, 200);
  // Trimmed, unknown keys dropped: only checked data is saved and returned.
  assertEquals(await res.json(), { ...analysis, historyId: 7 });
  assertEquals(gemini.calls[0].options?.exclude, []);
  assertEquals(gemini.calls[1].options?.exclude, ["fake-model"]);
  const insert = queries.find((q) => methods(q).includes("insert"));
  assertEquals(argsOf(insert!, "insert"), [
    { job_text: "a job", analysis, model: "fake-model" },
  ]);
});

Deno.test("AI busy → its error is passed on", async () => {
  const { db } = evaluationDb();
  const gemini = fakeGemini([json({ error: "AI is busy right now (503)" }, 502)]);
  const res = await handle(
    deps({ db, askGemini: gemini.askGemini }),
    request("POST", { jobText: "a job" }),
  );
  assertEquals(res.status, 502);
  assertEquals(await res.json(), { error: "AI is busy right now (503)" });
});

Deno.test("failed history save still returns the answer (historyId null)", async () => {
  const { db } = fakeDb((q) => {
    if (q.table === "private_settings") return { data: settingsRows };
    if (methods(q).includes("insert")) return { error: { message: "full" } };
    return { data: [] };
  });
  const gemini = fakeGemini([JSON.stringify(analysis)]);
  const res = await handle(
    deps({ db, askGemini: gemini.askGemini }),
    request("POST", { jobText: "a job" }),
  );
  assertEquals(res.status, 200);
  assertEquals((await res.json()).historyId, null);
});

Deno.test("missing profile or rules in settings → 500, no AI call", async () => {
  for (const rows of [[], null, [settingsRows[0]]]) {
    const { db } = fakeDb((q) => q.table === "private_settings" ? { data: rows } : { data: [] });
    const gemini = fakeGemini();
    const res = await handle(
      deps({ db, askGemini: gemini.askGemini }),
      request("POST", { jobText: "a job" }),
    );
    assertEquals(res.status, 500);
    assertEquals(await res.json(), { error: "Missing instructions or profile in settings" });
    assertEquals(gemini.calls, []);
  }
});

// ---------- Cover letter ----------

function coverLetterDb(jobRow: unknown) {
  return fakeDb((q) => {
    if (q.table === "private_settings") return { data: settingsRows };
    if (methods(q).includes("maybeSingle")) return { data: jobRow };
    return {};
  });
}

Deno.test("cover letter → written from profile + job, trimmed and saved", async () => {
  const { db, queries } = coverLetterDb({ job_text: "Flutter job at Acme" });
  const gemini = fakeGemini(["\n  Dear Acme team, ...  \n"]);
  const res = await handle(
    deps({ db, askGemini: gemini.askGemini }),
    request("POST", { coverLetterFor: 7 }),
  );
  assertEquals(await res.json(), { coverLetter: "Dear Acme team, ..." });
  assertStringIncludes(gemini.calls[0].system, "MY PROFILE");
  assertStringIncludes(gemini.calls[0].user, "Flutter job at Acme");
  assertEquals(gemini.calls[0].config, { responseMimeType: "text/plain" });
  const update = queries.find((q) => methods(q).includes("update"));
  assertEquals(argsOf(update!, "update"), [{ cover_letter: "Dear Acme team, ..." }]);
  assertEquals(argsOf(update!, "eq"), ["id", 7]);
});

Deno.test("cover letter: bad id → 400, unknown job → 404, empty letter → 502", async () => {
  const bad = await handle(deps(), request("POST", { coverLetterFor: "7" }));
  assertEquals(bad.status, 400);
  await bad.body?.cancel();

  const missing = await handle(
    deps({ db: coverLetterDb(null).db }),
    request("POST", { coverLetterFor: 7 }),
  );
  assertEquals(missing.status, 404);
  await missing.body?.cancel();

  const empty = await handle(
    deps({
      db: coverLetterDb({ job_text: "a job" }).db,
      askGemini: fakeGemini(["   "]).askGemini,
    }),
    request("POST", { coverLetterFor: 7 }),
  );
  assertEquals(empty.status, 502);
  assertEquals(await empty.json(), { error: "AI returned an empty letter" });
});

// ---------- Find jobs ----------

const settingsOnly = () => fakeDb(() => ({ data: settingsRows })).db;

Deno.test("find jobs: not set up → 500, no search", async () => {
  const search = fakeSearch();
  const res = await handle(
    deps({ searchJobs: search.searchJobs, jsearchConfigured: () => false }),
    request("POST", { findJobs: "" }),
  );
  assertEquals(res.status, 500);
  await res.body?.cancel();
  assertEquals(search.calls, []);
});

Deno.test("find jobs: no place → Tunisia + remote searches; duplicates merged; AI ranks", async () => {
  const search = fakeSearch((query) =>
    query.includes("Tunisia")
      ? [job("Flutter Dev", "Acme"), job("Kotlin Dev", "Beta")]
      : [job("flutter dev", "ACME"), job("Remote Flutter", "Gamma")]
  );
  // Picks #2 first, #0 second, and an index that does not exist.
  const gemini = fakeGemini([
    JSON.stringify({
      picks: [{ index: 2, why: "remote" }, { index: 0, why: "local" }, { index: 99, why: "?" }],
    }),
  ]);
  const res = await handle(
    deps({ db: settingsOnly(), searchJobs: search.searchJobs, askGemini: gemini.askGemini }),
    request("POST", { findJobs: "" }),
  );

  assertEquals(search.calls, [
    { query: "flutter developer in Tunisia", country: "tn" },
    { query: "remote flutter developer", country: undefined },
  ]);
  const { jobs } = await res.json();
  assertEquals(jobs.map((j: { title: string; why: string }) => [j.title, j.why]), [
    ["Remote Flutter", "remote"],
    ["Flutter Dev", "local"],
  ]);
  // The AI saw 3 ads (the duplicate was merged) and the ranking schema.
  assertStringIncludes(gemini.calls[0].user, "#2 Remote Flutter");
  assert(!gemini.calls[0].user.includes("#3"));
  assertEquals(gemini.calls[0].config.responseJsonSchema, RANK_SCHEMA);
});

Deno.test("find jobs: known country → its code; unknown place → no country", async () => {
  for (const [place, country] of [["Germany", "de"], ["mars", undefined]]) {
    const search = fakeSearch();
    const res = await handle(
      deps({ searchJobs: search.searchJobs }),
      request("POST", { findJobs: place }),
    );
    assertEquals(await res.json(), {
      jobs: [],
      searches: [`flutter developer in ${place}`],
    });
    assertEquals(search.calls, [{ query: `flutter developer in ${place}`, country }]);
  }
});

Deno.test("find jobs: every search fails → 502 with the status", async () => {
  const search = fakeSearch(() => 429);
  const res = await handle(
    deps({ searchJobs: search.searchJobs }),
    request("POST", { findJobs: "" }),
  );
  assertEquals(res.status, 502);
  assertEquals(await res.json(), { error: "Job search failed (429)" });
});

Deno.test("find jobs: one search fails → the other's jobs are still shown", async () => {
  const search = fakeSearch((query) => query.includes("Tunisia") ? 500 : [job("Remote Flutter", "Gamma")]);
  const gemini = fakeGemini([JSON.stringify({ picks: [{ index: 0, why: "fits" }] })]);
  const res = await handle(
    deps({ db: settingsOnly(), searchJobs: search.searchJobs, askGemini: gemini.askGemini }),
    request("POST", { findJobs: "" }),
  );
  const { jobs } = await res.json();
  assertEquals(jobs.map((j: { title: string }) => j.title), ["Remote Flutter"]);
});

Deno.test("find jobs: AI busy or unreadable ranking → first 10 jobs, unranked", async () => {
  const many = Array.from({ length: 12 }, (_, i) => job(`Job ${i}`, "Acme"));
  for (const answer of [json({ error: "busy" }, 502), "not json"]) {
    const res = await handle(
      deps({
        db: settingsOnly(),
        searchJobs: fakeSearch(() => many).searchJobs,
        askGemini: fakeGemini([answer]).askGemini,
      }),
      request("POST", { findJobs: "Germany" }),
    );
    const { jobs } = await res.json();
    assertEquals(jobs.length, 10);
    assertEquals(jobs[0].title, "Job 0");
  }
});
