<script lang="ts">
  import Section from '../Section.svelte';
  import SectionRow from '../SectionRow.svelte';
</script>

<SectionRow testid="row-under-test">
  <Section title="Trend" testid="first">
    <p>One</p>
  </Section>
  <Section title="Share" testid="second">
    <p>Two</p>
  </Section>
</SectionRow>
