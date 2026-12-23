<script lang="ts">
  import { errorText } from "$lib/errors";
  import { Modal, Select } from "@helm/ui";
  import { t } from "$lib/i18n";
  import { updateMemorySettings, type Me } from "$lib/api/portal";
  import {
    toMemorySettingsForm,
    toMemorySettingsRequest,
    type ActiveMemoryMode,
  } from "$lib/api/memory-settings";
  import { memoryModeWords } from "$lib/memory-labels";

  let {
    me,
    onsaved,
    onclose,
  }: {
    me: Me;
    onsaved: (memory: Me["memory"]) => void;
    onclose: () => void;
  } = $props();

  // The three modes are one choice: off, or one of the two active modes.
  type Mode = "off" | ActiveMemoryMode;
  let mode = $state<Mode>("inject");
  let projectName = $state("");
  let threadSource = $state<"header" | "auto">("auto");
  let saving = $state(false);
  let error = $state("");

  $effect(() => {
    const form = toMemorySettingsForm(me.memory);
    mode = form.enabled ? form.activeMode : "off";
    projectName = form.projectName;
    threadSource = form.threadSource;
  });

  const words = $derived(memoryModeWords($t));
  // One sentence per mode. All three are laid out together (see the template), so picking
  // another mode never changes the height of the dialog.
  const modeHelp = $derived<Record<Mode, string>>({
    off: $t("Helm records nothing and adds nothing to your requests."),
    observe: $t("Helm notes facts but never adds them to your requests."),
    inject: $t("Helm notes facts and adds the relevant ones to your requests."),
  });

  async function save(): Promise<void> {
    if (me.role === "root" || saving) return;
    saving = true;
    error = "";
    try {
      const result = await updateMemorySettings(
        toMemorySettingsRequest({
          enabled: mode !== "off",
          activeMode:
            mode === "off" ? toMemorySettingsForm(me.memory).activeMode : mode,
          projectName,
          threadSource,
        }),
      );
      onsaved(result.memory);
    } catch (e) {
      error = errorText(e, $t("Failed to save settings"));
    } finally {
      saving = false;
    }
  }
</script>

{#snippet header()}
  <h2 class="section-header">{$t("Memory settings")}</h2>
  <p class="field-help mt-1">
    {$t(
      "Choose whether Helm remembers conversations from this key, and whether it uses them in later requests.",
    )}
  </p>
  {#if error}<p class="alert-error mt-2" role="alert">{error}</p>{/if}
{/snippet}

{#snippet footer()}
  <div class="flex justify-end gap-2">
    <button type="button" class="btn-secondary" onclick={onclose}>
      {$t("Cancel")}
    </button>
    {#if me.role !== "root"}
      <button
        type="submit"
        form="memory-settings-form"
        class="btn-primary"
        disabled={saving}
      >
        {saving ? $t("Saving…") : $t("Save settings")}
      </button>
    {/if}
  </div>
{/snippet}

<Modal
  closeLabel={$t("Close")}
  label={$t("Memory settings")}
  {onclose}
  fit
  {header}
  {footer}
>
  <form
    id="memory-settings-form"
    class="flex flex-col gap-4 py-1"
    data-testid="memory-settings"
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <div class="flex flex-col gap-1 text-body">
      <label class="field-label" for="memory-mode">{$t("Memory")}</label>
      <Select
        id="memory-mode"
        fullWidth
        bind:value={mode}
        options={[
          { value: "off", label: words.off },
          { value: "observe", label: words.observe },
          { value: "inject", label: words.inject },
        ]}
        disabled={me.role === "root"}
      />
      <!-- All three helps share one grid cell and only the chosen one shows: the block is as
           tall as the tallest, so picking another mode never changes the dialog's height and
           the gap under this field has no blank reserved line. -->
      <div class="grid">
        {#each ["off", "observe", "inject"] as const as option (option)}
          <p
            class="field-help col-start-1 row-start-1"
            class:invisible={option !== mode}
            aria-hidden={option !== mode}
            data-testid={option === mode ? "memory-mode-help" : undefined}
          >
            {modeHelp[option]}
          </p>
        {/each}
      </div>
    </div>

    <div class="flex flex-col gap-1 text-body">
      <label class="field-label" for="memory-thread-source"
        >{$t("How conversations are recognized")}</label
      >
      <Select
        id="memory-thread-source"
        fullWidth
        bind:value={threadSource}
        options={[
          { value: "auto", label: $t("Detect automatically") },
          { value: "header", label: $t("Only the x-thread-id request header") },
        ]}
        disabled={me.role === "root"}
      />
    </div>

    <div class="flex flex-col gap-1 text-body">
      <span class="field-label">{$t("Shared with project")}</span>
      <!-- Only an administrator can change it, so it reads as text, not as a field. -->
      <p
        class="font-medium text-ink [overflow-wrap:anywhere]"
        data-testid="memory-project"
      >
        {projectName || $t("Only this key uses it")}
      </p>
      <p class="field-help">
        {$t("Only an administrator can assign a shared project.")}
      </p>
    </div>
  </form>
</Modal>
