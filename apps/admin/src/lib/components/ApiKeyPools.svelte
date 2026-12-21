<script lang="ts">
  import { accountPrivacy, displayAccount } from '$lib/account-privacy';
  import { tooltip } from '$lib/tooltip';
  import { onMount, onDestroy } from 'svelte';
  import {
    ApiKeyPoolsViewSchema,
    ProviderParametersSchema,
    ProviderProxySchema,
    apiKeyMatchesProvider,
    ApiKeyTestResultSchema,
    type ApiKeyTestResult,
    type ApiKeyPoolView,
    type ApiKeyAccountView,
    type ManagedProviderView,
  } from '@helm/shared';
  import { t, locale } from '$lib/i18n';
  import { formatCount, formatTimestamp, formatTokens, formatUsd } from '$lib/format';
  import Modal from './Modal.svelte';

  let {
    headless = false,
    onloaded = () => {},
    providers = [],
    onconfigure = () => {},
  }: {
    headless?: boolean;
    onloaded?: (pools: ApiKeyPoolView[]) => void;
    providers?: ManagedProviderView[];
    onconfigure?: (provider: ManagedProviderView) => void;
  } = $props();
  let pools = $state<ApiKeyPoolView[]>([]);
  let busy = $state(false);
  let error = $state('');
  let adding = $state<string | null>(null);
  let keys = $state('');
  let editing = $state<{ pool: string; account: ApiKeyAccountView } | null>(null);
  let name = $state('');
  let replacement = $state('');
  let priority = $state(50);
  let models = $state('');
  let useProxy = $state(false);
  let proxyType = $state<'http' | 'https' | 'socks5'>('http');
  let proxyHost = $state('');
  let proxyPort = $state(8080);
  let proxyUser = $state('');
  let proxyPassword = $state('');
  let savedProxyPassword = $state(false);
  let parameters = $state('');
  let deleting = $state<{ pool: string; account: ApiKeyAccountView } | null>(null);
  let testTarget = $state<{ pool: ApiKeyPoolView; account: ApiKeyAccountView } | null>(null);
  let testModel = $state('');
  let testResult = $state<ApiKeyTestResult | null>(null);
  let testBusy = $state(false);
  let testError = $state('');
  let testAbort: AbortController | null = null;
  let batchPool = $state<ApiKeyPoolView | null>(null);
  let batchModel = $state('');
  let batchBusy = $state(false);
  let batchResults = $state<
    Array<{ id: string; name: string; result?: ApiKeyTestResult; error?: string }>
  >([]);
  let batchAbort: AbortController | null = null;
  const recoverable = (account: ApiKeyAccountView) =>
    account.enabled &&
    account.state !== 'invalid' &&
    (account.state !== 'ready' || account.deniedModels.length > 0) &&
    !(account.probeUntil && account.probeUntil > Date.now());
  const defaultTestModel = (choices: string[]) =>
    choices.find((m) => m === 'gpt-6-luna') ??
    choices.find((m) => m.includes('haiku')) ??
    choices[0] ??
    '';
  function closeBatch() {
    batchAbort?.abort();
    batchPool = null;
  }
  async function runBatch() {
    if (!batchPool || batchBusy) return;
    const pool = batchPool;
    const model = batchModel;
    const controller = new AbortController();
    batchAbort = controller;
    batchBusy = true;
    batchResults = [];
    try {
      for (const account of pool.accounts.filter(
        (a) => recoverable(a) && testModels(pool, a).includes(model),
      )) {
        if (controller.signal.aborted) break;
        try {
          const result = await requestTest(pool.id, account.id, model, controller.signal);
          batchResults = [...batchResults, { id: account.id, name: account.name, result }];
        } catch {
          if (!controller.signal.aborted)
            batchResults = [
              ...batchResults,
              {
                id: account.id,
                name: account.name,
                error: $t('API key test could not start. Refresh and try again.'),
              },
            ];
        }
      }
      await run(load);
    } finally {
      batchBusy = false;
      batchAbort = null;
    }
  }
  async function requestTest(pool: string, id: string, model: string, signal: AbortSignal) {
    const res = await fetch(`${accountUrl(pool, id)}/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model }),
      signal,
    });
    if (!res.ok) throw new Error($t('API key test could not start. Refresh and try again.'));
    return ApiKeyTestResultSchema.parse(await res.json());
  }
  const testModels = (pool: ApiKeyPoolView, account: ApiKeyAccountView) =>
    (pool.testableModels ?? pool.models).filter(
      (model) =>
        (account.models === null || account.models.includes(model)) &&
        !/image|realtime|audio|live|tts|whisper|transcri/i.test(model),
    );
  export function openTest(pool: ApiKeyPoolView, account: ApiKeyAccountView) {
    testTarget = { pool, account };
    const choices = testModels(pool, account);
    testModel = defaultTestModel(choices);
    testResult = null;
    testError = '';
  }
  function closeTest() {
    testAbort?.abort();
    testTarget = null;
  }
  onDestroy(() => {
    testAbort?.abort();
    batchAbort?.abort();
  });
  async function testAccount() {
    if (!testTarget || testBusy) return;
    testBusy = true;
    testResult = null;
    testError = '';
    const controller = new AbortController();
    testAbort = controller;
    try {
      testResult = await requestTest(
        testTarget.pool.id,
        testTarget.account.id,
        testModel,
        controller.signal,
      );
      await run(load);
    } catch (e) {
      if (!controller.signal.aborted)
        testError = $t('API key test could not start. Refresh and try again.');
    } finally {
      testBusy = false;
      testAbort = null;
    }
  }
  const base = '/admin/api/api-key-pools';
  const accountUrl = (pool: string, id: string) =>
    `${base}/${encodeURIComponent(pool)}/accounts/${encodeURIComponent(id)}`;
  async function load() {
    const res = await fetch(base, { cache: 'no-store' });
    if (!res.ok) throw new Error($t('Could not load API key providers'));
    pools = ApiKeyPoolsViewSchema.parse(await res.json()).pools;
    onloaded(pools);
  }
  async function run(action: () => Promise<void>) {
    busy = true;
    error = '';
    try {
      await action();
    } catch (e) {
      error = e instanceof Error ? e.message : $t('API key operation failed');
    } finally {
      busy = false;
    }
  }
  async function write(url: string, method: string, body?: unknown) {
    const res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok)
      throw new Error(
        res.status === 409
          ? $t('Duplicate key or invalid recovery request')
          : $t('API key operation failed'),
      );
  }
  onMount(() => {
    void run(load);
  });
  const poolName = (pool: ApiKeyPoolView) =>
    displayAccount($accountPrivacy, pool.id, pool.id, pool.type) === 'anthropic'
      ? 'Claude (Anthropic)'
      : pool.id === 'openai'
        ? 'OpenAI'
        : pool.id;
  async function add() {
    if (!adding) return;
    const lines = keys
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!lines.length || lines.some((s) => s.startsWith('sk-admin-'))) {
      error = $t('Enter model API keys, not Admin keys');
      return;
    }
    const pool = pools.find((entry) => entry.id === adding);
    if (!pool || lines.some((key) => !apiKeyMatchesProvider(key, pool.type))) {
      error = $t('API key does not match the selected provider type');
      return;
    }
    await write(`${base}/${encodeURIComponent(adding)}/accounts`, 'POST', {
      accounts: lines.map((key, i) => ({ name: `API ${i + 1}`, key })),
    });
    keys = '';
    adding = null;
    await load();
  }
  export function edit(pool: string, account: ApiKeyAccountView) {
    editing = { pool, account };
    name = account.name;
    priority = account.priority;
    models = account.models?.join('\n') ?? '';
    replacement = '';
    useProxy = !!account.proxy;
    proxyType = account.proxy?.type ?? 'http';
    proxyHost = account.proxy?.host ?? '';
    proxyPort = account.proxy?.port ?? 8080;
    proxyUser = account.proxy?.username ?? '';
    proxyPassword = '';
    savedProxyPassword = account.proxy?.hasPassword ?? false;
    parameters =
      account.parameters && Object.keys(account.parameters).length
        ? JSON.stringify(account.parameters, null, 2)
        : '';
  }
  async function save() {
    if (!editing) return;
    const parsedParameters = ProviderParametersSchema.parse(
      parameters.trim() ? JSON.parse(parameters) : {},
    );
    const proxy = useProxy
      ? ProviderProxySchema.parse({
          type: proxyType,
          host: proxyHost,
          port: Number(proxyPort),
          ...(proxyUser ? { username: proxyUser } : {}),
          ...(proxyPassword ? { password: proxyPassword } : {}),
        })
      : null;
    await write(accountUrl(editing.pool, editing.account.id), 'PATCH', {
      name,
      priority,
      proxy,
      parameters: parsedParameters,
      models: models.trim()
        ? models
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean)
        : null,
      ...(replacement.trim() ? { key: replacement.trim() } : {}),
    });
    replacement = '';
    proxyPassword = '';
    editing = null;
    await load();
  }
  const statusClass = (account: ApiKeyAccountView) =>
    !account.enabled
      ? 'badge-neutral'
      : account.state === 'ready'
        ? 'badge-ok'
        : account.state === 'invalid'
          ? 'badge-error'
          : 'badge-warning';
  const stateLabel = (account: ApiKeyAccountView) =>
    !account.enabled
      ? $t('Paused manually')
      : {
          ready: $t('Available'),
          cooldown: $t('Rate limited'),
          quota_exhausted: $t('Quota exhausted'),
          invalid: $t('Invalid credential'),
        }[account.state];
  export async function refreshView() {
    await run(load);
  }
  export function addKeys(poolId: string) {
    adding = poolId;
    keys = '';
    error = '';
  }
  export function removeAccount(pool: string, account: ApiKeyAccountView) {
    deleting = { pool, account };
  }
  // List-level edits from the Providers page (same PATCH/PUT seams as the dialogs).
  export function setPriority(pool: string, account: ApiKeyAccountView, value: number) {
    void run(async () => {
      await write(accountUrl(pool, account.id), 'PATCH', { priority: value });
      await load();
    });
  }
  export function toggleAccount(pool: string, account: ApiKeyAccountView) {
    void run(async () => {
      await write(accountUrl(pool, account.id), 'PATCH', { enabled: !account.enabled });
      await load();
    });
  }
  export function batchTest(pool: ApiKeyPoolView) {
    batchPool = pool;
    batchResults = [];
    batchModel = defaultTestModel(
      pool.models.filter((model) =>
        pool.accounts.some((a) => recoverable(a) && testModels(pool, a).includes(model)),
      ),
    );
  }
  export function canTest(pool: ApiKeyPoolView, account: ApiKeyAccountView) {
    return testModels(pool, account).length > 0;
  }
  export function canRecover(pool: ApiKeyPoolView) {
    return pool.accounts.some((a) => recoverable(a) && testModels(pool, a).length > 0);
  }
  export function canRecoverAccount(account: ApiKeyAccountView) {
    return recoverable(account);
  }
  export function recoverAccount(pool: ApiKeyPoolView, account: ApiKeyAccountView) {
    openTest(pool, account);
    void testAccount();
  }
  export function accountStatus(account: ApiKeyAccountView) {
    return stateLabel(account);
  }
  export function accountStatusClass(account: ApiKeyAccountView) {
    return statusClass(account);
  }
</script>

{#if headless && error && !editing && !adding && !deleting && !testTarget && !batchPool}<p
    role="alert"
    class="alert-error"
  >
    {error}
  </p>{/if}
{#if !headless}
  <section class="mt-2 flex flex-col gap-2" aria-label={$t('API key providers')}>
    <header class="flex flex-wrap items-center gap-x-4 gap-y-2">
      <h2 class="section-header" title={$t('Rotate model API keys across accounts.')}>
        {$t('API key providers')}
      </h2>
      <div class="ml-auto flex items-center gap-2">
        <button
          type="button"
          class="btn-secondary shrink-0"
          disabled={busy}
          onclick={() => run(load)}
        >
          <svg
            class="size-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            aria-hidden="true"
            ><path d="M20 7v5h-5M4 17v-5h5" /><path
              d="M6.1 7a7 7 0 0 1 11.55-1.7L20 8M4 16l2.35 2.7A7 7 0 0 0 17.9 17"
            /></svg
          >
          {$t('Refresh API keys')}
        </button>
        <button
          type="button"
          class="btn-primary"
          disabled={busy || !pools.some((pool) => pool.configured)}
          onclick={() => {
            adding = pools.find((pool) => pool.configured)?.id ?? null;
            keys = '';
            error = '';
          }}>{$t('Add API keys')}</button
        >
      </div>
    </header>
    <div class="flex flex-col gap-4">
      {#if error}<p role="alert" class="alert-error">{error}</p>{/if}
      {#each pools as pool (pool.id)}
        <div class="flex flex-col gap-2">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h3 class="text-sm font-semibold text-ink">
              {poolName(pool)}
            </h3>
            <span class="field-help">
              {#if pool.type !== 'openai'}
                {$t('Out of credit: paused until you add credit and retry.')}
              {:else}
                {$t('Out of credit: eligible to retry after 24 hours.')}
              {/if}
            </span>
            <div class="flex w-full items-center gap-2 sm:ml-auto sm:w-auto">
              <button
                type="button"
                class="btn-secondary shrink-0"
                disabled={busy ||
                  testBusy ||
                  batchBusy ||
                  !pool.accounts.some((a) => recoverable(a) && testModels(pool, a).length > 0)}
                onclick={() => {
                  batchPool = pool;
                  batchResults = [];
                  batchModel = defaultTestModel(
                    pool.models.filter((model) =>
                      pool.accounts.some(
                        (a) => recoverable(a) && testModels(pool, a).includes(model),
                      ),
                    ),
                  );
                }}>{$t('Batch test and recover')}</button
              >
              <select
                aria-label={$t('API key rotation strategy')}
                class="select h-11 min-w-0 flex-1 sm:h-9 sm:w-40 sm:flex-none"
                value={pool.strategy}
                disabled={busy || !pool.configured}
                onchange={(e) =>
                  run(async () => {
                    await write(`${base}/${encodeURIComponent(pool.id)}/strategy`, 'PUT', {
                      strategy: e.currentTarget.value,
                    });
                    await load();
                  })}
              >
                <option value="round_robin">{$t('Round robin')}</option><option
                  value="manual_priority">{$t('Manual priority')}</option
                >
              </select>
            </div>
          </div>
          {#if !pool.configured}<p class="alert-warn">
              {$t('Encrypted credential storage is not configured.')}
            </p>{/if}
          {#if pool.accounts.length === 0}
            <div class="empty-state">
              {$t(
                'No managed API keys. Existing environment credentials remain in use only until the pool is first configured.',
              )}
            </div>
          {:else}
            <div class="cards-table-frame compact overflow-visible">
              <table class="cards-table">
                <thead class="table-head"
                  ><tr>
                    <th class="px-3 py-2 table-mode:w-[30%]">{$t('Account')}</th>
                    <th class="px-3 py-2 table-mode:w-[25%]">{$t('Status')}</th>
                    <th class="px-3 py-2">{$t('Usage (last 24 hours)')}</th>
                    {#if pool.strategy === 'manual_priority'}<th class="px-3 py-2"
                        >{$t('Priority')}</th
                      >{/if}
                    <th class="px-3 py-2 table-mode:text-right">{$t('Actions')}</th>
                  </tr></thead
                >
                <tbody>
                  {#each pool.accounts as account (account.id)}
                    {@const usage = pool.usage.find((row) => row.account === account.id)}
                    <tr>
                      <td data-label={$t('Account')}
                        ><div class="font-medium text-ink-strong">
                          {displayAccount($accountPrivacy, pool.id, account.id, account.name)}
                        </div>
                        <code class="mt-0.5 block text-xs text-ink-muted">{account.mask}</code></td
                      >
                      <td data-label={$t('Status')}>
                        <span class={statusClass(account)}>{stateLabel(account)}</span>
                        {#if account.reason}<details class="mt-1 text-xs text-ink-muted">
                            <summary
                              class="w-fit cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-2"
                              >{$t('Details')}</summary
                            >
                            <p class="mt-1 max-w-xs whitespace-normal break-words">
                              {account.reason}
                              {#if account.reasonMessage}<span class="mt-1 block"
                                  >{account.reasonMessage}</span
                                >{/if}
                            </p>
                          </details>{/if}
                        {#if account.nextRetryAt}<p class="field-help mt-1 whitespace-normal">
                            {$t('Next recovery attempt')}: {formatTimestamp(
                              account.nextRetryAt,
                              $locale,
                            )}
                          </p>{/if}
                        {#if account.probeUntil && account.probeUntil > Date.now()}<p
                            class="field-help mt-1"
                          >
                            {$t('Recovery request in progress')}
                          </p>{/if}
                      </td>
                      <td data-label={$t('Usage (last 24 hours)')} class="tabular-nums">
                        <div class="text-ink-body">
                          {$t('{requests} requests · {tokens} tokens', {
                            requests: formatCount(usage?.requests ?? 0),
                            tokens: formatTokens(usage?.tokens ?? 0),
                          })}
                        </div>
                        <div class="field-help mt-0.5" title={$t('Estimated cost')}>
                          {formatUsd(usage?.costUsd)}
                        </div>
                      </td>
                      {#if pool.strategy === 'manual_priority'}<td
                          data-label={$t('Priority')}
                          class="tabular-nums text-ink-body">{account.priority}</td
                        >{/if}
                      <td>
                        <div class="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            class="btn-secondary"
                            disabled={busy ||
                              testBusy ||
                              batchBusy ||
                              testModels(pool, account).length === 0}
                            onclick={() => openTest(pool, account)}>{$t('Test')}</button
                          >
                          <button
                            type="button"
                            class="btn-secondary"
                            disabled={busy}
                            onclick={() => edit(pool.id, account)}>{$t('Manage')}</button
                          >
                          <details class="menu">
                            <summary
                              class="menu-trigger"
                              use:tooltip={$t('More actions')}
                              aria-disabled={busy}
                              onclick={(e) => {
                                if (busy) e.preventDefault();
                              }}
                              ><span aria-hidden="true">⋯</span><span class="sr-only"
                                >{$t('More actions')}</span
                              ></summary
                            >
                            <div class="menu-panel w-48">
                              <button
                                type="button"
                                class="menu-item"
                                disabled={busy}
                                onclick={() =>
                                  run(async () => {
                                    await write(accountUrl(pool.id, account.id), 'PATCH', {
                                      enabled: !account.enabled,
                                    });
                                    await load();
                                  })}>{account.enabled ? $t('Pause') : $t('Resume')}</button
                              >
                              {#if account.enabled && account.state !== 'invalid' && (account.state !== 'ready' || account.deniedModels.length > 0)}
                                <button
                                  type="button"
                                  class="menu-item"
                                  disabled={busy ||
                                    testBusy ||
                                    batchBusy ||
                                    testModels(pool, account).length === 0 ||
                                    Boolean(account.probeUntil && account.probeUntil > Date.now())}
                                  onclick={() => {
                                    openTest(pool, account);
                                    void testAccount();
                                  }}>{$t('Try recovery')}</button
                                >
                              {/if}
                              <button
                                type="button"
                                class="menu-item-danger"
                                disabled={busy}
                                onclick={() => {
                                  deleting = { pool: pool.id, account };
                                }}>{$t('Delete')}</button
                              >
                            </div>
                          </details>
                        </div>
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {/if}
        </div>
      {/each}
    </div>
  </section>
{/if}

{#if adding}
  <Modal
    label={$t('Add API keys')}
    onclose={() => {
      if (!busy) {
        adding = null;
        keys = '';
      }
    }}
  >
    <form
      class="space-y-4"
      onsubmit={(e) => {
        e.preventDefault();
        void run(add);
      }}
    >
      <h2 class="section-header">{$t('Add API keys')}</h2>
      {#if error}<p role="alert" class="alert-error">{error}</p>{/if}
      <label class="block"
        >{$t('Provider type')}
        <select
          class="select mt-2 w-full"
          aria-label={$t('Provider type')}
          bind:value={adding}
          disabled={busy}
        >
          {#each pools as pool (pool.id)}
            <option value={pool.id} disabled={!pool.configured}>{poolName(pool)}</option>
          {/each}
        </select>
      </label>
      <label class="block"
        >{$t('API keys (one per line)')}<textarea
          class="input mt-2 w-full font-mono"
          rows="6"
          bind:value={keys}
          autocomplete="off"
          spellcheck="false"
          required
        ></textarea></label
      >
      <p class="field-help">
        {$t('Keys are encrypted on the server. Admin keys are not used for model requests.')}
      </p>
      <div class="card-actions">
        <button
          type="button"
          class="btn-secondary"
          disabled={busy}
          onclick={() => {
            adding = null;
            keys = '';
          }}>{$t('Cancel')}</button
        ><button class="btn-primary" disabled={busy}>{$t('Save API keys')}</button>
      </div>
    </form>
  </Modal>
{/if}
{#if editing}
  <Modal
    label={$t('Edit API key account')}
    onclose={() => {
      if (!busy) {
        editing = null;
        replacement = '';
      }
    }}
  >
    <form
      class="space-y-4"
      onsubmit={(e) => {
        e.preventDefault();
        void run(save);
      }}
    >
      <h2 class="section-header">{$t('Edit API key account')}</h2>
      <label class="block"
        >{$t('Name')}<input
          class="input w-full"
          type={$accountPrivacy ? 'password' : 'text'}
          bind:value={name}
          required
          maxlength="80"
        /></label
      >
      <label class="block"
        >{$t('Replacement API key (optional)')}<input
          class="input w-full"
          type="password"
          bind:value={replacement}
          autocomplete="new-password"
        /></label
      >
      <label class="block"
        >{$t('Priority')}<input
          class="input w-full"
          type="number"
          min="0"
          max="1000"
          bind:value={priority}
          required
        /></label
      >
      <label class="block"
        >{$t('Allowed models (one per line; empty means configured models)')}<textarea
          class="input w-full"
          rows="4"
          bind:value={models}
        ></textarea></label
      >
      <fieldset class="form-section space-y-3 p-3">
        <legend class="px-1 text-sm font-semibold">{$t('Account proxy')}</legend>
        <label class="checkbox-field"
          ><input class="checkbox" type="checkbox" bind:checked={useProxy} />{$t(
            'Use a proxy for this account',
          )}</label
        >
        {#if useProxy}
          <div class="grid grid-cols-2 gap-3">
            <label class="text-sm"
              >{$t('Proxy protocol')}<select class="select mt-1 w-full" bind:value={proxyType}
                ><option value="http">HTTP</option><option value="https">HTTPS</option><option
                  value="socks5">SOCKS5</option
                ></select
              ></label
            ><label class="text-sm"
              >{$t('Proxy port')}<input
                class="input mt-1 w-full"
                type="number"
                bind:value={proxyPort}
                min="1"
                max="65535"
                required
              /></label
            >
          </div>
          <label class="block text-sm"
            >{$t('Proxy host')}<input
              class="input mt-1 w-full"
              type={$accountPrivacy ? 'password' : 'text'}
              bind:value={proxyHost}
              required
              placeholder="127.0.0.1"
            /></label
          >
          <div class="grid gap-3 sm:grid-cols-2">
            <label class="text-sm"
              >{$t('Proxy username')}<input
                class="input mt-1 w-full"
                type={$accountPrivacy ? 'password' : 'text'}
                bind:value={proxyUser}
                autocomplete="off"
              /></label
            ><label class="text-sm"
              >{$t('Proxy password')}<input
                class="input mt-1 w-full"
                type="password"
                bind:value={proxyPassword}
                autocomplete="new-password"
                placeholder={savedProxyPassword ? $t('Leave blank to keep the saved password') : ''}
              /></label
            >
          </div>
        {/if}
        <p class="field-help">
          {$t(
            'Requests and account tests use this proxy. A proxy failure never falls back to direct access.',
          )}
        </p>
      </fieldset>
      <label class="block text-sm"
        >{$t('Default request parameters (JSON)')}<textarea
          class="input mt-1 w-full font-mono text-xs"
          rows="3"
          bind:value={parameters}
          placeholder={'{"temperature": 0.7, "max_tokens": 4096}'}
        ></textarea></label
      >
      <p class="field-help">
        {$t(
          'Supported fields: temperature, top_p, max_tokens, reasoning_effort. Request and lane settings take precedence. Use only values supported by this model.',
        )}
      </p>
      {#if headless}
        <p class="field-help">
          {$t('Saved key')}: <code>{editing.account.mask}</code> · {$t(
            'Leave blank to keep existing keys',
          )}
        </p>
        {@const currentPool = pools.find((p) => p.id === editing?.pool)}
        {#if currentPool}
          <label class="block text-sm"
            >{$t('API key rotation strategy')}
            <select
              class="select mt-1 w-full"
              value={currentPool.strategy}
              disabled={busy}
              onchange={(e) =>
                run(async () => {
                  await write(`${base}/${encodeURIComponent(currentPool.id)}/strategy`, 'PUT', {
                    strategy: e.currentTarget.value,
                  });
                  await load();
                })}
            >
              <option value="round_robin">{$t('Round robin')}</option><option
                value="manual_priority">{$t('Manual priority')}</option
              >
            </select>
          </label>
          <details class="form-section p-3">
            <summary class="cursor-pointer text-sm font-semibold"
              >{$t('Connection settings')}</summary
            >
            <p class="field-help mt-2">
              {$t('Shared account changes apply to every connection listed here.')}
            </p>
            {#each providers.filter((p) => p.poolId === currentPool.id) as provider (provider.id)}
              <div class="mt-3 flex items-center justify-between gap-3">
                <span class="text-sm"
                  >{displayAccount($accountPrivacy, provider.id, provider.id, provider.label)}<span
                    class="field-help block break-all"
                    >{$accountPrivacy ? '' : provider.base_url}</span
                  ></span
                >
                <button
                  type="button"
                  class="btn-secondary"
                  onclick={() => {
                    editing = null;
                    onconfigure(provider);
                  }}>{$t('Configure')}</button
                >
              </div>
            {/each}
          </details>
        {/if}
      {/if}
      <div class="card-actions">
        <button
          type="button"
          class="btn-secondary"
          disabled={busy}
          onclick={() => {
            proxyPassword = '';
            editing = null;
            replacement = '';
          }}>{$t('Cancel')}</button
        ><button class="btn-primary" disabled={busy}>{$t('Save')}</button>
      </div>
    </form>
  </Modal>
{/if}
{#if deleting}
  <Modal
    label={$t('Delete API key account')}
    onclose={() => {
      if (!busy) deleting = null;
    }}
  >
    <p>
      {$t('Delete API key account')}: {displayAccount(
        $accountPrivacy,
        deleting.pool,
        deleting.account.id,
        deleting.account.name,
      )}?
    </p>
    <div class="card-actions">
      <button type="button" class="btn-secondary" disabled={busy} onclick={() => (deleting = null)}
        >{$t('Cancel')}</button
      ><button
        class="btn-danger"
        disabled={busy}
        onclick={() =>
          run(async () => {
            if (!deleting) return;
            await write(accountUrl(deleting.pool, deleting.account.id), 'DELETE');
            deleting = null;
            await load();
          })}>{$t('Confirm delete')}</button
      >
    </div></Modal
  >
{/if}

{#if testTarget}
  <Modal label={$t('Test API key')} onclose={closeTest}>
    <h2 class="section-header mb-4">{$t('Test API key')}</h2>
    <form
      class="space-y-4"
      onsubmit={(event) => {
        event.preventDefault();
        void testAccount();
      }}
    >
      <div>
        <p class="font-medium text-ink-strong">
          {displayAccount(
            $accountPrivacy,
            testTarget.pool.id,
            testTarget.account.id,
            testTarget.account.name,
          )}
        </p>
        <code class="text-xs text-ink-muted">{testTarget.account.mask}</code>
      </div>
      <p class="field-help">
        {$t(
          'Sends one short request per key. Successful tests clear automatic quota pauses; manually paused keys stay paused. Uses upstream quota.',
        )}
      </p>
      <label class="block"
        ><span class="field-label">{$t('Model')}</span>
        <select
          class="select w-full"
          bind:value={testModel}
          disabled={testBusy}
          onchange={() => {
            testResult = null;
            testError = '';
          }}
        >
          {#each testModels(testTarget.pool, testTarget.account) as model}
            <option value={model}>{model}</option>
          {/each}
        </select>
      </label>
      {#if testError}<p class="alert-error" role="alert">
          {$accountPrivacy ? $t('Failed') : testError}
        </p>{/if}
      {#if testResult}
        <div role="status" class="space-y-2">
          <div class="flex items-center gap-2">
            <span class={testResult.ok ? 'badge-ok' : 'badge-error'}
              >{testResult.ok ? $t('Test passed') : $t('Test failed')}</span
            >
            <span class="text-xs text-ink-muted tabular-nums">{testResult.durationMs} ms</span>
          </div>
          {#if testResult.ok}<pre
              class="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm whitespace-pre-wrap break-words">{testResult.response}</pre>
          {:else}<p class="alert-error">
              {$accountPrivacy ? $t('Test failed') : testResult.error}{testResult.upstreamStatus
                ? ` · HTTP ${testResult.upstreamStatus}`
                : ''}
            </p>{/if}
        </div>
      {/if}
      <div class="card-actions">
        <button type="button" class="btn-secondary" onclick={closeTest}>{$t('Close')}</button>
        <button type="submit" class="btn-primary" disabled={testBusy || !testModel}
          >{testBusy ? $t('Testing…') : $t('Run test')}</button
        >
      </div>
    </form>
  </Modal>
{/if}

{#if batchPool}
  <Modal label={$t('Batch test and recover')} onclose={closeBatch}>
    <h2 class="section-header mb-4">{$t('Batch test and recover')} · {poolName(batchPool)}</h2>
    <p class="field-help mb-4">
      {$t(
        'Sends one short request per key. Successful tests clear automatic quota pauses; manually paused keys stay paused. Uses upstream quota.',
      )}
    </p>
    <form
      class="space-y-4"
      onsubmit={(event) => {
        event.preventDefault();
        void runBatch();
      }}
    >
      <label class="block"
        >{$t('Model')}
        <select
          class="select mt-2 w-full"
          aria-label={$t('Model')}
          bind:value={batchModel}
          disabled={batchBusy}
        >
          {#each batchPool.models.filter( (model) => batchPool!.accounts.some((a) => recoverable(a) && testModels(batchPool!, a).includes(model)), ) as model}
            <option value={model}>{model}</option>
          {/each}
        </select>
      </label>
      <ul class="space-y-2" aria-live="polite">
        {#each batchResults as item}
          <li>
            <span class="font-medium"
              >{displayAccount($accountPrivacy, batchPool.id, item.id, item.name)}</span
            >
            · {item.result?.ok
              ? $t('Test passed')
              : $accountPrivacy
                ? $t('Test failed')
                : (item.error ?? `${$t('Test failed')}: ${item.result?.error ?? ''}`)}
          </li>
        {/each}
      </ul>
      <div class="card-actions">
        <button type="button" class="btn-secondary" onclick={closeBatch}>{$t('Close')}</button>
        <button
          type="submit"
          class="btn-primary"
          disabled={batchBusy || !batchModel || batchResults.length > 0}
          >{batchBusy ? $t('Testing…') : $t('Run test')}</button
        >
      </div>
    </form>
  </Modal>
{/if}
