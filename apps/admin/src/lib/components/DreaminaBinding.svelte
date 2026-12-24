<script lang="ts">
  import { Modal, Select } from '@helm/ui';
  import { onMount, onDestroy } from 'svelte';
  import { accountPrivacy } from '$lib/account-privacy';
  import { t } from '$lib/i18n';

  type Setup = { projectId: string; imageModel?: string; videoModel?: string; maxCredits: number };
  type State = {
    enabled: boolean;
    configured: boolean;
    fixed?: boolean;
    bound: boolean;
    loggedIn: boolean;
    matches?: boolean;
    waitFailed?: boolean;
    challenge?: { url: string; code: string };
    setup?: Setup;
  };
  type Choices = {
    accountId: string;
    displayName?: string;
    credits?: string;
    canvases: { projectId: string; name: string }[];
    images: string[];
    videos: string[];
  };
  let enabled = $state(false),
    open = $state(false),
    busy = $state(false),
    error = $state(''),
    bound = $state(false);
  let session = $state<State>(),
    choices = $state<Choices>();
  let projectId = $state(''),
    imageModel = $state(''),
    videoModel = $state(''),
    maxCredits = $state(0);
  let confirmAction = $state<'disconnect' | 'logout'>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  async function request<T>(action: string, body?: object): Promise<T> {
    const res = await fetch('/admin/api/dreamina/' + action, {
      cache: 'no-store',
      ...(body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (!res.ok) throw Error('dreamina_unavailable');
    return res.json();
  }
  onMount(() => {
    void request<State>('available')
      .then((v) => {
        enabled = v.enabled === true;
        bound = v.bound;
      })
      .catch(() => {
        enabled = false;
      });
  });
  function close() {
    generation++;
    clearTimeout(timer);
    open = false;
    busy = false;
    session = undefined;
    choices = undefined;
    error = '';
    confirmAction = undefined;
  }
  onDestroy(() => {
    generation++;
    clearTimeout(timer);
  });
  async function refresh(action = 'status', body?: object) {
    const id = ++generation;
    clearTimeout(timer);
    busy = true;
    error = '';
    confirmAction = undefined;
    try {
      if (body) {
        const result = await request<State>(action, body);
        if (id !== generation) return;
        if (result.challenge) {
          session = { ...session!, ...result };
          timer = setTimeout(() => void refresh(), 2200);
          return;
        }
      }
      const next = await request<State>('status');
      if (id !== generation) return;
      session = next;
      bound = next.bound;
      choices = undefined;
      if (next.challenge) {
        timer = setTimeout(() => void refresh(), 2200);
        return;
      }
      if (next.loggedIn && !next.fixed && next.configured) {
        const list = await request<Choices>('choices');
        if (id !== generation) return;
        choices = list;
        projectId = next.matches ? (next.setup?.projectId ?? '') : '';
        imageModel = next.matches ? (next.setup?.imageModel ?? '') : '';
        videoModel = next.matches ? (next.setup?.videoModel ?? '') : '';
        maxCredits = next.matches ? (next.setup?.maxCredits ?? 0) : 0;
      }
    } catch {
      if (id === generation)
        error = $t('Could not verify Dreamina. Check the CLI account, personal space and network.');
    } finally {
      if (id === generation) busy = false;
    }
  }
  function bind() {
    if (!choices || !projectId || (!imageModel && !videoModel)) return;
    void refresh('bind', {
      accountId: choices.accountId,
      projectId,
      imageModel: imageModel || undefined,
      videoModel: videoModel || undefined,
      maxCredits,
    });
  }
</script>

{#if enabled}
  <button
    type="button"
    class="btn-secondary"
    onclick={() => {
      open = true;
      void refresh();
    }}
  >
    {#if bound}<span aria-hidden="true" class="inline-block h-2 w-2 rounded-full bg-emerald-500"
      ></span>{/if}
    {$t('Dreamina CLI')}
  </button>
{/if}

{#if open}
  {#snippet header()}<h2 class="section-header">{$t('Dreamina CLI')}</h2>{/snippet}
  {#snippet footer()}
    <div class="flex flex-wrap items-center justify-end gap-2">
      {#if confirmAction}
        <button type="button" class="btn-secondary" onclick={() => (confirmAction = undefined)}
          >{$t('Cancel')}</button
        >
        <button type="button" class="btn-primary" onclick={() => void refresh(confirmAction, {})}
          >{confirmAction === 'disconnect' ? $t('Disconnect') : $t('Sign out')}</button
        >
      {:else}
        {#if session && !session.fixed && (session.bound || session.loggedIn)}
          <button
            type="button"
            class="btn-secondary mr-auto"
            disabled={busy}
            onclick={() => (confirmAction = session?.bound ? 'disconnect' : 'logout')}
            >{session.bound ? $t('Disconnect') : $t('Sign out')}</button
          >
        {/if}
        <button type="button" class="btn-secondary" disabled={busy} onclick={() => void refresh()}
          >{$t('Refresh')}</button
        >
        {#if session?.configured && !session.loggedIn && !session.challenge}
          <button
            type="button"
            class="btn-primary"
            disabled={busy}
            onclick={() => void refresh('login', {})}>{$t('Start sign-in')}</button
          >
        {:else if choices}
          <button
            type="button"
            class="btn-primary"
            disabled={busy ||
              !projectId ||
              (!imageModel && !videoModel) ||
              !Number.isSafeInteger(maxCredits) ||
              maxCredits < 0}
            onclick={bind}
          >
            {session?.bound ? $t('Save changes') : $t('Bind account')}
          </button>
        {/if}
      {/if}
    </div>
  {/snippet}
  <Modal label={$t('Dreamina CLI')} closeLabel={$t('Close')} onclose={close} fit {header} {footer}>
    <div class="flex min-w-0 flex-col gap-4 py-2 text-body text-ink-body">
      {#if error}<p role="alert" class="alert-error">{error}</p>{/if}
      {#if confirmAction}
        <p>
          {confirmAction === 'disconnect'
            ? $t(
                'Disconnecting stops new tasks and access to pending results. The CLI stays signed in.',
              )
            : $t('Sign out of the CLI in this container?')}
        </p>
      {:else if !session}
        {#if busy}<p role="status">{$t('Loading…')}</p>{/if}
      {:else if !session.configured}
        <p>{$t('Set HELM_OAUTH_ENC_KEY before binding a Dreamina account.')}</p>
      {:else if session.challenge}
        <p role="status">{$t('Waiting for authorization…')}</p>
        <div
          class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line p-4"
        >
          <code class="break-all text-section font-semibold tracking-wider"
            >{session.challenge.code}</code
          >
          <a
            class="btn-primary"
            href={session.challenge.url}
            target="_blank"
            rel="noopener noreferrer"
            referrerpolicy="no-referrer">{$t('Authorize on Dreamina')}</a
          >
        </div>
        <p class="field-help">
          {$t('Confirm the code on the official page. This window will update automatically.')}
        </p>
      {:else if !session.loggedIn}
        {#if session.waitFailed}<p class="alert-error" role="alert">
            {$t('Authorization failed. Start again to retry.')}
          </p>{/if}
        <p>
          {$t('Sign in on the official Dreamina page, then choose a personal canvas and models.')}
        </p>
      {:else}
        {#if session.bound}
          {#if session.matches}<strong role="status" class="text-emerald-600"
              >{$t('Account bound')}</strong
            >
          {:else}<p class="alert-error" role="alert">
              {$t('The signed-in account does not match the binding.')}
            </p>{/if}
        {/if}
        {#if session.fixed}<p>{$t('This binding is managed in providers.yaml.')}</p>
        {:else if choices}
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <span class="min-w-0 break-all font-semibold"
              >{$accountPrivacy
                ? $t('Personal account')
                : choices.displayName || choices.accountId}</span
            >
            {#if choices.credits && !$accountPrivacy}<span class="text-caption text-ink-muted"
                >{$t('Available credits')} · {choices.credits}</span
              >{/if}
          </div>
          <div class="flex min-w-0 flex-col gap-1">
            <span class="field-label">{$t('Canvas')}</span>
            <Select
              fullWidth
              aria-label={$t('Canvas')}
              bind:value={projectId}
              placeholder={$t('Select a canvas')}
              options={choices.canvases.map((canvas, i) => ({
                value: canvas.projectId,
                label: $accountPrivacy ? $t('Canvas') + ' ' + (i + 1) : canvas.name,
              }))}
            />
          </div>
          {#if !choices.canvases.length}<p class="field-help">
              {$t('Create a personal canvas in Dreamina, then refresh.')}
            </p>{/if}
          <div class="grid min-w-0 gap-3 sm:grid-cols-2">
            <div class="flex min-w-0 flex-col gap-1">
              <span class="field-label">{$t('Image model')}</span>
              <Select
                fullWidth
                aria-label={$t('Image model')}
                bind:value={imageModel}
                options={[
                  { value: '', label: $t('Disabled') },
                  ...choices.images.map((value) => ({ value, label: value })),
                ]}
              />
            </div>
            <div class="flex min-w-0 flex-col gap-1">
              <span class="field-label">{$t('Video model')}</span>
              <Select
                fullWidth
                aria-label={$t('Video model')}
                bind:value={videoModel}
                options={[
                  { value: '', label: $t('Disabled') },
                  ...choices.videos.map((value) => ({ value, label: value })),
                ]}
              />
            </div>
          </div>
          <label class="flex flex-col gap-1"
            ><span class="field-label">{$t('Credit limit per task')}</span>
            <input class="input" type="number" min="0" step="1" bind:value={maxCredits} />
            <span class="field-help"
              >{$t(
                'Zero blocks paid runs. Each request also needs an explicit credit limit.',
              )}</span
            >
          </label>
          {#if session.bound && session.matches}<p class="field-help">
              {[
                session.setup?.imageModel ? 'dreamina-image' : '',
                session.setup?.videoModel ? 'dreamina-video' : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>{/if}
        {:else if busy}<p role="status">{$t('Loading…')}</p>{/if}
      {/if}
    </div>
  </Modal>
{/if}
