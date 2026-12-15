import { assert, assertEquals, assertInstanceOf } from "jsr:@std/assert@1";
import { geminiClient, geminiTurnClient } from "./gemini.ts";

// What a fake model does: answer `text` (or fail with `status`) after
// `delayMs`, or never answer at all.
type Reply = { text?: string; status?: number; delayMs?: number; never?: boolean };

type Call = {
  model: string;
  headers: Headers;
  // deno-lint-ignore no-explicit-any
  body: any; // the parsed JSON request body
  signal: AbortSignal;
};

function geminiAnswer(text: string): Response {
  return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
}

/** A fetch that plays the Gemini API: one Reply per model name. */
function fakeFetch(replies: Record<string, Reply>) {
  const calls: Call[] = [];
  const fetchFn = (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const model = String(input).match(/models\/(.+):generateContent/)?.[1] ??
      "?";
    const signal = init?.signal ?? new AbortController().signal;
    calls.push({
      model,
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
      signal,
    });
    const reply = replies[model] ?? { status: 404 };
    return new Promise((resolve, reject) => {
      // A model that never answers has no timer: only an abort ends the call.
      const timer = reply.never ? undefined : setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve(
          reply.status
            ? new Response("model error", { status: reply.status })
            : geminiAnswer(reply.text ?? ""),
        );
      }, reply.delayMs ?? 0);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  };
  return { fetch: fetchFn as typeof fetch, calls };
}

function client(replies: Record<string, Reply>, models = ["main", "backup"]) {
  const fake = fakeFetch(replies);
  const logged: Record<string, unknown>[] = [];
  const ask = geminiClient({
    apiKey: () => "test-key",
    models,
    thinkingLevel: "low",
    fetch: fake.fetch,
    log: (level, event, fields) => logged.push({ level, event, ...fields }),
  });
  return { ask, calls: fake.calls, logged };
}

// Short timings so the tests run fast; the real defaults are 10 s and 35 s.
const fast = { hedgeAfterMs: 50, timeoutMs: 1_000 };

// AbortSignal.timeout() inside the client starts a timer for every model call
// that outlives the call by design, so the op sanitizer is off for these tests.
function test(name: string, fn: () => Promise<void>) {
  Deno.test({ name, fn, sanitizeOps: false });
}

test("first model answers → its text, no other model called", async () => {
  const { ask, calls } = client({ main: { text: "from main" } });
  assertEquals(await ask("system", "user", {}, fast), "from main");
  assertEquals(calls.map((c) => c.model), ["main"]);
});

test("busy model (503) → the next model is used at once", async () => {
  const { ask, calls } = client({
    main: { status: 503 },
    backup: { text: "from backup" },
  });
  assertEquals(await ask("system", "user", {}, fast), "from backup");
  assertEquals(calls.map((c) => c.model), ["main", "backup"]);
});

test("every retryable status moves on to the next model", async () => {
  for (const status of [400, 404, 429, 500, 503]) {
    const { ask } = client({ main: { status }, backup: { text: "ok" } });
    assertEquals(await ask("system", "user", {}, fast), "ok", `status ${status}`);
  }
});

test("bad key (401) → stops at once: other models would fail the same way", async () => {
  const { ask, calls } = client({
    main: { status: 401 },
    backup: { text: "never reached" },
  });
  const result = await ask("system", "user", {}, fast);
  assertInstanceOf(result, Response);
  assertEquals(result.status, 502);
  assertEquals(await result.json(), { error: "AI is busy right now (401)" });
  assertEquals(calls.map((c) => c.model), ["main"]);
});

test("slow model → backup starts after the hedge delay; first answer wins, slow call cancelled", async () => {
  const { ask, calls } = client({
    main: { text: "from main", delayMs: 500 },
    backup: { text: "from backup", delayMs: 0 },
  });
  const started = Date.now();
  assertEquals(await ask("system", "user", {}, fast), "from backup");
  const took = Date.now() - started;
  // A few ms of slack: Date.now() and timers do not tick exactly together.
  assert(took >= fast.hedgeAfterMs - 5, `answered after ${took} ms`);
  assert(took < 500, `answered after ${took} ms: did not wait for main`);
  assertEquals(calls.map((c) => c.model), ["main", "backup"]);
  assert(calls[0].signal.aborted, "the slow call was cancelled");
});

test("slow model that still answers first wins; backup is cancelled", async () => {
  const { ask, calls } = client({
    main: { text: "from main", delayMs: 100 },
    backup: { text: "from backup", delayMs: 1_000 },
  });
  assertEquals(await ask("system", "user", {}, fast), "from main");
  assertEquals(calls.map((c) => c.model), ["main", "backup"]);
  assert(calls[1].signal.aborted, "the backup call was cancelled");
});

test("model that never answers times out → next model", async () => {
  const { ask, calls } = client({
    main: { never: true },
    backup: { text: "from backup" },
  });
  // Hedge later than the timeout, so only the timeout can start the backup.
  const options = { hedgeAfterMs: 5_000, timeoutMs: 50 };
  assertEquals(await ask("system", "user", {}, options), "from backup");
  assertEquals(calls.map((c) => c.model), ["main", "backup"]);
});

test("all models fail → 502 with the last error", async () => {
  const { ask, calls } = client({
    main: { status: 503 },
    backup: { status: 500 },
  });
  const result = await ask("system", "user", {}, fast);
  assertInstanceOf(result, Response);
  assertEquals(result.status, 502);
  assertEquals(await result.json(), { error: "AI is busy right now (500)" });
  assertEquals(calls.length, 2);
});

test("all models time out → 502 'timeout'", async () => {
  const { ask } = client({ main: { never: true }, backup: { never: true } });
  const result = await ask("system", "user", {}, {
    hedgeAfterMs: 5_000,
    timeoutMs: 30,
  });
  assertInstanceOf(result, Response);
  assertEquals(await result.json(), { error: "AI is busy right now (timeout)" });
});

test("request carries key, prompts, output config and thinking level", async () => {
  const { ask, calls } = client({ main: { text: "{}" } });
  const config = { responseMimeType: "application/json" };
  await ask("my system prompt", "the job ad", config, fast);
  const { headers, body } = calls[0];
  assertEquals(headers.get("x-goog-api-key"), "test-key");
  assertEquals(body.systemInstruction.parts[0].text, "my system prompt");
  assertEquals(body.contents, [{ role: "user", parts: [{ text: "the job ad" }] }]);
  assertEquals(body.generationConfig, {
    responseMimeType: "application/json",
    thinkingConfig: { thinkingLevel: "low" },
  });
  assertEquals(body.tools, undefined);
});

test("tools are sent only when given", async () => {
  const { ask, calls } = client({ main: { text: "ok" } });
  const tools = [{ googleSearch: {} }];
  await ask("system", "user", {}, { ...fast, tools });
  assertEquals(calls[0].body.tools, tools);
});

test("answer split into several parts is joined", async () => {
  const fetchFn = () =>
    Promise.resolve(Response.json({
      candidates: [{ content: { parts: [{ text: "Hello " }, { text: "world" }] } }],
    }));
  const ask = geminiClient({
    apiKey: () => "k",
    models: ["main"],
    thinkingLevel: "low",
    fetch: fetchFn as typeof fetch,
  });
  assertEquals(await ask("system", "user", {}, fast), "Hello world");
});

test("the model whose answer is used is reported once, with its time", async () => {
  // main is slow, so the backup starts after the hedge delay and wins.
  const { ask } = client({
    main: { text: "slow", delayMs: 400 },
    backup: { text: "fast" },
  });
  const used: [string, number][] = [];
  const text = await ask("system", "user", {}, {
    ...fast,
    onAnswer: (model, ms) => used.push([model, ms]),
  });
  assertEquals(text, "fast");
  assertEquals(used.length, 1);
  assertEquals(used[0][0], "backup");
  assert(used[0][1] >= 0);
});

test("a failing model is logged as JSON fields, without the prompt", async () => {
  const { ask, logged } = client({
    main: { status: 503 },
    backup: { text: "ok" },
  });
  await ask("SECRET PROFILE", "SECRET JOB TEXT", {}, fast);
  assertEquals(logged.length, 1);
  assertEquals(logged[0].event, "model_error");
  assertEquals(logged[0].model, "main");
  assertEquals(logged[0].status, 503);
  const all = JSON.stringify(logged);
  assert(!all.includes("SECRET"), all);
});

function turnClient(replies: Record<string, Reply>, models = ["main", "backup"]) {
  const fake = fakeFetch(replies);
  const askTurn = geminiTurnClient({
    apiKey: () => "test-key",
    models,
    thinkingLevel: "low",
    fetch: fake.fetch,
    log: () => {},
  });
  return { askTurn, calls: fake.calls };
}

test("turn client: sends the whole conversation, returns the model's turn and model", async () => {
  const { askTurn, calls } = turnClient({ main: { text: "done" } });
  const contents = [
    { role: "user" as const, parts: [{ text: "Place: Germany" }] },
    { role: "model" as const, parts: [{ functionCall: { name: "f" }, thoughtSignature: "s" }] },
  ];
  const turn = await askTurn("system", contents, {}, { ...fast, tools: [{ x: 1 }] });
  assert(!(turn instanceof Response));
  assertEquals(turn.model, "main");
  assertEquals(turn.content, { role: "model", parts: [{ text: "done" }] });
  assertEquals(calls[0].body.contents, contents);
  assertEquals(calls[0].body.tools, [{ x: 1 }]);
});

test("turn client: a pinned model is the only one tried", async () => {
  const { askTurn, calls } = turnClient({
    main: { status: 503 },
    backup: { text: "would answer" },
  });
  const turn = await askTurn("system", [], {}, { ...fast, model: "main" });
  assertInstanceOf(turn, Response);
  assertEquals(turn.status, 502);
  await turn.body?.cancel();
  assertEquals(calls.map((c) => c.model), ["main"]);
});
