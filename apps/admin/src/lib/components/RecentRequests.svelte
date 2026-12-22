<script lang="ts">
  import { RequestRows } from '@helm/ui';
  import { goto } from '$app/navigation';
  import type { RequestListItem } from '$lib/api/requests.js';
  import { accountPrivacy } from '$lib/account-privacy';
  import { locale, t } from '$lib/i18n';
  import { requestRowsContext, toRequestRow } from '$lib/request-rows';

  // The admin's request rows: one scannable row per request, shared by the overview ("Recent
  // requests"), the /requests list and a key's own request list. The row itself is the shared
  // `RequestRows` of @helm/ui (the portal draws the very same one); this wrapper only maps
  // the admin list item into it and brings the admin's words and formatters.
  //
  // `detailed` (the list and the key page) adds what an operator filters and debugs by.
  // The client logo is the recorded `client_kind` when the backend knows it; a row from before
  // that reads `unknown` and the key's name stands in. The key shows by name (prefix when it
  // has none) and filters the list two ways: `onKeyFilter` makes it an in-page button,
  // `keyHref` a link; `showKey={false}` drops it on a page already scoped to one key.
  let {
    items,
    detailHref,
    keyHref,
    onKeyFilter,
    onSessionFilter,
    sessionHref,
    showKey = true,
    detailed = false,
  }: {
    items: RequestListItem[];
    detailHref: (requestId: string) => string;
    keyHref?: (keyId: string) => string;
    onKeyFilter?: (keyId: string) => void;
    onSessionFilter?: (sessionRef: string) => void;
    sessionHref?: (sessionRef: string) => string;
    showKey?: boolean;
    detailed?: boolean;
  } = $props();

  const rows = $derived(items.map((item) => toRequestRow(item, $accountPrivacy)));
  const ctx = $derived(requestRowsContext($t, $locale));
</script>

<RequestRows
  {rows}
  {ctx}
  {detailHref}
  onopen={(requestId) => void goto(detailHref(requestId))}
  {keyHref}
  {onKeyFilter}
  {onSessionFilter}
  {sessionHref}
  {showKey}
  {detailed}
/>
