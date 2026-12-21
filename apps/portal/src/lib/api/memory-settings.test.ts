import { describe, expect, it } from "vitest";
import {
  toMemorySettingsForm,
  toMemorySettingsRequest,
  toMemorySwitchRequest,
} from "./memory-settings";

describe("Memory settings dialog mapping", () => {
  it("restores inject as the active mode when Memory is currently off", () => {
    expect(
      toMemorySettingsForm({
        mode: "off",
        project_name: null,
        thread_source: "header",
      }),
    ).toEqual({
      enabled: false,
      activeMode: "inject",
      projectName: "",
      threadSource: "header",
    });
  });

  it("preserves observe mode and the configured project", () => {
    expect(
      toMemorySettingsForm({
        mode: "observe",
        project_name: "project-a",
        thread_source: "auto",
      }),
    ).toEqual({
      enabled: true,
      activeMode: "observe",
      projectName: "project-a",
      threadSource: "auto",
    });
  });

  it("maps the dialog form to the strict API request and trims the project", () => {
    expect(
      toMemorySettingsRequest({
        enabled: true,
        activeMode: "inject",
        projectName: "  project-a  ",
        threadSource: "auto",
      }),
    ).toEqual({
      memory_mode: "inject",
      memory_project_id: "project-a",
      memory_thread_source: "auto",
    });
    expect(
      toMemorySettingsRequest({
        enabled: false,
        activeMode: "observe",
        projectName: "   ",
        threadSource: "header",
      }),
    ).toEqual({
      memory_mode: "off",
      memory_project_id: null,
      memory_thread_source: "header",
    });
  });
});

describe("Memory on/off switch mapping", () => {
  it("turns memory on in inject mode and keeps the project and thread source", () => {
    expect(
      toMemorySwitchRequest(
        { mode: "off", project_name: "ww", thread_source: "header" },
        true,
      ),
    ).toEqual({
      memory_mode: "inject",
      memory_project_id: "ww",
      memory_thread_source: "header",
    });
  });

  it("turns memory off without touching the project", () => {
    expect(
      toMemorySwitchRequest(
        { mode: "inject", project_name: "ww", thread_source: "auto" },
        false,
      ),
    ).toEqual({
      memory_mode: "off",
      memory_project_id: "ww",
      memory_thread_source: "auto",
    });
  });

  it("keeps observe mode when it is already the active mode", () => {
    expect(
      toMemorySwitchRequest(
        { mode: "observe", project_name: null, thread_source: "auto" },
        true,
      ).memory_mode,
    ).toBe("observe");
  });
});
