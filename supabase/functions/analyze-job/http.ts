// JSON responses and CORS headers.

/** CORS headers sent on every answer (the allowed origin is set per request). */
export const cors = {
  "Access-Control-Allow-Headers": "content-type, x-owner-key",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
};

/**
 * The Access-Control-Allow-Origin value for a request's Origin header.
 * No allowlist → "*" (any site). Else the origin itself if listed, or null:
 * then the header is left out and the browser does not let the page read
 * the answer. Apps without a browser (Android) send no Origin at all.
 */
export function allowedOrigin(
  origin: string | null,
  allowlist: string[],
): string | null {
  if (allowlist.length === 0) return "*";
  return origin !== null && allowlist.includes(origin) ? origin : null;
}

/** The ALLOWED_ORIGINS secret: comma-separated, e.g. https://me.github.io */
export function parseOrigins(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

/** Largest request body accepted. A job ad is at most 20,000 characters. */
export const MAX_BODY_BYTES = 64 * 1024;

/**
 * Reads a JSON body without ever holding more than `maxBytes` of it.
 * Returns the value, or the error Response to send (413 too large, 400 bad JSON).
 */
export async function readJson(
  req: Request,
  maxBytes = MAX_BODY_BYTES,
): Promise<{ value: unknown } | { error: Response }> {
  const tooLarge = () => ({
    error: json({ error: `Request body over ${maxBytes} bytes` }, 413),
  });
  if (Number(req.headers.get("content-length") ?? 0) > maxBytes) {
    await req.body?.cancel();
    return tooLarge();
  }
  // The header can be missing or wrong: count the bytes as they arrive.
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) {
    const reader = req.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel();
        return tooLarge();
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.length;
  }
  try {
    return { value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { error: json({ error: "Body must be JSON" }, 400) };
  }
}
