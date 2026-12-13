// Supabase Edge Function: entry point. Reads the secrets, builds the real
// dependencies and hands every request to app.ts. See app.ts for the routes.
// It does NOT compute the score: the app does that with fixed rules.
// Private data (profile, rules) is read from the `private_settings` table.
//
// Secrets (Edge Functions → Secrets): GEMINI_API_KEY,
// optional GEMINI_MODEL, GEMINI_FALLBACK_MODELS (comma-separated), GEMINI_THINKING.
// JSEARCH_API_KEY: RapidAPI key for JSearch (job search).
// OWNER_PASSPHRASE: required on every request (header x-owner-key), else 401.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.

import { createClient } from "npm:@supabase/supabase-js@2";
import { handle } from "./app.ts";
import { geminiClient } from "./gemini.ts";
import { jsearchClient } from "./jsearch.ts";

const env = (name: string) => Deno.env.get(name) ?? "";

// Tried in order: if a model is busy (503/429) or unknown (404), the next one is used.
const models = [
  Deno.env.get("GEMINI_MODEL") ?? "gemini-3.8-flash",
  ...(Deno.env.get("GEMINI_FALLBACK_MODELS") ?? "gemini-3.5-flash-lite")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean),
];

const deps = {
  // Service key bypasses Row Level Security (tables are closed to the browser).
  db: createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY")),
  askGemini: geminiClient({
    apiKey: () => env("GEMINI_API_KEY"),
    models,
    // minimal | low | medium | high
    thinkingLevel: Deno.env.get("GEMINI_THINKING") ?? "low",
  }),
  searchJobs: jsearchClient({ apiKey: () => env("JSEARCH_API_KEY") }),
  ownerPassphrase: () => env("OWNER_PASSPHRASE"),
  jsearchConfigured: () => env("JSEARCH_API_KEY") !== "",
};

Deno.serve((req) => handle(deps, req));
