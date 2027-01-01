<script lang="ts">
  import { CodeBlock, Disclosure, Modal } from '@helm/ui';
  import { onMount, untrack } from 'svelte';
  import { t } from '$lib/i18n';
  import type { McpTab } from '$lib/memory-view.js';

  // "Connect via MCP" guide: a tabbed, copy-paste reference shown on the Memory page, mirroring
  // the API Keys "Connect a client" dialog. Helm's memory MCP server (docs/13) speaks the MCP
  // Streamable HTTP transport at POST /mcp on the BARE origin — NOT /v1 (that path is the
  // OpenAI/Responses chat surface). It is authed by the SAME API key as /v1, sent as a bearer
  // token, and a tool call is scoped to that key's account + default project — so the agent
  // reads and writes the very facts and summaries shown on this page.
  //
  // The endpoint is fail-closed: it only exists when memory.mcp.enabled is set on the gateway,
  // otherwise /mcp returns 404 (server.ts). That, the bare-origin rule and the OAuth setting
  // ChatGPT needs live in ONE folded "Can't connect?" so the first screen stays about doing,
  // not about protocol.
  //
  // Snippet bodies are literal template strings, NOT i18n keys — translating a URL, a CLI
  // flag, or TOML/JSON punctuation would silently break the config. Only the prose around them
  // is localized. The key is a copy-and-replace placeholder by default; a freshly-minted
  // plaintext can be injected (one-time) like the sibling dialog, but the Memory page opens
  // this without one.
  //
  // Layout: a fixed-height dialog. The title and the tab row stay on top, the Close button
  // stays at the bottom, and the text + snippet in between is the ONE scroll area, so
  // switching tabs never changes the dialog's size. The page keeps the tab in the URL
  // (`tab` in, `ontabchange` out); without them the dialog keeps its own.
  let {
    plaintextKey,
    tab = 'chatgpt',
    ontabchange,
    onclose,
  }: {
    plaintextKey?: string;
    tab?: McpTab;
    ontabchange?: (tab: McpTab) => void;
    onclose: () => void;
  } = $props();

  // ChatGPT first + default: it's the one users can't figure out alone (it goes through the
  // OAuth flow, not a copy-paste bearer config like the CLI tabs).
  let current = $state<McpTab>(untrack(() => tab));
  $effect(() => {
    current = tab;
  });

  function choose(next: McpTab): void {
    current = next;
    ontabchange?.(next);
  }

  // One tab per client; all hit the same POST /mcp endpoint with a bearer key.
  const tabs = $derived<{ id: McpTab; label: string }[]>([
    { id: 'chatgpt', label: $t('ChatGPT') },
    { id: 'claude', label: $t('Claude Code') },
    { id: 'codex', label: $t('Codex') },
    { id: 'json', label: $t('JSON') },
    { id: 'curl', label: $t('curl') },
  ]);

  // Admin is same-origin with the gateway (Hono serves it at /admin), so window.location.origin
  // IS the public base URL. SSR-safe default; resolved on mount. Under `pnpm dev` this shows
  // the Vite port — correct only when served by the gateway.
  let origin = $state('https://helm.example.com');
  onMount(() => {
    origin = window.location.origin;
  });

  // MCP endpoint = bare origin + /mcp (NOT /v1/mcp).
  let mcpUrl = $derived(`${origin}/mcp`);
  let keyShown = $derived(plaintextKey ?? '<your-helm-key>');

  let claudeCmd = $derived(
    `claude mcp add --transport http helm-memory ${mcpUrl} \\\n  --header "Authorization: Bearer ${keyShown}"`,
  );
  let jsonCfg = $derived(
    `{\n  "mcpServers": {\n    "helm-memory": {\n      "type": "http",\n      "url": "${mcpUrl}",\n      "headers": { "Authorization": "Bearer ${keyShown}" }\n    }\n  }\n}`,
  );
  // Codex (and any stdio-only client) reach the HTTP server through the mcp-remote bridge —
  // no space around the header colon, which trips Codex's arg parsing.
  let codexToml = $derived(
    `# ~/.codex/config.toml\n[mcp_servers.helm-memory]\ncommand = "npx"\nargs = ["-y", "mcp-remote", "${mcpUrl}", "--header", "Authorization:Bearer ${keyShown}"]`,
  );
  let curlCmd = $derived(
    `curl -X POST "${mcpUrl}" \\\n  -H "Authorization: Bearer ${keyShown}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
  );

  let notesOpen = $state(false);
</script>

{#snippet codeBlock(code: string, testid: string, label: string)}
  <CodeBlock
    {code}
    {testid}
    {label}
    copyLabel={$t('Copy')}
    copiedLabel={$t('Copied')}
    copyTone="secondary"
  />
{/snippet}

{#snippet header()}
  <h2 class="section-header">{$t('Connect via MCP')}</h2>
  <p class="mt-1 text-body text-ink-muted">
    {$t('Let ChatGPT, Claude Code and other tools look up and save the memory kept here.')}
  </p>
  <div
    class="mt-3 flex max-w-full gap-1 overflow-x-auto sm:gap-4 border-b border-border [scrollbar-width:thin]"
    role="tablist"
    aria-label={$t('Connect via MCP')}
  >
    {#each tabs as item (item.id)}
      <button
        type="button"
        role="tab"
        class="tab-btn shrink-0 whitespace-nowrap"
        aria-selected={current === item.id}
        onclick={() => choose(item.id)}>{item.label}</button
      >
    {/each}
  </div>
{/snippet}

{#snippet footer()}
  <div class="flex justify-end">
    <button type="button" class="btn-secondary" onclick={onclose}>{$t('Close')}</button>
  </div>
{/snippet}

<Modal
  closeLabel={$t('Close')}
  label={$t('Connect via MCP')}
  {onclose}
  wide
  height="h-[min(34rem,calc(100dvh-2rem))]"
  {header}
  {footer}
>
  <div class="flex flex-col gap-4 py-1">
    {#if plaintextKey}
      <p data-testid="connect-secret-note" class="text-body text-warning-fg">
        {$t('These snippets include your API key. Copy what you need now and keep it private.')}
      </p>
    {/if}

    {#if current === 'chatgpt'}
      <p class="text-body text-ink-body">
        {$t(
          'ChatGPT signs in through a Helm login page, so your key never goes into ChatGPT itself.',
        )}
      </p>
      {@render codeBlock(mcpUrl, 'snippet-mcp-chatgpt', $t('Server address'))}
      <ol
        class="flex list-decimal flex-col gap-1.5 pl-5 text-body text-ink-body"
        data-testid="mcp-steps"
      >
        <li>{$t('Copy the server address.')}</li>
        <li>
          {$t(
            'In ChatGPT, open Settings → Connectors and add a custom connector. You may need to turn on developer mode first.',
          )}
        </li>
        <li>{$t('Paste the address as the server URL and choose OAuth to sign in.')}</li>
        <li>
          {$t(
            'Enter any client ID, for example helm-mcp. Leave the client secret empty and set the token method to none. Leave the other fields empty; Helm fills them in.',
          )}
        </li>
        <li>
          {$t(
            'Save. ChatGPT opens a Helm login page: paste a Helm key there to allow the connection.',
          )}
        </li>
      </ol>
    {:else if current === 'claude'}
      <p class="text-body text-ink-body">
        {$t(
          'Run this once in a terminal. It adds Helm memory to Claude Code and signs in with your key.',
        )}
      </p>
      {@render codeBlock(claudeCmd, 'snippet-mcp-claude', $t('Terminal command'))}
    {:else if current === 'json'}
      <p class="text-body text-ink-body">
        {$t('Or add it to a .mcp.json file. Most tools that support MCP read the same entry.')}
      </p>
      {@render codeBlock(jsonCfg, 'snippet-mcp-json', $t('Config file'))}
    {:else if current === 'codex'}
      <p class="text-body text-ink-body">
        {$t('Codex reaches Helm through a small helper. Add this to ~/.codex/config.toml.')}
      </p>
      {@render codeBlock(codexToml, 'snippet-mcp-codex', $t('Config file'))}
    {:else}
      <p class="text-body text-ink-body">
        {$t('Check that the address and key work. The reply lists what the memory can do.')}
      </p>
      {@render codeBlock(curlCmd, 'snippet-mcp-curl', $t('Terminal command'))}
    {/if}

    <Disclosure kind="advanced" label={$t('Can’t connect?')} bind:open={notesOpen}>
      <div class="flex flex-col gap-2 text-body text-ink-muted">
        <p>
          {$t(
            'The address always ends in /mcp and has no /v1 in it. Your key is sent in the Authorization header.',
          )}
        </p>
        <p>
          {$t(
            'If the address answers “not found”, turn on memory.mcp.enabled in the gateway settings. ChatGPT also needs memory.mcp.oauth.enabled.',
          )}
        </p>
      </div>
    </Disclosure>
  </div>
</Modal>
