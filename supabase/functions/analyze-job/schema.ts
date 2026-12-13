// What the AI must return (Gemini structured output), and allowed values.

// Same names as the Dart enum JobStatus in lib/history/history.dart.
export const JOB_STATUSES = ["saved", "applied", "interview", "rejected", "offer"];

// Same names as the Dart enums in lib/scoring/fit_score.dart.
export const BLOCKERS = [
  "notMobileRole",
  "tooSenior",
  "locationNotAllowed",
  "noSponsorship",
  "remoteRegionExcluded",
  "unsupportedLanguage",
  "mainFrameworkMissing",
];

export const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    company: { type: "string" },
    location: {
      type: "string",
      description: "Remote / Hybrid / Onsite + country, as written in the ad",
    },
    requirements: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          type: { type: "string", enum: ["must", "nice"] },
          match: { type: "string", enum: ["strong", "partial", "missing"] },
          evidence: {
            type: "string",
            description: "Short proof from my profile, or why it is missing",
          },
        },
        required: ["name", "type", "match", "evidence"],
      },
    },
    blockers: { type: "array", items: { type: "string", enum: BLOCKERS } },
    eligibility: {
      type: "string",
      enum: ["yes", "unknown"],
      description:
        "Follow the 'location compatible' rule in the instructions exactly; when in doubt: unknown",
    },
    reasons: {
      type: "array",
      items: { type: "string" },
      description: "Max 3 short bullets explaining the fit",
    },
    cvTips: {
      type: "array",
      items: { type: "string" },
      description:
        "Max 4 short, concrete tips to adapt my CV for THIS job: keywords from the ad to add, true experience from my profile to highlight, gaps to mention. Never invent experience.",
    },
  },
  required: [
    "title",
    "company",
    "location",
    "requirements",
    "blockers",
    "eligibility",
    "reasons",
    "cvTips",
  ],
};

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
