import { z } from "zod";

export const ClientIdSchema = z.enum([
  "codex_app",
  "codex_cli",
  "claude_cli",
  "claude_desktop",
  "grok_cli",
]);
export type ClientId = z.infer<typeof ClientIdSchema>;
export const CLIENT_LABELS: Record<ClientId, string> = {
  codex_app: "Codex App",
  codex_cli: "Codex CLI",
  claude_cli: "Claude CLI",
  claude_desktop: "Claude Desktop",
  grok_cli: "Grok CLI",
};
export const ClientPolicySchema = z
  .object({
    allowed_clients: z
      .array(ClientIdSchema)
      .min(1)
      .max(5)
      .refine((ids) => new Set(ids).size === ids.length, "Duplicate clients are not allowed"),
  })
  .strict();
export type ClientPolicy = z.infer<typeof ClientPolicySchema>;

// Read-side sentinel: corrupt or newer policies deny every client without making
// unrelated keys or the management plane unavailable. Never accepted on writes.
export const StoredClientPolicySchema = z.union([
  ClientPolicySchema,
  z.object({ allowed_clients: z.tuple([]) }).strict(),
]);
export function readStoredClientPolicy(value: unknown): ClientPolicy {
  const parsed = ClientPolicySchema.safeParse(value);
  return parsed.success ? parsed.data : { allowed_clients: [] };
}

export function readStoredClientPolicyJson(value: string): ClientPolicy {
  try {
    return readStoredClientPolicy(JSON.parse(value));
  } catch {
    return { allowed_clients: [] };
  }
}

// These are product tokens, not authentication proofs. Codex's display name and
// machine name identify the same client. Its optional version is an opaque HTTP
// token, not a semantic-version gate: nightly/date/build formats do not change
// client identity. Product boundaries, ambiguity and malformed headers still fail closed.
const profiles: Record<ClientId, RegExp> = {
  codex_app: /(?:^| )codex[ _-]desktop(?:\/[!#$%&'*+.^_`|~0-9A-Za-z-]+)?(?= |$)/i,
  codex_cli:
    /(?:^| )(?:codex-tui|codex_exec|codex_cli_rs)(?:\/[!#$%&'*+.^_`|~0-9A-Za-z-]+)?(?= |$)/i,
  claude_cli: /(?:^| )claude-cli\/\d+\.\d+[\w.+-]* \(external, (?:sdk-cli|cli)\)(?= |$)/,
  claude_desktop: /(?:^| )Claude\/\d+\.\d+[\w.+-]*(?= |$)/,
  grok_cli: /(?:^| )grok-shell\/\d+\.\d+[\w.+-]*(?= |$)/,
};
export function classifyClient(userAgent: string | null | undefined): ClientId | null {
  if (!userAgent || userAgent.length > 4096) return null;
  for (let i = 0; i < userAgent.length; i++) {
    const code = userAgent.charCodeAt(i);
    if (code < 32 || code === 127) return null;
  }
  const matches = ClientIdSchema.options.filter((id) => profiles[id].test(userAgent));
  return matches.length === 1 ? (matches[0] ?? null) : null;
}
export function evaluateClientPolicy(
  policy: unknown,
  userAgent: string | null | undefined,
  claudeDiscovery = false,
): {
  allowed: boolean;
  client: ClientId | null;
  reason: string;
} {
  if (policy === null || policy === undefined)
    return { allowed: true, client: null, reason: "disabled" };
  const parsed = ClientPolicySchema.safeParse(policy);
  const client = claudeDiscovery ? "claude_cli" : classifyClient(userAgent);
  if (!parsed.success) return { allowed: false, client, reason: "invalid_policy" };
  const allowed = client !== null && parsed.data.allowed_clients.includes(client);
  return {
    allowed,
    client,
    reason: allowed ? "allowed" : client ? "client_not_selected" : "unknown_client",
  };
}
