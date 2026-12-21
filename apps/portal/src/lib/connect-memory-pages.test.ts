import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(new URL(`../routes/${path}`, import.meta.url), "utf8");
const connect = read("connect/+page.svelte");
const memory = read("memory/+page.svelte");

describe("Connect page: three-step wizard", () => {
  it("lays the steps side by side by the page's own width and stacks them below that", () => {
    expect(connect).toContain("@container");
    expect(connect).toContain("@min-[74rem]:grid-cols-[");
    for (const step of ["1. Choose a client", "2. Apply the configuration", "3. Test and verify"]) {
      expect(connect).toContain(`$t("${step}")`);
    }
  });

  it("keeps the client and the shell in the URL", () => {
    expect(connect).toContain("parseConnectQuery");
    expect(connect).toContain("connectSearch");
    expect(connect).toContain("goto(");
  });

  it("offers a macOS / Linux | Windows switch for the setup commands", () => {
    expect(connect).toContain("<Segmented");
    expect(connect).toContain('$t("macOS / Linux")');
    expect(connect).toContain('$t("Windows")');
    expect(connect).toContain("buildClaudeSnippet(os");
    expect(connect).toContain("buildCodexSnippet(os");
  });

  it("picks the lane from a list, explains auto, and still allows a typed name", () => {
    expect(connect).toContain("<Select");
    expect(connect).toContain("laneChoices(me)");
    expect(connect).toContain("CUSTOM_LANE");
    expect(connect).toContain('"auto" lets Helm pick the lane for each request');
  });

  it("keeps the base URL warnings, the key reveal and copy, and the browser test", () => {
    expect(connect).toContain("Base URL must NOT include /v1 for Claude Code");
    expect(connect).toContain('$t("Show full key")');
    expect(connect).toContain("copy(key, \"key\")");
    expect(connect).toContain("testInferenceConnection");
  });
});

describe("Memory page: status strip", () => {
  it("shows whether memory is on with a switch that saves the same setting as the dialog", () => {
    expect(memory).toContain('data-testid="memory-status-strip"');
    expect(memory).toContain("<Switch");
    expect(memory).toContain("updateMemorySettings");
    expect(memory).toContain("toMemorySwitchRequest");
    expect(memory).toContain('$t("Memory is on")');
    expect(memory).toContain('$t("Memory is off")');
  });

  it("states whose memory it is, and keeps the settings dialog", () => {
    expect(memory).toContain("This memory is shared with other keys in project");
    expect(memory).toContain("MemorySettingsDialog");
  });

  it("keeps the open dialog and help panel in the URL", () => {
    expect(memory).toContain('"settings"');
    expect(memory).toContain('"help"');
  });
});

describe("Memory page: the same record layout as the admin, scope fixed to the key", () => {
  it("is flat: no boxed cards, no list | detail columns, no pager buttons", () => {
    expect(memory).not.toMatch(/class="[^"]*(?<![-\w])card(?![-\w])/);
    expect(memory).not.toMatch(/(?:col|row)-span-/);
    expect(memory).not.toMatch(/grid-cols-\[/);
    expect(memory).not.toContain("paginationItems");
    expect(memory).not.toContain("Previous");
  });

  it("shows the summary in a Section and the facts in another, with one toolbar row", () => {
    expect(memory).toContain("<Section");
    expect(memory).toContain('title={$t("Reflections")}');
    expect(memory).toContain('title={$t("Facts")}');
    expect(memory.match(/<Toolbar/g)).toHaveLength(1);
    expect(memory).toContain('data-testid="add-fact"');
    expect(memory).toContain('aria-label={$t("Search facts")}');
    expect(memory).toContain('aria-label={$t("Fact status filter")}');
  });

  it("lists facts in the shared DataTable: the row opens the edit dialog, edit and delete are in the row menu", () => {
    expect(memory).toContain("<DataTable");
    expect(memory).toContain("onRowClick=");
    expect(memory).toContain("rowMenu=");
    expect(memory).toContain('rowTestid={() => "fact-row"}');
    expect(memory).toMatch(/menu-item-danger/);
    expect(memory).toContain("line-clamp-2");
  });

  it("loads the long list as you scroll (a window over the loaded facts)", () => {
    expect(memory).toContain("onMore=");
    expect(memory).toContain("FACT_WINDOW");
  });

  it("keeps the search text and the status filter in the URL", () => {
    expect(memory).toContain("parseFactFilter");
    expect(memory).toContain("withFactFilter");
    expect(memory).toContain("replaceState");
  });

  it("keeps the summary actions as quiet buttons and every dialog", () => {
    expect(memory).toContain("btn-quiet");
    for (const dialog of [
      "AddFactDialog",
      "EditFactDialog",
      "EditReflectionDialog",
      "MemorySettingsDialog",
    ]) {
      expect(memory).toContain(`<${dialog}`);
    }
    expect(memory).toContain('data-testid="reflection-row"');
  });

  it("shows fact and reflection status as capitalised words, not raw lowercase keys", () => {
    expect(memory).not.toMatch(/\$t\("(active|archived|pruned|superseded)"\)/);
    expect(memory).toContain('$t("Active")');
    expect(memory).toContain('$t("Archived")');
  });
});
