// Gemini client with model fallback and hedged requests.

import { json } from "./http.ts";
import { jsonLog, type Log } from "./log.ts";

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

type Answer = { text: string; model: string; ms: number };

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
  const text = result?.candidates?.[0]?.content?.parts
    ?.map((p: { text?: string }) => p.text ?? "")
    .join("") ?? "";
  return { text, model, ms: Date.now() - started };
}

// Starts the first model; if it fails, or has not answered after
// hedgeAfterMs, also starts the next one. The first answer wins, the others
// are cancelled. Returns the text, or an error Response.
export function geminiClient(settings: GeminiSettings): AskGemini {
  return (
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
    // With every model excluded, try them all again rather than give up.
    const allowed = settings.models.filter((m) => !exclude.includes(m));
    const models = allowed.length > 0 ? allowed : settings.models;
    const requestBody = JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: userText }] }],
      ...(tools ? { tools } : {}),
      generationConfig: {
        ...generationConfig,
        // Less "thinking" = much faster answers.
        thinkingConfig: { thinkingLevel: settings.thinkingLevel },
      },
    });

    return new Promise((resolve) => {
      const cancel = new AbortController();
      // Not number[]: with supabase-js imported, setTimeout has Node's types.
      const timers: ReturnType<typeof setTimeout>[] = [];
      let next = 0;
      let running = 0;
      let finished = false;
      let lastError: unknown = "timeout";

      const finish = (value: Answer | Response) => {
        if (finished) return;
        finished = true;
        timers.forEach((t) => clearTimeout(t));
        cancel.abort(); // stop the slower calls
        if (value instanceof Response) return resolve(value);
        onAnswer?.(value.model, value.ms);
        resolve(value.text);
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
        running++;
        timers.push(setTimeout(startNext, hedgeAfterMs));
        callModel(settings, model, requestBody, cancel.signal, timeoutMs, log)
          .then(finish, (error) => {
            running--;
            lastError = error;
            // e.g. a bad key: other models would fail the same way.
            if (typeof error === "number" && !RETRY_STATUSES.includes(error)) {
              finish(busy());
            } else {
              startNext();
            }
          });
      };

      startNext();
    });
  };
}
