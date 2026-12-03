import type { DecisionsRequest } from "@helm/shared";
import { expect, it, vi } from "vitest";
import { createNativeDecisionsInvoker } from "./native-decisions.js";

const questions: DecisionsRequest["questions"] = {
  ticket: {
    type: "noul",
    instructions: "Needs a ticket?",
    criteria: { true: "A fault", false: "A greeting" },
  },
  team: {
    type: "choice",
    instructions: "Pick team",
    criteria: { support: "Support", finance: "Finance" },
  },
  risk: { type: "score", instructions: "Rate severity", criteria: ["Low", "High"] },
};

it.each([
  "openai",
  "google",
] as const)("uses the %s native endpoint, credential, question types and usage", async (vendor) => {
  const model = vendor === "openai" ? "gpt-6-luna" : "gemini-decision-1";
  const url =
    vendor === "openai"
      ? "https://api.openai.com/v1"
      : "https://generativelanguage.googleapis.com/v1beta";
  const fetcher = vi.fn<typeof fetch>(async (endpoint, init) => {
    expect(endpoint).toBe(url + "/decisions");
    const headers = new Headers(init?.headers);
    const payload = JSON.parse(String(init?.body));
    expect(payload.model).toBe(model);
    expect(payload.input).toBe("synthetic state");
    if (vendor === "openai") {
      expect(headers.get("authorization")).toBe("Bearer upstream");
      expect(payload.questions.map((q: { type: string }) => q.type)).toEqual([
        "predicate",
        "choice",
        "score",
      ]);
      expect(JSON.stringify(payload.questions[0])).toContain("A greeting");
      return Response.json({
        model,
        answers: [
          { name: "ticket", type: "predicate", probability: 0.9 },
          {
            name: "team",
            type: "choice",
            choice: "support",
            confidence: 0.92,
            probabilities: [
              { value: "support", probability: 1 },
              { value: "finance", probability: 0 },
            ],
          },
          {
            name: "risk",
            type: "score",
            score: 0.3,
            confidence: 0.9,
            probabilities: [
              { value: 0, probability: 0.7 },
              { value: 1, probability: 0.3 },
            ],
          },
        ],
        usage: { input_tokens: 10, output_tokens: 0 },
      });
    }
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("x-goog-api-key")).toBe("upstream");
    expect(payload.questions.ticket.criteria).toEqual({
      true_description: "A fault",
      false_description: "A greeting",
    });
    return Response.json({
      answers: {
        ticket: { type: "noul", noul: 0.9 },
        team: {
          type: "choice",
          choice: "support",
          confidence: 0.92,
          probabilities: { support: 1, finance: 0 },
        },
        risk: { type: "score", score: 0.3, confidence: 0.9, probabilities: { "0": 0.7, "1": 0.3 } },
      },
      usage: { total_input_tokens: 10, total_output_tokens: 0 },
    });
  });
  const bind = vi.fn(async () => ({ baseUrl: url, apiKey: "upstream", fetch: fetcher }));
  const invoke = createNativeDecisionsInvoker(bind);
  const result = await invoke(
    { model, state: "synthetic state", questions },
    new AbortController().signal,
  );
  expect(bind).toHaveBeenCalledWith(vendor, model);
  expect(result).toMatchObject({
    answers: {
      ticket: { type: "noul", noul: 0.9 },
      team: { choice: "support" },
      risk: { score: 0.3 },
    },
    usage: { input_tokens: 10, output_tokens: 0, cost: null },
  });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("fails before dispatch when the selected account is unavailable or the native rubric is unsupported", async () => {
  const bind = vi.fn(async () => null);
  const invoke = createNativeDecisionsInvoker(bind);
  const signal = new AbortController().signal;
  const request: DecisionsRequest = { model: "gpt-6-luna", state: "synthetic", questions };
  await expect(
    invoke(
      {
        ...request,
        questions: { score: { type: "score", instructions: "Rank", criteria: ["Only level"] } },
      },
      signal,
    ),
  ).rejects.toMatchObject({ status: 400 });
  expect(bind).not.toHaveBeenCalled();
  await expect(invoke(request, signal)).rejects.toMatchObject({ status: 503 });
  expect(bind).toHaveBeenCalledTimes(1);
});

it("does not turn a refusal or duplicate upstream answer into a decision", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const invoke = createNativeDecisionsInvoker(async () => ({
    apiKey: "test",
    baseUrl: "https://test.invalid/v1",
    fetch: fetcher,
  }));
  const request: DecisionsRequest = {
    model: "gpt-6-luna",
    state: "synthetic",
    questions: { ticket: { type: "noul", instructions: "Match?" } },
  };
  for (const answers of [
    [{ type: "refusal", name: "ticket" }],
    Array(2).fill({ type: "predicate", name: "ticket", probability: 0.1 }),
  ]) {
    fetcher.mockResolvedValueOnce(Response.json({ model: request.model, answers }));
    await expect(invoke(request, new AbortController().signal)).rejects.toBeDefined();
  }
  expect(fetcher).toHaveBeenCalledTimes(2);
});
