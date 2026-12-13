// Saved evaluations (table job_history) and private settings.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { json } from "./http.ts";

export type HistoryRow = {
  id: number;
  created_at: string;
  cover_letter: string | null;
  analysis: Record<string, unknown>;
};

// Loads my private profile + rules.
export async function loadSettings(
  db: SupabaseClient,
): Promise<Record<string, string> | Response> {
  const { data: rows, error } = await db
    .from("private_settings")
    .select("key, value")
    .in("key", ["instructions", "profile"]);
  if (error) return json({ error: "Settings not readable" }, 500);
  const settings = Object.fromEntries(
    (rows ?? []).map((r) => [r.key, r.value]),
  );
  if (!settings.instructions || !settings.profile) {
    return json({ error: "Missing instructions or profile in settings" }, 500);
  }
  return settings;
}

// The answer for a job that is already in the history: same result as before.
export function savedAnswer(row: HistoryRow): Response {
  return json({
    ...row.analysis,
    historyId: row.id,
    alreadySaved: true,
    savedAt: row.created_at,
    coverLetter: row.cover_letter,
  });
}

// Same pasted text → the saved entry (no AI call needed).
export async function findBySameText(
  db: SupabaseClient,
  jobText: string,
): Promise<HistoryRow | null> {
  const { data } = await db
    .from("job_history")
    .select("id, created_at, cover_letter, analysis")
    .eq("job_text", jobText)
    .order("created_at")
    .limit(1);
  return data?.[0] ?? null;
}

// Escape LIKE wildcards so a value is matched literally.
export function likeLiteral(value: unknown): string {
  return String(value ?? "").trim().replace(/[\\%_]/g, (c) => `\\${c}`);
}

// Same job pasted differently → match on title + company (case-insensitive).
export async function findBySameJob(
  db: SupabaseClient,
  analysis: Record<string, unknown>,
): Promise<HistoryRow | null> {
  const title = likeLiteral(analysis.title);
  const company = likeLiteral(analysis.company);
  if (!title || !company) return null;
  const { data } = await db
    .from("job_history")
    .select("id, created_at, cover_letter, analysis")
    .ilike("analysis->>title", title)
    .ilike("analysis->>company", company)
    .order("created_at")
    .limit(1);
  return data?.[0] ?? null;
}
