// Which management actions a key offers, in one place so the list menu and the key page's
// action bar always agree. The rules are the ones the list always had: the auto-minted
// internal key is read-only (the server refuses changes to it), a revoked key can only be
// viewed or permanently deleted, and a paused ("disabled") key stays fully manageable.
// An admin (root) key is for the management plane only, so it is never shared with a teammate.

import type { ApiKeyView } from '$lib/api/keys.js';

/** The server-managed key behind the memory/eval self-calls; never editable here. */
export const INTERNAL_KEY_ID = 'k_internal';

export interface KeyActions {
  reveal: boolean;
  share: boolean;
  edit: boolean;
  toggle: boolean;
  rotate: boolean;
  revoke: boolean;
  connect: boolean;
  remove: boolean;
}

export function keyActionsFor(
  key: Pick<ApiKeyView, 'key_id' | 'role' | 'disabled' | 'suspended'>,
): KeyActions {
  if (key.key_id === INTERNAL_KEY_ID) {
    return {
      reveal: false,
      share: false,
      edit: false,
      toggle: false,
      rotate: false,
      revoke: false,
      connect: false,
      remove: false,
    };
  }
  const live = !key.disabled;
  return {
    reveal: true,
    share: live && key.role !== 'root',
    edit: live,
    toggle: live,
    rotate: live,
    revoke: live,
    connect: live,
    remove: !live,
  };
}
