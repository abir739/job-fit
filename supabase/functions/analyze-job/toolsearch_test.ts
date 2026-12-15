import { assert, assertEquals } from "jsr:@std/assert@1";
import { handle } from "./app.ts";
import { json } from "./http.ts";
import type { Part } from "./gemini.ts";
import {
  checkSearchArgs,
  MAX_QUERY_CHARS,
  SEARCH_TOOL,
  searchLabel,
} from "./toolsearch.ts";
import {
  deps,
  fakeDb,
  fakeGemini,
  fakeSearch,
  fakeTokens,
  fakeTurns,
  job,
  logLines,
  methods,
  type Query,
  request,
} from "./test_helpers.ts";

const settingsRows = [
  { key: "instructions", value: "MY RULES" },
  { key: "profile", value: "MY PROFILE" },
];

/** Settings, and a history with the given closed jobs. */
function db(closed: { title: string; company: string }[] = []) {
  return fakeDb((q: Query) => {
    if (q.table === "private_settings") return { data: settingsRows };
    if (methods(q).includes("in")) {
      return { data: closed.map((analysis) => ({ analysis })) };
    }
    return { data: [] };
  });
}

/** A model turn that calls search_jobs (with a thought signature). */
const search = (args: Record<string, unknown>, signature = "sig"): Part => ({
  functionCall: { name: "search_jobs", args },
  thoughtSignature: signature,
});

const rankFirst = () =>
  fakeGemini([JSON.stringify({ picks: [{ index: 0, why: "fits" }] })]);

async function find(overrides: Parameters<typeof deps>[0], place = "") {
  const res = await handle(
    deps({ db: db().db, toolSearch: () => true, ...overrides }),
    request("POST", { findJobs: place }),
  );
  return { status: res.status, body: await res.json() };
}

// ---------- Arguments ----------

Deno.test("checkSearchArgs: valid, trimmed, country lower-cased", () => {
  assertEquals(checkSearchArgs({ query: " Flutter dev ", country: "DE" }), {
    query: "Flutter dev",
    country: "de",
    remote: false,
  });
  assertEquals(checkSearchArgs({ query: "Kotlin", remote: true }), {
    query: "Kotlin",
    country: undefined,
    remote: true,
  });
});

Deno.test("checkSearchArgs: bad arguments are refused with a reason", () => {
  assertEquals(checkSearchArgs(undefined), "arguments missing");
  assertEquals(checkSearchArgs({}), "query is required");
  assertEquals(checkSearchArgs({ query: "  " }), "query is required");
  assertEquals(
    checkSearchArgs({ query: "x".repeat(MAX_QUERY_CHARS + 1) }),
    `query is over ${MAX_QUERY_CHARS} characters`,
  );
  assertEquals(checkSearchArgs({ query: "a", country: "us" }), "country is not in the list");
  assertEquals(checkSearchArgs({ query: "a", remote: "yes" }), "remote must be true or false");
});

Deno.test("searchLabel and the tool's declaration", () => {
  assertEquals(
    searchLabel({ query: "Flutter engineer", country: "de", remote: true }),
    "Flutter engineer (DE) · remote",
  );
  const [declaration] = SEARCH_TOOL.functionDeclarations;
  assertEquals(declaration.name, "search_jobs");
  assertEquals(declaration.parameters.required, ["query"]);
});

// ---------- The loop ----------

Deno.test("the model's searches are run; ranking picks from them; searches shown", async () => {
  const turns = fakeTurns([
    [
      search({ query: "Kotlin Android developer", country: "de" }),
      search({ query: "Flutter engineer", remote: true }),
    ],
    [{ text: "done" }],
  ]);
  const jobs = fakeSearch((query) =>
    query.includes("Kotlin")
      ? [job("Android Dev", "Acme")]
      : [job("Flutter Eng", "Beta")]
  );
  const ranking = rankFirst();
  const { status, body } = await find({
    askTurn: turns.askTurn,
    searchJobs: jobs.searchJobs,
    askGemini: ranking.askGemini,
  });

  assertEquals(status, 200);
  assertEquals(jobs.calls, [
    { query: "Kotlin Android developer", country: "de" },
    { query: "remote Flutter engineer", country: undefined },
  ]);
  assertEquals(body.searches, [
    "Kotlin Android developer (DE)",
    "Flutter engineer · remote",
  ]);
  assertEquals(body.jobs.map((j: { title: string }) => j.title), ["Android Dev"]);
  // Ranking saw only the fetched ads.
  assert(ranking.calls[0].user.includes("#1 Flutter Eng | Beta"));
  // The first turn offers the tool and says where to look.
  assertEquals(turns.calls[0].options?.tools, [SEARCH_TOOL]);
  assertEquals(
    turns.calls[0].contents[0].parts[0].text,
    "No place given: look in Tunisia and for remote roles.",
  );
});

Deno.test("4 full searches: the last one still reaches the ranking (cap of 30)", async () => {
  const turns = fakeTurns([
    ["qa", "ae", "nl", "de"].map((country) =>
      search({ query: "Flutter developer", country })
    ),
    [{ text: "done" }],
  ]);
  const jobs = fakeSearch((_query, country) =>
    Array.from({ length: 10 }, (_, i) => job(`${country} job ${i}`, "Co"))
  );
  const ranking = rankFirst();
  await find({
    askTurn: turns.askTurn,
    searchJobs: jobs.searchJobs,
    askGemini: ranking.askGemini,
  });

  const sent = ranking.calls[0].user;
  assert(sent.includes("#3 de job 0 | Co"));
  assert(sent.includes("#27 de job 6 | Co"));
  assert(sent.includes("#29 ae job 7 | Co"));
  assert(!sent.includes("qa job 8"));
});

Deno.test("second turn: the model's own turn is sent back (thought signature) and the model is pinned", async () => {
  const turns = fakeTurns([
    [search({ query: "Flutter developer" }, "secret-signature")],
    [{ text: "done" }],
  ], "gemini-x");
  await find({
    askTurn: turns.askTurn,
    searchJobs: fakeSearch(() => [job("Flutter Dev", "Acme")]).searchJobs,
    askGemini: rankFirst().askGemini,
  }, "Germany");

  assertEquals(turns.calls.length, 2);
  assertEquals(turns.calls[0].options?.model, undefined); // first turn: hedged
  assertEquals(turns.calls[1].options?.model, "gemini-x");
  const [, modelTurn, results] = turns.calls[1].contents;
  assertEquals(modelTurn.role, "model");
  assertEquals(modelTurn.parts[0].thoughtSignature, "secret-signature");
  assertEquals(results.parts[0], {
    functionResponse: {
      name: "search_jobs",
      response: {
        count: 1,
        results: [{ title: "Flutter Dev", company: "Acme", location: "Remote" }],
      },
    },
  });
  assertEquals(turns.calls[0].contents[0].parts[0].text, "Place I asked for: Germany");
});

Deno.test("bad argument and unknown tool → refused with the reason, no search", async () => {
  const turns = fakeTurns([
    [
      search({ query: "x".repeat(200) }),
      { functionCall: { name: "get_history", args: {} } },
      search({ query: "Flutter developer" }),
    ],
    [{ text: "done" }],
  ]);
  const jobs = fakeSearch(() => [job("Flutter Dev", "Acme")]);
  const { lines, writeLog } = logLines();
  const { body } = await find({
    askTurn: turns.askTurn,
    searchJobs: jobs.searchJobs,
    askGemini: rankFirst().askGemini,
    writeLog,
  });

  assertEquals(jobs.calls.length, 1);
  assertEquals(body.searches, ["Flutter developer"]);
  const answers = turns.calls[1].contents[2].parts.map((p) =>
    (p.functionResponse as { response: Record<string, unknown> }).response.error
  );
  assertEquals(answers, [
    `query is over ${MAX_QUERY_CHARS} characters`,
    "Unknown tool: get_history",
    undefined,
  ]);
  const summary = lines.find((l) => l.event === "tool_search");
  assertEquals(summary?.refused, 2);
});

Deno.test("limits: at most 4 searches and 2 model turns", async () => {
  const five = Array.from({ length: 5 }, (_, i) => search({ query: `q${i}` }));
  const turns = fakeTurns([five, [search({ query: "again" })], [search({ query: "never asked" })]]);
  const jobs = fakeSearch(() => []);
  const { body } = await find({
    askTurn: turns.askTurn,
    searchJobs: jobs.searchJobs,
    askGemini: rankFirst().askGemini,
  });

  assertEquals(jobs.calls.map((c) => c.query), ["q0", "q1", "q2", "q3"]);
  assertEquals(turns.calls.length, 2);
  assertEquals(body.searches.length, 4);
  const fifth = turns.calls[1].contents[2].parts[4].functionResponse as {
    response: { error: string };
  };
  assertEquals(fifth.response.error, "Search limit reached (4)");
});

Deno.test("daily search cap reached in the loop → refused to the model", async () => {
  const turns = fakeTurns([
    [search({ query: "one" }), search({ query: "two" })],
    [{ text: "done" }],
  ]);
  const jobs = fakeSearch(() => [job("Flutter Dev", "Acme")]);
  const { body } = await find({
    askTurn: turns.askTurn,
    searchJobs: jobs.searchJobs,
    askGemini: rankFirst().askGemini,
    takeToken: fakeTokens().takeToken,
    dailyLimits: () => ({ ai: 100, searches: 1 }),
  });
  assertEquals(jobs.calls.map((c) => c.query), ["one"]);
  assertEquals(body.searches, ["one"]);
  const second = turns.calls[1].contents[2].parts[1].functionResponse as {
    response: { error: string };
  };
  assertEquals(second.response.error, "Daily search limit reached");
});

// ---------- Falling back ----------

Deno.test("model busy, or no search chosen → the fixed searches", async () => {
  for (const first of [json({ error: "busy" }, 502), [{ text: "done" }]]) {
    const jobs = fakeSearch(() => []);
    const { body } = await find({
      askTurn: fakeTurns([first]).askTurn,
      searchJobs: jobs.searchJobs,
    });
    assertEquals(jobs.calls, [
      { query: "flutter developer in Tunisia", country: "tn" },
      { query: "remote flutter developer", country: undefined },
    ]);
    assertEquals(body.searches, [
      "flutter developer in Tunisia",
      "remote flutter developer",
    ]);
  }
});

Deno.test("TOOL_SEARCH off → fixed searches, the model is not asked", async () => {
  const turns = fakeTurns([[search({ query: "never" })]]);
  const jobs = fakeSearch(() => []);
  await find({
    askTurn: turns.askTurn,
    searchJobs: jobs.searchJobs,
    toolSearch: () => false,
  }, "Germany");
  assertEquals(turns.calls, []);
  assertEquals(jobs.calls, [{ query: "flutter developer in Germany", country: "de" }]);
});

// ---------- History ----------

Deno.test("jobs I applied to (any case) are hidden; others stay", async () => {
  const turns = fakeTurns([[search({ query: "Flutter" })], [{ text: "done" }]]);
  const ranking = fakeGemini([
    JSON.stringify({ picks: [{ index: 0, why: "a" }, { index: 1, why: "b" }] }),
  ]);
  const res = await handle(
    deps({
      db: db([{ title: "flutter dev", company: "ACME " }]).db,
      toolSearch: () => true,
      askTurn: turns.askTurn,
      searchJobs: fakeSearch(() => [
        job("Flutter Dev", "Acme"),
        job("Mobile Dev", "Beta"),
        job("Flutter Lead", "Gamma"),
      ]).searchJobs,
      askGemini: ranking.askGemini,
    }),
    request("POST", { findJobs: "" }),
  );
  const { jobs } = await res.json();
  assertEquals(jobs.map((j: { title: string }) => j.title), ["Mobile Dev", "Flutter Lead"]);
  assert(!ranking.calls[0].user.includes("Flutter Dev | Acme"));
});
