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
  MemoryFactFormLabels,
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
    conversations: $t("Recorded"),
    conversationsUnit: $t("conversations"),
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
    meta: $t("Last updated {time} · updated {count} times"),
    edit: $t("Edit"),
    delete: $t("Delete"),
    previous: $t("Earlier versions"),
    empty: $t("No summary yet"),
    emptyHelp: $t("Helm writes one after a few conversations."),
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
    menu: $t("More actions"),
    pinned: $t("Pinned"),
    importanceWords: {
      low: $t("Low"),
      normal: $t("Moderate"),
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
      learned: $t("Learned from a conversation"),
      disabled: $t("Topic turned off"),
    },
  };
}

export function memoryFactFormLabels($t: Tr): MemoryFactFormLabels {
  return {
    subject: $t("Subject"),
    subjectPlaceholder: $t("e.g. favorite number"),
    subjectHelp: $t(
      "A one-line topic. A newer fact on the same topic replaces this one.",
    ),
    subjectFixedHelp: $t(
      "The topic decides whether a new fact replaces this one, so it cannot be changed.",
    ),
    text: $t("Fact"),
    textPlaceholder: $t("e.g. The user's favorite number is 42."),
    importance: $t("Importance"),
    importanceWords: {
      low: $t("Low"),
      normal: $t("Moderate"),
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
    rowThread: $t("How the conversation was recognized"),
    rowFacts: $t("Facts"),
    factsValue: $t("{candidates} considered, {used} used"),
    rowTokens: $t("Extra input tokens"),
    tokensValue: $t("{tokens} tokens"),
    rowInbound: $t("This conversation's text"),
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
