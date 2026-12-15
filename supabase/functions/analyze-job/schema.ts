// Allowed values, and the schemas of the AI's answers (Gemini structured output).

// Same names as the Dart enum JobStatus in lib/history/history.dart.
export const JOB_STATUSES = ["saved", "applied", "interview", "rejected", "offer"];

// What the AI must return, in one file (schema.json) shared with the eval
// suite and the Dart tests. Its enums use the names of the Dart enums in
// lib/scoring/fit_score.dart; test/evals/schema_contract_test.dart checks it.
import schema from "./schema.json" with { type: "json" };

export const RESPONSE_SCHEMA = schema;

export const BLOCKERS: string[] = schema.properties.blockers.items.enum;

export const RANK_SCHEMA = {
  type: "object",
  properties: {
    picks: {
      type: "array",
      items: {
        type: "object",
        properties: { index: { type: "integer" }, why: { type: "string" } },
        required: ["index", "why"],
      },
    },
  },
  required: ["picks"],
};
