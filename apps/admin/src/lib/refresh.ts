// Where the admin keeps the auto-refresh cadence of its pages. One key for the whole app so every
// page stays in lockstep; the older per-page keys are read once and copied over.
export const REFRESH_STORAGE = {
  storageKey: 'helm_admin_refresh_interval',
  legacyStorageKeys: [
    'helm_admin_home_refresh_interval',
    'helm_admin_requests_refresh_interval',
    'helm_admin_providers_refresh_interval',
    'helm_admin_memory_refresh_interval',
  ],
} as const;
