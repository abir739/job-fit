// Rate limits, counted in Postgres (function take_token, see
// supabase/migrations). Each limit is a bucket: at most `max` tokens per
// window of `windowSeconds`. Counts live in the database, so they hold
// across function instances and restarts.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { json } from "./http.ts";

/**
 * Takes `cost` tokens from a bucket (cost 0 only looks).
 * Resolves to the seconds to wait before the bucket has room again: 0 = go on.
 */
export type TakeToken = (
  bucket: string,
  max: number,
  windowSeconds: number,
  cost?: number,
) => Promise<number>;

/** The real counter: one call to the take_token SQL function. */
export function dbTakeToken(db: SupabaseClient): TakeToken {
  return async (bucket, max, windowSeconds, cost = 1) => {
    const { data, error } = await db.rpc("take_token", {
      p_bucket: bucket,
      p_max: max,
      p_window_seconds: windowSeconds,
      p_cost: cost,
    });
    if (error) throw new Error(error.message ?? String(error));
    return Number(data ?? 0);
  };
}

/** Limits that do not depend on secrets. */
export const AUTH_FAILS_PER_IP = { max: 10, windowSeconds: 15 * 60 };
export const AUTH_FAILS_ALL = { max: 50, windowSeconds: 60 * 60 };
export const DAY = 24 * 60 * 60;

/** Daily caps, from the secrets AI_DAILY_LIMIT and JSEARCH_DAILY_LIMIT. */
export const DEFAULT_AI_PER_DAY = 150;
export const DEFAULT_SEARCHES_PER_DAY = 20;

/** A positive whole number from a secret, else the default. */
export function limitFrom(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** 429 with Retry-After, so the app can say when to try again. */
export function tooMany(message: string, waitSeconds: number): Response {
  const res = json({ error: message, retryAfter: waitSeconds }, 429);
  res.headers.set("Retry-After", String(waitSeconds));
  return res;
}

/**
 * The client's IP, hashed: buckets and logs never hold the address itself.
 * Supabase puts the caller's address first in x-forwarded-for.
 */
export async function clientId(req: Request): Promise<string> {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() ||
    "unknown";
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip)),
  );
  return Array.from(hash.slice(0, 8), (b) => b.toString(16).padStart(2, "0"))
    .join("");
}
