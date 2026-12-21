import { describe, expect, it } from 'vitest';
import { INTERNAL_KEY_ID, keyActionsFor } from './key-actions.js';

const base = { key_id: 'k1', role: 'user' as const, disabled: false, suspended: false };

describe('keyActionsFor', () => {
  it('lets an active key do everything except delete', () => {
    expect(keyActionsFor(base)).toEqual({
      reveal: true,
      share: true,
      edit: true,
      toggle: true,
      rotate: true,
      revoke: true,
      connect: true,
      remove: false,
    });
  });

  it('keeps a paused key fully manageable (Enable replaces Disable in the UI)', () => {
    expect(keyActionsFor({ ...base, suspended: true })).toMatchObject({
      toggle: true,
      edit: true,
      revoke: true,
    });
  });

  it('leaves a revoked key only reveal and permanent delete', () => {
    expect(keyActionsFor({ ...base, disabled: true })).toEqual({
      reveal: true,
      share: false,
      edit: false,
      toggle: false,
      rotate: false,
      revoke: false,
      connect: false,
      remove: true,
    });
  });

  it('never offers sharing for an admin (root) key, but keeps every other action', () => {
    const a = keyActionsFor({ ...base, role: 'root' });
    expect(a.share).toBe(false);
    expect(a).toMatchObject({
      reveal: true,
      edit: true,
      rotate: true,
      revoke: true,
      connect: true,
    });
  });

  it('gives the server-managed internal key no actions at all', () => {
    const a = keyActionsFor({ ...base, key_id: INTERNAL_KEY_ID });
    expect(Object.values(a).every((v) => v === false)).toBe(true);
  });
});
