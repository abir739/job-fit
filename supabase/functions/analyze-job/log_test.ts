import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { handle } from "./app.ts";
import { json } from "./http.ts";
import { errorText, jsonLog } from "./log.ts";
import {
  deps,
  fakeDb,
  fakeGemini,
  fakeSearch,
  job,
  logLines,
  methods,
  PASSPHRASE,
  type Query,
  request,
} from "./test_helpers.ts";

const JOB_TEXT = "Unique job ad text 7d3f: Flutter role at Northwind";
const PROFILE = "Unique CV text 91ac: five years of Flutter";

const analysis = {
  title: "Flutter Developer",
  company: "Northwind",
  requirements: [],
  eligibility: "yes",
};

/** A database with settings; `failWrites` makes inserts and updates fail. */
function db(failWrites = false) {
  return fakeDb((q: Query) => {
    if (q.table === "private_settings") {
      return {
        data: [
          { key: "instructions", value: "MY RULES" },
          { key: "profile", value: PROFILE },
        ],
      };
    }
    const m = methods(q);
    if (m.includes("insert") || m.includes("update")) {
      return failWrites ? { error: { message: "db down" } } : { data: { id: 7 } };
    }
    if (m.includes("maybeSingle")) return { data: { job_text: JOB_TEXT } };
    return { data: [] };
  }).db;
}

Deno.test("jsonLog writes one JSON object per line", () => {
  const out: string[] = [];
  jsonLog({ requestId: "r1" }, (line) => out.push(line))("info", "hello", {
    n: 1,
  });
  assertEquals(out.length, 1);
  assertEquals(JSON.parse(out[0]), {
    level: "info",
    event: "hello",
    requestId: "r1",
    n: 1,
  });
});

Deno.test("errorText reads errors, Supabase error objects and plain values", () => {
  assertEquals(errorText(new Error("boom")), "boom");
  assertEquals(errorText({ message: "db down", code: "500" }), "db down");
  assertEquals(errorText(503), "503");
});

Deno.test("evaluate → one request line: route, status, time, model", async () => {
  const log = logLines();
  const res = await handle(
    deps({
      db: db(),
      askGemini: fakeGemini([JSON.stringify(analysis)]).askGemini,
      writeLog: log.writeLog,
    }),
    request("POST", { jobText: JOB_TEXT }),
  );
  assertEquals(res.status, 200);

  assertEquals(log.lines.length, 1);
  const [line] = log.lines;
  assertEquals(line.level, "info");
  assertEquals(line.event, "request");
  assertEquals(line.route, "evaluate");
  assertEquals(line.status, 200);
  assertEquals(line.model, "fake-model");
  assertEquals(line.aiMs, 3);
  assert(typeof line.ms === "number" && line.ms >= 0);
  assertMatch(String(line.requestId), /^[0-9a-f-]{36}$/);
});

Deno.test("each route is named; failures are warn (4xx) or error (5xx)", async () => {
  const cases: [Request, string, number, string][] = [
    [request("GET", undefined, "wrong passphrase!!"), "auth", 401, "warn"],
    [request("GET"), "history", 200, "info"],
    [request("PATCH", { id: 1, status: "applied" }), "status", 200, "info"],
    [request("DELETE", { id: 1 }), "delete", 200, "info"],
    [request("POST", { coverLetterFor: "x" }), "cover_letter", 400, "warn"],
    [request("POST", { findJobs: "" }), "find_jobs", 200, "info"],
    [request("POST", { jobText: "" }), "evaluate", 400, "warn"],
    [request("PUT", {}), "put", 405, "warn"],
  ];
  for (const [req, route, status, level] of cases) {
    const log = logLines();
    const res = await handle(deps({ db: db(), writeLog: log.writeLog }), req);
    await res.body?.cancel();
    assertEquals(res.status, status, route);
    const line = log.lines.at(-1)!;
    assertEquals([line.route, line.status, line.level], [route, status, level]);
  }
});

Deno.test("an error line has the same request id as its request line", async () => {
  const log = logLines();
  const res = await handle(
    deps({
      db: db(true),
      askGemini: fakeGemini([JSON.stringify(analysis)]).askGemini,
      writeLog: log.writeLog,
    }),
    request("POST", { jobText: JOB_TEXT }),
  );
  await res.body?.cancel();

  const failed = log.lines.find((l) => l.event === "history_save_failed")!;
  const summary = log.lines.find((l) => l.event === "request")!;
  assertEquals(failed.level, "error");
  assertEquals(failed.error, "db down");
  assertEquals(failed.requestId, summary.requestId);
});

Deno.test("no log line ever holds the job text, the CV or the passphrase", async () => {
  const log = logLines();
  const run = async (
    req: Request,
    answers: (string | Response)[],
    failWrites = false,
  ) => {
    const res = await handle(
      deps({
        db: db(failWrites),
        askGemini: fakeGemini(answers).askGemini,
        searchJobs: fakeSearch(() => [job("Flutter Dev", "Northwind")])
          .searchJobs,
        writeLog: log.writeLog,
      }),
      req,
    );
    await res.body?.cancel();
  };

  await run(request("POST", { jobText: JOB_TEXT }), [JSON.stringify(analysis)]);
  await run(request("POST", { jobText: JOB_TEXT }), [JSON.stringify(analysis)], true);
  // Unreadable AI answers that quote the job: only their size is logged.
  await run(request("POST", { jobText: JOB_TEXT }), [`Sure: ${JOB_TEXT} {`]);
  await run(request("POST", { findJobs: "" }), [`not json ${PROFILE}`]);
  await run(request("POST", { coverLetterFor: 7 }), [`Dear team, ${PROFILE}`], true);
  await run(request("POST", { jobText: JOB_TEXT }), [json({ error: "busy" }, 502)]);
  await run(request("GET", undefined, `${PASSPHRASE}!`), []);

  const all = log.raw.join("\n");
  assert(log.raw.length >= 9, `only ${log.raw.length} lines`);
  for (const secret of [JOB_TEXT, PROFILE, PASSPHRASE, "MY RULES"]) {
    assert(!all.includes(secret), `a log line contains "${secret}"`);
  }
});
