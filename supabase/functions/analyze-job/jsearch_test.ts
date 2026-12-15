import { assertEquals } from "jsr:@std/assert@1";
import {
  jobList,
  jsearchClient,
  takeTurns,
  toFoundJob,
  uniqueJobs,
} from "./jsearch.ts";
import { job } from "./test_helpers.ts";

const ad = {
  job_title: " Flutter Developer ",
  employer_name: "Acme",
  job_is_remote: true,
  job_location: "Berlin, Germany",
  job_apply_link: "https://acme.example/apply",
  job_posted_human_readable: "3 days ago",
  job_description: "Build apps.",
};

Deno.test("job list found in every known answer shape", () => {
  assertEquals(jobList({ data: [ad] }).length, 1); // older versions
  assertEquals(jobList({ data: { jobs: [ad], cursor: "x" } }).length, 1); // v5
  assertEquals(jobList({ data: { data: [ad] } }).length, 1);
  assertEquals(jobList({ jobs: [ad] }).length, 1);
  assertEquals(jobList({ status: "OK" }), []);
  assertEquals(jobList(null), []);
  assertEquals(jobList("not json"), []);
});

Deno.test("ad → found job: trimmed fields, remote flag, apply link", () => {
  assertEquals(toFoundJob(ad), {
    title: "Flutter Developer",
    company: "Acme",
    location: "Remote · Berlin, Germany",
    url: "https://acme.example/apply",
    posted: "3 days ago",
    summary: "Build apps.",
    why: "",
  });
});

Deno.test("missing fields fall back: city + country, Google link, posting date", () => {
  const found = toFoundJob({
    job_title: "Mobile Engineer",
    employer_name: "Beta",
    job_city: "Tunis",
    job_country: "TN",
    job_google_link: "https://google.example/job",
    job_posted_at_datetime_utc: "2026-12-01T08:00:00.000Z",
    job_description: 42, // wrong type → treated as empty
  });
  assertEquals(found.location, "Tunis, TN");
  assertEquals(found.url, "https://google.example/job");
  assertEquals(found.posted, "2026-12-01");
  assertEquals(found.summary, "");
});

Deno.test("very long ad text is cut to 8000 characters", () => {
  const found = toFoundJob({ ...ad, job_description: "x".repeat(9000) });
  assertEquals(found.summary.length, 8000);
});

Deno.test("same title + company twice (any case) → kept once; at most 30", () => {
  const jobs = [
    job("Flutter Dev", "Acme"),
    job("FLUTTER DEV", "acme"),
    job("Flutter Dev", "Other"),
  ];
  assertEquals(uniqueJobs(jobs).map((j) => j.company), ["Acme", "Other"]);
  const many = Array.from({ length: 40 }, (_, i) => job(`Job ${i}`, "Acme"));
  assertEquals(uniqueJobs(many).length, 30);
});

Deno.test("takeTurns: 1st of each search, then 2nd of each…; uneven lists", () => {
  const a = [job("A1", "x"), job("A2", "x"), job("A3", "x")];
  const b = [job("B1", "x")];
  const c = [job("C1", "x"), job("C2", "x")];
  assertEquals(
    takeTurns([a, [], b, c]).map((j) => j.title),
    ["A1", "B1", "C1", "A2", "C2", "A3"],
  );
  assertEquals(takeTurns([]), []);
});

// The client sets a 30 s AbortSignal.timeout() on each request, which
// outlives the call by design, so the op sanitizer is off here.
Deno.test({
  name: "client: query, country and key sent; incomplete jobs dropped",
  sanitizeOps: false,
  fn: async () => {
    const requests: { url: URL; headers: Headers }[] = [];
    const fetchFn = (input: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: new URL(String(input)), headers: new Headers(init?.headers) });
      return Promise.resolve(Response.json({
        data: { jobs: [ad, { job_title: "No company" }] },
      }));
    };
    const search = jsearchClient({
      apiKey: () => "rapid-key",
      fetch: fetchFn as typeof fetch,
    });

    const jobs = await search("flutter developer in Germany", "de");

    assertEquals(jobs.map((j) => j.title), ["Flutter Developer"]);
    const { url, headers } = requests[0];
    assertEquals(url.pathname, "/search-v2");
    assertEquals(url.searchParams.get("query"), "flutter developer in Germany");
    assertEquals(url.searchParams.get("country"), "de");
    assertEquals(url.searchParams.get("date_posted"), "month");
    assertEquals(headers.get("X-RapidAPI-Key"), "rapid-key");
  },
});

Deno.test({
  name: "client: no country → no country parameter",
  sanitizeOps: false,
  fn: async () => {
    let url = new URL("http://unset");
    const fetchFn = (input: string | URL | Request) => {
      url = new URL(String(input));
      return Promise.resolve(Response.json({ data: [] }));
    };
    await jsearchClient({ apiKey: () => "k", fetch: fetchFn as typeof fetch })(
      "remote flutter developer",
    );
    assertEquals(url.searchParams.has("country"), false);
  },
});

Deno.test({
  name: "client: HTTP error → rejects with the status",
  sanitizeOps: false,
  fn: async () => {
    const fetchFn = () =>
      Promise.resolve(new Response("quota exceeded", { status: 429 }));
    const search = jsearchClient({ apiKey: () => "k", fetch: fetchFn as typeof fetch });
    const error = await search("flutter").then(() => "no error", (e) => e);
    assertEquals(error, 429);
  },
});
