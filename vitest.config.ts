import { defineConfig } from "vitest/config";

const excludeStoreTests = process.env.HELM_CI_FAST === "1";

export default defineConfig({
  test: {
    // Conservative local default. Hosted CI supplies --maxWorkers from nproc
    // here at the root, where Vitest schedules files across all projects.
    maxWorkers: 2,
    // Multi-project run: the node-only packages/gateway suite plus the admin
    // SvelteKit suite (its own config adds the Svelte compiler + jsdom). One
    // `vitest run` (= `pnpm test`) executes both. `apps/admin` is intentionally
    // excluded from the node project so its `.svelte` imports never hit the
    // node environment.
    projects: [
      {
        test: {
          name: "node",
          include: [
            "packages/**/*.test.ts",
            "apps/gateway/**/*.test.ts",
            "scripts/**/*.test.ts",
            // Portal has no Svelte test project; its pure-TS helper tests (no
            // `$lib`/`$app` aliases, no .svelte imports) run in the node project.
            "apps/portal/src/lib/**/*.test.ts",
          ],
          exclude: [
            "**/node_modules/**",
            "**/dist/**",
            // @helm/ui ships Svelte source; it runs in its own jsdom project below.
            "packages/ui/**",
            ...(excludeStoreTests ? ["**/src/store/**"] : []),
            // Only the two CI shards delegate this suite to the existing full build.
            ...(excludeStoreTests && process.env.HELM_CI_ADMIN_STATIC_IN_VERIFY === "1"
              ? ["apps/gateway/src/routes/admin-static.test.ts"]
              : []),
            "packages/core/src/store/postgres/concurrency-leases.real-postgres.test.ts",
          ],
          // Cold PGlite starts and tests that replay migrations from scratch
          // need a larger per-test budget than ordinary unit tests.
          testTimeout: 60_000,
          hookTimeout: 60_000,
          environment: "node",
          setupFiles: ["./vitest.setup.ts"],
          // Native addons (better-sqlite3) must be loaded by Node's require, not
          // transformed by Vite — otherwise the .node bindings cannot be located.
          server: {
            deps: {
              external: ["better-sqlite3"],
            },
          },
        },
      },
      "./apps/admin/vitest.config.ts",
      "./packages/ui/vitest.config.ts",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      all: true,
      include: [
        "packages/*/src/**/*.ts",
        "apps/gateway/src/**/*.ts",
        "apps/admin/src/**/*.{ts,svelte}",
        "packages/ui/src/**/*.{ts,svelte}",
      ],
      exclude: [
        "**/*.test.ts",
        "**/*.spec.ts",
        "**/*.type-test.ts",
        "**/*.d.ts",
        "**/types.ts",
        "**/ports.ts",
        "**/test/**",
        "**/e2e/**",
        "**/fixtures/**",
        "**/node_modules/**",
        "**/dist/**",
        "**/build/**",
        "**/.svelte-kit/**",
        "**/*.config.*",
        "apps/admin/src/lib/test/**",
        "apps/admin/src/locales/**",
        "apps/admin/src/app.html",
        "apps/gateway/src/routes/admin/deps.ts",
        "packages/core/src/protocol/transformer.ts",
        // Integration bootstrap + UI scaffolding: behaviour is exercised by the
        // Playwright e2e suite (protocol/routing/admin specs), not by unit tests.
        // Unit-testing the line-by-line wiring of `buildServer` or SvelteKit route
        // pages adds ~zero marginal benefit, so they are scoped out of the unit
        // coverage metric (the files still ship with regression tests where they
        // have extractable logic — see server.test.ts / server.helpers.test.ts).
        "apps/gateway/src/server.ts",
        "apps/gateway/src/index.ts",
        "apps/admin/src/routes/**",
        "apps/admin/src/lib/i18n/extraction-anchors.svelte",
      ],
      thresholds: {
        statements: 90,
        branches: 85,
        functions: 93,
        lines: 90,
      },
    },
  },
});
