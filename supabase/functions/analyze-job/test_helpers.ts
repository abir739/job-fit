// Fakes shared by the *_test.ts files. Not used by the function itself.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import type { Deps } from "./app.ts";
import type {
  AskGemini,
  AskOptions,
  AskTurn,
  Content,
  Part,
  StreamGemini,
  TextStream,
} from "./gemini.ts";
import { json } from "./http.ts";
import type { FoundJob, SearchJobs } from "./jsearch.ts";
import type { TakeToken } from "./ratelimit.ts";

export const PASSPHRASE = "correct horse battery staple";

/** One query: the table, then every builder call (`select`, `eq`, ...). */
export type Query = {
  table: string;
  calls: { method: string; args: unknown[] }[];
};

export type DbResult = { data?: unknown; error?: unknown };

/** Methods called on a query, in order: ["select", "eq", "order", "limit"]. */
export const methods = (q: Query) => q.calls.map((c) => c.method);

/** Arguments of the first call to `method` in a query. */
export const argsOf = (q: Query, method: string) =>
  q.calls.find((c) => c.method === method)?.args;

/**
 * A Supabase client that records every query and answers each one with
 * `answer(query)` when it is awaited.
 */
export function fakeDb(answer: (q: Query) => DbResult = () => ({})) {
  const queries: Query[] = [];
  const db = {
    from(table: string) {
      const query: Query = { table, calls: [] };
      queries.push(query);
      const chain: object = new Proxy({}, {
        get(_target, prop) {
          if (prop === "then") {
            return (
              resolve: (value: unknown) => void,
              reject: (reason: unknown) => void,
            ) =>
              Promise.resolve({ data: null, error: null, ...answer(query) })
                .then(resolve, reject);
          }
          return (...args: unknown[]) => {
            query.calls.push({ method: String(prop), args });
            return chain;
          };
        },
      });
      return chain;
    },
  };
  return { db: db as unknown as SupabaseClient, queries };
}

/** A Gemini client that returns the queued answers in order and records the calls. */
export function fakeGemini(answers: (string | Response)[] = []) {
  const calls: {
    system: string;
    user: string;
    config: Record<string, unknown>;
    options?: AskOptions;
  }[] = [];
  const askGemini: AskGemini = (system, user, config, options) => {
    calls.push({ system, user, config, options });
    const answer = answers.shift() ??
      json({ error: "no answer queued in test" }, 502);
    // Like the real client: report the model whose answer is used.
    if (typeof answer === "string") options?.onAnswer?.("fake-model", 3);
    return Promise.resolve(answer);
  };
  return { askGemini, calls };
}

/**
 * A streamed Gemini: each call takes the next queued answer, a list of
 * pieces (an Error in the list breaks the stream there) or a Response.
 */
export function fakeStreamGemini(answers: ((string | Error)[] | Response)[] = []) {
  const calls: { system: string; user: string; options?: AskOptions }[] = [];
  const cancelled: boolean[] = [];
  const streamGemini: StreamGemini = (system, user, _config, options) => {
    calls.push({ system, user, options });
    const answer = answers.shift() ??
      json({ error: "no answer queued in test" }, 502);
    if (answer instanceof Response) return Promise.resolve(answer);
    const index = cancelled.push(false) - 1;
    const [first, ...rest] = answer;
    options?.onAnswer?.("fake-model", 3);
    const stream: TextStream = {
      model: "fake-model",
      first: typeof first === "string" ? first : "",
      rest: (async function* () {
        for (const piece of rest) {
          if (cancelled[index]) return;
          if (piece instanceof Error) throw piece;
          yield piece;
        }
      })(),
      cancel: () => {
        cancelled[index] = true;
      },
    };
    return Promise.resolve(stream);
  };
  return { streamGemini, calls, cancelled };
}

/**
 * Model turns for function calling: each call takes the next queued list of
 * parts (or a Response). Records what the model was sent each time.
 */
export function fakeTurns(answers: (Part[] | Response)[] = [], model = "fake-model") {
  const calls: {
    contents: Content[];
    options?: AskOptions & { model?: string };
  }[] = [];
  const askTurn: AskTurn = (_system, contents, _config, options) => {
    calls.push({ contents: structuredClone(contents), options });
    const answer = answers.shift() ?? [{ text: "done" }];
    if (answer instanceof Response) return Promise.resolve(answer);
    options?.onAnswer?.(model, 3);
    return Promise.resolve({ content: { role: "model", parts: answer }, model });
  };
  return { askTurn, calls };
}

/** A job search that answers each query with `answer(query, country)`. */
export function fakeSearch(
  answer: (query: string, country?: string) => FoundJob[] | number = () => [],
) {
  const calls: { query: string; country?: string }[] = [];
  const searchJobs: SearchJobs = (query, country) => {
    calls.push({ query, country });
    const result = answer(query, country);
    // A number is an HTTP error status, like the real client throws.
    return typeof result === "number"
      ? Promise.reject(result)
      : Promise.resolve(result);
  };
  return { searchJobs, calls };
}

export function job(title: string, company: string): FoundJob {
  return {
    title,
    company,
    location: "Remote",
    url: `https://jobs.example/${encodeURIComponent(title)}`,
    posted: "2 days ago",
    summary: `${title} at ${company}`,
    why: "",
  };
}

/**
 * An in-memory take_token with the same rules as the SQL function (windows
 * never end here). `down` makes every call fail, like an unreachable database.
 */
export function fakeTokens(down = false) {
  const used = new Map<string, number>();
  const calls: { bucket: string; max: number; cost: number }[] = [];
  const takeToken: TakeToken = (bucket, max, _windowSeconds, cost = 1) => {
    calls.push({ bucket, max, cost });
    if (down) return Promise.reject(new Error("database unreachable"));
    const now = used.get(bucket) ?? 0;
    if (now + Math.max(cost, 1) > max) return Promise.resolve(60);
    used.set(bucket, now + cost);
    return Promise.resolve(0);
  };
  return { takeToken, used, calls };
}

export function deps(overrides: Partial<Deps> = {}): Deps {
  return {
    db: fakeDb().db,
    askGemini: fakeGemini().askGemini,
    streamGemini: fakeStreamGemini().streamGemini,
    askTurn: fakeTurns().askTurn,
    toolSearch: () => false, // the fixed searches; toolsearch_test.ts turns it on
    searchJobs: fakeSearch().searchJobs,
    ownerPassphrase: () => PASSPHRASE,
    jsearchConfigured: () => true,
    takeToken: fakeTokens().takeToken,
    dailyLimits: () => ({ ai: 1000, searches: 1000 }),
    writeLog: () => {}, // quiet tests; log_test.ts captures the lines
    ...overrides,
  };
}

/** A request to the function, with the owner passphrase unless `key` is given. */
export function request(
  method: string,
  body?: unknown,
  key: string | null = PASSPHRASE,
): Request {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (key !== null) headers.set("x-owner-key", key);
  return new Request("http://localhost/functions/v1/analyze-job", {
    method,
    headers,
    body: body === undefined
      ? undefined
      : typeof body === "string"
      ? body
      : JSON.stringify(body),
  });
}

/** Collects log lines, parsed, for `writeLog`. */
export function logLines() {
  const lines: Record<string, unknown>[] = [];
  const raw: string[] = [];
  const writeLog = (line: string) => {
    raw.push(line);
    lines.push(JSON.parse(line));
  };
  return { lines, raw, writeLog };
}
