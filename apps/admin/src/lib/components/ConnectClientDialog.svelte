<script lang="ts">
  import { Modal } from '@helm/ui';
  import { onMount } from 'svelte';
  import { CodeBlock } from '@helm/ui';
  import { t } from '$lib/i18n';

  // "Connect a client" guide: a tabbed, copy-paste integration reference shown on
  // the API Keys page. Its whole reason to exist is the ASYMMETRIC base-URL footgun
  // (the #1 onboarding mistake): Anthropic clients (Claude Code) append /v1/messages
  // themselves, so they take the BARE origin — a trailing /v1 yields /v1/v1/messages
  // → 404. Codex appends /responses, so it MUST get origin + /v1. Same gateway, two
  // conventions; we spell both out as ready-to-paste snippets so nobody has to read
  // the spec. (See docs/08 client recipes + the helm-claude-code-base-url memo.)
  //
  // The key in the snippets is a placeholder by default. When opened straight from
  // the create-key reveal, the freshly-minted plaintext is injected (one-time) so
  // the operator can copy a complete, working config — it is passed in as a prop,
  // never persisted or re-fetched here (CLAUDE.md 原则7 / docs/06).
  //
  // Layout: a fixed-height dialog. The title and the tab row stay on top, the Close
  // button stays at the bottom, and the text + snippet in between is the ONE scroll
  // area, so switching tabs never changes the dialog's size.
  let { plaintextKey, onclose }: { plaintextKey?: string; onclose: () => void } = $props();

  type Tab = 'claude' | 'codex' | 'grok' | 'gemini' | 'openclaw' | 'sdk';
  let tab = $state<Tab>('claude');

  // One tab per client; the base-URL convention differs across them by design.
  const tabs = $derived<{ id: Tab; label: string }[]>([
    { id: 'claude', label: $t('Claude Code') },
    { id: 'codex', label: $t('Codex CLI') },
    { id: 'grok', label: 'Grok Build' },
    { id: 'gemini', label: $t('Gemini') },
    { id: 'openclaw', label: $t('OpenClaw') },
    { id: 'sdk', label: $t('OpenAI / Anthropic SDK') },
  ]);

  // The gateway is same-origin with this SPA (Hono serves the admin at /admin), so
  // window.location.origin IS the public base URL. SSR-safe default for the first
  // paint; resolved on mount. Caveat: under `pnpm dev` the admin runs on its own
  // Vite port, so this shows the dev URL — correct only when served by the gateway.
  let origin = $state('https://helm.example.com');
  onMount(() => {
    origin = window.location.origin;
  });

  // Anthropic path = bare origin (NO /v1); OpenAI/Responses path = origin + /v1.
  let baseBare = $derived(origin);
  let baseV1 = $derived(`${origin}/v1`);
  // Real minted key when injected post-creation, else a copy-and-replace placeholder.
  let keyShown = $derived(plaintextKey ?? '<your-helm-key>');

  // Snippet bodies are literal template strings, NOT i18n keys — translating a URL,
  // a flag, or TOML punctuation would silently break the config. Only the prose
  // around them is localized.
  let claudeEnv = $derived(
    `export ANTHROPIC_BASE_URL="${baseBare}"\nexport ANTHROPIC_AUTH_TOKEN="${keyShown}"`,
  );
  let codexToml = $derived(
    `# ~/.codex/config.toml\n[model_providers.helm]\nname = "Helm"\nbase_url = "${baseV1}"\nenv_key = "HELM_API_KEY"\nwire_api = "responses"\nsupports_websockets = true\n\n# then, in your shell:\nexport HELM_API_KEY="${keyShown}"`,
  );
  let grokEnv = $derived(
    `export GROK_MODELS_BASE_URL="${baseV1}"\nexport GROK_XAI_API_BASE_URL="${baseV1}"\nexport XAI_API_KEY="${keyShown}"\n\ngrok -m auto`,
  );
  // Gemini CLI / Google GenAI SDK read GOOGLE_GEMINI_BASE_URL and append the
  // /v1beta/models/{model}:generateContent path themselves — so this is the BARE
  // origin, mirroring the Anthropic footgun (a trailing /v1 double-prefixes).
  let geminiEnv = $derived(
    `export GOOGLE_GEMINI_BASE_URL="${baseBare}"\nexport GEMINI_API_KEY="${keyShown}"`,
  );
  let geminiCurl = $derived(
    `curl "${baseBare}/v1beta/models/auto:generateContent" \\\n  -H "Content-Type: application/json" \\\n  -H "x-goog-api-key: ${keyShown}" \\\n  -d '{"contents":[{"parts":[{"text":"Hello from Helm"}]}]}'`,
  );
  let openclawCfg = $derived(`base_url: ${baseV1}\napi_key: ${keyShown}\nmodel: auto`);
  let sdkOpenai = $derived(
    `from openai import OpenAI\n\nclient = OpenAI(base_url="${baseV1}", api_key="${keyShown}")\nclient.chat.completions.create(model="auto", messages=[...])`,
  );
  let sdkAnthropic = $derived(
    `from anthropic import Anthropic\n\nclient = Anthropic(base_url="${baseBare}", auth_token="${keyShown}")\nclient.messages.create(model="auto", max_tokens=1024, messages=[...])`,
  );
</script>

{#snippet codeBlock(code: string, testid: string)}
  <CodeBlock
    {code}
    {testid}
    label={testid.replace('snippet-', '')}
    copyLabel={$t('Copy')}
    copiedLabel={$t('Copied')}
  />
{/snippet}

{#snippet header()}
  <h2 class="section-header">{$t('Connect a client')}</h2>
  <div
    class="mt-3 flex max-w-full gap-4 overflow-x-auto border-b border-border [scrollbar-width:thin]"
    role="tablist"
    aria-label={$t('Connect a client')}
  >
    {#each tabs as item (item.id)}
      <button
        type="button"
        role="tab"
        class="tab-btn shrink-0 whitespace-nowrap"
        aria-selected={tab === item.id}
        onclick={() => (tab = item.id)}>{item.label}</button
      >
    {/each}
  </div>
{/snippet}

{#snippet footer()}
  <div class="flex justify-end">
    <button type="button" class="btn-secondary" onclick={onclose}>{$t('Close')}</button>
  </div>
{/snippet}

<Modal closeLabel={$t('Close')} label={$t('Connect a client')} {onclose} wide {header} {footer}>
  <p class="text-body text-ink-muted">
    {$t(
      'Point your tool at Helm by setting its base URL and API key, then send model "auto" (or a lane name) — the gateway picks the model.',
    )}
  </p>

  {#if plaintextKey}
    <p data-testid="connect-secret-note" class="mt-2 text-body text-warning-fg">
      {$t('These snippets include your API key. Copy what you need now and keep it private.')}
    </p>
  {/if}

  <div class="mt-4">
    {#if tab === 'claude'}
      <p class="mb-2 text-body text-ink-body">
        {$t(
          'Set these environment variables. The base URL is the bare origin — do NOT add /v1 (Anthropic clients append /v1/messages themselves).',
        )}
      </p>
      {@render codeBlock(claudeEnv, 'snippet-claude')}
    {:else if tab === 'codex'}
      <p class="mb-2 text-body text-ink-body">
        {$t(
          'Add a provider to ~/.codex/config.toml. The base URL MUST end in /v1 (Codex appends /responses).',
        )}
      </p>
      {@render codeBlock(codexToml, 'snippet-codex')}
    {:else if tab === 'grok'}
      <p class="mb-2 text-body text-ink-body">
        {$t(
          'Set these environment variables. The base URL MUST end in /v1 so Grok Build can discover Helm models, then start with model "auto".',
        )}
      </p>
      {@render codeBlock(grokEnv, 'snippet-grok')}
    {:else if tab === 'gemini'}
      <p class="mb-2 text-body text-ink-body">
        {$t(
          'Point the Gemini CLI at Helm with these environment variables. The base URL is the bare origin — the CLI appends /v1beta/models/{model}:generateContent itself.',
        )}
      </p>
      {@render codeBlock(geminiEnv, 'snippet-gemini-env')}
      <p class="mb-2 mt-3 text-body text-ink-body">
        {$t(
          "Or call Helm's native Gemini route directly. The base URL is the bare origin; the request path adds /v1beta/models/{model}:generateContent, and auth uses x-goog-api-key.",
        )}
      </p>
      {@render codeBlock(geminiCurl, 'snippet-gemini')}
    {:else if tab === 'openclaw'}
      <p class="mb-2 text-body text-ink-body">
        {$t(
          'Configure an OpenAI-compatible provider. The base URL ends in /v1; for the Anthropic path, use the bare origin instead.',
        )}
      </p>
      {@render codeBlock(openclawCfg, 'snippet-openclaw')}
    {:else}
      <p class="mb-2 text-body text-ink-body">
        {$t(
          'Any OpenAI- or Anthropic-compatible SDK works — only the base URL and key change. Note the /v1 on the OpenAI base URL and its absence on the Anthropic one.',
        )}
      </p>
      <div class="flex flex-col gap-3">
        {@render codeBlock(sdkOpenai, 'snippet-sdk-openai')}
        {@render codeBlock(sdkAnthropic, 'snippet-sdk-anthropic')}
      </div>
    {/if}
  </div>
</Modal>
