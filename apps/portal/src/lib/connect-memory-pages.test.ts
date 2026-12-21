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
