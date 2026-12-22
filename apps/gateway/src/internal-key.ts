import type { ApiKeyRecord, CreateKeyInput, GeneratedKey, KeyStore } from "@helm/core";
import { z } from "zod";

export const INTERNAL_API_KEY_ID = "k_internal";

function activeInternal(key: ApiKeyRecord) {
  return (
    key.key_id === INTERNAL_API_KEY_ID &&
    key.name === "internal-llm" &&
    key.role === "user" &&
    key.account_id === "default" &&
    !key.disabled &&
    !key.suspended &&
    key.memory_mode === "off"
  );
}

// Atomic rotation leaves the existing identity and its policy in place while
// the standby finishes servicing the last requests.
export async function mintPrimary(store: KeyStore, input: CreateKeyInput) {
  const key = await store.getById(INTERNAL_API_KEY_ID);
  if (!key) await store.createKey(input);
  else {
    if (!activeInternal(key)) throw new Error("inactive internal identity");
    await store.rotateKey(INTERNAL_API_KEY_ID, { hash: input.hash, prefix: input.prefix });
  }
}

export function standbyMode(value: string | undefined): boolean {
  return z.enum(["0", "1"]).default("0").parse(value) === "1";
}

// A short-lived standby cannot rotate the serving process's loopback credential.
// Compare only its locally generated SHA-256 hash, and re-read the managed identity
// for policy and revocation. Never grant that identity to the other process's hash.
export function standbyLookup(store: Pick<KeyStore, "getByHash" | "getById">, local: GeneratedKey) {
  return async (hash: string) => {
    if (hash !== local.hash) {
      const key = await store.getByHash(hash);
      return key?.key_id === INTERNAL_API_KEY_ID ? null : key;
    }
    const key = await store.getById(INTERNAL_API_KEY_ID);
    if (!key || !activeInternal(key)) return null;
    return { ...key, hash: local.hash, prefix: local.prefix };
  };
}
