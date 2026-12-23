// @helm/ui — shared primitives for the Helm admin and portal apps.
// Styles are consumed separately: `@import '@helm/ui/helm.css'` from each app's app.css.
export * from './chart/index.js';
export { default as Checkbox } from './Checkbox.svelte';
export { default as DateRangePicker } from './DateRangePicker.svelte';
export type { DateRangeLabels } from './DateRangePicker.svelte';
export { default as DateTimePicker } from './DateTimePicker.svelte';
export type { DateTimeLabels } from './DateTimePicker.svelte';
export { default as InfiniteSentinel } from './InfiniteSentinel.svelte';
export { default as Segmented } from './Segmented.svelte';
export { default as Select } from './Select.svelte';
export type { SelectGroup, SelectItem, SelectOption, SelectValue } from './select.js';
export { default as Switch } from './Switch.svelte';
export { addDays, formatDay, parseDay, todayKey } from './date.js';
export { default as ErrorState } from './ErrorState.svelte';
export { default as PageHeader } from './PageHeader.svelte';
export { default as Popover } from './Popover.svelte';
export { default as RowMenu } from './RowMenu.svelte';
export type { TriggerProps } from './Popover.svelte';
export { default as AttentionLine } from './AttentionLine.svelte';
export { default as Modal } from './Modal.svelte';
export { default as Sheet } from './Sheet.svelte';
export { tooltip } from './tooltip.js';
export { shortenIdentifier } from './identifier.js';
export type { TooltipOptions } from './tooltip.js';
export { floating } from './floating.js';
export { trendPoints, modelShareRows, formatShare } from './chart/shape.js';
export type {
  TrendBucketInput,
  TrendPoint,
  ModelShareInput,
  ModelShareRow,
} from './chart/shape.js';
export { createPagedLoader, readPageWindow } from './infinite.js';
export type { PagedState, PagedLoader, PagedLoaderOptions } from './infinite.js';
export { default as DetailTabs } from './request-detail/DetailTabs.svelte';
export type { EntityLink } from './request-detail/entity-link.js';
export { default as RequestHero } from './request-detail/RequestHero.svelte';
export { default as RouteTrail } from './request-detail/RouteTrail.svelte';
export { default as AccountSelection } from './request-detail/AccountSelection.svelte';
export {
  SELECTION_LABELS,
  describeSelection,
  retryBlockedReason,
  selectionLabel,
  selectionRows,
} from './request-detail/selection.js';
export type {
  RetryPayloadLike,
  SelectionLike,
  SelectionRow,
} from './request-detail/selection.js';
export type {
  TrailAttempt,
  TrailDeps,
  TrailDetail,
  TrailErrorDetail,
  TrailServingAccount,
} from './request-detail/route-trail.js';
export { buildConclusion } from './request-detail/conclusion.js';
export type {
  Conclusion,
  ConclusionDeps,
  ConclusionInput,
  ConclusionKind,
  ConclusionTone,
} from './request-detail/conclusion.js';
export { resolveDetailTab, tabSearch, visibleTabs } from './request-detail/detail-tabs.js';
export type { ContentTab, DetailTab } from './request-detail/detail-tabs.js';
export { findNeighbors, neighborHref, parseFromTarget } from './request-detail/neighbors.js';
export type { FromTarget, NeighborPage, Neighbors } from './request-detail/neighbors.js';
export { default as SaveBar } from './SaveBar.svelte';
export { default as ReorderList } from './ReorderList.svelte';
export { countFieldChanges, countKeyedChanges, isEqual } from './changes.js';
export { dropIndex, keyboardTarget, moveItem } from './reorder.js';
export { default as SettingRow } from './SettingRow.svelte';
export { default as SettingGroup } from './SettingGroup.svelte';
export { default as SettingGroups } from './SettingGroups.svelte';
export { candidateStates, selectionColumns } from './request-detail/trail.js';
export type { CandidateRow, CandidateState } from './request-detail/trail.js';
// v2 layout primitives: pages compose these instead of hand-built cards and grids.
export { default as Page } from './Page.svelte';
export { canvasActive, registerCanvasPage } from './canvas.js';
export { default as Section } from './Section.svelte';
export { default as SectionRow } from './SectionRow.svelte';
export { default as Panel } from './Panel.svelte';
// v3: canvas + cards, brand icons, the routing stage.
export { default as Card } from './Card.svelte';
export { default as CardGrid } from './CardGrid.svelte';
export { default as BrandIcon } from './BrandIcon.svelte';
export { clientIcon, clientIconName, providerIcon } from './icons.js';
export type { BrandIconData } from './icons.js';
export { default as RoutingStage } from './request-detail/RoutingStage.svelte';
export { routeNote, routeSentence } from './request-detail/route-sentence.js';
export {
  classificationStrip,
  foldRows,
  protocolLabel,
  stageRows,
  stageSummary,
} from './request-detail/stage.js';
export type {
  StageRow,
  StageState,
  StageStripStep,
  StageSummary,
} from './request-detail/stage.js';
export { laneWirePath, relativeBox, wirePath } from './request-detail/wires.js';
export { default as StatStrip } from './StatStrip.svelte';
export { default as FactGrid } from './FactGrid.svelte';
export { default as TileGrid } from './TileGrid.svelte';
export { default as DataTable } from './DataTable.svelte';
export type { DataColumn } from './data-table.js';
export { default as Toolbar } from './Toolbar.svelte';
export { default as Tabs } from './Tabs.svelte';
export { default as SectionNav } from './SectionNav.svelte';
export { pickActiveSection } from './section-nav.js';
export type { SectionRect } from './section-nav.js';
export { hrefWithParam, withSearchParam } from './url-param.js';
export { default as Callout } from './Callout.svelte';
export { default as CodeBlock } from './CodeBlock.svelte';
export { default as EmptyState } from './EmptyState.svelte';
export { default as Disclosure } from './Disclosure.svelte';
export { default as RankedBars } from './RankedBars.svelte';
export { default as ModelShare } from './ModelShare.svelte';
export { rankModels, trendLegend } from './chart/shape.js';
export type { ModelRankRow, ModelRanking } from './chart/shape.js';
export { default as TrendLegend } from './TrendLegend.svelte';
// Memory (admin + portal): one look for the facts, the summary, the numbers and the dialog.
export { default as MemoryStats } from './MemoryStats.svelte';
export type { MemoryStatsInput, MemoryStatsLabels } from './MemoryStats.svelte';
export { default as MemorySummaryCard } from './MemorySummaryCard.svelte';
export type { MemorySummary, MemorySummaryLabels } from './MemorySummaryCard.svelte';
export { default as MemoryFactsTable } from './MemoryFactsTable.svelte';
export type {
  MemoryFactRow,
  MemoryFactsLabels,
  MemoryFactStatusFilter,
} from './MemoryFactsTable.svelte';
export { default as MemoryFactDialog } from './MemoryFactDialog.svelte';
export type { MemoryFactDialogLabels, MemoryFactValues } from './MemoryFactDialog.svelte';
export { default as MemoryConfirmDelete } from './MemoryConfirmDelete.svelte';
export { default as MemorySummaryDialog } from './MemorySummaryDialog.svelte';
export { default as SkeletonRows } from './SkeletonRows.svelte';
export { default as MemoryTrace } from './MemoryTrace.svelte';
export type {
  MemoryEvidenceRef,
  MemoryTraceInput,
  MemoryTraceLabels,
} from './MemoryTrace.svelte';
export {
  IMPORTANCE_VALUES,
  SKIP_REASON_TEXT,
  THREAD_SOURCE_TEXT,
  INBOUND_TEXT,
  WRITEBACK_TEXT,
  hasUniformImportance,
  importanceLevel,
  memoryParagraphs,
  stuckOrBusy,
} from './memory.js';
export type { ImportanceLevel } from './memory.js';
// The app frame shared by the admin and the portal (sidebar, top bar, phone tabs, route progress).
export { default as AppShell } from './shell/AppShell.svelte';
export { default as AppSidebar } from './shell/AppSidebar.svelte';
export { default as AppTopBar } from './shell/AppTopBar.svelte';
export { default as BottomTabBar } from './shell/BottomTabBar.svelte';
export { default as Breadcrumbs } from './shell/Breadcrumbs.svelte';
export { default as MoreSheet } from './shell/MoreSheet.svelte';
export { default as NavIcon } from './shell/NavIcon.svelte';
export { default as NavProgress } from './shell/NavProgress.svelte';
export { default as PageSkeleton } from './shell/PageSkeleton.svelte';
export { default as AccountMenu } from './shell/AccountMenu.svelte';
export { default as LanguageGrid } from './shell/LanguageGrid.svelte';
export {
  DEFAULT_SIDEBAR_STORAGE_KEY,
  defaultSidebarCollapsed,
  hrefForSeg,
  isNavActive,
  readSidebarPreference,
  resolveSidebarCollapsed,
  writeSidebarPreference,
} from './shell/nav.js';
export type { Crumb, NavGroup, NavItem } from './shell/nav.js';
// The request rows both apps draw: the row component, its data shape and the pure rules.
export { default as RequestRows } from './request/RequestRows.svelte';
export { default as RowTokensCell } from './request/TokensCell.svelte';
export {
  cacheHitPercent,
  costText,
  isNotServed,
  isPartial,
  sessionTitle,
  visibleRequestedModel,
} from './request/rows.js';
export type { DecidedBy, RequestRowData, RequestRowsContext, StreamOutcome } from './request/rows.js';
// Request viewers, the conversation, the usage controls and the request-detail blocks: moved
// here from the two apps so there is one copy of each.
export { default as JsonViewer } from './viewer/JsonViewer.svelte';
export { default as StreamViewer } from './viewer/StreamViewer.svelte';
export { default as ImagePreview } from './viewer/ImagePreview.svelte';
export { default as TextPreview } from './viewer/TextPreview.svelte';
export { default as Conversation } from './conversation/Conversation.svelte';
export { default as RangeBar } from './usage/RangeBar.svelte';
export { default as RangeFilter } from './usage/RangeFilter.svelte';
export { default as DayRangePicker } from './usage/DayRangePicker.svelte';
export { default as RefreshControl } from './usage/RefreshControl.svelte';
export { default as ModelDonut } from './usage/ModelDonut.svelte';
export { default as TokenTrendChart } from './usage/TokenTrendChart.svelte';
export { default as CostBreakdown } from './request-detail/CostBreakdown.svelte';
export { default as TokenUsage } from './request-detail/TokenUsage.svelte';
export { default as RoutingSummary } from './request-detail/RoutingSummary.svelte';
export { default as DecisionChain } from './request-detail/DecisionChain.svelte';
export { default as RequestDetailView } from './request-detail/RequestDetailView.svelte';
export type { RangePreset } from './lib/range.js';
export type {
  AccountNaming,
  CostView,
  DetailController,
  DetailDeps,
  DetailView,
  EnumGroup,
  PayloadPartName,
  PayloadPartResult,
  PayloadView,
  RebuiltTranscript,
  RouteDetailView,
  UsageMeasurement,
  UsageView,
} from './request-detail/view-types.js';
export type { Fact as FactItem } from './FactGrid.svelte';
