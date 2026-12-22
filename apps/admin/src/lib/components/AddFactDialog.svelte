<script lang="ts">
  import { errorText } from '$lib/errors';
  import { MemoryFactForm, type MemoryFactValues } from '@helm/ui';
  import { createFact, type FactCreate, type FactCreateResult } from '$lib/api/memory.js';
  import Modal from '$lib/components/Modal.svelte';
  import { t } from '$lib/i18n';
  import { memoryFactFormLabels } from '$lib/memory-labels.js';

  // Add-fact dialog (docs/13): the operator authors a fact directly, rather than the
  // gateway learning it from traffic. The free-text SUBJECT is normalized to the
  // supersede key server-side (so a new fact with an existing subject replaces the
  // older one). New facts are always 'active'. The created row + a reconcile summary
  // (added / deduped / superseded) bubble up via `onsaved`. The fields are the shared
  // `MemoryFactForm`, the same as the key holder's portal.
  let {
    scope,
    onsaved,
    onclose,
  }: {
    scope: {
      accountId: string;
      projectId: string | null;
      resourceId: string | null;
      threadId: string | null;
    };
    onsaved: (result: FactCreateResult) => void;
    onclose: () => void;
  } = $props();

  let error = $state<string | null>(null);
  let saving = $state<boolean>(false);

  async function handleSave(values: MemoryFactValues): Promise<void> {
    error = null;
    saving = true;
    // Map the scope tuple to the create params: a null level is OMITTED so the fact is
    // written at exactly the selected scope (account-wide when all three are null).
    const params: FactCreate = {
      accountId: scope.accountId,
      ...(scope.projectId !== null ? { projectId: scope.projectId } : {}),
      ...(scope.resourceId !== null ? { resourceId: scope.resourceId } : {}),
      ...(scope.threadId !== null ? { threadId: scope.threadId } : {}),
      subjectText: values.subject,
      factText: values.text,
      importance: values.importance,
    };
    try {
      const result = await createFact(params);
      onsaved(result);
    } catch (e) {
      error = errorText(e, $t('Failed to create fact'));
    } finally {
      saving = false;
    }
  }
</script>

<Modal label={$t('Add fact')} {onclose}>
  <h2 class="section-header mb-4">{$t('Add fact')}</h2>
  <MemoryFactForm
    mode="add"
    labels={memoryFactFormLabels($t)}
    {saving}
    {error}
    onsubmit={(values) => void handleSave(values)}
    oncancel={onclose}
  />
</Modal>
