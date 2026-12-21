import { svelte } from '@sveltejs/vite-plugin-svelte';
import { svelteTesting } from '@testing-library/svelte/vite';
import { defineConfig } from 'vitest/config';

// @helm/ui ships Svelte source, so its tests need the Svelte compiler + jsdom.
// Wired into the repo-wide run via `test.projects` in the root vitest.config.ts.
export default defineConfig({
  plugins: [svelte(), svelteTesting()],
  test: {
    name: 'ui',
    include: ['src/**/*.test.ts'],
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./vitest.setup.ts'],
  },
});
