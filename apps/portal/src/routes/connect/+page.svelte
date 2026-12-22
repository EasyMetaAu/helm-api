<script lang="ts">
  import {
    BrandIcon,
    Callout,
    Card,
    CardGrid,
    FactGrid,
    Page,
    Segmented,
    Select,
  } from "@helm/ui";
  import { base } from "$app/paths";
  import { goto } from "$app/navigation";
  import { page as pageStore } from "$app/stores";
  import { t } from "$lib/i18n";
  import { getKey } from "$lib/auth";
  import { getMe, type Me } from "$lib/api/portal";
  import { onDestroy, untrack } from "svelte";
  import {
    testInferenceConnection,
    type ConnectionResult,
  } from "$lib/connection-test";
  import {
    AUTO_LANE,
    buildClaudeSnippet,
    buildCodexSnippet,
    connectSearch,
    CUSTOM_LANE,
    laneChoices,
    parseConnectQuery,
    type ConnectClient,
    type ConnectOs,
  } from "$lib/connect";

  // base_url is derived from the page origin — the whole point of this page is to
  // stop users guessing whether it needs /v1 (docs/12 §5). We surface BOTH forms.
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const baseNoV1 = origin; // Claude Code wants NO /v1
  const baseV1 = `${origin}/v1`; // Codex + OpenAI SDK want /v1
  const mcpUrl = `${origin}/mcp`;

  const key = getKey() ?? "helm_...";
  let showKey = $state(false);
  const keyForDisplay = $derived(showKey ? key : maskKey(key));
  function maskKey(k: string): string {
    if (k.length < 8) return k;
    return `${k.slice(0, 10)}…${k.slice(-3)}`;
  }

  let mcpEnabled = $state(false);
  $effect(() => {
    // Only show the MCP tab if the server has memory MCP on — /me doesn't carry
    // that flag, so probe /mcp with a harmless tools/list; a 404 means disabled.
    void probeMcp();
  });
  async function probeMcp() {
    try {
      const res = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        }),
      });
      mcpEnabled = res.status !== 404;
    } catch {
      mcpEnabled = false;
    }
  }

  // The chosen client and shell live in the URL (?client=…&os=…), so a refresh, back/forward
  // and a copied link restore them. The shell starts from the browser's own system.
  type McpTab = "chatgpt" | "claude" | "json" | "codex" | "curl";
  let mcpTab = $state<McpTab>("chatgpt");

  const userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const query = $derived(
    parseConnectQuery($pageStore.url.searchParams, userAgent),
  );
  // Whether the visitor chose a shell (then it is kept in the URL) or it came from the browser.
  const osChosen = $derived($pageStore.url.searchParams.has("os"));
  // A link to the MCP guide only shows the guide when the gateway has MCP on.
  const tab = $derived<ConnectClient>(
    query.client === "mcp" && !mcpEnabled ? "claude" : query.client,
  );
  const os = $derived<ConnectOs>(query.os);

  function navigate(next: { client: ConnectClient; os: ConnectOs | null }) {
    const search = connectSearch(next);
    void goto(search ? `?${search}` : "?", { keepFocus: true, noScroll: true });
  }

  // Client selector options; the MCP entry only appears when the gateway has it on.
  const clientTabs = $derived([
    {
      id: "claude" as const,
      label: "Claude Code",
      hint: $t("Terminal coding agent from Anthropic"),
      icon: "claude_code",
    },
    {
      id: "codex" as const,
      label: "Codex",
      hint: $t("Terminal coding agent from OpenAI"),
      icon: "codex",
    },
    {
      id: "sdk" as const,
      label: $t("OpenAI SDK"),
      hint: $t("Python, Node, Cline, Cursor and any OpenAI-compatible tool"),
      icon: "openai_sdk",
    },
    ...(mcpEnabled
      ? [
          {
            id: "mcp" as const,
            label: $t("Memory (MCP)"),
            hint: $t("Let an agent read your Helm memory"),
            icon: "Memory",
          },
        ]
      : []),
  ]);

  let copied = $state("");
  let configCopied = $state(false);
  let copyFailed = $state(false);
  async function copy(text: string, id: string) {
    try {
      await navigator.clipboard.writeText(text.replaceAll("<KEY>", key));
      copied = id;
      copyFailed = false;
      if (["claude", "codex", "py", "node"].includes(id)) configCopied = true;
      setTimeout(() => (copied = ""), 1500);
    } catch {
      copyFailed = true;
      copied = "";
    }
  }

  let testRunning = $state(false);
  let testStage = $state<"auth" | "inference">("auth");
  let testResult = $state<ConnectionResult | null>(null);
  let testAbort: AbortController | undefined;
  onDestroy(() => testAbort?.abort());

  // Another client or shell is another setup: nothing tested or copied before applies to it.
  $effect(() => {
    void tab;
    void os;
    untrack(() => {
      testResult = null;
      configCopied = false;
      copied = "";
      copyFailed = false;
    });
  });

  // The lane the setup and the browser test use: `auto`, one of the key's lanes, or a typed name.
  let me = $state<Me | null>(null);
  $effect(() => {
    void getMe().then(
      (account) => (me = account),
      () => (me = null),
    );
  });
  const choices = $derived(laneChoices(me));
  let laneChoice = $state<string>(AUTO_LANE);
  let customLane = $state("");
  const testLane = $derived(
    laneChoice === CUSTOM_LANE ? customLane.trim() : laneChoice,
  );
  const laneOptions = $derived([
    { value: AUTO_LANE, label: AUTO_LANE },
    ...choices.lanes.map((lane) => ({ value: lane, label: lane })),
    ...(choices.custom
      ? [{ value: CUSTOM_LANE, label: $t("Type your own…") }]
      : []),
  ]);
  function laneChanged() {
    testResult = null;
    configCopied = false;
    copied = "";
  }

  async function testConnection() {
    if (testRunning || tab === "mcp" || !testLane) return;
    testRunning = true;
    testResult = null;
    testAbort = new AbortController();
    try {
      testResult = await testInferenceConnection({
        origin,
        key,
        client: tab,
        model: testLane,
        signal: testAbort.signal,
        onStage: (stage) => {
          testStage = stage;
        },
      });
    } finally {
      testRunning = false;
    }
  }

  const claudeSnippet = $derived(
    buildClaudeSnippet(os, {
      baseUrl: baseNoV1,
      key: "<KEY>",
      model: testLane,
    }),
  );
  const codexSnippet = $derived(
    buildCodexSnippet(os, { baseUrl: baseV1, key: "<KEY>", model: testLane }),
  );
  const sdkPython = $derived(`from openai import OpenAI

client = OpenAI(base_url="${baseV1}", api_key="<KEY>")
resp = client.chat.completions.create(
    model=${JSON.stringify(testLane)},
    messages=[{"role": "user", "content": "Hello"}],
)
print(resp.choices[0].message.content)`);
  const sdkNode = $derived(`import OpenAI from "openai";

const client = new OpenAI({ baseURL: "${baseV1}", apiKey: "<KEY>" });
const resp = await client.chat.completions.create({
  model: ${JSON.stringify(testLane)},
  messages: [{ role: "user", content: "Hello" }],
});
console.log(resp.choices[0].message.content);`);
  const mcpClaude = `claude mcp add --transport http helm-memory ${mcpUrl} \\
  --header "Authorization: Bearer <KEY>"`;
  const mcpJson = `{
  "mcpServers": {
    "helm-memory": {
      "type": "http",
      "url": "${mcpUrl}",
      "headers": { "Authorization": "Bearer <KEY>" }
    }
  }
}`;
  const mcpCodex = `# ~/.codex/config.toml
[mcp_servers.helm-memory]
command = "npx"
args = ["-y", "mcp-remote", "${mcpUrl}", "--header", "Authorization:Bearer <KEY>"]`;
  const mcpCurl = `curl -X POST "${mcpUrl}" \\
  -H "Authorization: Bearer <KEY>" \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;
</script>

<Page
  title={$t("Connect a client")}
  description={$t(
    "Point your tool at Helm. The base URL is filled in for you — copy and go.",
  )}
  testid="connect-wizard"
  canvas
>
  <!-- Three vertical steps, each one card: choose a client, apply the configuration, test.
       On a very wide page steps 2 and 3 sit side by side instead of stretching. -->
  <CardGrid testid="connect-grid">
  <!-- ① Choose a client: one row of options, wrapping on a phone. The selected one wears the
       shared selected surface (soft grey + a filled dot), never an ink border. -->
  <Card title={$t("1. Choose a client")} testid="connect-step-client">
    <div class="flex flex-wrap gap-3" role="tablist" aria-label={$t("Client")}>
      {#each clientTabs as ct (ct.id)}
        <button
          type="button"
          role="tab"
          aria-selected={tab === ct.id}
          data-testid={`client-${ct.id}`}
          aria-label={ct.label}
          aria-describedby={`client-hint-${ct.id}`}
          class="flex min-h-11 min-w-0 flex-1 basis-64 cursor-pointer items-center gap-3 rounded-container border border-border-frame px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 disabled:cursor-not-allowed disabled:opacity-60 {tab ===
          ct.id
            ? 'bg-neutral-soft text-ink'
            : 'bg-surface text-ink-body hover:bg-canvas'}"
          disabled={testRunning}
          onclick={() => navigate({ client: ct.id, os: osChosen ? os : null })}
        >
          <BrandIcon kind="client" name={ct.icon} size="lg" />
          <span class="flex min-w-0 flex-col gap-0.5">
            <span class="text-body font-semibold">{ct.label}</span>
            <span id={`client-hint-${ct.id}`} class="text-caption text-ink-muted"
              >{ct.hint}</span
            >
          </span>
          <span
            class="stage-dot ml-auto"
            data-state={tab === ct.id ? "served" : "idle"}
            aria-hidden="true"
          ></span>
        </button>
      {/each}
    </div>
  </Card>

  <!-- ② Apply the configuration -->
  <Card
    title={$t("2. Apply the configuration")}
    span={{ base: 12 }}
    testid="connect-step-config"
  >
    {#snippet actions()}
      {#if tab !== "mcp"}<span class="badge badge-neutral"
          >{configCopied
            ? $t("Configuration copied")
            : $t("Configuration ready to copy")}</span
        >{/if}
    {/snippet}
    <!-- One column at every width: key and choices first, then the warning and commands. -->
    <div class="flex flex-col gap-6">
      <p class="text-body text-ink-muted">
        {$t(
          "Copying does not change files on your computer. Apply the settings below in your client.",
        )}
      </p>
      <div class="flex min-w-0 flex-col gap-4">
        <FactGrid
          layout="rows"
          items={[{ label: $t("Your API key"), content: keyValue }]}
        />

        {#if tab !== "mcp"}
          <div class="flex flex-wrap items-end gap-x-8 gap-y-4">
            <div class="w-64 max-w-full">
              <label class="block text-label text-ink-muted" for="connection-lane"
                >{$t("Lane")}</label
              >
              <Select
                id="connection-lane"
                class="mt-1"
                fullWidth
                aria-label={$t("Lane")}
                bind:value={laneChoice}
                options={laneOptions}
                disabled={testRunning}
                onchange={laneChanged}
              />
              {#if laneChoice === CUSTOM_LANE}
                <input
                  class="input mt-2"
                  aria-label={$t("Lane or model name")}
                  bind:value={customLane}
                  oninput={laneChanged}
                  disabled={testRunning}
                />
              {/if}
            </div>
            {#if tab === "claude" || tab === "codex"}
              <div>
                <div class="mb-1 block text-label text-ink-muted">
                  {$t("Operating system")}
                </div>
                <Segmented
                  data-testid="os-switch"
                  label={$t("Operating system")}
                  value={os}
                  options={[
                    {
                      value: "unix",
                      label: $t("macOS / Linux"),
                      testid: "os-unix",
                    },
                    {
                      value: "windows",
                      label: $t("Windows"),
                      testid: "os-windows",
                    },
                  ]}
                  onchange={(next) => navigate({ client: tab, os: next })}
                />
              </div>
            {/if}
          </div>
          <p class="text-caption text-ink-muted">
            {$t(
              '"auto" lets Helm pick the lane for each request from its content.',
            )}
          </p>
        {/if}
        {#if copyFailed}
          <Callout tone="danger">
            {$t("Copy failed. Select and copy the configuration manually.")}
          </Callout>
        {/if}
      </div>

      <div class="flex min-w-0 flex-col gap-4">
        {#if tab === "claude"}
          <Callout tone="warn">
            {$t(
              "Base URL must NOT include /v1 for Claude Code, or you will get a 404.",
            )}
          </Callout>
          {@render codeBlock(claudeSnippet, "claude", "Claude Code")}
          <p class="text-caption text-ink-muted">
            {$t(
              "These variables only last for the current terminal window. Set them again in a new window.",
            )}
          </p>
          <p class="text-caption text-ink-muted">
            {$t("Claude Code will route through Helm on its next run.")}
          </p>
        {:else if tab === "codex"}
          <Callout tone="warn">
            {$t(
              'Codex base URL MUST include /v1 (the opposite of Claude Code) and use wire_api = "responses".',
            )}
          </Callout>
          {@render codeBlock(codexSnippet, "codex", "Codex")}
          <p class="text-caption text-ink-muted">
            {$t(
              "These variables only last for the current terminal window. Set them again in a new window.",
            )}
          </p>
        {:else if tab === "sdk"}
          <p class="text-body text-ink-muted">
            {$t(
              'Any OpenAI-compatible client (SDKs, Cline, Roo, Cursor) works with this base URL + key. Use model "auto" to let Helm route.',
            )}
          </p>
          {@render codeBlock(sdkPython, "py", "Python")}
          {@render codeBlock(sdkNode, "node", "Node")}
        {:else if tab === "mcp"}
          <p class="text-body text-ink-muted">
            {$t(
              "Give an agent access to your Helm memory over MCP. The server URL is the bare origin plus /mcp.",
            )}
          </p>

          <div
            class="flex max-w-full gap-4 overflow-x-auto border-b border-border [scrollbar-width:thin]"
            role="tablist"
            aria-label={$t("Memory MCP setup")}
          >
            <button
              type="button"
              role="tab"
              class="tab-btn min-h-11 shrink-0 whitespace-nowrap fine:min-h-0"
              aria-selected={mcpTab === "chatgpt"}
              onclick={() => (mcpTab = "chatgpt")}>{$t("ChatGPT")}</button
            >
            <button
              type="button"
              role="tab"
              class="tab-btn min-h-11 shrink-0 whitespace-nowrap fine:min-h-0"
              aria-selected={mcpTab === "claude"}
              onclick={() => (mcpTab = "claude")}>{$t("Claude Code")}</button
            >
            <button
              type="button"
              role="tab"
              class="tab-btn min-h-11 shrink-0 whitespace-nowrap fine:min-h-0"
              aria-selected={mcpTab === "json"}
              onclick={() => (mcpTab = "json")}>{$t("JSON config")}</button
            >
            <button
              type="button"
              role="tab"
              class="tab-btn min-h-11 shrink-0 whitespace-nowrap fine:min-h-0"
              aria-selected={mcpTab === "codex"}
              onclick={() => (mcpTab = "codex")}>{$t("Codex CLI")}</button
            >
            <button
              type="button"
              role="tab"
              class="tab-btn min-h-11 shrink-0 whitespace-nowrap fine:min-h-0"
              aria-selected={mcpTab === "curl"}
              onclick={() => (mcpTab = "curl")}>{$t("curl")}</button
            >
          </div>

          <div class="flex flex-col gap-3">
            {#if mcpTab === "chatgpt"}
              <p class="text-body text-ink-body">
                {$t(
                  "ChatGPT connects over OAuth, not a bearer key — you won't paste your key into ChatGPT. Instead, ChatGPT opens a Helm login page where you paste it to authorize.",
                )}
              </p>
              {@render codeBlock(mcpUrl, "mcp-chatgpt")}
              <ol
                class="flex list-decimal flex-col gap-1.5 pl-5 text-body text-ink-body"
              >
                <li>
                  {$t(
                    "In ChatGPT, open Settings → Connectors and add a custom connector / MCP server (you may need to turn on developer mode).",
                  )}
                </li>
                <li>
                  {$t("Server URL: paste the URL above (it must end in /mcp).")}
                </li>
                <li>{$t("Authentication: choose OAuth.")}</li>
                <li>
                  {$t(
                    "Client registration: choose a predefined / custom OAuth client. Enter any Client ID (e.g. helm-mcp), leave the client secret empty, and set the token endpoint auth method to none.",
                  )}
                </li>
                <li>
                  {$t(
                    "Leave the OAuth endpoints, Registration URL, and OIDC fields blank — Helm advertises them automatically via discovery.",
                  )}
                </li>
                <li>
                  {$t(
                    "Save and connect. ChatGPT opens a Helm login page — paste a Helm API key to authorize; the connection is scoped to the account behind that key.",
                  )}
                </li>
              </ol>
              <p class="text-caption text-ink-muted">
                {$t(
                  "This requires memory.mcp.oauth.enabled on the gateway, in addition to memory.mcp.enabled.",
                )}
              </p>
            {:else if mcpTab === "claude"}
              <p class="text-body text-ink-body">
                {$t(
                  "Register the server with one command. Claude Code connects over HTTP and sends your key as a bearer token.",
                )}
              </p>
              {@render codeBlock(mcpClaude, "mcp-claude")}
            {:else if mcpTab === "json"}
              <p class="text-body text-ink-body">
                {$t(
                  "Or add it to a .mcp.json file at project or user scope. The same entry works in other MCP-aware editors.",
                )}
              </p>
              {@render codeBlock(mcpJson, "mcp-json")}
            {:else if mcpTab === "codex"}
              <p class="text-body text-ink-body">
                {$t(
                  "Codex and other stdio-only clients reach the HTTP server through the mcp-remote bridge in ~/.codex/config.toml.",
                )}
              </p>
              {@render codeBlock(mcpCodex, "mcp-codex")}
            {:else}
              <p class="text-body text-ink-body">
                {$t(
                  "Check connectivity and auth with a raw JSON-RPC call. It lists the memory tools the server exposes.",
                )}
              </p>
              {@render codeBlock(mcpCurl, "mcp-curl")}
            {/if}
          </div>
        {/if}
      </div>
    </div>
  </Card>

  <!-- ③ Test and verify: two short parts, separated by a hairline (side by side once the card
       is wide enough). -->
  {#if tab !== "mcp"}
    <Card
      title={$t("3. Test and verify")}
      span={{ base: 12 }}
      testid="connect-step-verify"
    >
      <div class="grid gap-6 @min-[56rem]:grid-cols-2 @min-[56rem]:gap-0">
        <div class="flex flex-col gap-3 @min-[56rem]:pr-8">
          <h3 class="text-body font-semibold text-ink">{$t("Test through this browser")}</h3>
            <div class="flex flex-col gap-2">
              <p class="text-body text-ink-muted">
                {$t(
                  "Browser checks do not verify your local client configuration.",
                )}
              </p>
              <p class="text-caption text-ink-muted">
                {$t(
                  "Sends one short model request using this key's permissions and budget. Provider charges may apply.",
                )}
              </p>
            </div>
            <div class="flex flex-wrap items-center gap-3">
              <button
                class="btn-primary shrink-0"
                onclick={testConnection}
                disabled={testRunning || !testLane.trim()}
              >
                {testRunning ? $t("Testing…") : $t("Test inference")}
              </button>
              {#if testRunning}<button
                  class="btn-secondary"
                  onclick={() => testAbort?.abort()}>{$t("Cancel")}</button
                >{/if}
              <div aria-live="polite" class="flex flex-wrap items-center gap-2">
                {#if testRunning}<span class="text-body"
                    >{testStage === "auth"
                      ? $t("Checking authentication…")
                      : $t(
                          "Authentication passed. Waiting for a complete response…",
                        )}</span
                  >{/if}
                {#if testResult}
                  <span
                    class:badge-ok={testResult.auth}
                    class:badge-error={testResult.failure === "authentication"}
                    class:badge-neutral={!testResult.auth &&
                      testResult.failure !== "authentication"}
                    class="badge"
                    >{testResult.auth
                      ? $t("Authentication passed")
                      : testResult.failure === "authentication"
                        ? $t("Authentication failed")
                        : $t("Authentication not confirmed")}</span
                  >
                  <span
                    class:badge-ok={testResult.inference}
                    class:badge-error={!testResult.inference &&
                      testResult.failure !== "cancelled"}
                    class:badge-neutral={testResult.failure === "cancelled"}
                    class="badge"
                    >{testResult.inference
                      ? $t("Inference completed")
                      : $t("Inference not confirmed")}</span
                  >
                  {#if testResult.status !== null}<span class="text-body"
                      >HTTP {testResult.status}</span
                    >{/if}
                  {#if testResult.firstOutputMs !== null}<span class="text-body"
                      >{$t("First output")}: {testResult.firstOutputMs} ms</span
                    >{/if}
                {/if}
              </div>
            </div>
            {#if testResult}
              <div class="flex flex-col gap-2 text-body" role="status">
                {#if testResult.failure === "authentication"}
                  <p>
                    {$t(
                      "Check your key and its permissions, then sign in again if needed.",
                    )}
                  </p>
                {:else if testResult.failure === "cancelled"}
                  <p>{$t("Test cancelled. Run it again when ready.")}</p>
                {:else if testResult.failure === "timeout"}
                  <p>
                    {$t(
                      "The test timed out after 30 seconds. Check request details before retrying.",
                    )}
                  </p>
                {:else if testResult.failure === "network"}
                  <p>
                    {$t(
                      "The connection was interrupted. Check your network and retry.",
                    )}
                  </p>
                {:else if testResult.failure === "http"}
                  <p>
                    {$t(
                      "Check the lane and available capacity, then retry. An administrator can inspect the request details.",
                    )}
                  </p>
                {:else if testResult.failure === "stream"}
                  <p>
                    {$t(
                      "No complete answer was received. Open request details to investigate.",
                    )}
                  </p>
                {/if}
                {#if testResult.requestId}
                  <a
                    class="link-inline"
                    href={`${base}/requests/${encodeURIComponent(testResult.requestId)}`}
                    >{$t("View test request")}</a
                  >
                  <p class="text-caption text-ink-muted">
                    {$t("The request record may take a moment to appear.")}
                  </p>
                {/if}
              </div>
            {/if}
        </div>

        <div
          class="flex flex-col gap-3 border-t border-border-hair pt-6 @min-[56rem]:border-t-0 @min-[56rem]:border-l @min-[56rem]:pt-0 @min-[56rem]:pl-8"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="text-body font-semibold text-ink">{$t("Verify in your client")}</h3>
            <span class="badge badge-neutral">{$t("Local client not verified")}</span>
          </div>
            <p class="text-body text-ink-body">
              {#if tab === "claude"}
                {$t(
                  "Start a new Claude Code session in the configured terminal and send a short message.",
                )}
              {:else if tab === "codex"}
                {$t(
                  "Start Codex with the helm profile in the configured terminal and send a short message.",
                )}
              {:else}
                {$t(
                  "Run the configured SDK example once to send a real client request.",
                )}
              {/if}
            </p>
            <p class="text-caption text-ink-muted">
              {$t(
                "Find that request in your history and check its time and result. Browser test requests also appear there.",
              )}
            </p>
            <div>
              <a class="link-inline text-body" href={`${base}/requests`}
                >{$t("Open request history")}</a
              >
            </div>
        </div>
      </div>
    </Card>
  {/if}
  </CardGrid>
</Page>

{#snippet keyValue()}
  <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
    <span class="min-w-0 overflow-x-auto font-mono whitespace-nowrap"
      >{keyForDisplay}</span
    >
    <span class="flex flex-wrap gap-2">
      <button
        type="button"
        class="btn-secondary"
        onclick={() => (showKey = !showKey)}
      >
        {showKey ? $t("Hide") : $t("Show full key")}
      </button>
      <button
        type="button"
        class="btn-secondary"
        onclick={() => copy(key, "key")}
      >
        {copied === "key" ? $t("Copied") : $t("Copy")}
      </button>
    </span>
  </div>
{/snippet}

{#snippet codeBlock(code: string, id: string, label?: string)}
  <div class="overflow-hidden rounded-container border border-border-hair bg-canvas">
    <div
      class="flex items-center justify-between gap-3 border-b border-border-hair px-3 py-1.5"
    >
      <span class="text-caption font-semibold text-ink-muted">{label ?? ""}</span>
      <button type="button" class="btn-secondary" onclick={() => copy(code, id)}>
        {copied === id ? $t("Copied") : $t("Copy")}
      </button>
    </div>
    <pre
      class="overflow-x-auto p-3 font-mono text-caption leading-relaxed"><code
        >{code.replaceAll("<KEY>", keyForDisplay)}</code
      ></pre>
  </div>
{/snippet}
