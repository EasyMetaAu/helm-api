import { z } from "zod";

// Public Decisions models. A bare ID uses the existing native provider connection.
// OpenRouter's versioned catalog IDs and Jev's existing pinned IDs remain explicit.
export const JevModelSchema = z.enum([
  "~typesafe/jev-latest",
  "typesafe/jev-1.14",
  "typesafe/jev-1.14-20261014",
  "typesafe/jev-1.13",
  "typesafe/jev-1.13-20260917",
]);

export const JEV_DECISION_LANE = "jev-decision";
export const PinnedJevModelSchema = JevModelSchema.extract([
  "typesafe/jev-1.14-20261014",
  "typesafe/jev-1.13-20260917",
]);

export const DecisionModelSchema = z.enum([
  ...JevModelSchema.options,
  "gpt-6-luna",
  "gemini-decision-1",
  "openai/gpt-6-luna-decisions",
  "google/gemini-decision-1",
]);

export function decisionsProvider(model: string): "openai" | "google" | "openrouter" {
  if (model === "gpt-6-luna") return "openai";
  if (model === "gemini-decision-1") return "google";
  return "openrouter";
}

export function matchesDecisionModel(requested: string, served: string): boolean {
  switch (requested) {
    case "~typesafe/jev-latest":
      return /^typesafe\/jev-\d+\.\d+(?:-\d{8})?$/.test(served);
    case "typesafe/jev-1.13":
      return served === requested || served === "typesafe/jev-1.13-20260917";
    case "typesafe/jev-1.14":
      return served === requested || served === "typesafe/jev-1.14-20261014";
    case "gpt-6-luna":
      return /^gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/.test(served);
    case "openai/gpt-6-luna-decisions":
      return served === requested || served === "openai/gpt-6-luna-decisions-20261006";
    case "google/gemini-decision-1":
      return served === requested || served === "google/gemini-decision-1-20261111";
    default:
      return served === requested;
  }
}
