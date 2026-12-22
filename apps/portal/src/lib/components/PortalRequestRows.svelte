<script lang="ts">
  import { RequestRows } from "@helm/ui";
  import { goto } from "$app/navigation";
  import type { PortalRequestRow } from "$lib/api/portal";
  import { locale, t } from "$lib/i18n";
  import { portalRequestsContext, toPortalRequestRow } from "$lib/request-rows";

  // The key holder's request rows: the very same shared `RequestRows` the admin draws (one
  // row per request, one line on a wide card, three short lines on a phone), in its portal
  // variant: who is the recognised client, there is no key filter and no upstream account, and
  // the session lives on the detail page. This wrapper only maps the portal row into it.
  let {
    items,
    detailHref,
    detailed = false,
  }: {
    items: PortalRequestRow[];
    detailHref: (requestId: string) => string;
    /** The lists add the decision layer, the requested model, the cache share and the speed. */
    detailed?: boolean;
  } = $props();

  const rows = $derived(items.map((item) => toPortalRequestRow(item, $t)));
  const ctx = $derived(portalRequestsContext($t, $locale));
</script>

<RequestRows
  {rows}
  {ctx}
  {detailHref}
  onopen={(requestId) => void goto(detailHref(requestId))}
  showSession={false}
  {detailed}
/>
