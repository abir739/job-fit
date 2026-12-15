// Job search with JSearch (RapidAPI).

import { jsonLog, type Log } from "./log.ts";

// v5 of the API: "/search" was replaced by "/search-v2".
export const JSEARCH_URL = "https://jsearch.p.rapidapi.com/search-v2";
export const JSEARCH_TIMEOUT_MS = 30_000;

// Place typed in the app → JSearch country code (it searches one country at a time).
export const COUNTRY_CODES: Record<string, string> = {
  tunisia: "tn", germany: "de", france: "fr", netherlands: "nl", belgium: "be",
  spain: "es", portugal: "pt", italy: "it", ireland: "ie", poland: "pl",
  austria: "at", switzerland: "ch", sweden: "se", denmark: "dk", norway: "no",
  finland: "fi", luxembourg: "lu", "united kingdom": "gb", uk: "gb",
  qatar: "qa", "united arab emirates": "ae", uae: "ae", dubai: "ae",
  "saudi arabia": "sa", kuwait: "kw", bahrain: "bh", oman: "om",
};

export type FoundJob = {
  title: string;
  company: string;
  location: string;
  url: string;
  posted: string;
  summary: string; // the full ad text, used by "Evaluate"
  why: string;
};

/** One JSearch query → simplified jobs. Rejects with the HTTP status. */
export type SearchJobs = (
  query: string,
  country?: string,
  log?: Log,
) => Promise<FoundJob[]>;

export type JSearchSettings = {
  /** Read on every call, so a changed secret is used at once. */
  apiKey: () => string;
  /** Replaced in tests. */
  fetch?: typeof fetch;
};

function field(value: unknown, key: string): unknown {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/**
 * The list of jobs in a JSearch answer. v5 puts it inside data (next to
 * data.cursor); older versions used data itself. Field names checked loosely
 * on purpose.
 */
export function jobList(body: unknown): Record<string, unknown>[] {
  const data = field(body, "data");
  return ([data, field(data, "jobs"), field(data, "data"), field(body, "jobs")]
    .find(Array.isArray) ?? []) as Record<string, unknown>[];
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function toFoundJob(j: Record<string, unknown>): FoundJob {
  const place = str(j.job_location) ||
    [j.job_city, j.job_country].map(str).filter(Boolean).join(", ");
  const date = str(j.job_posted_at_datetime_utc).slice(0, 10);
  return {
    title: str(j.job_title),
    company: str(j.employer_name),
    location: [j.job_is_remote ? "Remote" : "", place]
      .filter(Boolean).join(" · "),
    url: str(j.job_apply_link) || str(j.job_google_link),
    posted: str(j.job_posted_human_readable) || date,
    summary: str(j.job_description).slice(0, 8000),
    why: "",
  };
}

export function jsearchClient(settings: JSearchSettings): SearchJobs {
  const doFetch = settings.fetch ?? fetch;
  return async (query, country, log = jsonLog()) => {
    const params = new URLSearchParams({
      query,
      num_pages: "1",
      date_posted: "month",
    });
    if (country) params.set("country", country);
    const res = await doFetch(`${JSEARCH_URL}?${params}`, {
      headers: {
        "X-RapidAPI-Key": settings.apiKey(),
        "X-RapidAPI-Host": "jsearch.p.rapidapi.com",
      },
      signal: AbortSignal.timeout(JSEARCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      log("warn", "search_error", {
        query,
        status: res.status,
        detail: (await res.text()).slice(0, 300),
      });
      throw res.status;
    }
    const body = await res.json();
    const list = jobList(body);
    if (list.length === 0) {
      // An unexpected answer shape shows up here (the query is my search
      // words, not personal data).
      log("info", "search_empty", {
        query,
        answer: JSON.stringify(body).slice(0, 300),
      });
    }
    return list.map(toFoundJob).filter((j) => j.title && j.company);
  };
}

/**
 * One list per search → one list that takes turns: 1st ad of each search,
 * then 2nd of each… So the cap in uniqueJobs does not drop the last searches
 * (e.g. the 4th country of "qatar, dubai, netherlands, germany").
 */
export function takeTurns(lists: FoundJob[][]): FoundJob[] {
  const longest = Math.max(0, ...lists.map((l) => l.length));
  const mixed: FoundJob[] = [];
  for (let i = 0; i < longest; i++) {
    for (const list of lists) if (i < list.length) mixed.push(list[i]);
  }
  return mixed;
}

/** Same ad from two searches → keep one. At most 30. */
export function uniqueJobs(found: FoundJob[]): FoundJob[] {
  const seen = new Set<string>();
  return found.filter((j) => {
    const key = `${j.title}|${j.company}`.toLowerCase();
    return !seen.has(key) && seen.add(key);
  }).slice(0, 30);
}
