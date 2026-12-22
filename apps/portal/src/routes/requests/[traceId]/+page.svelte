<script lang="ts">
  import {
    Callout,
    EmptyState,
    findNeighbors,
    MemoryTrace,
    Page,
    parseFromTarget,
    RequestDetailView,
    type DetailController,
    type FactItem,
  } from "@helm/ui";
  import { page } from "$app/stores";
  import { base } from "$app/paths";
  import { replaceState } from "$app/navigation";
  import { ApiError, mcpTool } from "$lib/api/client";
  import { getRequestDetail, getRequests } from "$lib/api/portal";
  import {
    getRequestPayloadMeta,
    getRequestPayloadPart,
    rebuildSessionTranscript,
    toRequestDetail,
    type RequestDetail,
    type RequestPayloadView,
  } from "$lib/api/request-trail";
  import { servingAccountLabel } from "$lib/format/serving-account";
  import { formatNumber } from "$lib/format";
  import { locale, t } from "$lib/i18n";
  import { memoryTraceLabels } from "$lib/memory-labels";
  import ReplayDialog from "$lib/components/ReplayDialog.svelte";
  import { portalDetailDeps } from "$lib/request-detail-deps";
  import { pollRequestDetail } from "$lib/request-detail-load";
  import { portalNeighborArgs } from "$lib/request-neighbors";
  import { requestsBackTo } from "$lib/requests-filters";

  // Request detail of the key holder's own request. The page itself is the shared
  // `RequestDetailView`; this route loads the record (waiting while it is still being
  // recorded) and adds what only the portal has: a session link as the only related page,
  // pseudonyms for upstream accounts, and Replay with a confirmation.
  const requestId = $derived($page.params.traceId ?? "");
  const backTo = $derived(
    requestsBackTo($page.url.searchParams.get("from"), `${base}/requests`),
  );
  const replayProtocols = new Set([
    "openai_chat",
    "anthropic_messages",
    "openai_responses",
    "gemini",
  ]);

  let detail = $state<RequestDetail | null>(null);
  let payload = $state<RequestPayloadView | null>(null);
  let session = $state<{ ref: string; label?: string } | null>(null);
  let replayable = $state(false);
  let loadState = $state<
    "loading" | "pending" | "refresh" | "ready" | "notFound" | "error"
  >("loading");
  let refresh = $state(0);
  let showReplay = $state(false);

  async function loadPayload(id: string, signal: AbortSignal): Promise<void> {
    const metadata = await getRequestPayloadMeta(id);
    if (!signal.aborted) payload = metadata;
  }

  async function loadSessionLabel(
    ref: string,
    signal: AbortSignal,
  ): Promise<void> {
    // The owned list route can resolve a retained label for this exact reference.
    try {
      const { items } = await getRequests({ session_ref: ref, pageSize: 1 });
      const row = items[0];
      if (!signal.aborted && row?.session_ref === ref && row.session_label) {
        session = { ref, label: row.session_label };
      }
    } catch {
      // The recorded session reference remains available.
    }
  }

  async function load(id: string, signal: AbortSignal): Promise<void> {
    loadState = "loading";
    detail = null;
    payload = null;
    session = null;
    replayable = false;
    try {
      const result = await pollRequestDetail(
        () => getRequestDetail(id, signal),
        (canRefresh) => {
          loadState = canRefresh ? "refresh" : "pending";
        },
        signal,
      );
      if (result.status === 202) return;

      if (signal.aborted) return;
      const { decision } = result.data;
      detail = toRequestDetail(result.data);
      session = decision.session ?? null;
      replayable =
        decision.request_content_mode !== "none" &&
        replayProtocols.has(decision.protocol ?? "");
      loadState = "ready";
    } catch (error) {
      if (!signal.aborted) {
        loadState =
          error instanceof ApiError && error.status === 404
            ? "notFound"
            : "error";
      }
      return;
    }

    void loadPayload(id, signal);
    if (session?.ref && !session.label) {
      void loadSessionLabel(session.ref, signal);
    }
  }

  $effect(() => {
    const id = requestId;
    void refresh;
    const controller = new AbortController();
    void load(id, controller.signal);
    return () => controller.abort();
  });

  const deps = $derived(portalDetailDeps($t));

  // ── Details: who, the session link, the upstream account. The shared page adds the plain
  //    facts (provider, models, body size) after these. ──
  const facts = $derived.by((): FactItem[] => {
    const d = detail;
    if (!d) return [];
    const account = d.serving_account;
    const filter = session ? (session.label ?? session.ref) : null;
    return [
      { label: $t("Key"), value: d.key_name ?? d.key_prefix },
      ...(d.key_name && d.key_prefix
        ? [{ label: $t("Key prefix"), value: d.key_prefix, mono: true }]
        : []),
      ...(session && filter
        ? [
            {
              label: $t("Session"),
              value: session.label ?? session.ref,
              href: `${base}/requests?session=${encodeURIComponent(filter)}&range=all`,
              title: session.ref,
              valueTestid: "link-session",
              // A session id is shown head…tail with the whole id in the tooltip and on copy.
              shorten: true,
              mono: true,
              copy: true,
            },
          ]
        : []),
      {
        label: $t(
          account?.kind === "api_key" ? "Upstream API key" : "Upstream account",
        ),
        value: account ? deps.naming.label(account) : null,
        title: account?.account,
        mono: true,
      },
    ];
  });

  // ── Previous / next request (only when opened from the requests list) ───────
  // `?from=` is the list the key holder came from; the arrows walk that list in its own
  // order. Anything that is not the portal requests list shows no arrows.
  const fromList = $derived.by(() => {
    const raw = $page.url.searchParams.get("from");
    return raw && requestsBackTo(raw, `${base}/requests`) === raw ? raw : null;
  });
  const neighborsLoader = $derived.by(() => {
    const target = parseFromTarget(fromList, { base, keys: false });
    if (!fromList || !target || target.kind !== "requests") return null;
    const { query, startPage } = portalNeighborArgs(target.search, Date.now());
    return (id: string) =>
      findNeighbors(id, {
        startPage,
        maxPages: 5,
        fetchPage: async (pageNo) => {
          const res = await getRequests({ ...query, page: pageNo });
          return {
            items: res.items,
            total: res.total,
            page: res.page,
            pageSize: res.page_size,
          };
        },
      });
  });

  const replayReason = $derived(
    $t("Replay unavailable — no replayable request was recorded."),
  );
  const canReplay = (ctl: DetailController): boolean =>
    replayable && ctl.has("request");
</script>

{#snippet replayAction(ctl: DetailController)}
  <div class="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
    {#if payload !== null && !canReplay(ctl)}
      <span
        id="replay-reason"
        data-testid="replay-reason"
        class="max-w-[18rem] text-caption text-ink-muted">{replayReason}</span
      >
    {/if}
    <button
      type="button"
      data-testid="replay-request"
      class="btn-primary"
      disabled={!canReplay(ctl)}
      aria-describedby={payload !== null && !canReplay(ctl)
        ? "replay-reason"
        : undefined}
      onclick={() => (showReplay = true)}>{$t("Replay")}</button
    >
  </div>
{/snippet}

{#key requestId}
  {#if loadState === "ready" && detail}
    {@const d = detail}
    <RequestDetailView
      detail={d}
      {payload}
      {requestId}
      {deps}
      {facts}
      {base}
      {fromList}
      {neighborsLoader}
      navKey={$page}
      replaceSearch={(search) => replaceState(search, {})}
      loadPart={(part) => getRequestPayloadPart(requestId, part)}
      rebuildTranscript={() => rebuildSessionTranscript(requestId)}
      action={replayAction}
    >
      {#snippet dialogs()}
        {#if showReplay}
          <ReplayDialog {requestId} {backTo} onclose={() => (showReplay = false)} />
        {/if}
      {/snippet}
      {#snippet memoryTrace()}
        {#if d.memory}
          <MemoryTrace
            memory={d.memory}
            labels={memoryTraceLabels($t)}
            formatNumber={(value) => formatNumber(value, $locale)}
            read={(ref) => mcpTool<{ text: string }>("memory_open", { ref })}
          />
        {/if}
      {/snippet}
    </RequestDetailView>
  {:else}
    <Page title={$t("Request trail")} testid="request-detail" canvas>
      {#if loadState === "loading"}
        <p class="text-body text-ink-muted">{$t("Loading")}</p>
      {:else if loadState === "pending" || loadState === "refresh"}
        <Callout tone="warn">
          <p>{$t("This request is still being recorded")}</p>
          {#snippet actions()}
            {#if loadState === "refresh"}
              <button
                type="button"
                class="btn-secondary"
                onclick={() => (refresh += 1)}>{$t("Refresh")}</button
              >
            {/if}
          {/snippet}
        </Callout>
      {:else if loadState === "notFound"}
        <EmptyState
          testid="detail-not-found"
          title={$t(
            "Request not found — it may have been cleaned up by the retention policy or belong to another key.",
          )}
        />
      {:else}
        <Callout tone="danger" testid="detail-error">
          <p class="font-medium">{$t("Could not load this request.")}</p>
          {#snippet actions()}
            <button
              type="button"
              data-testid="detail-retry"
              class="btn-secondary"
              onclick={() => (refresh += 1)}>{$t("Retry")}</button
            >
          {/snippet}
        </Callout>
      {/if}
    </Page>
  {/if}
{/key}
