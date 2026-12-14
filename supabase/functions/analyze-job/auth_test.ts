import { assertEquals } from "jsr:@std/assert@1";
import { isOwner, MIN_PASSPHRASE_CHARS } from "./auth.ts";

const secret = "correct horse battery staple";

Deno.test("right passphrase → owner", async () => {
  assertEquals(await isOwner(secret, secret), true);
});

Deno.test("wrong, empty or almost-right passphrase → refused", async () => {
  assertEquals(await isOwner("wrong", secret), false);
  assertEquals(await isOwner("", secret), false);
  assertEquals(await isOwner(secret.slice(0, -1), secret), false);
  assertEquals(await isOwner(`${secret} `, secret), false);
});

Deno.test("secret not set or too short → everything refused", async () => {
  assertEquals(await isOwner("", ""), false);
  const short = "x".repeat(MIN_PASSPHRASE_CHARS - 1);
  assertEquals(await isOwner(short, short), false);
  const minimum = "x".repeat(MIN_PASSPHRASE_CHARS);
  assertEquals(await isOwner(minimum, minimum), true);
});
