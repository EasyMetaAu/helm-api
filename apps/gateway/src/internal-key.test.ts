import { createSqliteDb, generateKey, SqliteKeyStore } from "@helm/core";
import { expect, it, vi } from "vitest";
import { mintPrimary, standbyLookup, standbyMode } from "./internal-key.js";

it("keeps the active server's key intact and scopes the standby credential to an enabled internal user", async () => {
  const db = createSqliteDb(":memory:");
  try {
    const store = new SqliteKeyStore(db);
    const primary = generateKey(),
      local = generateKey(),
      other = generateKey();
    const input = {
      keyId: "k_internal",
      accountId: "default",
      role: "user" as const,
      name: "internal-llm",
      hash: primary.hash,
      prefix: primary.prefix,
      allowCustomModel: true,
      memoryMode: "off" as const,
    };
    await store.createKey(input);
    await store.createKey({ ...input, keyId: "user", hash: other.hash, prefix: other.prefix });
    const lookup = standbyLookup(store, local);
    expect((await lookup(local.hash))?.key_id).toBe("k_internal");
    expect(await lookup(primary.hash)).toBeNull();
    expect((await lookup(other.hash))?.key_id).toBe("user");
    expect(await lookup("unknown")).toBeNull();
    expect((await store.getByHash(primary.hash))?.key_id).toBe("k_internal");
    expect(await store.getByHash(local.hash)).toBeNull();
    const remove = vi.spyOn(store, "deleteKey");
    const replacement = generateKey();
    await mintPrimary(store, { ...input, hash: replacement.hash, prefix: replacement.prefix });
    expect(remove).not.toHaveBeenCalled();
    expect(await store.getByHash(primary.hash)).toBeNull();
    expect((await store.getByHash(replacement.hash))?.key_id).toBe("k_internal");
    expect((await lookup(local.hash))?.key_id).toBe("k_internal");
    await store.disable("k_internal");
    expect(await lookup(local.hash)).toBeNull();
    await expect(mintPrimary(store, input)).rejects.toThrow("identity");
    await store.deleteKey("k_internal");
    expect(await lookup(local.hash)).toBeNull();
    await store.createKey({ ...input, role: "root" });
    expect(await lookup(local.hash)).toBeNull();
  } finally {
    db.$sqlite.close();
  }
});
it("requires explicit standby mode and rejects malformed values", () => {
  expect(standbyMode(undefined)).toBe(false);
  expect(standbyMode("0")).toBe(false);
  expect(standbyMode("1")).toBe(true);
  expect(() => standbyMode("true")).toThrow();
});
