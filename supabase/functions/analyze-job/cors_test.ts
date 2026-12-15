import { assertEquals } from "jsr:@std/assert@1";
import { handle } from "./app.ts";
import { allowedOrigin, parseOrigins } from "./http.ts";
import { deps, fakeTokens, logLines, request } from "./test_helpers.ts";

const SITE = "https://abir739.github.io";

/** A request as a browser page on `origin` sends it (null = no browser). */
function fromSite(origin: string | null, method = "GET", key?: string) {
  const base = request(method, undefined, key);
  const headers = new Headers(base.headers);
  if (origin !== null) headers.set("Origin", origin);
  return new Request(base, { headers });
}

Deno.test("parseOrigins: comma-separated, trimmed, no trailing slash", () => {
  assertEquals(parseOrigins(undefined), []);
  assertEquals(parseOrigins(""), []);
  assertEquals(
    parseOrigins(` ${SITE}/ , http://localhost:8080,,`),
    [SITE, "http://localhost:8080"],
  );
});

Deno.test("allowedOrigin: no list → *; listed → itself; else none", () => {
  assertEquals(allowedOrigin("https://evil.example", []), "*");
  assertEquals(allowedOrigin(null, []), "*");
  assertEquals(allowedOrigin(SITE, [SITE]), SITE);
  assertEquals(allowedOrigin("https://evil.example", [SITE]), null);
  assertEquals(allowedOrigin(null, [SITE]), null);
});

Deno.test("no allowlist → any site, as before", async () => {
  const res = await handle(deps(), fromSite("https://other.example"));
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("Access-Control-Allow-Origin"), "*");
  assertEquals(res.headers.get("Vary"), null);
  await res.body?.cancel();
});

Deno.test("allowlist: my site → its origin echoed, with Vary", async () => {
  const d = deps({ allowedOrigins: () => [SITE] });
  for (const method of ["OPTIONS", "GET"]) {
    const res = await handle(d, fromSite(SITE, method));
    assertEquals(res.status, 200, method);
    assertEquals(res.headers.get("Access-Control-Allow-Origin"), SITE);
    assertEquals(res.headers.get("Vary"), "Origin");
    await res.body?.cancel();
  }
});

Deno.test("allowlist: another site → 403 before the passphrase, no tries used", async () => {
  const tokens = fakeTokens();
  const { lines, writeLog } = logLines();
  const d = deps({
    allowedOrigins: () => [SITE],
    takeToken: tokens.takeToken,
    writeLog,
  });
  const res = await handle(d, fromSite("https://evil.example", "GET", "guess"));
  assertEquals(res.status, 403);
  assertEquals(res.headers.get("Access-Control-Allow-Origin"), null);
  assertEquals(await res.json(), { error: "Origin not allowed" });
  assertEquals(tokens.calls, []);
  assertEquals(lines.at(-1)?.route, "origin");

  // Its preflight gets no allow header, so the browser stops there.
  const pre = await handle(d, fromSite("https://evil.example", "OPTIONS"));
  assertEquals(pre.headers.get("Access-Control-Allow-Origin"), null);
  await pre.body?.cancel();
});

Deno.test("allowlist: no Origin (Android app, scripts) → served, passphrase still required", async () => {
  const d = deps({ allowedOrigins: () => [SITE] });
  const ok = await handle(d, fromSite(null));
  assertEquals(ok.status, 200);
  assertEquals(ok.headers.get("Access-Control-Allow-Origin"), null);
  await ok.body?.cancel();

  const wrong = await handle(d, fromSite(null, "GET", "wrong guess!!"));
  assertEquals(wrong.status, 401);
  await wrong.body?.cancel();
});
