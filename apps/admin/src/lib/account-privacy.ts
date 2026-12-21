import { writable } from 'svelte/store';

let storageWriteFailed = false;
const preference = 'helm_admin_account_privacy';

// Read synchronously on subscription so a restored SPA never paints the unmasked list.
function savedPreference(): boolean {
  try {
    return (
      storageWriteFailed ||
      (typeof window !== 'undefined' && window.localStorage.getItem(preference) === 'on')
    );
  } catch {
    return true;
  }
}

const enabled = writable(false, (set) => {
  set(savedPreference());
  if (typeof window === 'undefined') return;
  const sync = (event: StorageEvent) => {
    if (event.key === preference || event.key === null) set(savedPreference());
  };
  window.addEventListener('storage', sync);
  return () => window.removeEventListener('storage', sync);
});

export const accountPrivacy = { subscribe: enabled.subscribe };

// True while the browser refused to store the choice. Privacy mode then stays on (fail
// closed), and the header menu and the Providers page say why the switch cannot be turned off.
const storageFailed = writable(false);
export const privacyStorageFailed = { subscribe: storageFailed.subscribe };

export function setAccountPrivacy(value: boolean): boolean {
  try {
    window.localStorage.setItem(preference, value ? 'on' : 'off');
  } catch {
    storageWriteFailed = true;
    storageFailed.set(true);
    enabled.set(true);
    return false;
  }
  storageWriteFailed = false;
  storageFailed.set(false);
  enabled.set(value);
  return true;
}

// A stable display reference across sorting, refreshes and pages. Used only for
// presentation and read-only drill-downs. API operations still use the real ID.
export function accountAlias(provider: string, account: string): string {
  let hash = 2166136261;
  const identity = JSON.stringify([provider, account]);
  for (let i = 0; i < identity.length; i++) {
    hash = Math.imul(hash ^ identity.charCodeAt(i), 16777619);
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(7, '0');
}

export function displayAccount(privacy: boolean, provider: string, id: string, label = id): string {
  return privacy ? `#${accountAlias(provider, id)}` : label;
}
