// Request handling. Everything it talks to (database, Gemini, JSearch,
// secrets) comes in through `Deps`, so tests can replace it.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { isOwner } from "./auth.ts";
import type {
  AskGemini,
  AskTurn,
  StreamGemini,
  TextStream,
} from "./gemini.ts";
import {
  findBySameJob,
  findBySameText,
  loadSettings,
  savedAnswer,
} from "./history.ts";
import { allowedOrigin, cors, json, readJson } from "./http.ts";
import { errorText, jsonLog, type Log } from "./log.ts";
import {
  COUNTRY_CODES,
  type FoundJob,
  type SearchJobs,
  takeTurns,
  uniqueJobs,
} from "./jsearch.ts";
import {
  analysisPrompt,
  COVER_LETTER_NOTE,
  RANK_NOTE,
  SEARCH_NOTE,
} from "./prompts.ts";
import { chooseAndSearch } from "./toolsearch.ts";
import {
  AUTH_FAILS_ALL,
  AUTH_FAILS_PER_IP,
  clientId,
  DAY,
  type TakeToken,
  tooMany,
} from "./ratelimit.ts";
import { JOB_STATUSES, RANK_SCHEMA, RESPONSE_SCHEMA } from "./schema.ts";
import { type Analysis, validateAnalysis } from "./validate.ts";

export const MAX_JOB_CHARS = 20_000;

export type Deps = {
  db: SupabaseClient;
  askGemini: AskGemini;
  /** Gemini, streamed (for the cover letter). */
  streamGemini: StreamGemini;
  /** Gemini, one turn of a conversation with tools (for Find jobs). */
  askTurn: AskTurn;
  /** Whether the model chooses the job searches (TOOL_SEARCH); default on. */
  toolSearch?: () => boolean;
  searchJobs: SearchJobs;
  /** Read on every request, so a changed secret is used at once. */
  ownerPassphrase: () => string;
  /** False when the JSearch key is not set. */
  jsearchConfigured: () => boolean;
  /** Rate-limit counter (Postgres take_token; tests use a fake). */
  takeToken: TakeToken;
  /** Daily caps on calls to Gemini and JSearch (read on every request). */
  dailyLimits: () => { ai: number; searches: number };
  /** Sites allowed to call from a browser (ALLOWED_ORIGINS); none = any. */
  allowedOrigins?: () => string[];
  /** Where log lines go (console.log by default; tests capture them). */
  writeLog?: (line: string) => void;
};

/** What the request log line says about this request. */
type RequestInfo = { route: string; model?: string; aiMs?: number };

/** Deps plus this request's log (tagged with its id) and summary. */
type Ctx = Deps & { log: Log; info: RequestInfo };

/** A request body: always an object once read (see `route`). */
type Body = Record<string, unknown>;

/** Gemini options that log with the request id and note the model used. */
const ai = (ctx: Ctx) => ({
  log: ctx.log,
  onAnswer: (model: string, ms: number) => {
    ctx.info.model = model;
    ctx.info.aiMs = ms;
  },
});

/**
 * Takes tokens from a rate-limit bucket: seconds to wait, 0 = go on.
 * If the counter cannot be reached, the request goes on (logged as an error):
 * a database hiccup should not lock the owner out.
 */
async function wait(
  ctx: Ctx,
  bucket: string,
  limit: { max: number; windowSeconds: number },
  cost = 1,
): Promise<number> {
  try {
    return await ctx.takeToken(bucket, limit.max, limit.windowSeconds, cost);
  } catch (e) {
    ctx.log("error", "rate_limit_unavailable", {
      bucket: bucket.split(":")[0],
      error: errorText(e),
    });
    return 0;
  }
}

/** An AI call, refused with 429 once the daily AI cap is reached. */
function cappedAi<A extends unknown[], R>(
  ctx: Ctx,
  call: (...args: A) => Promise<R | Response>,
): (...args: A) => Promise<R | Response> {
  return async (...args) => {
    const max = ctx.dailyLimits().ai;
    const seconds = await wait(ctx, "ai:day", { max, windowSeconds: DAY });
    if (seconds > 0) {
      ctx.log("warn", "ai_daily_limit", { max });
      return tooMany(`Daily AI limit reached (${max} calls)`, seconds);
    }
    return call(...args);
  };
}

async function writeCoverLetter(
  deps: Ctx,
  id: unknown,
  stream: boolean,
): Promise<Response> {
  if (!Number.isInteger(id)) return json({ error: "Invalid id" }, 400);
  const { data: job, error } = await deps.db
    .from("job_history")
    .select("job_text")
    .eq("id", id)
    .maybeSingle();
  if (error) return json({ error: "History not readable" }, 500);
  if (!job) return json({ error: "Job not found" }, 404);

  const settings = await loadSettings(deps.db);
  if (settings instanceof Response) return settings;

  const prompt = [
    `# profile.md\n${settings.profile}\n${COVER_LETTER_NOTE}`,
    `Job description:\n"""\n${job.job_text}\n"""`,
    { responseMimeType: "text/plain" },
  ] as const;
  const save = async (letter: string) => {
    const { error: saveError } = await deps.db
      .from("job_history")
      .update({ cover_letter: letter })
      .eq("id", id);
    if (saveError) {
      deps.log("error", "cover_letter_save_failed", {
        id,
        error: errorText(saveError),
      });
    }
  };

  if (stream) {
    const started = await deps.streamGemini(...prompt, ai(deps));
    if (started instanceof Response) return started;
    return streamLetter(deps, started, save);
  }

  const letter = await deps.askGemini(...prompt, ai(deps));
  if (letter instanceof Response) return letter;
  if (!letter.trim()) return json({ error: "AI returned an empty letter" }, 502);
  await save(letter.trim());
  return json({ coverLetter: letter.trim() });
}

/**
 * The letter as it is written, one JSON object per line (NDJSON):
 * {"text": "..."} pieces, then {"done": true}, or {"error": "..."} if the
 * model stops part-way. Saved only when complete; a reader that stops
 * reading (the app's Stop button) cancels the model call, nothing is saved.
 */
function streamLetter(
  deps: Ctx,
  started: TextStream,
  save: (letter: string) => Promise<void>,
): Response {
  const encoder = new TextEncoder();
  const line = (value: unknown) => encoder.encode(JSON.stringify(value) + "\n");
  const pieces = started.rest[Symbol.asyncIterator]();
  const begun = Date.now();
  let text = "";
  let sentFirst = false;

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!sentFirst) {
          sentFirst = true;
          if (started.first) {
            text += started.first;
            controller.enqueue(line({ text: started.first }));
            return;
          }
        }
        const next = await pieces.next();
        if (!next.done) {
          text += next.value;
          controller.enqueue(line({ text: next.value }));
          return;
        }
        const letter = text.trim();
        if (!letter) {
          controller.enqueue(line({ error: "AI returned an empty letter" }));
        } else {
          await save(letter);
          controller.enqueue(line({ done: true }));
        }
        deps.log("info", "cover_letter_streamed", {
          chars: letter.length,
          ms: Date.now() - begun,
        });
        controller.close();
      } catch (e) {
        deps.log("warn", "cover_letter_stream_failed", {
          chars: text.length,
          error: errorText(e),
        });
        controller.enqueue(
          line({ error: "The AI stopped part-way. Please try again." }),
        );
        controller.close();
      }
    },
    cancel() {
      started.cancel();
      deps.log("info", "cover_letter_stream_cancelled", { chars: text.length });
    },
  });
  return new Response(body, {
    headers: {
      ...cors,
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}

// Finds open job ads with JSearch, then lets Gemini pick the best for me.
async function findJobs(deps: Ctx, where: unknown): Promise<Response> {
  if (!deps.jsearchConfigured()) {
    return json({ error: "Job search is not set up (JSEARCH_API_KEY)" }, 500);
  }
  const place = String(where ?? "").trim().slice(0, 100);

  // 1. The model chooses the searches (see toolsearch.ts); if that is off
  //    or gives nothing, the fixed searches below.
  let found: FoundJob[] = [];
  let searches: string[] = [];
  let settings: Awaited<ReturnType<typeof loadSettings>> | undefined;
  if (deps.toolSearch?.() ?? true) {
    settings = await loadSettings(deps.db);
    if (settings instanceof Response) return settings;
    const max = deps.dailyLimits().searches;
    const chosen = await chooseAndSearch(
      {
        askTurn: deps.askTurn,
        searchJobs: deps.searchJobs,
        takeSearch: async () =>
          (await wait(deps, "jsearch:day", { max, windowSeconds: DAY })) === 0,
        log: deps.log,
        ai: ai(deps),
      },
      `${settings.instructions}\n\n# profile.md\n${settings.profile}\n${SEARCH_NOTE}`,
      place,
    );
    if (chosen) ({ found, searches } = chosen);
  }
  if (searches.length === 0) {
    const fixed = await fixedSearches(deps, place);
    if (fixed instanceof Response) return fixed;
    ({ found, searches } = fixed);
  }

  // 2. Jobs I already applied to (or closed) are not shown again.
  found = await withoutClosedJobs(deps, uniqueJobs(found));
  if (found.length === 0) return json({ jobs: [], searches });

  // 3. Let Gemini rank them with my rules. If it is busy, show them unranked.
  //    It can only pick from this list: no invented ads.
  settings ??= await loadSettings(deps.db);
  if (settings instanceof Response) return settings;
  const list = found.map((j, i) =>
    `#${i} ${j.title} | ${j.company} | ${j.location}\n${j.summary.slice(0, 700)}`
  ).join("\n\n");
  const text = await deps.askGemini(
    `${settings.instructions}\n\n# profile.md\n${settings.profile}\n${RANK_NOTE}`,
    `Job ads:\n"""\n${list}\n"""`,
    { responseMimeType: "application/json", responseJsonSchema: RANK_SCHEMA },
    ai(deps),
  );
  if (text instanceof Response) {
    return json({ jobs: found.slice(0, 10), searches });
  }
  try {
    const picks = JSON.parse(text).picks as { index: number; why: string }[];
    const jobs = picks
      .filter((p) => found[p.index])
      .slice(0, 10)
      .map((p) => ({ ...found[p.index], why: String(p.why ?? "") }));
    return json({ jobs, searches });
  } catch {
    deps.log("warn", "ranking_unreadable", { chars: text.length });
    return json({ jobs: found.slice(0, 10), searches });
  }
}

/** The fixed searches: "flutter developer in <place>", or Tunisia + remote. */
async function fixedSearches(
  deps: Ctx,
  place: string,
): Promise<{ found: FoundJob[]; searches: string[] } | Response> {
  const searches: [string, string | undefined][] = place
    ? [[`flutter developer in ${place}`, COUNTRY_CODES[place.toLowerCase()]]]
    : [["flutter developer in Tunisia", "tn"], [
      "remote flutter developer",
      undefined,
    ]];

  const max = deps.dailyLimits().searches;
  const seconds = await wait(
    deps,
    "jsearch:day",
    { max, windowSeconds: DAY },
    searches.length,
  );
  if (seconds > 0) {
    deps.log("warn", "search_daily_limit", { max });
    return tooMany(`Daily job search limit reached (${max})`, seconds);
  }

  const found: FoundJob[][] = []; // one list per search
  let lastError: unknown;
  for (
    const result of await Promise.allSettled(
      searches.map(([q, c]) => deps.searchJobs(q, c, deps.log)),
    )
  ) {
    if (result.status === "fulfilled") found.push(result.value);
    else lastError = result.reason;
  }
  if (found.flat().length === 0 && lastError !== undefined) {
    return json({ error: `Job search failed (${lastError})` }, 502);
  }
  return { found: takeTurns(found), searches: searches.map(([q]) => q) };
}

/** Statuses that mean I already applied (or the job is closed for me). */
export const CLOSED_STATUSES = ["applied", "interview", "rejected", "offer"];

/** Drops jobs whose title + company match a closed job in my history. */
async function withoutClosedJobs(
  deps: Ctx,
  jobs: FoundJob[],
): Promise<FoundJob[]> {
  if (jobs.length === 0) return jobs;
  const { data, error } = await deps.db
    .from("job_history")
    .select("analysis")
    .in("status", CLOSED_STATUSES)
    .limit(500);
  if (error || !Array.isArray(data)) {
    if (error) {
      deps.log("warn", "history_read_failed", { error: errorText(error) });
    }
    return jobs; // better to show a job twice than none
  }
  const key = (title: unknown, company: unknown) =>
    `${String(title ?? "").trim().toLowerCase()}|${
      String(company ?? "").trim().toLowerCase()
    }`;
  const closed = new Set(
    data
      .map((row) => row?.analysis)
      .filter((a) => a?.title && a?.company)
      .map((a) => key(a.title, a.company)),
  );
  const kept = jobs.filter((j) => !closed.has(key(j.title, j.company)));
  if (kept.length < jobs.length) {
    deps.log("info", "closed_jobs_hidden", { count: jobs.length - kept.length });
  }
  return kept;
}

// Asks for the analysis and checks it. A bad answer (not JSON, a missing
// field, an unknown value) gets one retry on another model, then a 502.
async function askForAnalysis(
  deps: Ctx,
  system: string,
  user: string,
): Promise<Analysis | Response> {
  const tried: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    let model = "";
    const text = await deps.askGemini(
      system,
      user,
      {
        responseMimeType: "application/json",
        responseJsonSchema: RESPONSE_SCHEMA,
      },
      {
        ...ai(deps),
        exclude: [...tried],
        onAnswer: (name, ms) => {
          model = name;
          ai(deps).onAnswer(name, ms);
        },
      },
    );
    if (text instanceof Response) return text;

    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = undefined;
    }
    const checked = value === undefined
      ? { ok: false as const, error: "not JSON" }
      : validateAnalysis(value);
    if (checked.ok) return checked.analysis;

    // Size only: the answer quotes the job ad.
    deps.log("warn", "ai_output_invalid", {
      attempt,
      model,
      error: checked.error,
      chars: text.length,
    });
    if (model) tried.push(model);
  }
  return json({ error: "AI returned an invalid answer" }, 502);
}

// POST { jobText }: facts about the job, saved to the history.
async function analyzeJob(deps: Ctx, jobTextValue: unknown): Promise<Response> {
  const jobText = String(jobTextValue ?? "").trim();
  if (!jobText) return json({ error: "jobText is empty" }, 400);
  if (jobText.length > MAX_JOB_CHARS) {
    return json({ error: "jobText is too long" }, 413);
  }

  const sameText = await findBySameText(deps.db, jobText);
  if (sameText) return savedAnswer(sameText);

  const settings = await loadSettings(deps.db);
  if (settings instanceof Response) return settings;

  const analysis = await askForAnalysis(
    deps,
    ...analysisPrompt(settings.instructions, settings.profile, jobText),
  );
  if (analysis instanceof Response) return analysis;

  const sameJob = await findBySameJob(deps.db, analysis);
  if (sameJob) return savedAnswer(sameJob);

  // Save to history. A failed save must not lose the answer.
  const { data: saved, error: saveError } = await deps.db
    .from("job_history")
    // The model whose (checked) answer this is: the last one that answered.
    .insert({ job_text: jobText, analysis, model: deps.info.model ?? null })
    .select("id")
    .single();
  if (saveError) {
    deps.log("error", "history_save_failed", { error: errorText(saveError) });
  }

  return json({ ...analysis, historyId: saved?.id ?? null });
}

async function listHistory(deps: Ctx): Promise<Response> {
  const { data, error } = await deps.db
    .from("job_history")
    .select("id, created_at, status, cover_letter, analysis")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) {
    deps.log("error", "history_read_failed", { error: errorText(error) });
    return json({ error: "History not readable" }, 500);
  }
  return json(data);
}

async function updateStatus(deps: Ctx, body: Body): Promise<Response> {
  const { id, status } = body;
  if (!Number.isInteger(id) || !JOB_STATUSES.includes(String(status))) {
    return json({ error: "Invalid id or status" }, 400);
  }
  const { error } = await deps.db
    .from("job_history")
    .update({ status })
    .eq("id", id);
  if (error) {
    deps.log("error", "status_update_failed", { error: errorText(error) });
    return json({ error: "Status not saved" }, 500);
  }
  return json({ id, status });
}

async function deleteJob(deps: Ctx, body: Body): Promise<Response> {
  const { id } = body;
  if (!Number.isInteger(id)) return json({ error: "Invalid id" }, 400);
  const { error } = await deps.db.from("job_history").delete().eq("id", id);
  if (error) {
    deps.log("error", "delete_failed", { error: errorText(error) });
    return json({ error: "Job not deleted" }, 500);
  }
  return json({ id, deleted: true });
}

//   POST { jobText } → structured facts about the job (JSON) + historyId, saved to history.
//                      A job already in the history (same text, or same title + company)
//                      returns the saved entry instead, with alreadySaved: true.
//   POST { coverLetterFor: id } → a short cover letter for that saved job (also saved).
//                      With stream: true, the letter comes as it is written (NDJSON).
//   POST { findJobs: "where" } → up to 10 open job ads (JSearch), best matches first (not saved),
//                      and the searches that were run (chosen by the model, see toolsearch.ts).
//   GET              → the 50 most recent history entries.
//   PATCH { id, status } → update the application status of one entry.
//   DELETE { id }    → remove one entry from the history.
export async function handle(deps: Deps, req: Request): Promise<Response> {
  const allowlist = deps.allowedOrigins?.() ?? [];
  const origin = req.headers.get("origin");
  const allowed = allowedOrigin(origin, allowlist);
  const withOrigin = (res: Response) => {
    if (allowed !== null) res.headers.set("Access-Control-Allow-Origin", allowed);
    if (allowlist.length > 0) res.headers.append("Vary", "Origin");
    return res;
  };

  if (req.method === "OPTIONS") {
    return withOrigin(new Response("ok", { headers: cors }));
  }

  const started = Date.now();
  const log = jsonLog({ requestId: crypto.randomUUID() }, deps.writeLog);
  const ctx: Ctx = { ...deps, log, info: { route: req.method.toLowerCase() } };
  ctx.askGemini = cappedAi(ctx, ctx.askGemini);
  ctx.streamGemini = cappedAi(ctx, ctx.streamGemini);
  ctx.askTurn = cappedAi(ctx, ctx.askTurn);
  // A page from another site is refused before anything else, so it cannot
  // use up the passphrase tries either. (Not a lock: only browsers send Origin.)
  const blocked = origin !== null && allowed === null;
  if (blocked) ctx.info.route = "origin";
  const res = blocked
    ? json({ error: "Origin not allowed" }, 403)
    : await route(ctx, req);

  // One line per request: what was asked, how it ended, how long it took.
  const { route: name, model, aiMs } = ctx.info;
  log(
    res.status >= 500 ? "error" : res.status >= 400 ? "warn" : "info",
    "request",
    { route: name, status: res.status, ms: Date.now() - started, model, aiMs },
  );
  return withOrigin(res);
}

async function route(ctx: Ctx, req: Request): Promise<Response> {
  // Wrong passphrases: 10 per address per 15 min, 50 in all per hour.
  // Checked before the passphrase, so a blocked caller learns nothing.
  const mine = `auth_fail:${await clientId(req)}`;
  const blocked = Math.max(
    await wait(ctx, mine, AUTH_FAILS_PER_IP, 0),
    await wait(ctx, "auth_fail:all", AUTH_FAILS_ALL, 0),
  );
  if (blocked > 0) {
    ctx.info.route = "auth";
    return tooMany("Too many wrong passphrases. Try again later.", blocked);
  }
  const given = req.headers.get("x-owner-key") ?? "";
  if (!(await isOwner(given, ctx.ownerPassphrase()))) {
    ctx.info.route = "auth";
    await wait(ctx, mine, AUTH_FAILS_PER_IP);
    await wait(ctx, "auth_fail:all", AUTH_FAILS_ALL);
    return json({ error: "Wrong or missing passphrase" }, 401);
  }

  if (req.method === "GET") {
    ctx.info.route = "history";
    return listHistory(ctx);
  }
  if (!["POST", "PATCH", "DELETE"].includes(req.method)) {
    return json({ error: "Use GET, POST, PATCH or DELETE" }, 405);
  }

  // Capped at MAX_BODY_BYTES: a huge body is refused before it is read.
  const read = await readJson(req);
  if ("error" in read) return read.error;
  if (typeof read.value !== "object" || read.value === null) {
    return json({ error: "Body must be a JSON object" }, 400);
  }
  const body = read.value as Body;

  if (req.method === "PATCH") {
    ctx.info.route = "status";
    return updateStatus(ctx, body);
  }
  if (req.method === "DELETE") {
    ctx.info.route = "delete";
    return deleteJob(ctx, body);
  }
  if (body.coverLetterFor !== undefined) {
    ctx.info.route = "cover_letter";
    return writeCoverLetter(ctx, body.coverLetterFor, body.stream === true);
  }
  if (body.findJobs !== undefined) {
    ctx.info.route = "find_jobs";
    return findJobs(ctx, body.findJobs);
  }
  ctx.info.route = "evaluate";
  return analyzeJob(ctx, body.jobText);
}
