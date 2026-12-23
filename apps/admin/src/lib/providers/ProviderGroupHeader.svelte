<script lang="ts">
  // The quiet header row before each vendor's accounts, in the main list and in the upstream card.
  import { BrandIcon } from '@helm/ui';
  import { t } from '$lib/i18n';

  let {
    label,
    count,
    testid = 'provider-family-name',
  }: { label: string; count: number; testid?: string } = $props();
</script>

<span class="inline-flex items-center gap-2" data-testid={testid}>
  <BrandIcon kind="provider" name={label} size="sm" />
  <span class="text-body font-semibold text-ink">{label}</span>
  <span class="font-normal">· {$t('{n} accounts', { n: count })}</span>
</span>
