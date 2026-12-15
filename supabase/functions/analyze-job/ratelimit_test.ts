import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { handle } from "./app.ts";
import {
  clientId,
  dbTakeToken,
  DEFAULT_AI_PER_DAY,
  limitFrom,
  tooMany,
} from "./ratelimit.ts";
import {
  deps,
  fakeDb,
  fakeGemini,
  fakeSearch,
  fakeTokens,
  job,
  logLines,
  methods,
  PASSPHRASE,
  request,
} from "./test_helpers.ts";

/** A request from a given address (Supabase sends it in x-forwarded-for). */
function from(ip: string, key: string | null = PASSPHRASE, body?: unknown) {
  const base = request(body === undefined ? "GET" : "POST", body, key);
  const headers = new Headers(base.headers);
  headers.set("x-forwarded-for", `${ip}, 10.0.0.1`);
  return new Request(base, { headers });
}

const settingsRows = [
  { key: "instructions", value: "MY RULES" },
  { key: "profile", value: "MY PROFILE" },
];

/** Settings, an empty history and an insert that returns id 7. */
const evaluationDb = () =>
  fakeDb((q) => {
    if (q.table === "private_settings") return { data: settingsRows };
    if (methods(q).includes("insert")) return { data: { id: 7 } };
    return { data: [] };
  }).db;

const analysis = JSON.stringify({
  title: "Flutter Developer",
  company: "Acme",
  requirements: [],
  blockers: [],
  eligibility: "yes",
  reasons: [],
  cvTips: [],
});

async function statusAndBody(res: Response) {
  return { status: res.status, body: await res.json() };
}

// ---------- Helpers ----------

Deno.test("limitFrom: a positive whole number, else the default", () => {
  assertEquals(limitFrom("200", 150), 200);
  for (const bad of [undefined, "", "abc", "0", "-3", "1.5"]) {
    assertEquals(limitFrom(bad, 150), 150, String(bad));
  }
  assertEquals(DEFAULT_AI_PER_DAY, 150);
});

Deno.test("tooMany → 429 with Retry-After and CORS", async () => {
  const res = tooMany("Slow down", 42);
  assertEquals(res.status, 429);
  assertEquals(res.headers.get("Retry-After"), "42");
  assertEquals(res.headers.get("Access-Control-Allow-Origin"), "*");
  assertEquals(await res.json(), { error: "Slow down", retryAfter: 42 });
});

Deno.test("clientId: first forwarded address, hashed; never the address itself", async () => {
  const a = await clientId(from("203.0.113.5"));
  assertEquals(a, await clientId(from("203.0.113.5")));
  assert(a !== await clientId(from("203.0.113.6")));
  assertEquals(a.length, 16);
  assert(!a.includes("203"));
  // No header: one shared bucket, still a hash.
  assertEquals((await clientId(request("GET"))).length, 16);
});

Deno.test("dbTakeToken calls take_token; a database error throws", async () => {
  const calls: unknown[][] = [];
  const db = (answer: { data?: unknown; error?: unknown }) =>
    ({
      rpc: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve({ data: null, error: null, ...answer });
      },
    }) as unknown as SupabaseClient;

  assertEquals(await dbTakeToken(db({ data: 12 }))("ai:day", 150, 86400), 12);
  assertEquals(calls[0], ["take_token", {
    p_bucket: "ai:day",
    p_max: 150,
    p_window_seconds: 86400,
    p_cost: 1,
  }]);
  assertEquals(await dbTakeToken(db({ data: 0 }))("b", 1, 60, 0), 0);
  await assertRejects(
    () => dbTakeToken(db({ error: { message: "no function" } }))("b", 1, 60),
    Error,
    "no function",
  );
});

// ---------- Wrong passphrases ----------

Deno.test("10 wrong passphrases from one address → then 429, even with the right one", async () => {
  const tokens = fakeTokens();
  const d = deps({ takeToken: tokens.takeToken });
  for (let i = 0; i < 10; i++) {
    const res = await handle(d, from("203.0.113.5", "wrong guess!!"));
    assertEquals(res.status, 401, `try ${i + 1}`);
    await res.body?.cancel();
  }
  const blocked = await handle(d, from("203.0.113.5"));
  assertEquals(blocked.status, 429);
  assertEquals(blocked.headers.get("Retry-After"), "60");
  assertEquals((await blocked.json()).error, "Too many wrong passphrases. Try again later.");

  // Another address is not blocked.
  const other = await handle(d, from("198.51.100.7"));
  assertEquals(other.status, 200);
  await other.body?.cancel();
});

Deno.test("50 wrong passphrases in all, from many addresses → everyone gets 429", async () => {
  const d = deps({ takeToken: fakeTokens().takeToken });
  for (let i = 0; i < 50; i++) {
    const res = await handle(d, from(`192.0.2.${i}`, "wrong guess!!"));
    assertEquals(res.status, 401);
    await res.body?.cancel();
  }
  const res = await handle(d, from("198.51.100.7"));
  assertEquals(res.status, 429);
  await res.body?.cancel();
});

Deno.test("the right passphrase uses no auth tokens", async () => {
  const tokens = fakeTokens();
  const d = deps({ takeToken: tokens.takeToken });
  for (let i = 0; i < 20; i++) {
    const res = await handle(d, from("203.0.113.5"));
    assertEquals(res.status, 200);
    await res.body?.cancel();
  }
  assertEquals([...tokens.used.values()], [0, 0]);
});

// ---------- Daily caps ----------

Deno.test("AI daily cap reached → 429, Gemini not called", async () => {
  const gemini = fakeGemini([analysis]);
  const { lines, writeLog } = logLines();
  const d = deps({
    db: evaluationDb(),
    askGemini: gemini.askGemini,
    takeToken: fakeTokens().takeToken,
    dailyLimits: () => ({ ai: 1, searches: 20 }),
    writeLog,
  });
  const first = await handle(d, request("POST", { jobText: "Job one" }));
  assertEquals(first.status, 200);
  await first.body?.cancel();

  const second = await statusAndBody(
    await handle(d, request("POST", { jobText: "Job two" })),
  );
  assertEquals(second, {
    status: 429,
    body: { error: "Daily AI limit reached (1 calls)", retryAfter: 60 },
  });
  assertEquals(gemini.calls.length, 1);
  assert(lines.some((l) => l.event === "ai_daily_limit" && l.max === 1));
});

Deno.test("AI daily cap also covers cover letters", async () => {
  const gemini = fakeGemini(["Dear Acme"]);
  const d = deps({
    db: fakeDb((q) =>
      q.table === "private_settings"
        ? { data: settingsRows }
        : { data: { job_text: "A job" } }
    ).db,
    askGemini: gemini.askGemini,
    dailyLimits: () => ({ ai: 0, searches: 20 }),
  });
  const res = await handle(d, request("POST", { coverLetterFor: 7 }));
  assertEquals(res.status, 429);
  await res.body?.cancel();
  assertEquals(gemini.calls.length, 0);
});

Deno.test("search daily cap: one token per search; too few left → 429, no search", async () => {
  const search = fakeSearch(() => [job("Flutter Dev", "Acme")]);
  const tokens = fakeTokens();
  const d = deps({
    db: fakeDb(() => ({ data: settingsRows })).db,
    searchJobs: search.searchJobs,
    askGemini: fakeGemini([JSON.stringify({ picks: [] })]).askGemini,
    takeToken: tokens.takeToken,
    dailyLimits: () => ({ ai: 10, searches: 3 }),
  });
  // No place: 2 searches (Tunisia + remote).
  const first = await handle(d, request("POST", { findJobs: "" }));
  assertEquals(first.status, 200);
  await first.body?.cancel();
  assertEquals(tokens.used.get("jsearch:day"), 2);

  // 1 left, 2 needed.
  const second = await statusAndBody(
    await handle(d, request("POST", { findJobs: "" })),
  );
  assertEquals(second.status, 429);
  assertEquals(second.body.error, "Daily job search limit reached (3)");
  assertEquals(search.calls.length, 2);

  // One place: 1 search, still fits.
  const third = await handle(d, request("POST", { findJobs: "Germany" }));
  assertEquals(third.status, 200);
  await third.body?.cancel();
});

// ---------- Counter down ----------

Deno.test("counter unreachable → requests go on, error logged", async () => {
  const { lines, writeLog } = logLines();
  const gemini = fakeGemini([analysis]);
  const d = deps({
    db: evaluationDb(),
    askGemini: gemini.askGemini,
    takeToken: fakeTokens(true).takeToken,
    writeLog,
  });
  const res = await handle(d, from("203.0.113.5", PASSPHRASE, { jobText: "A job" }));
  assertEquals(res.status, 200);
  await res.body?.cancel();
  assertEquals(gemini.calls.length, 1);
  const down = lines.filter((l) => l.event === "rate_limit_unavailable");
  assertEquals(down.map((l) => l.bucket), ["auth_fail", "auth_fail", "ai"]);
  assertEquals(down[0].error, "database unreachable");
});
