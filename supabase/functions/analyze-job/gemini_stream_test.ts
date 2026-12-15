import { assert, assertEquals, assertInstanceOf } from "jsr:@std/assert@1";
import { geminiStreamClient, sseTexts, type TextStream } from "./gemini.ts";

// A fake model: SSE pieces, each sent `gapMs` after the previous one (the
// first after `firstMs`), or an HTTP error, or nothing at all.
type Reply = {
  pieces?: string[];
  firstMs?: number;
  gapMs?: number;
  status?: number;
  never?: boolean;
  /** Ends the stream with a network error after the pieces. */
  breakAfter?: boolean;
};

const event = (text: string) =>
  `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\r\n\r\n`;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });

function fakeFetch(replies: Record<string, Reply>) {
  const calls: { model: string; url: string; signal: AbortSignal }[] = [];
  const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const model = url.match(/models\/(.+):streamGenerateContent/)?.[1] ?? "?";
    const signal = init?.signal ?? new AbortController().signal;
    calls.push({ model, url, signal });
    const reply = replies[model] ?? { status: 404 };
    if (reply.never) await sleep(1e9, signal);
    if (reply.status) return new Response("model error", { status: reply.status });
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for (const [i, piece] of (reply.pieces ?? []).entries()) {
            await sleep(i === 0 ? reply.firstMs ?? 0 : reply.gapMs ?? 0, signal);
            controller.enqueue(encoder.encode(event(piece)));
          }
          if (reply.breakAfter) throw new Error("connection reset");
          controller.close();
        } catch (e) {
          controller.error(e);
        }
      },
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  };
  return { fetch: fetchFn as typeof fetch, calls };
}

function client(replies: Record<string, Reply>, models = ["main", "backup"]) {
  const fake = fakeFetch(replies);
  const logged: Record<string, unknown>[] = [];
  const stream = geminiStreamClient({
    apiKey: () => "test-key",
    models,
    thinkingLevel: "low",
    fetch: fake.fetch,
    log: (level, event, fields) => logged.push({ level, event, ...fields }),
  });
  return { stream, calls: fake.calls, logged };
}

const fast = { hedgeAfterMs: 50, timeoutMs: 1_000 };

async function readAll(s: TextStream): Promise<string> {
  let text = s.first;
  for await (const piece of s.rest) text += piece;
  return text;
}

function test(name: string, fn: () => Promise<void>) {
  Deno.test({ name, fn, sanitizeOps: false, sanitizeResources: false });
}

test("sseTexts: pieces from data lines, split anywhere, comments skipped", async () => {
  const raw = `: keep-alive\n${event("Hello")}${event(", ")}${event("world")}`;
  // Cut the bytes at awkward places, as a network would.
  const bytes = new TextEncoder().encode(raw);
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
      c.close();
    },
  });
  const pieces: string[] = [];
  for await (const p of sseTexts(body)) pieces.push(p);
  assertEquals(pieces, ["Hello", ", ", "world"]);
});

test("first model streams → first piece, then the rest; SSE URL used", async () => {
  const { stream, calls } = client({ main: { pieces: ["Dear ", "Acme", "!"] } });
  const s = await stream("system", "user", {}, fast);
  assert(!(s instanceof Response));
  assertEquals(s.model, "main");
  assertEquals(s.first, "Dear ");
  assertEquals(await readAll(s), "Dear Acme!");
  assertEquals(calls.map((c) => c.model), ["main"]);
  assert(calls[0].url.endsWith(":streamGenerateContent?alt=sse"));
});

test("busy model → next one; all busy → 502", async () => {
  const one = client({ main: { status: 503 }, backup: { pieces: ["Hi"] } });
  const s = await one.stream("system", "user", {}, fast);
  assert(!(s instanceof Response));
  assertEquals(s.model, "backup");

  const none = client({ main: { status: 503 }, backup: { status: 429 } });
  const res = await none.stream("system", "user", {}, fast);
  assertInstanceOf(res, Response);
  assertEquals(res.status, 502);
  assertEquals(await res.json(), { error: "AI is busy right now (429)" });
});

test("hedging until the first piece: slow first piece → backup wins, slow call cancelled", async () => {
  const { stream, calls } = client({
    main: { pieces: ["late"], firstMs: 400 },
    backup: { pieces: ["Quick ", "letter"] },
  });
  const s = await stream("system", "user", {}, fast);
  assert(!(s instanceof Response));
  assertEquals(s.model, "backup");
  assertEquals(await readAll(s), "Quick letter");
  assert(calls[0].signal.aborted, "slow call cancelled");
});

test("after the first piece the stream stays with its model, even if slow", async () => {
  // Gaps far over the hedge delay: no other model is started.
  const { stream, calls } = client({
    main: { pieces: ["A", "B", "C"], gapMs: 120 },
    backup: { pieces: ["never used"] },
  });
  const s = await stream("system", "user", {}, fast);
  assert(!(s instanceof Response));
  assertEquals(await readAll(s), "ABC");
  assertEquals(calls.map((c) => c.model), ["main"]);
});

test("no first piece within the timeout → next model", async () => {
  const { stream, logged } = client({
    main: { never: true },
    backup: { pieces: ["ok"] },
  });
  const s = await stream("system", "user", {}, { hedgeAfterMs: 5_000, timeoutMs: 60 });
  assert(!(s instanceof Response));
  assertEquals(s.model, "backup");
  assert(logged.some((l) => l.event === "model_timeout" && l.model === "main"));
});

test("cancel stops the upstream call", async () => {
  const { stream, calls } = client({ main: { pieces: ["A", "B", "C"], gapMs: 200 } });
  const s = await stream("system", "user", {}, fast);
  assert(!(s instanceof Response));
  s.cancel();
  assert(calls[0].signal.aborted);
  let rest = "";
  try {
    for await (const p of s.rest) rest += p;
  } catch {
    // An aborted stream may also end with an error: either way, no more text.
  }
  assertEquals(rest, "");
});

test("a stream that breaks part-way → the rest throws", async () => {
  const { stream } = client({ main: { pieces: ["Dear ", "Ac"], breakAfter: true } });
  const s = await stream("system", "user", {}, fast);
  assert(!(s instanceof Response));
  let failed = false;
  try {
    await readAll(s);
  } catch {
    failed = true;
  }
  assert(failed);
});

test("the model used is reported once, with the time to its first piece", async () => {
  const seen: [string, number][] = [];
  const { stream } = client({ main: { pieces: ["x"], firstMs: 30 } });
  await stream("system", "user", {}, {
    ...fast,
    onAnswer: (model, ms) => seen.push([model, ms]),
  });
  assertEquals(seen.length, 1);
  assertEquals(seen[0][0], "main");
  assert(seen[0][1] >= 25);
});
