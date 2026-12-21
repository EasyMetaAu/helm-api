<script lang="ts">
  // The per-account scheduling settings, each with a visible name and a one-line hint.
  // They live in the row's expand area and on the account home page; the same values are
  // also editable in the Manage dialog. Saving is the caller's job (`onpriority`,
  // `ontoggle`), so one list serves subscription logins and API key accounts alike.
  import { Switch } from '@helm/ui';
  import { t } from '$lib/i18n';
  import { tooltip } from '$lib/tooltip';

  export type SettingOption = {
    id: string;
    label: string;
    hint: string;
    on: boolean;
  };

  let {
    priority,
    priorityMax,
    priorityTitle,
    saving = false,
    options = [],
    proxy,
    showConnection = true,
    onpriority,
    ontoggle,
    class: className = '',
  }: {
    priority: number | null;
    priorityMax?: number;
    priorityTitle?: string;
    saving?: boolean;
    options?: SettingOption[];
    proxy: { label: string; title: string } | null;
    showConnection?: boolean;
    onpriority: (raw: string) => void;
    ontoggle: (id: string, next: boolean) => void;
    class?: string;
  } = $props();
</script>

<div
  class="grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-[repeat(auto-fit,minmax(18rem,1fr))] {className}"
  data-testid="provider-settings"
>
  {#if priority !== null}
    <div class="flex items-start justify-between gap-3" data-testid="provider-priority-cell">
      <div class="min-w-0">
        <div class="text-body font-medium text-ink-body">{$t('Priority')}</div>
        <div class="field-help">
          {$t('Lower numbers are used first. Accounts with the same number share traffic.')}
        </div>
      </div>
      <input
        class="input-sm w-16 shrink-0 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        type="number"
        min="0"
        max={priorityMax}
        step="1"
        aria-label={$t('Priority')}
        value={priority}
        disabled={saving}
        title={priorityTitle}
        onchange={(e) => onpriority(e.currentTarget.value)}
      />
    </div>
  {/if}
  {#each options as option (option.id)}
    <div class="flex items-start justify-between gap-3" data-testid="provider-option-{option.id}">
      <div class="min-w-0">
        <div class="text-body font-medium text-ink-body">{option.label}</div>
        <div class="field-help">{option.hint}</div>
      </div>
      <Switch
        label={option.label}
        checked={option.on}
        disabled={saving}
        onchange={(next) => ontoggle(option.id, next)}
      />
    </div>
  {/each}
  {#if showConnection}
    <div class="flex items-start justify-between gap-3" data-testid="provider-connection-cell">
      <div class="min-w-0">
        <div class="text-body font-medium text-ink-body">{$t('Connection')}</div>
        <div class="field-help">
          {proxy
            ? $t('Requests for this account go out through a proxy.')
            : $t('Requests for this account connect directly, without a proxy.')}
        </div>
      </div>
      {#if proxy}
        <span
          class="shrink-0 text-body text-ink-body"
          use:tooltip={proxy.title ? `${$t('Via proxy')}: ${proxy.title}` : $t('Via proxy')}
          >{proxy.label}</span
        >
      {:else}
        <span
          class="shrink-0 text-body text-ink-muted"
          use:tooltip={$t('Connects directly, no proxy')}>{$t('Direct')}</span
        >
      {/if}
    </div>
  {/if}
</div>
