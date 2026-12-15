// JSON responses with CORS headers.

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-owner-key",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
};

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
