import { createHash } from "node:crypto";
import { decryptSecret, encryptSecret } from "@helm/core";
import type { AtomicResponsesRegistryPort } from "../responses-registry.js";
import type { MessagesIdentity } from "./messages.js";

export const speechIdPattern =
  /^tts_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function speechStoreId(id: string, keyId: string) {
  return (
    "speech:" +
    createHash("sha256")
      .update(JSON.stringify([keyId, id]))
      .digest("hex")
  );
}

// The ledger owns admission even after encrypted audio expires or is evicted.
const maxBytes = 23 * 1024 * 1024;
export function createSpeechResults(
  registry: Pick<AtomicResponsesRegistryPort, "putIfAbsent" | "get">,
  key: Buffer,
) {
  return {
    async save(id: string, identity: MessagesIdentity, binding: string, body: string) {
      const responseId = `audio-${id}`,
        createdAt = Date.now(),
        expiresAt = createdAt + 15 * 60_000;
      const plaintext = JSON.stringify([responseId, identity.accountId, expiresAt, binding, body]);
      if (Buffer.byteLength(plaintext) > maxBytes) throw Error("speech result too large");
      if (
        !(await registry.putIfAbsent({
          responseId,
          accountId: identity.accountId,
          keyId: identity.keyId,
          providerAlias: null,
          providerName: null,
          providerModel: null,
          providerProtocol: null,
          selectedLane: "speech",
          createdAt,
          expiresAt,
          status: encryptSecret(plaintext, key),
        }))
      )
        throw Error("duplicate speech result");
    },
    async get(id: string, identity: MessagesIdentity, binding: string): Promise<string | null> {
      const responseId = `audio-${id}`;
      const row = await registry.get(responseId, identity);
      if (!row || row.expiresAt <= Date.now() || row.status.length > 2 * maxBytes) return null;
      const data: unknown = JSON.parse(decryptSecret(row.status, key));
      if (
        !Array.isArray(data) ||
        data[0] !== responseId ||
        data[1] !== identity.accountId ||
        data[2] !== row.expiresAt ||
        data[3] !== binding ||
        typeof data[4] !== "string"
      )
        return null;
      return data[4];
    },
  };
}
