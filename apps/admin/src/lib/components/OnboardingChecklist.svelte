<script lang="ts">
  import { Card } from '@helm/ui';
  import { base } from '$app/paths';
  import { t } from '$lib/i18n';
  import {
    attentionHref,
    type OnboardingState,
    type OnboardingStepId,
  } from '$lib/overview-attention.js';

  // First-run checklist, shown only on a fresh instance (see deriveOnboarding). Each step
  // is a link; done steps are ticked. Opening Lanes counts as "checked".
  let { state, onlanes }: { state: OnboardingState | null; onlanes?: () => void } = $props();

  const LABEL: Record<OnboardingStepId, { title: string; hint: string }> = {
    provider: {
      title: 'Connect a provider',
      hint: 'Add the model account Helm will send requests to.',
    },
    lanes: {
      title: 'Check the lanes',
      hint: 'See which models each lane uses.',
    },
    key: { title: 'Create a key', hint: 'A key is what your apps use to call Helm.' },
    client: {
      title: 'Connect a client',
      hint: 'Copy the settings into Claude Code, Codex or your own app.',
    },
  };

  const doneCount = $derived(state ? state.steps.filter((s) => s.done).length : 0);
</script>

{#if state?.show}
  <Card title={$t('Get started')} testid="onboarding">
    {#snippet actions()}
      <span class="text-body text-ink-muted">
        {$t('{done} of {total} done', { done: doneCount, total: state.steps.length })}
      </span>
    {/snippet}
    <!-- Flat rows on hairlines, not four boxes: one column on a phone, two, then four as the
         card widens. -->
    <ol class="grid gap-x-8 @xl:grid-cols-2 @5xl:grid-cols-4">
      {#each state.steps as step, i (step.id)}
        <li class="border-t border-border-hair">
          <a
            data-testid="onboarding-{step.id}"
            data-done={step.done}
            class="flex h-full min-h-11 items-start gap-3 rounded py-3 transition-colors hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
            href={attentionHref(base, step.href)}
            onclick={() => step.id === 'lanes' && onlanes?.()}
          >
            <span
              class="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-caption font-semibold {step.done
                ? 'bg-success text-white'
                : 'border border-border-control text-ink-muted'}"
              aria-hidden="true">{step.done ? '✓' : i + 1}</span
            >
            <span class="min-w-0">
              <span
                class="block text-body font-medium text-ink {step.done
                  ? 'line-through decoration-slate-300'
                  : ''}">{$t(LABEL[step.id].title)}</span
              >
              <span class="block text-caption text-ink-muted">{$t(LABEL[step.id].hint)}</span>
            </span>
          </a>
        </li>
      {/each}
    </ol>
  </Card>
{/if}
