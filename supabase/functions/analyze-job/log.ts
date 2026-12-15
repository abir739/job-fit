// Structured logs: one JSON object per line, so the Supabase log explorer
// can filter by field (requestId, route, status, model...).
// Never log job text, the CV, prompts or the passphrase: only ids, names,
// sizes, statuses and timings.

export type Level = "info" | "warn" | "error";
export type Log = (
  level: Level,
  event: string,
  fields?: Record<string, unknown>,
) => void;

/** Writes `{ level, event, ...base, ...fields }` as one line. */
export function jsonLog(
  base: Record<string, unknown> = {},
  write: (line: string) => void = console.log,
): Log {
  return (level, event, fields = {}) =>
    write(JSON.stringify({ level, event, ...base, ...fields }));
}

/** A readable message for any thrown value or Supabase error object. */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}
