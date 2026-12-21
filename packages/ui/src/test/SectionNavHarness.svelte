<script lang="ts">
  import SectionNav from '../SectionNav.svelte';

  let {
    active,
    onpush,
    onreplace,
  }: {
    active?: string;
    onpush?: (id: string) => void;
    onreplace?: (id: string) => void;
  } = $props();
</script>

<SectionNav
  label="Settings sections"
  items={[
    { id: 'traffic', label: 'Traffic' },
    { id: 'privacy', label: 'Privacy', testid: 'tab-privacy' },
    { id: 'logging', label: 'Logging' },
  ]}
  {active}
  {onpush}
  {onreplace}
  testid="section-nav-under-test"
/>
<section id="traffic" data-testid="sec-traffic">Traffic</section>
<section id="privacy" data-testid="sec-privacy">Privacy</section>
<section id="logging" data-testid="sec-logging">Logging</section>
