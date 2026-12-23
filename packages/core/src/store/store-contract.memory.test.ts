import { afterEach, describe, expect, it } from "vitest";
import { sha256Hex } from "../memory/message-hash.js";
import { type Adapters, drivers } from "./test/drivers.js";

describe.each(drivers)("Store port contract — $name", ({ make }) => {
  let ctx: { stores: Adapters; close: () => Promise<void> };
  afterEach(async () => {
    await ctx?.close();
  });

  // --- MemoryStore --------------------------------------------------------
  describe("MemoryStore", () => {
    it("ensureThread is idempotent and appendMessage -> listMessages round-trips", async () => {
      ctx = await make();
      await ctx.stores.memory.ensureThread({ id: "t1", ownerId: "acct-a", projectId: "p1" });
      await ctx.stores.memory.ensureThread({ id: "t1", ownerId: "acct-a", projectId: "p1" }); // no duplicate
      await ctx.stores.memory.appendMessage({
        threadId: "t1",
        role: "user",
        content: "hello",
        tokenEstimate: 2,
      });
      const msgs = await ctx.stores.memory.listMessages({ threadId: "t1", accountId: "acct-a" });
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.content).toBe("hello");
      expect(msgs[0]?.createdAt).toBeInstanceOf(Date);
    });

    it("appendMessages batches a whole turn in one commit and preserves insertion order", async () => {
      ctx = await make();
      const store = ctx.stores.memory;
      // Both real adapters MUST implement the batch path — it is the hot-path fix
      // (observe inbound runs before the upstream call). A missing impl here means
      // observe silently falls back to N synchronous commits.
      expect(typeof store.appendMessages).toBe("function");
      await store.ensureThread({ id: "batch-t", ownerId: "acct-a" });
      const ids = await store.appendMessages?.([
        { threadId: "batch-t", role: "user", content: "m0", tokenEstimate: 1 },
        { threadId: "batch-t", role: "assistant", content: "m1", tokenEstimate: 1 },
        { threadId: "batch-t", role: "user", content: "m2", tokenEstimate: 1 },
      ]);
      // Returns one generated id per input, in order.
      expect(ids).toHaveLength(3);
      expect(new Set(ids).size).toBe(3);
      const msgs = await store.listMessages({ threadId: "batch-t", accountId: "acct-a" });
      // listMessages orders by (createdAt, id); batched rows must come back in the
      // exact order they were appended even though they share one wall-clock now().
      expect(msgs.map((m) => m.content)).toEqual(["m0", "m1", "m2"]);
    });

    it("orders incremental batches by persisted time, not request-local message_index", async () => {
      ctx = await make();
      const store = ctx.stores.memory;
      await store.ensureThread({ id: "incremental-t", ownerId: "acct-a" });
      await store.appendMessages?.([
        {
          threadId: "incremental-t",
          messageIndex: 0,
          role: "tool",
          content: "first-batch-index-0",
          tokenEstimate: 1,
        },
        {
          threadId: "incremental-t",
          messageIndex: 1,
          role: "assistant",
          content: "first-batch-index-1",
          tokenEstimate: 1,
        },
      ]);
      await store.appendMessages?.([
        {
          threadId: "incremental-t",
          messageIndex: 0,
          role: "tool",
          content: "second-batch-index-0",
          tokenEstimate: 1,
        },
      ]);

      const msgs = await store.listMessages({ threadId: "incremental-t", accountId: "acct-a" });
      expect(msgs.map((m) => m.content)).toEqual([
        "first-batch-index-0",
        "first-batch-index-1",
        "second-batch-index-0",
      ]);
    });

    it("resolves bounded injection coverage by chronological tuple with occurrence counts", async () => {
      ctx = await make();
      const store = ctx.stores.memory;
      if (!store.findRedundantInjectionObservations) {
        throw new Error("adapter must implement bounded injection coverage");
      }
      await store.ensureThread({ id: "inject-coverage-t", ownerId: "acct-a" });
      const contents = Array.from({ length: 520 }, (_, index) => `history-${index}`);
      contents.splice(400, 3, "yes", "ok", "yes");
      const messageIds = await store.appendMessages?.(
        contents.map((content, messageIndex) => ({
          threadId: "inject-coverage-t",
          // The current request-local index resets after the covered range. A range
          // ordered by message_index would pull this later batch into the middle.
          messageIndex:
            messageIndex < 400
              ? messageIndex + 10
              : messageIndex <= 402
                ? messageIndex - 400
                : messageIndex - 403,
          role: "user" as const,
          content,
          tokenEstimate: 1,
        })),
      );
      if (!messageIds || messageIds.length !== contents.length) {
        throw new Error("adapter must persist the long-history fixture");
      }
      const boundedObservationId = await store.appendObservation({
        threadId: "inject-coverage-t",
        // Legacy rows may store reversed endpoints; coverage remains inclusive.
        sourceMessageRange: [messageIds[402] ?? "", messageIds[400] ?? ""],
        observationText: "bounded repeated turns",
        observedAt: new Date(2_000),
      });
      await store.appendObservation({
        threadId: "inject-coverage-t",
        sourceMessageRange: [messageIds[0] ?? "", messageIds[519] ?? ""],
        observationText: "legacy oversized range",
        observedAt: new Date(1_000),
      });

      const lookup = (accountId: string, yesCount: number) =>
        store.findRedundantInjectionObservations?.({
          accountId,
          threadId: "inject-coverage-t",
          candidateLimit: 8,
          maxCoverageMessages: 512,
          order: "newest",
          windowContentHashCounts: new Map([
            [sha256Hex("yes"), yesCount],
            [sha256Hex("ok"), 1],
          ]),
        });

      expect(await lookup("acct-a", 2)).toEqual(new Set([boundedObservationId]));
      expect(await lookup("acct-a", 1)).toEqual(new Set());
      expect(await lookup("other-account", 2)).toEqual(new Set());
    });

    it("pages Observer input with a durable CAS frontier", async () => {
      ctx = await make();
      const store = ctx.stores.memory;
      if (!store.listObserverMessagesPage || !store.appendObservationAndAdvanceFrontier) {
        throw new Error("adapter must implement bounded Observer paging");
      }
      await store.ensureThread({ id: "observer-page-t", ownerId: "acct-a" });
      await store.appendMessages?.(
        ["m0", "m1", "m2"].map((content, messageIndex) => ({
          threadId: "observer-page-t",
          messageIndex,
          role: "user" as const,
          content,
          tokenEstimate: 1,
        })),
      );

      const first = await store.listObserverMessagesPage({
        threadId: "observer-page-t",
        accountId: "acct-a",
        limit: 2,
        maxBytes: 1024,
        maxTokens: 100,
      });
      expect(first.messages.map((message) => message.content)).toEqual(["m0", "m1"]);
      expect(first.hasMore).toBe(true);
      expect(first.expectedFrontier).toBeNull();
      expect(first.nextCursor).not.toBeNull();
      if (first.nextCursor === null) {
        throw new Error("Observer page must return a cursor for non-empty messages");
      }
      const range = [first.messages[0]?.id, first.messages[1]?.id] as [string, string];
      const observation = {
        threadId: "observer-page-t",
        sourceMessageRange: range,
        observationText: "m0 and m1",
        observedAt: new Date(10_000),
      };
      const id = await store.appendObservationAndAdvanceFrontier({
        accountId: "acct-a",
        observation,
        expectedFrontier: first.expectedFrontier,
        nextFrontier: first.nextCursor,
      });
      expect(id).not.toBeNull();
      expect(
        await store.appendObservationAndAdvanceFrontier({
          accountId: "acct-a",
          observation,
          expectedFrontier: first.expectedFrontier,
          nextFrontier: first.nextCursor,
        }),
      ).toBeNull();

      const second = await store.listObserverMessagesPage({
        threadId: "observer-page-t",
        accountId: "acct-a",
        limit: 2,
        maxBytes: 1024,
        maxTokens: 100,
      });
      expect(second.messages.map((message) => message.content)).toEqual(["m2"]);
      expect(second.expectedFrontier).toEqual(first.nextCursor);
      expect(second.hasMore).toBe(false);
    });

    it("keeps archived/pruned cross-page ranges covered without making a gap cleanup-eligible", async () => {
      ctx = await make();
      const store = ctx.stores.memory;
      if (
        !store.listObserverMessagesPage ||
        !store.appendObservationAndAdvanceFrontier ||
        !store.archiveObservations ||
        !store.pruneExpiredMemory ||
        !store.pruneMessagesOlderThan
      ) {
        throw new Error("adapter must implement bounded Observer coverage and cleanup");
      }
      await store.ensureThread({ id: "observer-legacy-t", ownerId: "acct-a" });
      await store.appendMessages?.(
        Array.from({ length: 12 }, (_, messageIndex) => ({
          threadId: "observer-legacy-t",
          messageIndex,
          role: "user" as const,
          content: `legacy-${messageIndex}`,
          tokenEstimate: 1,
        })),
      );
      const ordered = await store.listMessages({
        threadId: "observer-legacy-t",
        accountId: "acct-a",
      });
      expect(ordered).toHaveLength(12);
      const archived = await store.appendObservation({
        threadId: "observer-legacy-t",
        sourceMessageRange: [ordered[0]?.id ?? "", ordered[4]?.id ?? ""],
        observationText: "archived prefix crossing page one",
        observedAt: new Date(1_000),
      });
      const pruned = await store.appendObservation({
        threadId: "observer-legacy-t",
        sourceMessageRange: [ordered[6]?.id ?? "", ordered[10]?.id ?? ""],
        observationText: "pruned range crossing page two",
        observedAt: new Date(1_000),
      });
      await store.archiveObservations({
        accountId: "acct-a",
        ids: [archived, pruned],
        now: new Date(2_000),
      });
      await store.pruneExpiredMemory({
        archivedObservationsBeforeMs: 3_000,
        expiredFactsBeforeMs: 0,
      });

      const first = await store.listObserverMessagesPage({
        threadId: "observer-legacy-t",
        accountId: "acct-a",
        limit: 4,
        maxBytes: 1024,
        maxTokens: 100,
      });
      expect(first.messages).toHaveLength(4);
      expect(new Set(first.coveredMessageIds)).toEqual(
        new Set(first.messages.map((message) => message.id)),
      );
      if (first.nextCursor === null) throw new Error("expected first page cursor");
      await store.appendObservationAndAdvanceFrontier({
        accountId: "acct-a",
        observation: {
          threadId: "observer-legacy-t",
          sourceMessageRange: [first.messages[0]?.id ?? "", first.messages[3]?.id ?? ""],
          observationText: "test-only frontier marker",
          observedAt: new Date(4_000),
        },
        expectedFrontier: first.expectedFrontier,
        nextFrontier: first.nextCursor,
      });

      const second = await store.listObserverMessagesPage({
        threadId: "observer-legacy-t",
        accountId: "acct-a",
        limit: 4,
        maxBytes: 1024,
        maxTokens: 100,
      });
      expect(second.messages.map((message) => message.content)).toEqual([
        "legacy-4",
        "legacy-5",
        "legacy-6",
        "legacy-7",
      ]);
      expect(new Set(second.coveredMessageIds)).toEqual(
        new Set([second.messages[0]?.id, second.messages[2]?.id, second.messages[3]?.id]),
      );
      expect(second.coveredMessageIds).not.toContain(second.messages[1]?.id);
      await store.pruneMessagesOlderThan(Number.MAX_SAFE_INTEGER);
      expect(
        (await store.listMessages({ threadId: "observer-legacy-t", accountId: "acct-a" })).some(
          (message) => message.content === "legacy-5",
        ),
      ).toBe(true);
    });

    it("discovers a cold null-frontier legacy backlog once despite the normal max-age floor", async () => {
      ctx = await make();
      const store = ctx.stores.memory;
      if (!store.listIdleFlushCandidates || !store.appendObservationAndAdvanceFrontier) {
        throw new Error("adapter must implement legacy backfill discovery");
      }
      await store.ensureThread({ id: "cold-null-frontier", ownerId: "acct-a" });
      await store.appendMessage({
        threadId: "cold-null-frontier",
        role: "user",
        content: "cold legacy raw",
        tokenEstimate: 1,
      });
      await store.ensureThread({ id: "cold-started", ownerId: "acct-a" });
      await store.appendMessages?.(
        ["covered", "successor-owned tail"].map((content, messageIndex) => ({
          threadId: "cold-started",
          messageIndex,
          role: "user" as const,
          content,
          tokenEstimate: 1,
        })),
      );
      const startedPage = await store.listObserverMessagesPage?.({
        threadId: "cold-started",
        accountId: "acct-a",
        limit: 1,
        maxBytes: 1024,
        maxTokens: 100,
      });
      const startedMessage = startedPage?.messages[0];
      if (!startedPage?.nextCursor || !startedMessage) throw new Error("expected started page");
      await store.appendObservationAndAdvanceFrontier({
        accountId: "acct-a",
        observation: {
          threadId: "cold-started",
          sourceMessageRange: [startedMessage.id, startedMessage.id],
          observationText: "started",
          observedAt: new Date(1_000),
        },
        expectedFrontier: startedPage.expectedFrontier,
        nextFrontier: startedPage.nextCursor,
      });

      expect(
        await store.listIdleFlushCandidates({
          idleBeforeMs: Number.MAX_SAFE_INTEGER,
          idleAfterMs: Number.MAX_SAFE_INTEGER - 1,
          limit: 10,
        }),
      ).toEqual([{ accountId: "acct-a", threadId: "cold-null-frontier" }]);
    });

    it("replaces one oversized Observer row with a bounded digest placeholder", async () => {
      ctx = await make();
      const store = ctx.stores.memory;
      if (!store.listObserverMessagesPage) throw new Error("missing bounded Observer paging");
      await store.ensureThread({ id: "observer-large-t", ownerId: "acct-a" });
      await store.appendMessage({
        threadId: "observer-large-t",
        role: "tool",
        content: "x".repeat(100_000),
        tokenEstimate: 25_000,
      });
      const page = await store.listObserverMessagesPage({
        threadId: "observer-large-t",
        accountId: "acct-a",
        limit: 8,
        maxBytes: 1024,
        maxTokens: 256,
      });
      expect(page.messages).toHaveLength(1);
      expect(page.messages[0]?.content).toMatch(/^\[oversized tool message omitted; sha256=/);
      expect(page.messages[0]?.content.length).toBeLessThan(128);
    });

    it("appendMessages on an empty batch writes nothing and returns []", async () => {
      ctx = await make();
      const store = ctx.stores.memory;
      await store.ensureThread({ id: "empty-t", ownerId: "acct-a" });
      const ids = await store.appendMessages?.([]);
      expect(ids).toEqual([]);
      expect(await store.listMessages({ threadId: "empty-t", accountId: "acct-a" })).toHaveLength(
        0,
      );
    });

    it("appendMessages where every input is an intra-batch duplicate collapses to one row, never throws (H4 parity)", async () => {
      // Same (threadId, messageIndex, role, content) repeated 3× in ONE batch. The pg
      // adapter dedupes in-memory before a single multi-row INSERT (Drizzle .values([])
      // would throw); sqlite inserts per-row with ON CONFLICT. BOTH must persist exactly
      // one row and must not throw — a cross-adapter parity guard.
      ctx = await make();
      const store = ctx.stores.memory;
      await store.ensureThread({ id: "dupbatch-t", ownerId: "acct-a" });
      const dup = {
        threadId: "dupbatch-t",
        role: "user" as const,
        content: "same",
        tokenEstimate: 1,
        messageIndex: 0,
      };
      const ids = await store.appendMessages?.([dup, { ...dup }, { ...dup }]);
      expect(ids).toHaveLength(3); // one id per input (caller contract), even when collapsed
      const msgs = await store.listMessages({ threadId: "dupbatch-t", accountId: "acct-a" });
      expect(msgs.map((m) => m.content)).toEqual(["same"]); // exactly one row persisted
    });

    it("appendMessage is idempotent on re-ingest of the same (thread, role, content)", async () => {
      // The re-ingestion fix: the client re-sends the whole transcript each turn.
      // Persisting the same message twice must collapse to ONE row, not two.
      ctx = await make();
      const store = ctx.stores.memory;
      await store.ensureThread({ id: "dup-t", ownerId: "acct-a" });
      await store.appendMessage({
        threadId: "dup-t",
        messageIndex: 0,
        role: "user",
        content: "same",
        tokenEstimate: 1,
      });
      await store.appendMessage({
        threadId: "dup-t",
        messageIndex: 0,
        role: "user",
        content: "same",
        tokenEstimate: 1,
      });
      const msgs = await store.listMessages({ threadId: "dup-t", accountId: "acct-a" });
      expect(msgs).toHaveLength(1);
    });

    it("appendMessages dedupes re-sent history and intra-batch duplicates, length preserved", async () => {
      ctx = await make();
      const store = ctx.stores.memory;
      await store.ensureThread({ id: "redup-t", ownerId: "acct-a" });
      // Turn 1 includes an intra-batch duplicate at the same transcript position.
      const ids1 = await store.appendMessages?.([
        { threadId: "redup-t", messageIndex: 0, role: "user", content: "m0", tokenEstimate: 1 },
        { threadId: "redup-t", messageIndex: 0, role: "user", content: "m0", tokenEstimate: 1 },
        {
          threadId: "redup-t",
          messageIndex: 1,
          role: "assistant",
          content: "m1",
          tokenEstimate: 1,
        },
      ]);
      // Contract: one id per input (length preserved), all distinct.
      expect(ids1).toHaveLength(3);
      expect(new Set(ids1).size).toBe(3);
      // Turn 2 re-sends the full history + one new message (mirrors a real client).
      await store.appendMessages?.([
        { threadId: "redup-t", messageIndex: 0, role: "user", content: "m0", tokenEstimate: 1 },
        {
          threadId: "redup-t",
          messageIndex: 1,
          role: "assistant",
          content: "m1",
          tokenEstimate: 1,
        },
        { threadId: "redup-t", messageIndex: 2, role: "user", content: "m2", tokenEstimate: 1 },
      ]);
      const msgs = await store.listMessages({ threadId: "redup-t", accountId: "acct-a" });
      // Only the 3 distinct contents survive — no O(n²) re-ingestion.
      expect(msgs.map((m) => m.content)).toEqual(["m0", "m1", "m2"]);
    });

    it("appendMessages preserves repeated content at different transcript positions", async () => {
      ctx = await make();
      const store = ctx.stores.memory;
      await store.ensureThread({ id: "repeat-t", ownerId: "acct-a" });
      await store.appendMessages?.([
        { threadId: "repeat-t", messageIndex: 0, role: "user", content: "yes", tokenEstimate: 1 },
        {
          threadId: "repeat-t",
          messageIndex: 1,
          role: "assistant",
          content: "ok",
          tokenEstimate: 1,
        },
        { threadId: "repeat-t", messageIndex: 2, role: "user", content: "yes", tokenEstimate: 1 },
      ]);
      const msgs = await store.listMessages({ threadId: "repeat-t", accountId: "acct-a" });
      expect(msgs.map((m) => m.content)).toEqual(["yes", "ok", "yes"]);
    });

    it("dedup is scoped by thread and by role (same content elsewhere still persists)", async () => {
      ctx = await make();
      const store = ctx.stores.memory;
      await store.ensureThread({ id: "scope-a", ownerId: "acct-a" });
      await store.ensureThread({ id: "scope-b", ownerId: "acct-a" });
      await store.appendMessage({
        threadId: "scope-a",
        role: "user",
        content: "x",
        tokenEstimate: 1,
      });
      // Same content, DIFFERENT thread -> distinct row.
      await store.appendMessage({
        threadId: "scope-b",
        role: "user",
        content: "x",
        tokenEstimate: 1,
      });
      // Same content + thread, DIFFERENT role -> distinct row.
      await store.appendMessage({
        threadId: "scope-a",
        role: "assistant",
        content: "x",
        tokenEstimate: 1,
      });
      expect(await store.listMessages({ threadId: "scope-a", accountId: "acct-a" })).toHaveLength(
        2,
      );
      expect(await store.listMessages({ threadId: "scope-b", accountId: "acct-a" })).toHaveLength(
        1,
      );
    });

    it("ensureThread fills missing owner/project/resource scope when the same id is re-seen", async () => {
      ctx = await make();
      await ctx.stores.memory.ensureThread({ id: "t-upsert" });
      await ctx.stores.memory.ensureThread({
        id: "t-upsert",
        ownerId: "acct-a",
        projectId: "p1",
        resourceId: "r1",
      });
      await ctx.stores.memory.appendMessage({
        threadId: "t-upsert",
        role: "user",
        content: "visible after owner upsert",
        tokenEstimate: 4,
      });
      await ctx.stores.memory.appendObservation({
        threadId: "t-upsert",
        sourceMessageRange: ["m1", "m1"],
        observationText: "visible after scope upsert",
        observedAt: new Date(1000),
      });

      expect(
        await ctx.stores.memory.listMessages({ threadId: "t-upsert", accountId: "acct-a" }),
      ).toHaveLength(1);
      expect(
        await ctx.stores.memory.listObservations({ accountId: "acct-a", projectId: "p1" }),
      ).toHaveLength(1);
      expect(
        await ctx.stores.memory.listObservations({ accountId: "acct-a", resourceId: "r1" }),
      ).toHaveLength(1);
    });

    it("ensureThread preserves existing scope when later calls omit owner/project/resource", async () => {
      ctx = await make();
      await ctx.stores.memory.ensureThread({
        id: "t-no-clear",
        ownerId: "acct-a",
        projectId: "p1",
        resourceId: "r1",
      });
      await ctx.stores.memory.ensureThread({ id: "t-no-clear" });
      await ctx.stores.memory.appendMessage({
        threadId: "t-no-clear",
        role: "user",
        content: "still scoped",
        tokenEstimate: 2,
      });
      await ctx.stores.memory.appendObservation({
        threadId: "t-no-clear",
        sourceMessageRange: ["m1", "m1"],
        observationText: "still scoped observation",
        observedAt: new Date(1000),
      });

      expect(
        await ctx.stores.memory.listMessages({ threadId: "t-no-clear", accountId: "acct-a" }),
      ).toHaveLength(1);
      expect(
        await ctx.stores.memory.listObservations({ accountId: "acct-a", projectId: "p1" }),
      ).toHaveLength(1);
      expect(
        await ctx.stores.memory.listObservations({ accountId: "acct-a", resourceId: "r1" }),
      ).toHaveLength(1);
    });

    it("ensureThread does not overwrite existing owner/project/resource for a different owner", async () => {
      ctx = await make();
      await ctx.stores.memory.ensureThread({
        id: "t-no-cross-owner",
        ownerId: "acct-a",
        projectId: "p1",
        resourceId: "r1",
      });
      await ctx.stores.memory.appendMessage({
        threadId: "t-no-cross-owner",
        role: "user",
        content: "acct-a scoped secret",
        tokenEstimate: 3,
      });
      await ctx.stores.memory.appendObservation({
        threadId: "t-no-cross-owner",
        sourceMessageRange: ["m1", "m1"],
        observationText: "acct-a scoped observation",
        observedAt: new Date(1000),
      });

      await ctx.stores.memory.ensureThread({
        id: "t-no-cross-owner",
        ownerId: "acct-b",
        projectId: "p2",
        resourceId: "r2",
      });

      expect(
        await ctx.stores.memory.listMessages({ threadId: "t-no-cross-owner", accountId: "acct-b" }),
      ).toEqual([]);
      expect(
        await ctx.stores.memory.listObservations({ accountId: "acct-b", projectId: "p2" }),
      ).toEqual([]);
      expect(
        await ctx.stores.memory.listObservations({ accountId: "acct-a", projectId: "p1" }),
      ).toHaveLength(1);
      expect(
        await ctx.stores.memory.listObservations({ accountId: "acct-a", resourceId: "r1" }),
      ).toHaveLength(1);
    });

    it("keeps raw messages and observations isolated by account for the same thread id", async () => {
      ctx = await make();
      await ctx.stores.memory.ensureThread({ id: "shared-thread", ownerId: "acct-a" });
      await ctx.stores.memory.appendMessage({
        threadId: "shared-thread",
        role: "user",
        content: "acct-a secret",
        tokenEstimate: 3,
      });
      await ctx.stores.memory.appendObservation({
        threadId: "shared-thread",
        sourceMessageRange: ["m1", "m1"],
        observationText: "acct-a observation",
        observedAt: new Date(1000),
      });
      await ctx.stores.memory.ensureThread({ id: "shared-thread", ownerId: "acct-b" });

      expect(
        await ctx.stores.memory.listMessages({ threadId: "shared-thread", accountId: "acct-b" }),
      ).toEqual([]);
      expect(
        await ctx.stores.memory.listObservations({
          threadId: "shared-thread",
          accountId: "acct-b",
        }),
      ).toEqual([]);
    });

    it("appendObservation -> listObservations preserves range + tags", async () => {
      ctx = await make();
      await ctx.stores.memory.ensureThread({ id: "t1", ownerId: "acct-a" });
      await ctx.stores.memory.appendObservation({
        threadId: "t1",
        sourceMessageRange: ["m1", "m2"],
        observationText: "summary",
        observedAt: new Date(1000),
        tags: ["x", "y"],
      });
      const obs = await ctx.stores.memory.listObservations({ threadId: "t1", accountId: "acct-a" });
      expect(obs).toHaveLength(1);
      expect(obs[0]?.sourceMessageRange).toEqual(["m1", "m2"]);
      expect(obs[0]?.tags).toEqual(["x", "y"]);
      expect(obs[0]?.observedAt).toBeInstanceOf(Date);
    });

    it("listObservations aggregates across a PROJECT's threads (reflector target scope)", async () => {
      // The reflector merges at the project level — it must see EVERY thread of
      // that project (same owner), never just the promoting thread, and never
      // another project's or another account's threads.
      ctx = await make();
      await ctx.stores.memory.ensureThread({ id: "t1", ownerId: "acct-a", projectId: "p1" });
      await ctx.stores.memory.ensureThread({ id: "t2", ownerId: "acct-a", projectId: "p1" });
      await ctx.stores.memory.ensureThread({ id: "t3", ownerId: "acct-a", projectId: "other" });
      await ctx.stores.memory.ensureThread({ id: "t4", ownerId: "acct-b", projectId: "p1" });
      const seed = async (threadId: string, text: string, at: number) =>
        ctx.stores.memory.appendObservation({
          threadId,
          sourceMessageRange: ["m1", "m1"],
          observationText: text,
          observedAt: new Date(at),
        });
      await seed("t1", "from-t1", 1000);
      await seed("t2", "from-t2", 2000);
      await seed("t3", "from-other-project", 3000);
      await seed("t4", "from-other-account", 4000);

      const obs = await ctx.stores.memory.listObservations({
        accountId: "acct-a",
        projectId: "p1",
      });
      expect(obs.map((o) => o.observationText)).toEqual(["from-t1", "from-t2"]);
    });

    it("listObservations aggregates across a RESOURCE's threads the same way", async () => {
      ctx = await make();
      await ctx.stores.memory.ensureThread({ id: "t1", ownerId: "acct-a", resourceId: "r1" });
      await ctx.stores.memory.ensureThread({ id: "t2", ownerId: "acct-a", resourceId: "r1" });
      await ctx.stores.memory.ensureThread({ id: "t3", ownerId: "acct-a", resourceId: "zz" });
      const seed = async (threadId: string, text: string, at: number) =>
        ctx.stores.memory.appendObservation({
          threadId,
          sourceMessageRange: ["m1", "m1"],
          observationText: text,
          observedAt: new Date(at),
        });
      await seed("t1", "res-a", 1000);
      await seed("t2", "res-b", 2000);
      await seed("t3", "res-other", 3000);

      const obs = await ctx.stores.memory.listObservations({
        accountId: "acct-a",
        resourceId: "r1",
      });
      expect(obs.map((o) => o.observationText)).toEqual(["res-a", "res-b"]);
    });

    it("upsertReflection -> getReflection returns the latest version for an exact scope", async () => {
      ctx = await make();
      await ctx.stores.memory.upsertReflection({
        accountId: "acct-a",
        projectId: "p1",
        reflectionText: "v1",
        version: 1,
        tokenEstimate: 5,
        updatedAt: new Date(1000),
      });
      await ctx.stores.memory.upsertReflection({
        accountId: "acct-a",
        projectId: "p1",
        reflectionText: "v2",
        version: 2,
        tokenEstimate: 6,
        updatedAt: new Date(2000),
      });
      const got = await ctx.stores.memory.getReflection({ projectId: "p1", accountId: "acct-a" });
      expect(got?.version).toBe(2);
      expect(got?.reflectionText).toBe("v2");
      // Scope isolation: a thread-scoped read must NOT see the project row.
      expect(
        await ctx.stores.memory.getReflection({ threadId: "p1", accountId: "acct-a" }),
      ).toBeNull();
      // Account isolation: same project id under another account must NOT see it.
      expect(
        await ctx.stores.memory.getReflection({ projectId: "p1", accountId: "acct-b" }),
      ).toBeNull();
    });

    // docs/12 (Codex review fix) — the reflection-rebuild half of forgetting:
    // listActiveReflectionScopes (what decay enqueues rebuilds for) + archiveReflections
    // (clears a forgotten scope) + getReflection filtering to ACTIVE only.
    it("archiveReflections clears every version of a scope; getReflection then returns null; listActiveReflectionScopes drops it", async () => {
      ctx = await make();
      const m = ctx.stores.memory;
      // Two scopes for one account: a project reflection (2 versions) + a resource one.
      await m.upsertReflection({
        accountId: "acct-a",
        projectId: "p1",
        reflectionText: "p-v1",
        version: 1,
        tokenEstimate: 4,
        updatedAt: new Date(1000),
      });
      await m.upsertReflection({
        accountId: "acct-a",
        projectId: "p1",
        reflectionText: "p-v2",
        version: 2,
        tokenEstimate: 4,
        updatedAt: new Date(2000),
      });
      await m.upsertReflection({
        accountId: "acct-a",
        resourceId: "r1",
        reflectionText: "r-v1",
        version: 1,
        tokenEstimate: 4,
        updatedAt: new Date(1000),
      });

      // Both scopes are active reflection targets the decay job would rebuild.
      const scopesBefore = await m.listActiveReflectionScopes?.("acct-a");
      expect(scopesBefore).toEqual(
        expect.arrayContaining([
          { accountId: "acct-a", projectId: "p1" },
          { accountId: "acct-a", resourceId: "r1" },
        ]),
      );
      expect(scopesBefore).toHaveLength(2);

      // Archive the project scope (its whole active observation set decayed).
      await m.archiveReflections?.({ accountId: "acct-a", projectId: "p1" });

      // getReflection now returns null for the archived scope (ALL versions cleared),
      // but the resource scope is untouched.
      expect(await m.getReflection({ accountId: "acct-a", projectId: "p1" })).toBeNull();
      expect(
        (await m.getReflection({ accountId: "acct-a", resourceId: "r1" }))?.reflectionText,
      ).toBe("r-v1");
      // Only the resource scope remains an active rebuild target.
      expect(await m.listActiveReflectionScopes?.("acct-a")).toEqual([
        { accountId: "acct-a", resourceId: "r1" },
      ]);

      // docs/12 (Codex review fix II) — the version HIGH-WATER survives the archive
      // (it counts every status), so a rebuild writes v3, never resetting to v1.
      expect(
        await m.getReflectionVersionHighWater?.({ accountId: "acct-a", projectId: "p1" }),
      ).toBe(2);
      await m.upsertReflection({
        accountId: "acct-a",
        projectId: "p1",
        reflectionText: "p-v3 (revived)",
        version: 3,
        tokenEstimate: 4,
        updatedAt: new Date(3000),
      });
      const revived = await m.getReflection({ accountId: "acct-a", projectId: "p1" });
      expect(revived?.version).toBe(3); // active again, sequence continued
      expect(revived?.reflectionText).toBe("p-v3 (revived)");
    });

    it("decay archives every affected reflection and queues only parent aggregate targets", async () => {
      ctx = await make();
      const m = ctx.stores.memory;
      if (m.archiveObservations === undefined || m.commitReflectionJob === undefined) {
        throw new Error("MemoryStore must fence Reflector commits after decay");
      }
      await m.ensureThread({
        id: "t-race",
        ownerId: "acct-a",
        projectId: "p-race",
        resourceId: "r-race",
      });
      const observationId = await m.appendObservation({
        threadId: "t-race",
        sourceMessageRange: ["m1", "m2"],
        observationText: "must be forgotten",
        observedAt: new Date(1000),
      });
      await m.ensureThread({ id: "t-thread-only", ownerId: "acct-a" });
      const threadObservationId = await m.appendObservation({
        threadId: "t-thread-only",
        sourceMessageRange: ["m3", "m4"],
        observationText: "thread-only memory",
        observedAt: new Date(1000),
      });
      await m.upsertReflection({
        accountId: "acct-a",
        projectId: "p-race",
        reflectionText: "old project reflection",
        version: 1,
        tokenEstimate: 4,
        updatedAt: new Date(1000),
      });
      await m.upsertReflection({
        accountId: "acct-a",
        threadId: "t-thread-only",
        reflectionText: "old thread reflection",
        version: 1,
        tokenEstimate: 4,
        updatedAt: new Date(1000),
      });
      await m.upsertReflection({
        accountId: "acct-a",
        resourceId: "r-race",
        reflectionText: "old resource reflection",
        version: 1,
        tokenEstimate: 4,
        updatedAt: new Date(1000),
      });
      await m.enqueueJob({
        type: "reflector",
        scope: { accountId: "acct-a", projectId: "p-race" },
      });
      const running = await m.claimPendingJobs(1);
      const staleJob = running[0];
      if (staleJob === undefined) throw new Error("expected running reflector job");

      await m.archiveObservations({
        accountId: "acct-a",
        ids: [observationId, threadObservationId],
        now: new Date(2000),
      });

      await expect(
        m.commitReflectionJob(staleJob.jobId, {
          leaseGeneration: staleJob.leaseGeneration ?? 0,
          target: { accountId: "acct-a", projectId: "p-race" },
          reflection: {
            action: "upsert",
            reflectionText: "stale reflection",
            version: 2,
            tokenEstimate: 4,
            updatedAt: new Date(3000),
          },
          facts: [
            {
              ownerId: "acct-a",
              projectId: "p-race",
              subjectKey: "forgotten",
              factText: "stale fact",
              contentHash: "a".repeat(64),
              validFrom: new Date(1000),
            },
          ],
          now: new Date(3000),
        }),
      ).resolves.toBeNull();
      expect(await m.getReflection({ accountId: "acct-a", projectId: "p-race" })).toBeNull();
      expect(await m.getReflection({ accountId: "acct-a", resourceId: "r-race" })).toBeNull();
      expect(await m.getReflection({ accountId: "acct-a", threadId: "t-thread-only" })).toBeNull();
      expect(await m.listActiveFacts?.({ accountId: "acct-a", projectId: "p-race" })).toEqual([]);
      const queuedScopes = (await m.claimPendingJobs(10)).map((job) => job.scope);
      expect(queuedScopes).toEqual(
        expect.arrayContaining([
          { accountId: "acct-a", projectId: "p-race" },
          { accountId: "acct-a", resourceId: "r-race" },
        ]),
      );
      expect(queuedScopes).not.toContainEqual({
        accountId: "acct-a",
        threadId: "t-thread-only",
      });
    });

    it("rolls back the job fence and every output when publication fails", async () => {
      ctx = await make();
      const m = ctx.stores.memory;
      if (m.commitReflectionJob === undefined) {
        throw new Error("MemoryStore must atomically commit Reflector output");
      }
      const target = { accountId: "acct-a", projectId: "p-atomic" };
      await m.upsertReflection({
        ...target,
        reflectionText: "v1",
        version: 1,
        tokenEstimate: 1,
        updatedAt: new Date(1000),
      });
      const jobId = await m.enqueueJob({ type: "reflector", scope: target });
      const claimed = (await m.claimPendingJobs(1))[0];
      expect(claimed?.jobId).toBe(jobId);
      const fact = {
        ownerId: "acct-a",
        projectId: "p-atomic",
        subjectKey: "atomic",
        factText: "must roll back with the failed publication",
        contentHash: "b".repeat(64),
        validFrom: new Date(1000),
      };

      const invalidFact = {
        ...fact,
        sourceObservationRange: [1n, "m"] as unknown as [string, string],
      };
      await expect(
        m.commitReflectionJob(jobId, {
          leaseGeneration: claimed?.leaseGeneration ?? 0,
          target,
          reflection: {
            action: "upsert",
            reflectionText: "v2",
            version: 2,
            tokenEstimate: 1,
            updatedAt: new Date(2000),
          },
          facts: [invalidFact],
          now: new Date(2000),
        }),
      ).rejects.toThrow();
      expect(await m.listActiveFacts?.({ accountId: "acct-a", projectId: "p-atomic" })).toEqual([]);

      await expect(
        m.commitReflectionJob(jobId, {
          leaseGeneration: claimed?.leaseGeneration ?? 0,
          target,
          reflection: {
            action: "upsert",
            reflectionText: "v2",
            version: 2,
            tokenEstimate: 1,
            updatedAt: new Date(3000),
          },
          facts: [fact],
          now: new Date(3000),
        }),
      ).resolves.toMatchObject({ reflectionId: expect.any(String) });
      expect(
        (await m.listActiveFacts?.({ accountId: "acct-a", projectId: "p-atomic" }))?.map(
          (row) => row.factText,
        ),
      ).toEqual([fact.factText]);
      expect((await m.getReflection(target))?.reflectionText).toBe("v2");
    });
  });
});
