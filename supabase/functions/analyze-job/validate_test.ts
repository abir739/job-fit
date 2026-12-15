import { assert, assertEquals } from "jsr:@std/assert@1";
import { type Analysis, validateAnalysis } from "./validate.ts";

const good: Analysis = {
  title: "Flutter Developer",
  company: "Acme",
  location: "Remote",
  requirements: [
    { name: "Flutter", type: "must", match: "strong", evidence: "3 years" },
    { name: "Kotlin", type: "nice", match: "missing", evidence: "" },
  ],
  blockers: ["tooSenior"],
  eligibility: "unknown",
  reasons: ["Good match"],
  cvTips: ["Add Riverpod"],
};

const errorOf = (value: unknown) => {
  const checked = validateAnalysis(value);
  assert(!checked.ok, "expected invalid");
  return checked.error;
};

Deno.test("a valid answer passes, unchanged", () => {
  assertEquals(validateAnalysis(good), { ok: true, analysis: good });
});

Deno.test("strings are trimmed, unknown keys dropped, optional lists default to []", () => {
  const checked = validateAnalysis({
    title: "  Flutter Developer ",
    company: "Acme",
    requirements: [{ name: " Dart ", type: "must", match: "partial" }],
    eligibility: "yes",
    secret: "dropped",
  });
  assert(checked.ok);
  assertEquals(checked.analysis, {
    title: "Flutter Developer",
    company: "Acme",
    location: "",
    requirements: [
      { name: "Dart", type: "must", match: "partial", evidence: "" },
    ],
    blockers: [],
    eligibility: "yes",
    reasons: [],
    cvTips: [],
  });
});

Deno.test("the same blocker twice is kept once", () => {
  const checked = validateAnalysis({ ...good, blockers: ["tooSenior", "tooSenior"] });
  assert(checked.ok);
  assertEquals(checked.analysis.blockers, ["tooSenior"]);
});

Deno.test("unknown values are rejected, never guessed (same as the app)", () => {
  assertEquals(errorOf({ ...good, eligibility: "maybe" }), "eligibility has an unknown value");
  assertEquals(errorOf({ ...good, blockers: ["somethingNew"] }), "blockers has an unknown value");
  assertEquals(
    errorOf({ ...good, requirements: [{ ...good.requirements[0], match: "great" }] }),
    "requirements[0].match has an unknown value",
  );
  assertEquals(
    errorOf({ ...good, requirements: [{ ...good.requirements[0], type: "optional" }] }),
    "requirements[0].type has an unknown value",
  );
});

Deno.test("missing, empty or wrong-type fields are rejected", () => {
  for (
    const [value, error] of [
      [null, "answer is not an object"],
      [[good], "answer is not an object"],
      [{ ...good, title: undefined }, "title is not text"],
      [{ ...good, company: "   " }, "company is empty"],
      [{ ...good, requirements: "Flutter" }, "requirements is not a list"],
      [{ ...good, requirements: [42] }, "requirements[0] is not an object"],
      [{ ...good, reasons: [1] }, "reasons[0] is not text"],
    ] as const
  ) {
    assertEquals(errorOf(value), error);
  }
});

Deno.test("sizes are bounded", () => {
  assertEquals(errorOf({ ...good, title: "x".repeat(201) }), "title is too long");
  assertEquals(
    errorOf({ ...good, cvTips: Array(11).fill("tip") }),
    "cvTips has more than 10 items",
  );
});

Deno.test("an error never quotes the bad value (errors are logged)", () => {
  const error = errorOf({ ...good, eligibility: "JOB TEXT 123" });
  assert(!error.includes("JOB TEXT"), error);
});
