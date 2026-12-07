import {
  type DecisionsRequest,
  type DecisionsResponse,
  DecisionsResponseSchema,
  decisionsProvider,
  validateDecisionsResponse,
} from "@helm/shared";
import { z } from "zod";
import { JevError, type NativeDecisionsPost, postDecisions } from "./decisions-transport.js";

type Binding = { baseUrl: string; apiKey: string; fetch: typeof fetch };
type Question = DecisionsRequest["questions"][string];
type Guidance = DecisionsRequest["state"];

function asText(value: Guidance): string {
  // The native adapters accept textual evidence and business JSON. Do not send
  // an encoded image as model-readable text when the caller supplied media.
  const items = Array.isArray(value) ? value : [value];
  if (
    items.some(
      (item) =>
        item &&
        typeof item === "object" &&
        "type" in item &&
        [
          "image_url",
          "input_image",
          "input_audio",
          "video_url",
          "image",
          "audio",
          "video",
          "file",
        ].includes(String(item.type)),
    )
  ) {
    throw new JevError(400, "Native Decisions requires text or business JSON");
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}

function openAIQuestion(name: string, question: Question) {
  const instructions = asText(question.instructions);
  switch (question.type) {
    case "noul":
      return {
        name,
        type: "predicate",
        instructions: question.criteria
          ? `${instructions}\nTrue: ${asText(question.criteria.true)}\nFalse: ${asText(question.criteria.false)}`
          : instructions,
      };
    case "choice": {
      const choices = Object.entries(question.criteria).map(([value, criterion]) =>
        criterion === null ? { value } : { value, description: asText(criterion) },
      );
      if (choices.length < 2)
        throw new JevError(400, "OpenAI choice requires at least two options");
      return { name, type: "choice", instructions, choices };
    }
    case "score": {
      if (question.criteria.length < 2 || question.criteria.length > 10)
        throw new JevError(400, "OpenAI score requires 2–10 levels");
      return {
        name,
        type: "score",
        instructions,
        levels: question.criteria.map((criterion) => ({ label: asText(criterion) })),
      };
    }
  }
}

function googleQuestion(question: Question) {
  const instructions = asText(question.instructions);
  if (question.type === "noul")
    return {
      type: question.type,
      instructions,
      ...(question.criteria
        ? {
            criteria: {
              true_description: asText(question.criteria.true),
              false_description: asText(question.criteria.false),
            },
          }
        : {}),
    };
  const criteria =
    question.type === "score"
      ? question.criteria.map(asText)
      : Object.fromEntries(
          Object.entries(question.criteria).map(([id, value]) => [
            id,
            value === null ? id : asText(value),
          ]),
        );
  return { type: question.type, instructions, criteria };
}

const answerName = z.string().min(1);
const probability = z.number().min(0).max(1);
const openAIResponse = z.object({
  model: z.string(),
  id: z.string().optional(),
  usage: z
    .object({ input_tokens: z.number().optional(), output_tokens: z.number().optional() })
    .nullish(),
  answers: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("refusal"), name: answerName }),
      z.object({ type: z.literal("predicate"), name: answerName, probability }),
      z.object({
        type: z.literal("choice"),
        name: answerName,
        choice: z.string(),
        confidence: probability,
        probabilities: z.array(z.object({ value: z.string(), probability })),
      }),
      z.object({
        type: z.literal("score"),
        name: answerName,
        score: z.number(),
        confidence: probability,
        probabilities: z.array(z.object({ value: z.number().int().nonnegative(), probability })),
      }),
    ]),
  ),
});
export class DecisionsRefusalError extends JevError {
  constructor(readonly usage: DecisionsResponse["usage"]) {
    super(422, "OpenAI declined a Decisions question");
  }
}

function normalizeOpenAI(raw: unknown) {
  const { answers, ...rest } = openAIResponse.parse(raw);
  const entries = answers.map((answer) => {
    if (answer.type === "refusal")
      throw new DecisionsRefusalError(DecisionsResponseSchema.shape.usage.parse(rest.usage));
    if (answer.type === "predicate")
      return [answer.name, { type: "noul", noul: answer.probability }] as const;
    const probabilities = Object.fromEntries(
      answer.probabilities.map((p) => [p.value, p.probability]),
    );
    if (Object.keys(probabilities).length !== answer.probabilities.length)
      throw new JevError(502, "Duplicate probability key");
    return [answer.name, { ...answer, probabilities }] as const;
  });
  const mapped = Object.fromEntries(entries);
  if (Object.keys(mapped).length !== entries.length)
    throw new JevError(502, "Duplicate answer name");
  return { ...rest, answers: mapped };
}
const googleResponse = z.object({
  answers: z.unknown(),
  usage: z
    .object({
      total_input_tokens: z.number().optional(),
      total_output_tokens: z.number().optional(),
    })
    .nullish(),
});

export function createNativeDecisionsInvoker(
  bind: (
    provider: "openai" | "google",
    model: string,
  ) => Promise<Binding | NativeDecisionsPost | null>,
) {
  return async (request: DecisionsRequest, signal: AbortSignal) => {
    const provider = decisionsProvider(request.model);
    if (provider === "openrouter") throw new JevError(400, "Unknown native Decisions model");
    const entries = Object.entries(request.questions);
    const input = asText(request.state);
    const payload =
      provider === "openai"
        ? {
            model: request.model,
            input,
            questions: entries.map(([id, q]) => openAIQuestion(id, q)),
          }
        : {
            model: request.model,
            input,
            questions: Object.fromEntries(entries.map(([id, q]) => [id, googleQuestion(q)])),
          };
    const binding = await bind(provider, request.model);
    if (!binding) throw new JevError(503, "Decisions credential unavailable");
    const raw =
      typeof binding === "function"
        ? await binding(payload, signal)
        : await postDecisions(
            `${binding.baseUrl.replace(/\/$/, "")}/decisions`,
            provider === "google"
              ? { "x-goog-api-key": binding.apiKey }
              : { Authorization: `Bearer ${binding.apiKey}` },
            payload,
            binding.fetch,
            signal,
          );
    if (provider === "openai")
      return validateDecisionsResponse(request, { ...normalizeOpenAI(raw), provider: "OpenAI" });
    const data = googleResponse.parse(raw);
    // Google's beta response omits model identity. The HTTP envelope labels its source.
    return validateDecisionsResponse(request, {
      model: request.model,
      provider: "Google",
      answers: data.answers,
      usage: {
        input_tokens: data.usage?.total_input_tokens,
        output_tokens: data.usage?.total_output_tokens,
      },
    });
  };
}
