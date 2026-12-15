// Supabase Edge Function: entry point. Reads the secrets, builds the real
// dependencies and hands every request to app.ts. See app.ts for the routes.
// It does NOT compute the score: the app does that with fixed rules.
// Private data (profile, rules) is read from the `private_settings` table.
//
// Secrets (Edge Functions → Secrets): GEMINI_API_KEY,
// optional GEMINI_MODEL, GEMINI_FALLBACK_MODELS (comma-separated), GEMINI_THINKING.
// JSEARCH_API_KEY: RapidAPI key for JSearch (job search).
// OWNER_PASSPHRASE: required on every request (header x-owner-key), else 401.
// Optional AI_DAILY_LIMIT (default 150 Gemini calls a day) and
// JSEARCH_DAILY_LIMIT (default 20 searches a day). Counts are kept in the
// rate_limits table (supabase/migrations).
// TOOL_SEARCH=off: Find jobs uses fixed searches instead of letting the
// model choose them.
// ALLOWED_ORIGINS: sites that may call from a browser, comma-separated
// (e.g. https://abir739.github.io). Not set → any site, as before.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.

import { createClient } from "npm:@supabase/supabase-js@2";
import { handle } from "./app.ts";
import { parseOrigins } from "./http.ts";
import {
  DEFAULT_FALLBACK_MODELS,
  DEFAULT_MODEL,
  geminiClient,
  geminiStreamClient,
  geminiTurnClient,
} from "./gemini.ts";
import { jsearchClient } from "./jsearch.ts";
import {
  dbTakeToken,
  DEFAULT_AI_PER_DAY,
  DEFAULT_SEARCHES_PER_DAY,
  limitFrom,
} from "./ratelimit.ts";

const env = (name: string) => Deno.env.get(name) ?? "";

// Tried in order: if a model is busy (503/429) or unknown (404), the next one is used.
const models = [
  Deno.env.get("GEMINI_MODEL") ?? DEFAULT_MODEL,
  ...(Deno.env.get("GEMINI_FALLBACK_MODELS") ?? DEFAULT_FALLBACK_MODELS)
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean),
];

// Service key bypasses Row Level Security (tables are closed to the browser).
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));

const gemini = {
  apiKey: () => env("GEMINI_API_KEY"),
  models,
  // minimal | low | medium | high
  thinkingLevel: Deno.env.get("GEMINI_THINKING") ?? "low",
};

const deps = {
  db,
  askGemini: geminiClient(gemini),
  streamGemini: geminiStreamClient(gemini),
  askTurn: geminiTurnClient(gemini),
  toolSearch: () => env("TOOL_SEARCH").toLowerCase() !== "off",
  searchJobs: jsearchClient({ apiKey: () => env("JSEARCH_API_KEY") }),
  ownerPassphrase: () => env("OWNER_PASSPHRASE"),
  jsearchConfigured: () => env("JSEARCH_API_KEY") !== "",
  takeToken: dbTakeToken(db),
  allowedOrigins: () => parseOrigins(Deno.env.get("ALLOWED_ORIGINS")),
  dailyLimits: () => ({
    ai: limitFrom(Deno.env.get("AI_DAILY_LIMIT"), DEFAULT_AI_PER_DAY),
    searches: limitFrom(
      Deno.env.get("JSEARCH_DAILY_LIMIT"),
      DEFAULT_SEARCHES_PER_DAY,
    ),
  }),
};

Deno.serve((req) => handle(deps, req));
