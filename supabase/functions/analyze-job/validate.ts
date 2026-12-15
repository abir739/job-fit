// Checks the AI's job analysis before it is saved or sent to the app.
// Same rules as JobAnalysis.fromJson in lib/ai/job_analyzer.dart: an
// unknown value is rejected, never guessed. Structured output makes a bad
// answer rare, but a saved bad row would break that history entry, so
// nothing unchecked reaches the database.

import { BLOCKERS } from "./schema.ts";

export type Requirement = {
  name: string;
  type: "must" | "nice";
  match: "strong" | "partial" | "missing";
  evidence: string;
};

export type Analysis = {
  title: string;
  company: string;
  location: string;
  requirements: Requirement[];
  blockers: string[];
  eligibility: "yes" | "unknown";
  reasons: string[];
  cvTips: string[];
};

export type Checked =
  | { ok: true; analysis: Analysis }
  | { ok: false; error: string };

class Invalid extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function text(v: unknown, field: string, max: number, required = true) {
  if (v === undefined && !required) return "";
  if (typeof v !== "string") throw new Invalid(`${field} is not text`);
  const s = v.trim();
  if (required && !s) throw new Invalid(`${field} is empty`);
  if (s.length > max) throw new Invalid(`${field} is too long`);
  return s;
}

function oneOf<T extends string>(v: unknown, field: string, allowed: readonly T[]) {
  if (!allowed.includes(v as T)) {
    // The value itself is not quoted: this message is logged.
    throw new Invalid(`${field} has an unknown value`);
  }
  return v as T;
}

function list(v: unknown, field: string, max: number): unknown[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Invalid(`${field} is not a list`);
  if (v.length > max) throw new Invalid(`${field} has more than ${max} items`);
  return v;
}

/** Allowed values (the same as in schema.json; schema_test.ts checks it). */
export const REQUIREMENT_TYPES = ["must", "nice"] as const;
export const MATCHES = ["strong", "partial", "missing"] as const;
export const ELIGIBILITIES = ["yes", "unknown"] as const;

/** The analysis with known fields only (strings trimmed), or why it is invalid. */
export function validateAnalysis(value: unknown): Checked {
  try {
    if (!isObject(value)) throw new Invalid("answer is not an object");
    const requirements = list(value.requirements, "requirements", 40).map(
      (r, i) => {
        if (!isObject(r)) throw new Invalid(`requirements[${i}] is not an object`);
        return {
          name: text(r.name, `requirements[${i}].name`, 200),
          type: oneOf(r.type, `requirements[${i}].type`, REQUIREMENT_TYPES),
          match: oneOf(r.match, `requirements[${i}].match`, MATCHES),
          evidence: text(r.evidence, `requirements[${i}].evidence`, 500, false),
        };
      },
    );
    return {
      ok: true,
      analysis: {
        title: text(value.title, "title", 200),
        company: text(value.company, "company", 200),
        location: text(value.location, "location", 200, false),
        requirements,
        blockers: [
          ...new Set(
            list(value.blockers, "blockers", BLOCKERS.length).map((b) =>
              oneOf(b, "blockers", BLOCKERS)
            ),
          ),
        ],
        eligibility: oneOf(value.eligibility, "eligibility", ELIGIBILITIES),
        reasons: list(value.reasons, "reasons", 10).map((r, i) =>
          text(r, `reasons[${i}]`, 500)
        ),
        cvTips: list(value.cvTips, "cvTips", 10).map((t, i) =>
          text(t, `cvTips[${i}]`, 500)
        ),
      },
    };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, error: e.message };
    throw e;
  }
}
