// Only the owner may use the server: every request must send the passphrase
// (secret OWNER_PASSPHRASE) in the "x-owner-key" header.
// No secret set (or too short) → everything is refused.

export const MIN_PASSPHRASE_CHARS = 12;

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
}

/** True when `given` (the x-owner-key header) equals `secret`. */
export async function isOwner(given: string, secret: string): Promise<boolean> {
  if (secret.length < MIN_PASSPHRASE_CHARS) return false;
  // Compare hashes byte by byte without stopping early, so the time taken
  // does not reveal how much of the guess was right.
  const [a, b] = await Promise.all([sha256(secret), sha256(given)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
