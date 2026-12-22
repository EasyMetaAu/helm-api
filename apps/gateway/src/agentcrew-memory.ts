import type { EvidenceScope, EvidenceSource } from "@helm/core";
import { z } from "zod";

// A short-lived AgentCrew employee reader already enforces run/audience
// membership. No client-chosen endpoint, employee, project or credential.
const binding = z
  .object({
    accountId: z.string().min(1),
    keyId: z.string().min(1),
    projectId: z.string().min(1),
    port: z.number().int().min(1).max(65535),
    expiresAt: z.iso.datetime(),
  })
  .strict();
const orderRef = z.string().regex(/^history:order:[1-9]\d{0,15}$/);
const version = z.string().min(1).max(128);
const searchResult = z.object({
  entries: z.array(z.object({ ref: orderRef, version, excerpt: z.string().max(320) })).max(10),
  nextAfter: orderRef.nullish(),
});
const page = z.object({
  ref: orderRef,
  version,
  offset: z.number().int(),
  content: z.string().max(4000),
  nextOffset: z.number().int().nullable(),
});
const envelope = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.literal(1),
  result: z.object({
    isError: z.literal(false).optional(),
    content: z.tuple([z.object({ type: z.literal("text"), text: z.string().max(65536) })]),
  }),
});

export function agentCrewReader(
  env: Record<string, string | undefined>,
  request: typeof fetch = fetch,
): ((keyId: string) => EvidenceSource | undefined) | undefined {
  const raw = env.HELM_AGENTCREW_READER;
  const token = env.HELM_AGENTCREW_READER_TOKEN;
  if (raw === undefined && token === undefined) return;
  if (!raw || !token) throw new Error("Incomplete AgentCrew memory reader configuration");
  const config = binding.parse(JSON.parse(raw));
  const until = Date.parse(config.expiresAt);
  function check(scope: EvidenceScope) {
    if (
      scope.accountId !== config.accountId ||
      scope.projectId !== config.projectId ||
      scope.threadId ||
      scope.resourceId ||
      until <= Date.now()
    )
      throw new Error("Reader unavailable");
  }
  async function call(scope: EvidenceScope, args: object) {
    check(scope);
    const response = await request(`http://127.0.0.1:${config.port}/mcp`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(1800),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "memory_recall", arguments: args },
      }),
    });
    if (!response.ok) throw new Error("Reader unavailable");
    const payload = envelope.parse(await response.json());
    check(scope);
    return JSON.parse(payload.result.content[0].text) as unknown;
  }
  const source: EvidenceSource = {
    async search(scope, input) {
      if (input.query.length > 160) return [];
      const results = [];
      let after: string | undefined;
      for (let n = 0; n < 3; n++) {
        const data = searchResult.parse(
          await call(scope, {
            category: "history",
            query: input.query,
            from: input.since,
            to: input.until,
            after,
          }),
        );
        for (const entry of data.entries)
          results.push({
            ref: { kind: "agentcrew" as const, id: entry.ref, version: entry.version },
            author: "material",
            at: null,
            excerpt: entry.excerpt,
          });
        if (!data.nextAfter || results.length >= input.limit + input.offset) break;
        after = data.nextAfter;
      }
      return results;
    },
    async open(scope, ref, offset, limit) {
      if (!orderRef.safeParse(ref.id).success || ref.kind !== "agentcrew") return null;
      const data = page.parse(await call(scope, { ref: ref.id, version: ref.version, offset }));
      if (
        data.version !== ref.version ||
        data.ref !== ref.id ||
        data.offset !== offset ||
        !data.content.length
      )
        return null;
      const text = data.content.slice(0, limit);
      return {
        text,
        next: text.length < data.content.length ? offset + text.length : data.nextOffset,
      };
    },
  };
  return (keyId) => (keyId === config.keyId && until > Date.now() ? source : undefined);
}
