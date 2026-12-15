// Gemini client with model fallback and hedged requests.

import { json } from "./http.ts";
import { jsonLog, type Log } from "./log.ts";

/** Models used when the secrets don't name any (index.ts, evals/run.ts). */
export const DEFAULT_MODEL = "gemini-3.8-flash";
export const DEFAULT_FALLBACK_MODELS = "gemini-3.5-flash-lite";

// Tried in order: if a model is busy (503/429) or unknown (404), the next one is used.
export const RETRY_STATUSES = [400, 404, 429, 500, 503];
// A busy model can hang: give up on it after this.
export const MODEL_TIMEOUT_MS = 35_000;
// No answer yet after this? Also start the next model; the first answer wins.
export const HEDGE_AFTER_MS = 10_000;

export type GeminiSettings = {
  /** Read on every call, so a changed secret is used at once. */
  apiKey: () => string;
  /** Tried in this order. */
  models: string[];
  /** minimal | low | medium | high */
  thinkingLevel: string;
  /** Replaced in tests. */
  fetch?: typeof fetch;
  /** Default log for model errors (a request passes its own). */
  log?: Log;
};

export type AskOptions = {
  tools?: unknown[];
  timeoutMs?: number;
  hedgeAfterMs?: number;
  /** Where model errors go (with the request id). */
  log?: Log;
  /** Called once, with the model whose answer was used and its time. */
  onAnswer?: (model: string, ms: number) => void;
  /** Models not to use this time (e.g. one that just gave a bad answer). */
  exclude?: string[];
};

/** One part of a turn: text, a function call or response, a thought signature... */
export type Part = Record<string, unknown>;
/** One turn of a conversation with the model. */
export type Content = { role: "user" | "model"; parts: Part[] };

type Answer = { text: string; content: Content; model: string; ms: number };

/** Returns the model's text, or an error Response to send as is. */
export type AskGemini = (
  systemPrompt: string,
  userText: string,
  generationConfig: Record<string, unknown>,
  options?: AskOptions,
) => Promise<string | Response>;

// Calls one model. Resolves with its text; rejects with the HTTP status (or "timeout").
async function callModel(
  settings: GeminiSettings,
  model: string,
  requestBody: string,
  signal: AbortSignal,
  timeoutMs: number,
  log: Log,
): Promise<Answer> {
  const doFetch = settings.fetch ?? fetch;
  const started = Date.now();
  let res: Response;
  try {
    res = await doFetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": settings.apiKey(),
        },
        body: requestBody,
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      },
    );
  } catch (e) {
    // Cancelled because another model answered first: not an error.
    if (!signal.aborted) {
      log("warn", "model_timeout", {
        model,
        ms: Date.now() - started,
        error: String(e),
      });
    }
    throw "timeout";
  }
  if (!res.ok) {
    // Gemini's error body says why (quota, bad key...); it holds no prompt.
    log("warn", "model_error", {
      model,
      status: res.status,
      detail: (await res.text()).slice(0, 300),
    });
    throw res.status;
  }
  const result = await res.json();
  const parts: Part[] = result?.candidates?.[0]?.content?.parts ?? [];
  return {
    text: textOf(result),
    content: { role: "model", parts },
    model,
    ms: Date.now() - started,
  };
}

// Starts the first model; if it fails, or has not answered after
// hedgeAfterMs, also starts the next one. The first success wins, the other
// calls are cancelled (each call has its own signal, so the winner keeps
// running: a stream goes on after it is picked).
// Resolves with the winner, or a 502 Response once every model failed.
function hedged<T>(
  models: string[],
  start: (model: string, signal: AbortSignal) => Promise<T>,
  hedgeAfterMs: number,
): Promise<T | Response> {
  return new Promise((resolve) => {
    const calls: AbortController[] = [];
    // Not number[]: with supabase-js imported, setTimeout has Node's types.
    const timers: ReturnType<typeof setTimeout>[] = [];
    let next = 0;
    let running = 0;
    let finished = false;
    let lastError: unknown = "timeout";

    const finish = (value: T | Response, winner?: AbortController) => {
      if (finished) return;
      finished = true;
      timers.forEach((t) => clearTimeout(t));
      // Stop the slower calls.
      calls.filter((c) => c !== winner).forEach((c) => c.abort());
      resolve(value);
    };
    const busy = () =>
      json({ error: `AI is busy right now (${lastError})` }, 502);

    const startNext = () => {
      if (finished) return;
      if (next >= models.length) {
        if (running === 0) finish(busy());
        return;
      }
      const model = models[next++];
      const call = new AbortController();
      calls.push(call);
      running++;
      timers.push(setTimeout(startNext, hedgeAfterMs));
      start(model, call.signal).then(
        (value) => finish(value, call),
        (error) => {
          running--;
          lastError = error;
          // e.g. a bad key: other models would fail the same way.
          if (typeof error === "number" && !RETRY_STATUSES.includes(error)) {
            finish(busy());
          } else {
            startNext();
          }
        },
      );
    };

    startNext();
  });
}

/** The models to try, and the request body (same for every model). */
function prepare(
  settings: GeminiSettings,
  systemPrompt: string,
  conversation: string | Content[],
  generationConfig: Record<string, unknown>,
  tools: unknown[] | undefined,
  exclude: string[],
) {
  // With every model excluded, try them all again rather than give up.
  const allowed = settings.models.filter((m) => !exclude.includes(m));
  const models = allowed.length > 0 ? allowed : settings.models;
  const requestBody = JSON.stringify({
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents: typeof conversation === "string"
      ? [{ role: "user", parts: [{ text: conversation }] }]
      : conversation,
    ...(tools ? { tools } : {}),
    generationConfig: {
      ...generationConfig,
      // Less "thinking" = much faster answers.
      thinkingConfig: { thinkingLevel: settings.thinkingLevel },
    },
  });
  return { models, requestBody };
}

/** One call, whole answer at once. Returns the text, or an error Response. */
export function geminiClient(settings: GeminiSettings): AskGemini {
  return async (
    systemPrompt,
    userText,
    generationConfig,
    {
      tools,
      timeoutMs = MODEL_TIMEOUT_MS,
      hedgeAfterMs = HEDGE_AFTER_MS,
      log = settings.log ?? jsonLog(),
      onAnswer,
      exclude = [],
    } = {},
  ) => {
    const { models, requestBody } = prepare(
      settings,
      systemPrompt,
      userText,
      generationConfig,
      tools,
      exclude,
    );
    const answer = await hedged(
      models,
      (model, signal) =>
        callModel(settings, model, requestBody, signal, timeoutMs, log),
      hedgeAfterMs,
    );
    if (answer instanceof Response) return answer;
    onAnswer?.(answer.model, answer.ms);
    return answer.text;
  };
}

// ---------- Several turns (function calling) ----------

/** The model's turn, and which model wrote it. */
export type Turn = { content: Content; model: string };

/**
 * One turn of a conversation that may call tools. With `model` set, only
 * that model is used: thought signatures in the conversation are only valid
 * for the model that wrote them. Without it, the usual fallback and hedging.
 */
export type AskTurn = (
  systemPrompt: string,
  contents: Content[],
  generationConfig: Record<string, unknown>,
  options?: AskOptions & { model?: string },
) => Promise<Turn | Response>;

export function geminiTurnClient(settings: GeminiSettings): AskTurn {
  return async (
    systemPrompt,
    contents,
    generationConfig,
    {
      tools,
      timeoutMs = MODEL_TIMEOUT_MS,
      hedgeAfterMs = HEDGE_AFTER_MS,
      log = settings.log ?? jsonLog(),
      onAnswer,
      exclude = [],
      model: only,
    } = {},
  ) => {
    const prepared = prepare(
      settings,
      systemPrompt,
      contents,
      generationConfig,
      tools,
      exclude,
    );
    const answer = await hedged(
      only ? [only] : prepared.models,
      (model, signal) =>
        callModel(settings, model, prepared.requestBody, signal, timeoutMs, log),
      hedgeAfterMs,
    );
    if (answer instanceof Response) return answer;
    onAnswer?.(answer.model, answer.ms);
    return { content: answer.content, model: answer.model };
  };
}

// ---------- Streaming ----------

/** Longest a whole streamed answer may take, once it has started. */
export const STREAM_MAX_MS = 90_000;

/**
 * A streamed answer, committed to one model: its first piece of text,
 * then the rest as it arrives. `cancel` stops the call (no more pieces).
 */
export type TextStream = {
  model: string;
  first: string;
  rest: AsyncIterable<string>;
  cancel: () => void;
};

/** Like AskGemini, but the text comes in pieces as the model writes it. */
export type StreamGemini = (
  systemPrompt: string,
  userText: string,
  generationConfig: Record<string, unknown>,
  options?: AskOptions,
) => Promise<TextStream | Response>;

/** The text pieces of a Gemini SSE stream ("data: {json}" events). */
export async function* sseTexts(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const lines = body.pipeThrough(new TextDecoderStream());
  let buffer = "";
  for await (const chunk of lines) {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line.startsWith("data:")) continue;
      const text = textOf(JSON.parse(line.slice(5)));
      if (text) yield text;
    }
  }
  const last = buffer.trim();
  if (last.startsWith("data:")) {
    const text = textOf(JSON.parse(last.slice(5)));
    if (text) yield text;
  }
}

// deno-lint-ignore no-explicit-any
const textOf = (event: any): string =>
  event?.candidates?.[0]?.content?.parts
    ?.map((p: { text?: string }) => p.text ?? "")
    .join("") ?? "";

// Calls one model in streaming mode. Resolves once its first text arrives
// (within timeoutMs); rejects with the HTTP status or "timeout".
async function streamModel(
  settings: GeminiSettings,
  model: string,
  requestBody: string,
  signal: AbortSignal,
  timeoutMs: number,
  log: Log,
): Promise<TextStream & { ms: number }> {
  const doFetch = settings.fetch ?? fetch;
  const started = Date.now();
  const own = new AbortController();
  const firstTimer = setTimeout(() => own.abort("timeout"), timeoutMs);
  const fail = (e: unknown): never => {
    clearTimeout(firstTimer);
    if (!signal.aborted) {
      log("warn", "model_timeout", {
        model,
        ms: Date.now() - started,
        error: String(e),
      });
    }
    throw "timeout";
  };

  let res: Response;
  try {
    res = await doFetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": settings.apiKey(),
        },
        body: requestBody,
        signal: AbortSignal.any([
          signal,
          own.signal,
          AbortSignal.timeout(STREAM_MAX_MS),
        ]),
      },
    );
  } catch (e) {
    return fail(e);
  }
  if (!res.ok || !res.body) {
    clearTimeout(firstTimer);
    log("warn", "model_error", {
      model,
      status: res.status,
      detail: (await res.text()).slice(0, 300),
    });
    throw res.status;
  }

  const pieces = sseTexts(res.body);
  let first: IteratorResult<string>;
  try {
    first = await pieces.next();
  } catch (e) {
    return fail(e);
  }
  clearTimeout(firstTimer);
  if (first.done) {
    // A stream that ends without any text: an empty answer, not an error.
    return {
      model,
      ms: Date.now() - started,
      first: "",
      rest: (async function* () {})(),
      cancel: () => {},
    };
  }
  return {
    model,
    ms: Date.now() - started,
    first: first.value,
    rest: { [Symbol.asyncIterator]: () => pieces },
    cancel: () => own.abort("cancelled"),
  };
}

/**
 * Streamed answer with the same fallback and hedging as geminiClient, until
 * the first text arrives; after that it stays with that model.
 */
export function geminiStreamClient(settings: GeminiSettings): StreamGemini {
  return async (
    systemPrompt,
    userText,
    generationConfig,
    {
      tools,
      timeoutMs = MODEL_TIMEOUT_MS,
      hedgeAfterMs = HEDGE_AFTER_MS,
      log = settings.log ?? jsonLog(),
      onAnswer,
      exclude = [],
    } = {},
  ) => {
    const { models, requestBody } = prepare(
      settings,
      systemPrompt,
      userText,
      generationConfig,
      tools,
      exclude,
    );
    const stream = await hedged(
      models,
      (model, signal) =>
        streamModel(settings, model, requestBody, signal, timeoutMs, log),
      hedgeAfterMs,
    );
    if (stream instanceof Response) return stream;
    onAnswer?.(stream.model, stream.ms);
    return stream;
  };
}
