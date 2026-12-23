// The words of the memory screens, built once for the @helm/ui memory components. Pure: the
// caller passes its translate function (`$t`). The parameter is NAMED `$t` on purpose:
// `i18n:extract` finds static `$t('…')` calls, so every string below is picked up and
// translated by `i18n:sync`. memory-labels.test.ts checks that each one exists in all seven
// locales.
//
// Vocabulary: a "fact" is one remembered statement, the "summary" is the one text a memory
// space has, a "memory space" is a project's memory. No "scope", "queue", "lag", "version N"
// or raw enum values in anything a person reads.

import type {
  MemoryFactDialogLabels,
  MemoryFactsLabels,
  MemoryStatsLabels,
  MemorySummaryLabels,
  MemoryTraceLabels,
} from "@helm/ui";

export type Tr = (
  key: string,
  vars?: Record<string, string | number | undefined>,
) => string;

export function memoryStatsLabels($t: Tr): MemoryStatsLabels {
  return {
    facts: $t("Remembered"),
    factsUnit: $t("facts"),
    summary: $t("Summary updated"),
    summaryUnit: $t("times"),
    conversations: $t("Conversations"),
    conversationsUnit: $t("recorded"),
    lastLearned: $t("Last learned"),
    nothingYet: $t("Nothing yet"),
    background: $t("Background work"),
    backgroundUnit: $t("items"),
    busy: $t("Being tidied up"),
    stuck: $t("Stuck, needs a look"),
  };
}

export function memorySummaryLabels($t: Tr): MemorySummaryLabels {
  return {
    title: $t("Project summary"),
    // Only the time: how many times it was rewritten is already in the numbers above.
    meta: $t("Last updated {time}"),
    edit: $t("Edit"),
    delete: $t("Delete"),
    previous: $t("Earlier versions"),
    empty: $t("No summary yet"),
    emptyHelp: $t(
      "Once enough conversation has been recorded, Helm writes one automatically.",
    ),
    archived: $t("Archived"),
    loading: $t("Loading…"),
  };
}

export function memoryFactsLabels($t: Tr): MemoryFactsLabels {
  return {
    subject: $t("Subject"),
    content: $t("Fact"),
    importance: $t("Importance"),
    status: $t("Status"),
    time: $t("Updated"),
    menu: $t("More actions"),
    pinned: $t("Pinned"),
    importanceWords: {
      low: $t("Low"),
      normal: $t("Normal"),
      high: $t("High"),
    },
    statusWords: {
      active: $t("Active"),
      superseded: $t("Replaced"),
      archived: $t("Archived"),
      pruned: $t("Deleted"),
    },
    sourceWords: {
      saved: $t("Added by hand"),
      correction: $t("Corrected"),
      disabled: $t("Topic turned off"),
    },
  };
}

export function memoryFactDialogLabels($t: Tr): MemoryFactDialogLabels {
  return {
    addTitle: $t("Add fact"),
    editTitle: $t("Edit fact"),
    subject: $t("Subject"),
    subjectPlaceholder: $t("e.g. favorite number"),
    subjectHelp: $t(
      "A one-line subject. A newer fact on the same subject replaces this one.",
    ),
    subjectFixedHelp: $t(
      "The subject decides whether a new fact replaces this one, so it cannot be changed.",
    ),
    subjectRequired: $t("Enter a subject."),
    text: $t("Fact"),
    textPlaceholder: $t("e.g. The user's favorite number is 42."),
    textRequired: $t("Write the fact."),
    importance: $t("Importance"),
    importanceWords: {
      low: $t("Low"),
      normal: $t("Normal"),
      high: $t("High"),
    },
    status: $t("Status"),
    statusWords: {
      active: $t("Active"),
      archived: $t("Archived"),
      pruned: $t("Deleted"),
    },
    cancel: $t("Cancel"),
    add: $t("Add fact"),
    save: $t("Save changes"),
    delete: $t("Delete fact"),
    close: $t("Close"),
  };
}

export function memoryDeleteLabels($t: Tr): {
  cancel: string;
  confirm: string;
  close: string;
} {
  return {
    cancel: $t("Cancel"),
    confirm: $t("Delete"),
    close: $t("Close"),
  };
}

export function memorySummaryDialogLabels($t: Tr): {
  title: string;
  field: string;
  help: string;
  cancel: string;
  save: string;
  close: string;
} {
  return {
    title: $t("Edit summary"),
    field: $t("Summary text"),
    help: $t("Separate paragraphs with a blank line."),
    cancel: $t("Cancel"),
    save: $t("Save changes"),
    close: $t("Close"),
  };
}

export function memoryModeWords($t: Tr): {
  off: string;
  observe: string;
  inject: string;
} {
  return {
    off: $t("Memory off"),
    observe: $t("Record only"),
    inject: $t("Record and use"),
  };
}

export function memoryTraceLabels($t: Tr): MemoryTraceLabels {
  return {
    title: $t("Memory"),
    modes: memoryModeWords($t),
    usedOne: $t("{mode} · 1 fact used, {tokens} extra tokens"),
    used: $t("{mode} · {count} facts used, {tokens} extra tokens"),
    skipped: $t("{mode} · Not used: {reason}"),
    skippedPlain: $t("{mode} · Not used"),
    reasons: {
      disabled: $t("Memory is not turned on for this key"),
      observe_only: $t("Record-only mode never adds facts to a request"),
      no_thread: $t("Helm could not tell which conversation this was"),
      suppressed: $t("The request asked not to use memory this time"),
      inject_unavailable: $t("Adding facts is not available right now"),
      no_relevant_evidence: $t("No saved fact matched this request"),
      load_failed: $t("Memory could not be read this time"),
    },
    threadSources: {
      header: $t("x-thread-id request header"),
      "thread-id": $t("x-thread-id request header"),
      metadata_thread_id: $t("Detected automatically"),
      session_key: $t("Detected automatically"),
      "session-id": $t("Detected automatically"),
      prompt_cache_key: $t("Detected automatically"),
      metadata_user_id: $t("Detected automatically"),
      "metadata.user_id.session_id": $t("Detected automatically"),
    },
    notRecognized: $t("Not recognized"),
    inbound: {
      stored: $t("Recorded"),
      queued: $t("Waiting to be recorded"),
      skipped: $t("Not recorded"),
      failed: $t("Could not be recorded"),
    },
    writeback: {
      queued: $t("Queued"),
      skipped: $t("Skipped"),
      failed: $t("Failed"),
    },
    rowThread: $t("Conversation"),
    rowFacts: $t("Facts"),
    rowUsedFacts: $t("Facts used"),
    factsValue: $t("{candidates} considered, {used} used"),
    rowTokens: $t("Extra tokens"),
    tokensValue: $t("{tokens} tokens"),
    rowInbound: $t("Conversation record"),
    rowWriteback: $t("Background tidy-up"),
    rowDegraded: $t("Note"),
    degraded: $t("Memory worked in a reduced way"),
    caption: $t("Using a fact does not prove the model relied on it."),
    evidenceKinds: {
      fact: $t("Fact"),
      message: $t("Conversation"),
      agentcrew: $t("AgentCrew"),
    },
    evidenceChip: $t("{kind} · {id} · version {version}"),
    unavailable: $t("The source expired, changed or is no longer available."),
  };
}
