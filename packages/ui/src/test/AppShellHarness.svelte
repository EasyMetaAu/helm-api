<script lang="ts">
  // Test-only wrapper: an AppShell fed with a small portal-like nav.
  import AccountMenu from '../shell/AccountMenu.svelte';
  import AppShell from '../shell/AppShell.svelte';
  import type { NavGroup } from '../shell/nav.js';

  let {
    pathname = '/portal/',
    crumbs = [],
    navigation = null,
    sidebarStorageKey = 'test_sidebar',
  }: {
    pathname?: string;
    crumbs?: Array<{ label: string; href?: string; testid?: string }>;
    navigation?: { from: string | null; to: string | null } | null;
    sidebarStorageKey?: string;
  } = $props();

  const icon = 'M3.75 12h16.5';
  const groups: NavGroup[] = [
    { key: null, label: null, items: [{ seg: '', label: 'Overview', desc: 'Your usage', icon }] },
    {
      key: 'Use',
      label: 'Use',
      items: [
        { seg: 'requests', label: 'Requests', desc: 'Your requests', icon },
        { seg: 'memory', label: 'Memory', desc: 'What is remembered', icon },
      ],
    },
    {
      key: 'Settings',
      label: 'Settings',
      items: [
        { seg: 'connect', label: 'Connect', desc: 'Set up a client', icon },
        { seg: 'account', label: 'My key', desc: 'Your key', icon },
      ],
    },
  ];
  const tabs = groups.flatMap((group) => group.items).slice(0, 4);
</script>

<AppShell
  {groups}
  {tabs}
  {pathname}
  base="/portal"
  brand={{ name: 'Helm', tagline: 'My usage' }}
  {crumbs}
  labels={{
    navigation: 'Main navigation',
    quickNavigation: 'Quick navigation',
    breadcrumb: 'Breadcrumb',
    more: 'More',
    close: 'Close',
    collapse: 'Collapse',
    expand: 'Expand',
    loading: 'Loading',
  }}
  {sidebarStorageKey}
  testid="portal-shell"
  {navigation}
  skeletonVariant={(id) => (id === '/' ? 'dashboard' : 'list')}
>
  {#snippet right()}
    <AccountMenu label="Key menu" text="helm…zSk" testid="key-menu">
      <p>Menu body</p>
    </AccountMenu>
  {/snippet}
  {#snippet moreMenu()}
    <p>More menu body</p>
  {/snippet}
  {#snippet children()}
    <p>Page content</p>
  {/snippet}
</AppShell>
