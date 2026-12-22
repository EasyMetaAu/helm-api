<script lang="ts">
  import { attemptCodeLabel } from '../lib/attempt-codes.js';
  import { t } from '../lib/env.js';
  import { isCodexCreditPromoRestriction } from '../lib/serving-account.js';
  import { routeSentence } from './route-sentence.js';
  import type { AccountNaming, RouteDetailView } from './view-types.js';

  // `headline` is the one-line outcome. The request detail page shows that sentence in its
  // hero band instead, so it renders this block with `headline={false}`: only the
  // explanatory lines remain. The account choice ("why this account?") is not worded here:
  // the route trail shows it under the attempt that served the request.
  let {
    detail: d,
    naming,
    headline = true,
  }: { detail: RouteDetailView; naming: AccountNaming; headline?: boolean } = $props();
  // Explain the recorded trail only. A committed provider attempt is not proof
  // that the client received a complete stream.
  const delivered = $derived(d.status === 'ok' && d.stream_outcome === 'completed');
  const firstSuccess = $derived(d.provider_attempts.findIndex((a) => a.outcome === 'success'));
  const earlierFailure = $derived(
    firstSuccess < 0
      ? undefined
      : d.provider_attempts
          .slice(0, firstSuccess)
          .find((a) => !['success', 'skipped', 'circuit_open'].includes(a.outcome)),
  );
  const restrictedAttempt = $derived(
    d.provider_attempts.find((attempt) =>
      isCodexCreditPromoRestriction(attempt.error_detail ?? null),
    ),
  );
</script>

{#if headline || (d.status === 'error' && restrictedAttempt)}
  <section
    class="space-y-2 break-words text-body"
    aria-labelledby={headline ? 'routing-summary-title' : undefined}
    data-testid="routing-explanation"
  >
    {#if headline}
      <h2 id="routing-summary-title" class="section-header">{$t('What happened')}</h2>
      <p
        class="font-medium text-ink-strong"
        role="status"
        title={restrictedAttempt && d.serving_account ? naming.title?.(d.serving_account) : undefined}
      >
        {#if d.stream_outcome === 'client_aborted'}
          {$t('The client disconnected before the response completed.')}
        {:else if d.status === 'error' && restrictedAttempt}
          {$t('OpenAI blocked Codex usage for {account}.', {
            account: d.serving_account ? naming.label(d.serving_account) : '—',
          })}
        {:else if d.status === 'error' || (d.stream_outcome && d.stream_outcome !== 'completed')}
          {$t('The response did not complete. Check the execution details below.')}
        {:else if delivered && d.final_model}
          {#if earlierFailure}
            {$t('An earlier attempt failed; {model} completed the response.', {
              model: d.final_model,
            })}
          {:else}
            {$t('{model} completed the response.', { model: d.final_model })}
          {/if}
        {:else if d.final_model && d.status === 'ok'}
          {$t('The request succeeded; stream completion was not recorded.')}
        {:else}
          {$t('No completion evidence was recorded.')}
        {/if}
      </p>
    {/if}
    {#if d.status === 'error' && restrictedAttempt}
      <p class="text-ink-body">
        {$t(
          'OpenAI treated this request as Codex BYOK and rejected it because of the organization’s monthly API Credits benefit. This does not mean all requests using this key will fail; the recorded error does not show which request detail triggered this classification.',
        )}
      </p>
      <p class="text-ink-body">
        {$t(
          'An organization owner can review the benefit in OpenAI billing. Cancelling it changes billing benefits; use another eligible key if you want to keep it.',
        )}
        <a
          class="link underline"
          href="https://platform.openai.com/settings/organization/billing/overview"
          target="_blank"
          rel="noopener noreferrer">{$t('OpenAI organization billing')}</a
        >
      </p>
    {/if}
    {#if headline}
      {#if delivered && earlierFailure}
        <p class="text-ink-body">
          {earlierFailure.model}:
          <span>{$t(attemptCodeLabel(earlierFailure.error_class ?? earlierFailure.outcome))}</span>
        </p>
      {/if}
      <p class="text-ink-body">{routeSentence(d, $t)}</p>
    {/if}
  </section>
{/if}
