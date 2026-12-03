import { expect, it } from "vitest";
import { DecisionsRequestSchema, validateDecisionsResponse } from "./decisions.js";

const input = {
  state: "synthetic",
  questions: { ticket: { type: "noul", instructions: "Needs a ticket?" } },
};
const answers = { ticket: { type: "noul", noul: 0.91 } };

it.each([
  ["openai/gpt-6-luna-decisions", "openai/gpt-6-luna-decisions-20261006"],
  ["google/gemini-decision-1", "google/gemini-decision-1-20261111"],
  ["~typesafe/jev-latest", "typesafe/jev-1.14-20261014"],
])("validates the serving identity of %s", (model, served) => {
  const request = DecisionsRequestSchema.parse({ ...input, model });
  expect(validateDecisionsResponse(request, { model: served, answers }).model).toBe(served);
  for (const wrong of [
    "typesafe/jev-router",
    "unrelated/another-model",
    "openai/gpt-6-luna-decisions-evil",
  ]) {
    expect(() => validateDecisionsResponse(request, { model: wrong, answers })).toThrow();
  }
});
it.each([
  "microsoft/microsoft-decision-1.1",
  "liquid/d1.3-ultra",
  "cloudflare/clairic",
  "typesafe/jev-router",
  "openai/gpt-4o",
  "untrusted/model",
])("rejects IDs outside the supported Decisions families %s", (model) => {
  expect(DecisionsRequestSchema.safeParse({ ...input, model }).success).toBe(false);
});
