import { assertEquals } from "jsr:@std/assert@1";
import { BLOCKERS, RESPONSE_SCHEMA } from "./schema.ts";
import { ELIGIBILITIES, MATCHES, REQUIREMENT_TYPES } from "./validate.ts";

// schema.json is what Gemini must follow; validate.ts checks the answers.
// They must allow exactly the same values.
Deno.test("schema.json and the validator allow the same values", () => {
  const p = RESPONSE_SCHEMA.properties;
  const item = p.requirements.items.properties;
  assertEquals(item.type.enum, [...REQUIREMENT_TYPES]);
  assertEquals(item.match.enum, [...MATCHES]);
  assertEquals(p.eligibility.enum, [...ELIGIBILITIES]);
  assertEquals(p.blockers.items.enum, BLOCKERS);
  assertEquals(BLOCKERS.length, 7);
});
