import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ApiKeyAccounts, createSqliteDb, SqliteConfigStore, UpstreamError } from "@helm/core";
import { serve } from "@hono/node-server";
import { expect, test } from "@playwright/test";
import { buildServer } from "../src/server.js";
import { chooseOption } from "./fixtures/select.js";

// A private gateway/store keeps credential CRUD from changing the shared e2e server.
test("API key provider import, pause, edit and delete through the real admin UI", async ({
  page,
}) => {
  const root = mkdtempSync(join(tmpdir(), "helm-api-key-ui-"));
  const config = join(root, "config");
  mkdirSync(config);
  const env = { ...process.env };
  const originalCwd = process.cwd();
  process.chdir(fileURLToPath(new URL("../../../", import.meta.url)));
  let handle: Awaited<ReturnType<typeof buildServer>> | undefined;
  let server: ReturnType<typeof serve> | undefined;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    writeFileSync(join(config, "server.yaml"), "host: 127.0.0.1\nport: 8099\nbase_path: /\n");
    writeFileSync(
      join(config, "auth.yaml"),
      "require_api_key: true\nbootstrap:\n  generate_if_missing: false\n  print_once: false\n  persist_to: unused-key-file\n",
    );
    writeFileSync(
      join(config, "runtime.yaml"),
      "request_timeout_ms: 10000\nrate_limit:\n  enabled: false\n  default: { rpm: 0, tpm: 0 }\n",
    );
    writeFileSync(
      join(config, "providers.yaml"),
      "providers:\n  - name: openai\n    type: openai\n    base_url: http://127.0.0.1:8181\n    api_key_pool: { id: openai }\n    models:\n      - { alias: 'openai/gpt-4o-mini', provider_model: gpt-4o-mini }\n  - name: anthropic-api\n    type: anthropic\n    base_url: http://127.0.0.1:8181\n    api_key_pool: { id: anthropic-api }\n    models:\n      - { alias: 'anthropic-api/claude-haiku-4-5-20251001', provider_model: claude-haiku-4-5-20251001 }\n",
    );
    Object.assign(process.env, {
      HELM_DATA_DIR: root,
      HELM_PROVIDER_BASE_URL: "http://127.0.0.1:8181",
      HELM_ADMIN_ENABLED: "true",
      HELM_ADMIN_USER: "pool-ui",
      HELM_ADMIN_PASSWORD: "test-only-password",
      HELM_OAUTH_ENC_KEY: Buffer.alloc(32, 9).toString("base64"),
      HELM_SIGNALS_DISABLED: "1",
    });
    handle = await buildServer({ configDir: config, logger: { log: () => {} } });
    const handleApp = handle.app;
    const port = await new Promise<number>((resolve) => {
      server = serve({ fetch: handleApp.fetch, hostname: "127.0.0.1", port: 0 }, (info) =>
        resolve(info.port),
      );
    });
    const url = `http://127.0.0.1:${port}/admin/providers`;
    const adminHeaders = {
      Authorization: `Basic ${Buffer.from("pool-ui:test-only-password").toString("base64")}`,
    };
    await page.setExtraHTTPHeaders(adminHeaders);
    await page.addInitScript(() => {
      if (!localStorage.getItem("helm_admin_locale"))
        localStorage.setItem("helm_admin_locale", "en");
    });
    await page.setViewportSize({ width: 1440, height: 1100 });
    // Connections with no key yet are left out of the list; "Not configured" is the way to them.
    const unsetUrl = `${url}?status=unset`;
    await page.goto(url);
    await expect(page).toHaveURL(url);
    await expect(page.getByRole("table")).toHaveCount(0);
    await page.goto(unsetUrl);
    await expect(page).toHaveURL(unsetUrl);
    await expect(page).toHaveTitle(/Helm/i);
    const section = page.getByRole("region", { name: "Providers", exact: true });
    await expect(page.getByRole("table")).toHaveCount(1);
    await expect(section.getByRole("columnheader", { name: /Quota and balance/ })).toBeVisible();
    await section
      .getByRole("row")
      .filter({ hasText: "openai" })
      .getByRole("button", { name: "Add API keys", exact: true })
      .first()
      .click();
    await page
      .getByLabel("API keys (one per line)")
      .fill("sk-proj-ui-test-first\nsk-proj-ui-test-second");
    await page.getByRole("button", { name: "Save API keys" }).click();
    // The connection now has keys: it is in the main list, no longer in the "Not configured" one.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.goto(url);
    await expect(section.getByText("API 1", { exact: true })).toBeVisible();
    await expect(section.getByText("API 2", { exact: true })).toBeVisible();
    for (const name of ["API 1", "API 2"]) {
      const accountRow = section.getByRole("row").filter({ hasText: name });
      // Test is the first item of the row's ⋯ menu.
      await accountRow.getByRole("button", { name: "More actions", exact: true }).click();
      await page
        .getByRole("dialog", { name: "More actions", exact: true })
        .getByRole("button", { name: "Test", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: "Test API key" });
      await expect(dialog.getByText(name, { exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "Run test", exact: true }).click();
      await expect(dialog.getByText("Test passed", { exact: true })).toBeVisible();
      await expect(dialog.getByText("hello from mock", { exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
    }
    // Reproduce persisted quota pauses, then recover through the actual browser flow.
    const recoveryDb = createSqliteDb(join(root, "helm.db"));
    try {
      const accounts = new ApiKeyAccounts({
        store: new SqliteConfigStore(recoveryDb),
        encKey: Buffer.alloc(32, 9),
        poolId: "openai",
        timezone: "Asia/Shanghai",
      });
      for (const account of await accounts.list()) {
        const attempt = await accounts.acquire(account.id);
        if (!attempt) throw new Error("Expected a ready test key");
        await accounts.settle(
          attempt,
          new UpstreamError(
            "upstream_error",
            "billing",
            {
              error: {
                code: "credit_balance_exhausted",
                message: "Provider reports insufficient credit for this request.",
              },
            },
            429,
          ),
        );
      }
      await page.reload();
      const paused = section.getByRole("row").filter({ hasText: "API 1" });
      await expect(
        paused.getByText("Provider reports insufficient credit for this request."),
      ).toBeVisible();
      await paused.getByRole("button", { name: "More actions", exact: true }).click();
      await page
        .getByRole("dialog", { name: "More actions", exact: true })
        .getByRole("button", { name: "Batch test and recover", exact: true })
        .click();
      const batch = page.getByRole("dialog", { name: "Batch test and recover", exact: true });
      await batch.getByRole("button", { name: "Run test", exact: true }).click();
      await expect(batch.getByText(/Test passed/)).toHaveCount(2);
      expect(
        (await accounts.list()).every((a) => a.state === "ready" && a.nextRetryAt === null),
      ).toBe(true);
      await batch.getByRole("button", { name: "Close", exact: true }).click();
    } finally {
      recoveryDb.$sqlite.close();
    }
    let row = section.getByRole("row").filter({ hasText: "API 1" });
    await expect(
      row.getByRole("button", { name: "Delete account", exact: true }),
    ).not.toBeVisible();
    await row.getByRole("button", { name: "More actions", exact: true }).click();
    await page
      .getByRole("dialog", { name: "More actions", exact: true })
      .getByRole("button", { name: "Pause", exact: true })
      .click();
    await expect(row.getByText("Paused", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "More actions", exact: true }).click();
    const menu = page.getByRole("dialog", { name: "More actions", exact: true });
    await expect(menu.getByRole("button", { name: "Try recovery" })).toHaveCount(0);
    await menu.getByRole("button", { name: "Manage", exact: true }).click();
    await page.getByRole("dialog").getByLabel("Name", { exact: true }).fill("Primary account");
    await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
    row = section.getByRole("row").filter({ hasText: "Primary account" });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "More actions", exact: true }).click();
    await page
      .getByRole("dialog", { name: "More actions", exact: true })
      .getByRole("button", { name: "Resume", exact: true })
      .click();
    await expect(row.getByText("Normal", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "More actions", exact: true }).click();
    await page
      .getByRole("dialog", { name: "More actions", exact: true })
      .getByRole("button", { name: "Manage", exact: true })
      .click();
    await chooseOption(
      page.getByRole("dialog").getByLabel("API key rotation strategy"),
      "manual_priority",
    );
    await expect(page.getByRole("dialog").getByLabel("API key rotation strategy")).toHaveAttribute(
      "data-value",
      "manual_priority",
    );
    await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
    const readback = await page.request.get(`http://127.0.0.1:${port}/admin/api/api-key-pools`, {
      headers: adminHeaders,
    });
    const text = await readback.text();
    expect(text).not.toContain("sk-proj-ui-test");
    expect(JSON.parse(text).pools[0].accounts).toHaveLength(2);
    expect(JSON.parse(text).pools[0].strategy).toBe("manual_priority");
    await row.getByRole("button", { name: "More actions", exact: true }).click();
    await page
      .getByRole("dialog", { name: "More actions", exact: true })
      .getByRole("button", { name: "Delete account", exact: true })
      .click();
    await page.getByRole("button", { name: "Confirm delete" }).click();
    await expect(section.getByText("Primary account", { exact: true })).toHaveCount(0);
    await page.goto(unsetUrl);
    await section
      .getByRole("row")
      .filter({ hasText: "anthropic-api" })
      .getByRole("button", { name: "Add API keys", exact: true })
      .first()
      .click();
    await chooseOption(page.getByLabel("Provider type", { exact: true }), "anthropic-api");
    await page.getByLabel("API keys (one per line)").fill("sk-ant-api03-ui-test");
    await page.getByRole("button", { name: "Save API keys", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.goto(url);
    const claudeRow = section.getByRole("row").filter({ hasText: "API 1" });
    await expect(claudeRow).toBeVisible();
    await claudeRow.getByRole("button", { name: "More actions", exact: true }).click();
    await page
      .getByRole("dialog", { name: "More actions", exact: true })
      .getByRole("button", { name: "Test", exact: true })
      .click();
    const claudeDialog = page.getByRole("dialog", { name: "Test API key" });
    await claudeDialog.getByRole("button", { name: "Run test", exact: true }).click();
    await expect(claudeDialog.getByText("Test passed", { exact: true })).toBeVisible();
    await claudeDialog.getByRole("button", { name: "Close", exact: true }).click();
    const poolResponse = await page.request.get(
      `http://127.0.0.1:${port}/admin/api/api-key-pools`,
      { headers: adminHeaders },
    );
    const typedPool = (await poolResponse.json()).pools.find(
      (pool: { type: string }) => pool.type === "anthropic",
    );
    expect(typedPool.accounts).toHaveLength(1);
    expect(typedPool.accounts[0].mask).toBe("••••test");
    const evidenceDir = process.env.HELM_UI_EVIDENCE_DIR;
    if (evidenceDir) {
      mkdirSync(evidenceDir, { recursive: true });
      // Synthetic presentation fixtures; no production account data in screenshots.
      await page.route("**/admin/api/api-key-pools", (route) =>
        route.fulfill({
          json: {
            pools: [
              {
                id: "openai",
                configured: true,
                timezone: "Asia/Shanghai",
                strategy: "round_robin",
                models: ["gpt-6-luna"],
                accounts: Array.from({ length: 4 }, (_, i) => ({
                  id: `sample-${i}`,
                  name: `OpenAI ${i + 1}`,
                  mask: "••••demo",
                  enabled: true,
                  priority: 50,
                  models: null,
                  state: i === 0 ? "quota_exhausted" : "ready",
                  reason: i === 0 ? "credit_balance_exhausted" : null,
                  nextRetryAt: i === 0 ? Date.UTC(2026, 10, 1) : null,
                  probeUntil: null,
                  deniedModels: [],
                })),
                usage: Array.from({ length: 4 }, (_, i) => ({
                  account: `sample-${i}`,
                  requests: 120 + i * 10,
                  tokens: 42000 + i * 1000,
                  costUsd: i === 0 ? 0.000003 : 0.024 + i * 0.003,
                })),
              },
              {
                id: "anthropic-api",
                type: "anthropic",
                configured: true,
                timezone: "Asia/Shanghai",
                strategy: "round_robin",
                models: ["claude-haiku-4-5-20251001"],
                usage: [],
                accounts: [
                  {
                    id: "claude-demo",
                    name: "Claude API",
                    mask: "••••demo",
                    enabled: true,
                    priority: 50,
                    models: null,
                    state: "ready",
                    reason: null,
                    nextRetryAt: null,
                    probeUntil: null,
                    deniedModels: [],
                  },
                ],
              },
            ],
          },
        }),
      );
      const providerId = "openai-codex";
      await page.route("**/admin/api/oauth/overview*", (route) =>
        route.fulfill({
          json: {
            configured: true,
            selectionStrategy: "balanced",
            providers: [
              {
                id: providerId,
                name: "ChatGPT Plus/Pro (Codex)",
                flow: "device_code",
                accounts: ["Team account", "Personal account"].map((account) => ({
                  account,
                  healthy: true,
                  expiresAt: null,
                  updatedAt: Date.now(),
                  priority: 50,
                  schedulable: true,
                  fastMode: false,
                  models: ["gpt-6.1-sol", "gpt-6-astra", "gpt-6.1-terra"],
                })),
              },
            ],
            usage: ["Team account", "Personal account"].map((account) => ({
              providerId,
              account,
              requests: 156,
              tokens: 20300000,
              costUsd: 25.27,
              rpm: 3.87,
            })),
            quota: [],
            refresh: {
              state: "idle",
              jobId: null,
              requestedAt: null,
              startedAt: null,
              finishedAt: null,
              lastSuccessAt: null,
              nextAllowedAt: null,
              error: null,
            },
          },
        }),
      );
      await page.evaluate(() => localStorage.setItem("helm_admin_locale", "zh-hans"));
      await page.reload();
      await expect(page.getByRole("heading", { name: "提供商", exact: true })).toBeVisible();
      await expect(page.getByText("OpenAI 4", { exact: true })).toBeVisible();
      const failure = page.getByRole("row").filter({ hasText: "OpenAI 1" });
      await expect(
        failure.getByText("credit_balance_exhausted", { exact: true }),
      ).not.toBeVisible();
      await failure.getByText("详情", { exact: true }).click();
      await expect(failure.getByText("credit_balance_exhausted", { exact: true })).toBeVisible();
      await failure.getByText("详情", { exact: true }).click();
      await page.setViewportSize({ width: 1440, height: 1100 });
      const lastAccount = page.getByRole("row").filter({ hasText: "OpenAI 4" });
      await lastAccount.locator("summary").click();
      await expect(
        lastAccount.getByRole("button", { name: "删除账户", exact: true }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(
        lastAccount.getByRole("button", { name: "删除账户", exact: true }),
      ).not.toBeVisible();
      await page.screenshot({
        path: join(evidenceDir, "api-key-pools-desktop.png"),
        fullPage: false,
      });
      for (const width of [1024, 768, 375]) {
        await page.setViewportSize({ width, height: 900 });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await page.screenshot({
        path: join(evidenceDir, "api-key-pools-mobile.png"),
        fullPage: true,
      });
      await failure.getByRole("button", { name: "测试", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "测试 API 密钥" })).toBeVisible();
      await page
        .getByRole("dialog", { name: "测试 API 密钥" })
        .getByRole("button", { name: "关闭", exact: true })
        .click();
      await page
        .getByRole("heading", { name: "提供商", exact: true })
        .evaluate((node) => node.scrollIntoView({ block: "start" }));
      await page.screenshot({
        path: join(evidenceDir, "api-key-pools-mobile-api.png"),
        fullPage: false,
      });
    }
    expect(errors).toEqual([]);
  } finally {
    await handle?.dispose?.();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    process.env = env;
    process.chdir(originalCwd);
    rmSync(root, { recursive: true, force: true });
  }
});
