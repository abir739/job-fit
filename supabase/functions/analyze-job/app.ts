// Request handling. Everything it talks to (database, Gemini, JSearch,
// secrets) comes in through `Deps`, so tests can replace it.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { isOwner } from "./auth.ts";
import type { AskGemini } from "./gemini.ts";
import {
  findBySameJob,
  findBySameText,
  loadSettings,
  savedAnswer,
} from "./history.ts";
import { cors, json } from "./http.ts";
import {
  COUNTRY_CODES,
  type FoundJob,
  type SearchJobs,
  uniqueJobs,
} from "./jsearch.ts";
import { COVER_LETTER_NOTE, OUTPUT_NOTE, RANK_NOTE } from "./prompts.ts";
import { JOB_STATUSES, RANK_SCHEMA, RESPONSE_SCHEMA } from "./schema.ts";

export const MAX_JOB_CHARS = 20_000;

export type Deps = {
  db: SupabaseClient;
  askGemini: AskGemini;
  searchJobs: SearchJobs;
  /** Read on every request, so a changed secret is used at once. */
  ownerPassphrase: () => string;
  /** False when the JSearch key is not set. */
  jsearchConfigured: () => boolean;
};

async function writeCoverLetter(deps: Deps, id: unknown): Promise<Response> {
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

  const letter = await deps.askGemini(
    `# profile.md\n${settings.profile}\n${COVER_LETTER_NOTE}`,
    `Job description:\n"""\n${job.job_text}\n"""`,
    { responseMimeType: "text/plain" },
  );
  if (letter instanceof Response) return letter;
  if (!letter.trim()) return json({ error: "AI returned an empty letter" }, 502);

  const { error: saveError } = await deps.db
    .from("job_history")
    .update({ cover_letter: letter.trim() })
    .eq("id", id);
  if (saveError) console.error("Cover letter save failed", saveError);

  return json({ coverLetter: letter.trim() });
}

// Finds open job ads with JSearch, then lets Gemini pick the best for me.
async function findJobs(deps: Deps, where: unknown): Promise<Response> {
  if (!deps.jsearchConfigured()) {
    return json({ error: "Job search is not set up (JSEARCH_API_KEY)" }, 500);
  }
  const place = String(where ?? "").trim().slice(0, 100);
  const searches: [string, string | undefined][] = place
    ? [[`flutter developer in ${place}`, COUNTRY_CODES[place.toLowerCase()]]]
    : [["flutter developer in Tunisia", "tn"], [
      "remote flutter developer",
      undefined,
    ]];

  let found: FoundJob[] = [];
  let lastError: unknown;
  for (
    const result of await Promise.allSettled(
      searches.map(([q, c]) => deps.searchJobs(q, c)),
    )
  ) {
    if (result.status === "fulfilled") found.push(...result.value);
    else lastError = result.reason;
  }
  if (found.length === 0 && lastError !== undefined) {
    return json({ error: `Job search failed (${lastError})` }, 502);
  }
  found = uniqueJobs(found);
  if (found.length === 0) return json({ jobs: [] });

  // Let Gemini rank them with my rules. If it is busy, show them unranked.
  const settings = await loadSettings(deps.db);
  if (settings instanceof Response) return settings;
  const list = found.map((j, i) =>
    `#${i} ${j.title} | ${j.company} | ${j.location}\n${j.summary.slice(0, 700)}`
  ).join("\n\n");
  const text = await deps.askGemini(
    `${settings.instructions}\n\n# profile.md\n${settings.profile}\n${RANK_NOTE}`,
    `Job ads:\n"""\n${list}\n"""`,
    { responseMimeType: "application/json", responseJsonSchema: RANK_SCHEMA },
  );
  if (text instanceof Response) return json({ jobs: found.slice(0, 10) });
  try {
    const picks = JSON.parse(text).picks as { index: number; why: string }[];
    const jobs = picks
      .filter((p) => found[p.index])
      .slice(0, 10)
      .map((p) => ({ ...found[p.index], why: String(p.why ?? "") }));
    return json({ jobs });
  } catch {
    console.error("Unparseable ranking", text);
    return json({ jobs: found.slice(0, 10) });
  }
}

// POST { jobText }: facts about the job, saved to the history.
async function analyzeJob(deps: Deps, jobTextValue: unknown): Promise<Response> {
  const jobText = String(jobTextValue ?? "").trim();
  if (!jobText) return json({ error: "jobText is empty" }, 400);
  if (jobText.length > MAX_JOB_CHARS) {
    return json({ error: "jobText is too long" }, 413);
  }

  const sameText = await findBySameText(deps.db, jobText);
  if (sameText) return savedAnswer(sameText);

  const settings = await loadSettings(deps.db);
  if (settings instanceof Response) return settings;

  const text = await deps.askGemini(
    `${settings.instructions}\n\n# profile.md\n${settings.profile}\n${OUTPUT_NOTE}`,
    `Job description:\n"""\n${jobText}\n"""`,
    {
      responseMimeType: "application/json",
      responseJsonSchema: RESPONSE_SCHEMA,
    },
  );
  if (text instanceof Response) return text;

  let analysis: Record<string, unknown>;
  try {
    analysis = JSON.parse(text);
  } catch {
    console.error("Unparseable AI output", text);
    return json({ error: "AI returned invalid JSON" }, 502);
  }

  const sameJob = await findBySameJob(deps.db, analysis);
  if (sameJob) return savedAnswer(sameJob);

  // Save to history. A failed save must not lose the answer.
  const { data: saved, error: saveError } = await deps.db
    .from("job_history")
    .insert({ job_text: jobText, analysis })
    .select("id")
    .single();
  if (saveError) console.error("History save failed", saveError);

  return json({ ...analysis, historyId: saved?.id ?? null });
}

async function listHistory(deps: Deps): Promise<Response> {
  const { data, error } = await deps.db
    .from("job_history")
    .select("id, created_at, status, cover_letter, analysis")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) {
    console.error("History read failed", error);
    return json({ error: "History not readable" }, 500);
  }
  return json(data);
}

async function updateStatus(deps: Deps, req: Request): Promise<Response> {
  let id: unknown, status: unknown;
  try {
    ({ id, status } = await req.json());
  } catch {
    return json({ error: "Body must be JSON: { id, status }" }, 400);
  }
  if (!Number.isInteger(id) || !JOB_STATUSES.includes(String(status))) {
    return json({ error: "Invalid id or status" }, 400);
  }
  const { error } = await deps.db
    .from("job_history")
    .update({ status })
    .eq("id", id);
  if (error) {
    console.error("Status update failed", error);
    return json({ error: "Status not saved" }, 500);
  }
  return json({ id, status });
}

async function deleteJob(deps: Deps, req: Request): Promise<Response> {
  let id: unknown;
  try {
    ({ id } = await req.json());
  } catch {
    return json({ error: "Body must be JSON: { id }" }, 400);
  }
  if (!Number.isInteger(id)) return json({ error: "Invalid id" }, 400);
  const { error } = await deps.db.from("job_history").delete().eq("id", id);
  if (error) {
    console.error("Delete failed", error);
    return json({ error: "Job not deleted" }, 500);
  }
  return json({ id, deleted: true });
}

//   POST { jobText } → structured facts about the job (JSON) + historyId, saved to history.
//                      A job already in the history (same text, or same title + company)
//                      returns the saved entry instead, with alreadySaved: true.
//   POST { coverLetterFor: id } → a short cover letter for that saved job (also saved).
//   POST { findJobs: "where" } → up to 10 open job ads (JSearch), best matches first (not saved).
//   GET              → the 50 most recent history entries.
//   PATCH { id, status } → update the application status of one entry.
//   DELETE { id }    → remove one entry from the history.
export async function handle(deps: Deps, req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const given = req.headers.get("x-owner-key") ?? "";
  if (!(await isOwner(given, deps.ownerPassphrase()))) {
    return json({ error: "Wrong or missing passphrase" }, 401);
  }

  if (req.method === "GET") return listHistory(deps);
  if (req.method === "PATCH") return updateStatus(deps, req);
  if (req.method === "DELETE") return deleteJob(deps, req);
  if (req.method !== "POST") {
    return json({ error: "Use GET, POST, PATCH or DELETE" }, 405);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Body must be JSON: { jobText }" }, 400);
  }
  if (body.coverLetterFor !== undefined) {
    return writeCoverLetter(deps, body.coverLetterFor);
  }
  if (body.findJobs !== undefined) return findJobs(deps, body.findJobs);
  return analyzeJob(deps, body.jobText);
}
