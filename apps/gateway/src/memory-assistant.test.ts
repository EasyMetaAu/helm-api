import { MemoryConfigSchema } from "@helm/shared";
import { describe, expect, it, vi } from "vitest";
import { memoryAssistant } from "./memory-assistant.js";

const policy = {
  key_id: "k",
  project_id: "p",
  expires_at: "2099-01-01T00:00:00.000Z",
  economy: "economy",
  strong: "balanced",
} as const;
describe("approved evidence processing", () => {
  it("uses the caller's quota on loopback with memory disabled, never forwards grant material", async () => {
    const request = vi.fn(async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) =>
      Response.json(
        {
          choices: [{ message: { content: '{"selected":[]}' } }],
          usage: { prompt_tokens: 100, completion_tokens: 6 },
          model: "synth",
        },
        { headers: { "x-helm-request-id": "abc" } },
      ),
    );
    const log = vi.fn();
    const deps = { port: 8765, grants: [policy], log, request };
    expect(memoryAssistant(deps, "k", "wrong", "scoped-test-token")).toBeUndefined();
    expect(
      memoryAssistant(
        { ...deps, grants: [{ ...policy, expires_at: "2025-01-01T00:00:00Z" }] },
        "k",
        "p",
        "scoped-test-token",
      ),
    ).toBeUndefined();
    const run = memoryAssistant(deps, "k", "p", "scoped-test-token")!;
    for (const task of ["rank", "resolve"] as const)
      expect(
        await run(task, "合成问题", [
          {
            ref: { id: "private-pointer", kind: "fact", version: "1" },
            author: "user",
            excerpt: "合成记录",
            at: null,
          },
        ]),
      ).toEqual({ selected: [] });
    expect(request).toHaveBeenCalledTimes(2);
    for (const [i, [url, init]] of request.mock.calls.entries()) {
      expect(url).toBe("http://127.0.0.1:8765/v1/chat/completions");
      expect(init?.headers).toMatchObject({
        "x-memory-mode": "off",
        authorization: "Bearer scoped-test-token",
      });
      expect(init?.body).not.toContain("private-pointer");
      expect(JSON.parse(String(init?.body)).model).toBe(i === 0 ? "economy" : "balanced");
    }
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/合成|scoped-test-token|private-pointer/);
    expect(log).toHaveBeenCalledWith(
      "memory.assist.completed",
      expect.objectContaining({ input_tokens: 100, output_tokens: 6, request_id: "abc" }),
    );
  });
  it("rejects external source processing and bad grants before a model call", async () => {
    const request = vi.fn();
    expect(() =>
      MemoryConfigSchema.parse({
        mcp: { processing_grants: [{ ...policy, expires_at: "never" }] },
      }),
    ).toThrow();
    const run = memoryAssistant(
      { grants: [policy], port: 8765, request, log: vi.fn() },
      "k",
      "p",
      "test",
    )!;
    await expect(
      run("resolve", "why", [
        {
          ref: { kind: "agentcrew", version: "2", id: "private" },
          author: "material",
          at: null,
          excerpt: "don't send",
        },
      ]),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
});
