<script lang="ts">
  import { Modal } from '@helm/ui';
  import { onMount } from 'svelte';
  import { errorText } from '$lib/errors';
  import {
    type ApiKeyView,
    type CreatedKey,
    deleteKey,
    revealKey,
    type RevealedKey,
    revokeKey,
    rotateKey,
    updateKey,
  } from '$lib/api/keys.js';
  import EditKeyDialog from '$lib/components/EditKeyDialog.svelte';
  import { keyActionsFor } from '$lib/key-actions.js';
  import { buildShareBlock } from '$lib/key-share.js';
  import { t } from '$lib/i18n';

  // Every management dialog for ONE key at a time, shared by the keys list and the key
  // page so both open exactly the same confirmations: view full key, share with a
  // teammate, edit, rotate, revoke, delete, plus the enable/disable switch. The page
  // keeps the key data; this component never owns it and reports changes through
  // `onchange` (a patch to merge) and `onremove`.
  //
  // HARD security line (CLAUDE.md Principle 7 / docs/06): plaintext exists only in the
  // transient modal state below (reveal / share / rotate) and is wiped on close. The list
  // and the key page stay prefix-only. Revocation is irreversible (disabled:true); the
  // pause is reversible; rotation keeps the key row and its history.
  let {
    lanes,
    findKey,
    onchange,
    onremove,
  }: {
    lanes: string[];
    /** Look a key up by id (for its prefix in the confirmation copy). */
    findKey: (keyId: string) => ApiKeyView | undefined;
    /** Merge a change into the page's copy of the key. */
    onchange: (keyId: string, patch: Partial<ApiKeyView>) => void;
    onremove: (keyId: string) => void;
  } = $props();

  let error = $state<string | null>(null);
  let editingKey = $state<ApiKeyView | null>(null);
  let changingStatus = $state<string | null>(null);

  let confirmingRevoke = $state<string | null>(null);
  let revoking = $state<string | null>(null);
  let confirmingDelete = $state<string | null>(null);
  let deleting = $state<string | null>(null);

  // View full key and Share with a teammate are two views of the same revealed secret.
  let revealing = $state<string | null>(null);
  let revealedKey = $state<(RevealedKey & { prefix: string; role: ApiKeyView['role'] }) | null>(
    null,
  );
  let revealMode = $state<'reveal' | 'share'>('reveal');
  let unavailableRevealKey = $state<ApiKeyView | null>(null);
  let revealCopied = $state<boolean>(false);
  let shareCopied = $state<boolean>(false);

  let confirmingRotate = $state<string | null>(null);
  let rotating = $state<string | null>(null);
  let rotatedKey = $state<CreatedKey | null>(null);
  let rotatedCopied = $state<boolean>(false);

  // The gateway is same-origin with this SPA (served at /admin), so the page origin IS the
  // public address a teammate should use.
  let origin = $state('');
  onMount(() => {
    origin = window.location.origin;
  });

  const prefixOf = (keyId: string | null): string => (keyId ? (findKey(keyId)?.prefix ?? '') : '');
  let confirmingPrefix = $derived(prefixOf(confirmingRevoke));
  let confirmingDeletePrefix = $derived(prefixOf(confirmingDelete));
  let confirmingRotatePrefix = $derived(prefixOf(confirmingRotate));
  let unavailableRevealPrefix = $derived(unavailableRevealKey?.prefix ?? '');
  const shareBlock = $derived(
    revealedKey ? buildShareBlock({ plaintext: revealedKey.plaintext, origin }, $t) : '',
  );

  /** Which key a busy action is running on (to disable and relabel its menu item). */
  export function busy(): { revealing: string | null; changing: string | null } {
    return { revealing, changing: changingStatus };
  }

  export function edit(key: ApiKeyView): void {
    error = null;
    editingKey = key;
  }

  async function copy(value: string, onCopied: (ok: boolean) => void): Promise<void> {
    try {
      await navigator.clipboard?.writeText(value);
      onCopied(true);
    } catch {
      // Clipboard may be unavailable (insecure context); never put the secret in an error.
      onCopied(false);
    }
  }

  async function open(key: ApiKeyView, mode: 'reveal' | 'share'): Promise<void> {
    error = null;
    unavailableRevealKey = null;
    revealing = key.key_id;
    revealCopied = false;
    shareCopied = false;
    try {
      const revealed = await revealKey(key.key_id);
      revealMode = mode;
      revealedKey = { ...revealed, prefix: key.prefix, role: key.role };
    } catch (e) {
      if (
        e instanceof Error &&
        (e.name === 'FullKeyUnavailableError' ||
          e.message.includes('full key is not available') ||
          e.message.includes('full-key recovery'))
      ) {
        unavailableRevealKey = key;
        return;
      }
      error = errorText(e, $t('Failed to reveal key'));
    } finally {
      revealing = null;
    }
  }

  export function reveal(key: ApiKeyView): Promise<void> {
    return open(key, 'reveal');
  }

  export function share(key: ApiKeyView): Promise<void> {
    // An admin key is never handed to a teammate; the menu hides this, and so does a direct call.
    return open(key, keyActionsFor(key).share ? 'share' : 'reveal');
  }

  export function askRotate(keyId: string): void {
    error = null;
    confirmingRotate = keyId;
  }

  function rotateUnavailableKey(): void {
    const keyId = unavailableRevealKey?.key_id;
    unavailableRevealKey = null;
    if (keyId) askRotate(keyId);
  }

  async function confirmRotate(): Promise<void> {
    const keyId = confirmingRotate;
    if (!keyId) return;
    error = null;
    rotating = keyId;
    rotatedCopied = false;
    try {
      const rotated = await rotateKey(keyId);
      onchange(keyId, { prefix: rotated.prefix });
      confirmingRotate = null;
      rotatedKey = rotated;
    } catch (e) {
      error = errorText(e, $t('Failed to rotate key'));
    } finally {
      rotating = null;
    }
  }

  export async function toggleSuspended(key: ApiKeyView): Promise<void> {
    error = null;
    changingStatus = key.key_id;
    const suspended = !key.suspended;
    try {
      await updateKey(key.key_id, { suspended });
      onchange(key.key_id, { suspended });
    } catch (e) {
      error = errorText(e, $t('Failed to update key status'));
    } finally {
      changingStatus = null;
    }
  }

  export function askRevoke(keyId: string): void {
    error = null;
    confirmingRevoke = keyId;
  }

  async function confirmRevoke(): Promise<void> {
    const keyId = confirmingRevoke;
    if (!keyId) return;
    error = null;
    revoking = keyId;
    try {
      await revokeKey(keyId);
      // Soft disable: the key stays, marked revoked — NEVER removed.
      onchange(keyId, { disabled: true });
      confirmingRevoke = null;
    } catch (e) {
      error = errorText(e, $t('Failed to revoke key'));
    } finally {
      revoking = null;
    }
  }

  export function askDelete(keyId: string): void {
    error = null;
    confirmingDelete = keyId;
  }

  async function confirmDelete(): Promise<void> {
    const keyId = confirmingDelete;
    if (!keyId) return;
    error = null;
    deleting = keyId;
    try {
      await deleteKey(keyId);
      // Permanent delete: the key is gone (unlike revoke).
      onremove(keyId);
      confirmingDelete = null;
    } catch (e) {
      error = errorText(e, $t('Failed to delete key'));
    } finally {
      deleting = null;
    }
  }
</script>

{#if error}
  <p class="alert-error" role="alert">
    {error}
  </p>
{/if}

{#if editingKey}
  <EditKeyDialog
    key={editingKey}
    {lanes}
    onsaved={(view) => {
      onchange(view.key_id, view);
      editingKey = null;
    }}
    onclose={() => (editingKey = null)}
  />
{/if}

{#if unavailableRevealKey}
  <Modal
    closeLabel={$t('Close')}
    label={$t('Full key unavailable')}
    onclose={() => (unavailableRevealKey = null)}
  >
    <h2 class="section-header">{$t('Full key unavailable')}</h2>
    <p class="mt-2 text-body text-warning-fg">
      {$t(
        'This key was created before full-key recovery was enabled. Helm only stored a hash, so the old full value cannot be reconstructed.',
      )}
    </p>
    <p class="mt-2 text-body text-ink-muted">
      <code class="font-mono">{unavailableRevealPrefix}</code>{' '}{$t(
        'can be rotated to generate a new full key for the same key id and request history. The current value will stop working only after the next confirmation step.',
      )}
    </p>
    <div class="mt-4 flex justify-end gap-2">
      <button type="button" class="btn-secondary" onclick={() => (unavailableRevealKey = null)}
        >{$t('Cancel')}</button
      >
      <button type="button" class="btn-danger" onclick={rotateUnavailableKey}
        >{$t('Rotate this key')}</button
      >
    </div>
  </Modal>
{/if}

{#if revealedKey && revealMode === 'reveal'}
  <Modal closeLabel={$t('Close')} label={$t('Full API key')} onclose={() => (revealedKey = null)}>
    <h2 class="section-header">{$t('Full API key')}</h2>
    <p class="mt-2 text-body text-warning-fg">
      {$t('This value grants access as')}
      <code class="font-mono">{revealedKey.prefix}</code>{$t('. Keep it private.')}
    </p>
    <div class="mt-3 flex items-center gap-2">
      <code
        data-testid="revealed-key-value"
        class="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded bg-surface-300 px-3 py-2 font-mono text-body text-ink-strong"
        >{revealedKey.plaintext}</code
      >
      <button
        type="button"
        class="btn-primary-sm"
        onclick={() => revealedKey && copy(revealedKey.plaintext, (ok) => (revealCopied = ok))}
        >{revealCopied ? $t('Copied') : $t('Copy')}</button
      >
    </div>
    <div class="mt-4 flex justify-end gap-2">
      {#if revealedKey.role !== 'root'}
        <button type="button" class="btn-secondary" onclick={() => (revealMode = 'share')}
          >{$t('Share with a teammate')}</button
        >
      {/if}
      <button type="button" class="btn-secondary" onclick={() => (revealedKey = null)}
        >{$t('Close')}</button
      >
    </div>
  </Modal>
{/if}

{#if revealedKey && revealMode === 'share'}
  <Modal
    closeLabel={$t('Close')}
    label={$t('Share with a teammate')}
    onclose={() => (revealedKey = null)}
  >
    <h2 class="section-header">{$t('Share with a teammate')}</h2>
    <p class="mt-2 text-body text-ink-muted">
      {$t(
        'One note with the full key, the portal address and the connect steps. Send it only to the person who will use this key.',
      )}
    </p>
    <pre
      data-testid="share-block"
      class="mt-3 whitespace-pre-wrap break-words rounded bg-surface-300 px-3 py-2 font-mono text-caption text-ink-strong">{shareBlock}</pre>
    <div class="mt-4 flex justify-end gap-2">
      <button type="button" class="btn-secondary" onclick={() => (revealedKey = null)}
        >{$t('Close')}</button
      >
      <button
        type="button"
        data-testid="share-copy"
        class="btn-primary"
        onclick={() => copy(shareBlock, (ok) => (shareCopied = ok))}
        >{shareCopied ? $t('Copied') : $t('Copy note for a teammate')}</button
      >
    </div>
  </Modal>
{/if}

{#if confirmingRotate}
  <Modal
    closeLabel={$t('Close')}
    label={$t('Rotate key')}
    onclose={() => (confirmingRotate = null)}
    dismissible={rotating !== confirmingRotate}
  >
    <h2 class="section-header">{$t('Rotate key')}</h2>
    <p class="mt-2 text-body text-warning-fg">
      {$t('Rotate key')}
      <code class="font-mono">{confirmingRotatePrefix}</code>{$t(
        '? The current value stops working immediately. Key id, name, caps, and request history stay in place.',
      )}
    </p>
    <div class="mt-4 flex justify-end gap-2">
      <button
        type="button"
        class="btn-secondary"
        disabled={rotating === confirmingRotate}
        onclick={() => (confirmingRotate = null)}>{$t('Cancel')}</button
      >
      <button
        type="button"
        class="btn-danger"
        disabled={rotating === confirmingRotate}
        onclick={confirmRotate}
        >{rotating === confirmingRotate ? $t('Rotating…') : $t('Rotate key')}</button
      >
    </div>
  </Modal>
{/if}

{#if rotatedKey}
  <Modal
    closeLabel={$t('Close')}
    label={$t('Replacement key created')}
    onclose={() => (rotatedKey = null)}
    dismissible={false}
  >
    <h2 class="section-header">{$t('Replacement key created')}</h2>
    <p class="mt-2 text-body text-warning-fg">
      {$t('Copy this new API key. It replaces the previous value for the same key.')}
    </p>
    {#if rotatedKey.recoverable === false}
      <p class="mt-1 text-body text-warning-fg">
        {$t('Key reveal encryption is not configured, so this value cannot be recovered later.')}
      </p>
    {/if}
    <div class="mt-3 flex items-center gap-2">
      <code
        data-testid="rotated-key-value"
        class="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded bg-surface-300 px-3 py-2 font-mono text-body text-ink-strong"
        >{rotatedKey.plaintext}</code
      >
      <button
        type="button"
        class="btn-primary-sm"
        onclick={() => rotatedKey && copy(rotatedKey.plaintext, (ok) => (rotatedCopied = ok))}
        >{rotatedCopied ? $t('Copied') : $t('Copy')}</button
      >
    </div>
    <div class="mt-4 flex justify-end">
      <button type="button" class="btn-success" onclick={() => (rotatedKey = null)}
        >{$t('Done')}</button
      >
    </div>
  </Modal>
{/if}

{#if confirmingRevoke}
  <Modal
    closeLabel={$t('Close')}
    label={$t('Confirm revoke')}
    onclose={() => (confirmingRevoke = null)}
    dismissible={revoking !== confirmingRevoke}
  >
    <h2 class="section-header">{$t('Confirm revoke')}</h2>
    <p class="mt-2 text-body text-warning-fg">
      {$t('Revoke key')}
      <code class="font-mono">{confirmingPrefix}</code>{$t(
        '? This cannot be undone. Use Disable for a temporary pause.',
      )}
    </p>
    <div class="mt-4 flex justify-end gap-2">
      <button
        type="button"
        class="btn-secondary"
        disabled={revoking === confirmingRevoke}
        onclick={() => (confirmingRevoke = null)}>{$t('Cancel')}</button
      >
      <button
        type="button"
        class="btn-danger"
        disabled={revoking === confirmingRevoke}
        onclick={confirmRevoke}
        >{revoking === confirmingRevoke ? $t('Revoking…') : $t('Confirm revoke')}</button
      >
    </div>
  </Modal>
{/if}

{#if confirmingDelete}
  <Modal
    closeLabel={$t('Close')}
    label={$t('Confirm delete')}
    onclose={() => (confirmingDelete = null)}
    dismissible={deleting !== confirmingDelete}
  >
    <h2 class="section-header">{$t('Confirm delete')}</h2>
    <p class="mt-2 text-body text-warning-fg">
      {$t('Delete key')}
      <code class="font-mono">{confirmingDeletePrefix}</code>{$t(
        '? This permanently removes the revoked key. Past request logs keep an anonymized reference.',
      )}
    </p>
    <div class="mt-4 flex justify-end gap-2">
      <button
        type="button"
        class="btn-secondary"
        disabled={deleting === confirmingDelete}
        onclick={() => (confirmingDelete = null)}>{$t('Cancel')}</button
      >
      <button
        type="button"
        class="btn-danger"
        disabled={deleting === confirmingDelete}
        onclick={confirmDelete}
        >{deleting === confirmingDelete ? $t('Deleting…') : $t('Confirm delete')}</button
      >
    </div>
  </Modal>
{/if}
