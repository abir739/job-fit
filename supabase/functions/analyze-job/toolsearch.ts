// Find jobs with function calling: the model chooses the searches, code runs
// them. This is NOT an agent: code owns the loop and every limit.
// - at most MAX_ROUNDS model turns and MAX_SEARCHES searches;
// - one tool, search_jobs; its arguments are checked, a bad call is refused
//   with the reason sent back to the model;
// - the model sees short results only (title, company, location);
// - the final pick is the separate ranking call, which can only choose ads
//   that code fetched.
// Any failure returns null, and Find jobs uses its fixed searches instead.

import type { AskOptions, AskTurn, Content, Part } from "./gemini.ts";
import {
  COUNTRY_CODES,
  type FoundJob,
  type SearchJobs,
  takeTurns,
} from "./jsearch.ts";
import type { Log } from "./log.ts";

export const MAX_ROUNDS = 2;
export const MAX_SEARCHES = 4;
export const MAX_QUERY_CHARS = 80;

const COUNTRIES = new Set(Object.values(COUNTRY_CODES));

export const SEARCH_TOOL = {
  functionDeclarations: [{
    name: "search_jobs",
    description:
      "Searches open job ads. Returns up to 10 short results (title, company, location).",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            `Search words in English, at most ${MAX_QUERY_CHARS} characters, e.g. "Kotlin Android developer Germany".`,
        },
        country: {
          type: "string",
          description: `Optional two-letter country code, one of: ${
            [...COUNTRIES].join(", ")
          }.`,
        },
        remote: {
          type: "boolean",
          description: "True to look for remote jobs only.",
        },
      },
      required: ["query"],
    },
  }],
};

export type SearchArgs = { query: string; country?: string; remote: boolean };

/** The checked arguments of a search_jobs call, or why they are refused. */
export function checkSearchArgs(args: unknown): SearchArgs | string {
  if (typeof args !== "object" || args === null) return "arguments missing";
  const { query, country, remote } = args as Record<string, unknown>;
  if (typeof query !== "string" || !query.trim()) return "query is required";
  if (query.trim().length > MAX_QUERY_CHARS) {
    return `query is over ${MAX_QUERY_CHARS} characters`;
  }
  if (country !== undefined && country !== null && country !== "") {
    if (typeof country !== "string" || !COUNTRIES.has(country.toLowerCase())) {
      return "country is not in the list";
    }
  }
  if (remote !== undefined && typeof remote !== "boolean") {
    return "remote must be true or false";
  }
  return {
    query: query.trim(),
    country: typeof country === "string" && country
      ? country.toLowerCase()
      : undefined,
    remote: remote === true,
  };
}

/** How a search is shown in the app ("Searched: ..."). */
export const searchLabel = (a: SearchArgs) =>
  a.query + (a.country ? ` (${a.country.toUpperCase()})` : "") +
  (a.remote ? " · remote" : "");

export type ToolSearchDeps = {
  askTurn: AskTurn;
  searchJobs: SearchJobs;
  /** Takes one search from the daily cap: false = cap reached. */
  takeSearch: () => Promise<boolean>;
  log: Log;
  /** Options for every model turn (log, model reporting). */
  ai: AskOptions;
};

export type ToolSearchResult = { found: FoundJob[]; searches: string[] };

/**
 * Lets the model choose and run up to MAX_SEARCHES searches.
 * Returns the jobs found and the searches run, or null if nothing was searched.
 */
export async function chooseAndSearch(
  deps: ToolSearchDeps,
  system: string,
  place: string,
): Promise<ToolSearchResult | null> {
  const contents: Content[] = [{
    role: "user",
    parts: [{
      text: place
        ? `Place I asked for: ${place}`
        : "No place given: look in Tunisia and for remote roles.",
    }],
  }];
  const found: FoundJob[][] = []; // one list per search
  const searches: string[] = [];
  let model: string | undefined;
  let refused = 0;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const turn = await deps.askTurn(system, contents, {}, {
      ...deps.ai,
      tools: [SEARCH_TOOL],
      // After the first turn, stay on the model whose signatures we hold.
      ...(model ? { model } : {}),
    });
    if (turn instanceof Response) {
      deps.log("warn", "tool_search_ai_failed", {
        round,
        status: turn.status,
      });
      break;
    }
    model = turn.model;
    const calls = turn.content.parts.filter((p) => p.functionCall);
    if (calls.length === 0) break;

    // The model's turn goes back as it came: thought signatures included.
    contents.push(turn.content);
    const answers: Part[] = [];
    for (const part of calls) {
      const call = part.functionCall as { name?: string; args?: unknown };
      const name = String(call.name ?? "");
      const answer = await runCall(deps, name, call.args, found, searches);
      if ("error" in answer) refused++;
      answers.push({ functionResponse: { name, response: answer } });
    }
    contents.push({ role: "user", parts: answers });
  }

  deps.log("info", "tool_search", {
    rounds: contents.filter((c) => c.role === "model").length,
    searches: searches.length,
    refused,
    jobs: found.flat().length,
  });
  return searches.length > 0 ? { found: takeTurns(found), searches } : null;
}

async function runCall(
  deps: ToolSearchDeps,
  name: string,
  rawArgs: unknown,
  found: FoundJob[][],
  searches: string[],
): Promise<Record<string, unknown>> {
  if (name !== "search_jobs") return { error: `Unknown tool: ${name}` };
  if (searches.length >= MAX_SEARCHES) {
    return { error: `Search limit reached (${MAX_SEARCHES})` };
  }
  const args = checkSearchArgs(rawArgs);
  if (typeof args === "string") return { error: args };
  if (!(await deps.takeSearch())) {
    return { error: "Daily search limit reached" };
  }

  const query = args.remote && !/\bremote\b/i.test(args.query)
    ? `remote ${args.query}`
    : args.query;
  searches.push(searchLabel(args));
  try {
    const jobs = await deps.searchJobs(query, args.country, deps.log);
    found.push(jobs);
    // Short results only: enough to decide on more searches.
    return {
      count: jobs.length,
      results: jobs.slice(0, 10).map((j) => ({
        title: j.title,
        company: j.company,
        location: j.location,
      })),
    };
  } catch (status) {
    return { error: `Search failed (${status})` };
  }
}
