// @helm/shared — Zod schemas + shared types. Single source of truth for types
// (via z.infer). Framework-agnostic. See CLAUDE.md.

export const SHARED_PACKAGE = "@helm/shared" as const;

export {
  type MediaPriceRate,
  MediaPriceRateSchema,
  type MediaPricing,
  MediaPricingSchema,
} from "./catalog/media-pricing.js";

// Catalog model — capabilities + pricing, generated (supply-chain) + override
// (manual wins). See CLAUDE.md implementation conventions, docs/02 security rules.
export {
  type Capabilities,
  type CapabilitiesOverride,
  CapabilitiesOverrideSchema,
  CapabilitiesSchema,
  type CatalogEntry,
  CatalogEntrySchema,
  type CatalogSource,
  CatalogSourceSchema,
  type GeneratedCatalog,
  type GeneratedCatalogEntry,
  GeneratedCatalogEntrySchema,
  GeneratedCatalogSchema,
  type MediaOutputKind,
  MediaOutputKindSchema,
  type Pricing,
  type PricingOverride,
  PricingOverrideSchema,
  PricingSchema,
  type ReasoningEffortCapability,
  ReasoningEffortCapabilitySchema,
  type ReasoningEffortWireCapability,
  ReasoningEffortWireCapabilitySchema,
} from "./catalog/schema.js";
// Layer-2 eval output model (docs/03 §Task classification) — strict JSON the eval model
// emits; validated as untrusted external input, fail-open on any failure.
export {
  type Complexity,
  ComplexitySchema,
  type EvalOutput,
  EvalOutputSchema,
  type TaskType,
  TaskTypeSchema,
} from "./classifier/eval-output.schema.js";
export * from "./config/api-key-pool.js";
// Classifier config model (docs/03, research-notes Manifest) — DATA-driven
// Layer-1 classifier surface + eval block. Schema is the single type source.
export {
  type ClassifierConfig,
  ClassifierConfigSchema,
  ClassifierConfigStrictSchema,
  type ClassifierEvalConfig,
  ClassifierEvalConfigSchema,
  type ClassifierRulesConfig,
  ClassifierRulesConfigSchema,
  type DimensionConfig,
  DimensionConfigSchema,
  type Tier,
  TierSchema,
} from "./config/classifier-schema.js";
// Hardened Layer-2 eval config block — single source of truth for the eval
// shape consumed by eval.contract/client/cache/cascade (docs/03 Layer 2).
export {
  type EvalCacheConfig,
  EvalCacheConfigSchema,
  type EvalCandidate,
  EvalCandidateSchema,
  type EvalConfig,
  EvalConfigSchema,
} from "./config/eval-config.schema.js";
// Lane model (config/lanes.yaml, docs/04) — single source of truth for the lane
// abstraction, composed into HelmConfigSchema and re-exported by @helm/core.
export {
  type Lane,
  type LaneConstraints,
  LaneConstraintsSchema,
  LaneSchema,
  type LanesConfig,
  LanesConfigSchema,
  parseLanesConfig,
  type ReasoningEffort,
  ReasoningEffortSchema,
} from "./config/lanes-schema.js";
export * from "./config/managed-provider.js";
// Policy model (config/policies.yaml, docs/04) — server-side first-match routing
// rules; composed into HelmConfigSchema and re-exported by @helm/core.
export {
  type PoliciesConfig,
  PoliciesConfigSchema,
  type Policy,
  type PolicyMatch,
  PolicyMatchSchema,
  PolicySchema,
  parsePoliciesConfig,
} from "./config/policy-schema.js";
// Runtime-mutable settings (admin "System Settings" page) — operator-facing
// config changeable at runtime without a restart. See packages/core settings.
export {
  type LogLevel,
  LogLevelSchema,
  type RuntimeSettings,
  RuntimeSettingsSchema,
  type VisualContextCompressionMode,
  VisualContextCompressionModeSchema,
} from "./config/runtime-settings.schema.js";
// Config model (docs/02, 06).
export {
  type AuthConfig,
  AuthConfigSchema,
  type BootstrapConfig,
  BootstrapConfigSchema,
  type CompactionOverrides,
  CompactionOverridesSchema,
  type ForgettingConfig,
  ForgettingSchema,
  type HelmConfig,
  HelmConfigSchema,
  inferTargetProviderProtocol,
  isInternalProvider,
  isOAuthPreset,
  type MemoryConfig,
  MemoryConfigSchema,
  type MemoryLlmConfig,
  MemoryLlmSchema,
  type OAuthConfig,
  OAuthConfigSchema,
  type OAuthCredential,
  OAuthCredentialSchema,
  type OAuthPresetConfig,
  OAuthPresetConfigSchema,
  type ProviderConfig,
  ProviderConfigSchema,
  type ProviderModel,
  ProviderModelSchema,
  type RateLimitConfig,
  RateLimitConfigSchema,
  type RateLimitQuota,
  type RateLimitQuotaOverride,
  RateLimitQuotaOverrideSchema,
  RateLimitQuotaSchema,
  type RoutingSignalFeedbackConfig,
  RoutingSignalFeedbackConfigSchema,
  type RuntimeConfig,
  RuntimeConfigSchema,
  type ServerConfig,
  ServerConfigSchema,
  type StoreConfig,
  StoreConfigSchema,
} from "./config/schema.js";
export {
  type AccountSelectionTrace,
  AccountSelectionTraceSchema,
  OAuthSelectionStrategySchema,
} from "./decision/account-selection.js";
// Portal (self-service) whitelist projection of a decision record (docs/12 §4.3).
export { type PortalDecisionView, toPortalDecisionView } from "./decision/portal-view.js";
// Admin request-debug list query model (pagination + error/role filters, docs/07).
export {
  REQUESTS_PAGE_SIZE_DEFAULT,
  REQUESTS_PAGE_SIZE_MAX,
  type RequestsQuery,
  RequestsQuerySchema,
} from "./decision/requests-query.js";
// Decision record (docs/02, 03, 04, 07).
export {
  type AdminRequestDetail,
  AdminRequestDetailSchema,
  type AttemptErrorDetail,
  AttemptErrorDetailSchema,
  type AttemptStatus,
  AttemptStatusSchema,
  type ClassifierDecision,
  ClassifierDecisionSchema,
  type ClientKind,
  ClientKindSchema,
  type CostBreakdown,
  CostBreakdownSchema,
  type DecidedBy,
  DecidedBySchema,
  type DecisionRecord,
  DecisionRecordSchema,
  type FinalDecision,
  FinalDecisionSchema,
  type LaneDecision,
  LaneDecisionSchema,
  type MemoryDecision,
  MemoryDecisionSchema,
  type OutboundRequestAudit,
  OutboundRequestAuditSchema,
  type PolicyDecision,
  PolicyDecisionSchema,
  type ProviderAttempt,
  ProviderAttemptSchema,
  ResponsesDeltaTypeSchema,
  ResponsesFrameTypeSchema,
  type ResponsesProgress,
  ResponsesTokenDeltaSchema,
  type ServingAccountDecision,
  ServingAccountDecisionSchema,
  type TokenUsageBreakdown,
  TokenUsageSchema,
} from "./decision/schema.js";
// Admin dashboard token-accounting aggregate query model.
export { type StatsQuery, StatsQuerySchema } from "./decision/stats-query.js";
export * from "./decision/trace-usage.js";
export { decisionsProvider, JEV_DECISION_LANE, PinnedJevModelSchema } from "./decision-models.js";
export {
  DecisionModelSchema,
  DecisionsEnvelopeSchema,
  type DecisionsGatewayRequest,
  DecisionsGatewayRequestSchema,
  type DecisionsRequest,
  DecisionsRequestSchema,
  type DecisionsResponse,
  DecisionsResponseSchema,
  JevModelSchema,
  validateDecisionsResponse,
} from "./decisions.js";
// Structured error model + error_class -> HTTP map (docs/07).
export {
  ERROR_CLASS_HTTP_STATUS,
  type ErrorClass,
  ErrorClassSchema,
  type HelmError,
  HelmErrorSchema,
  makeHelmError,
} from "./error/schema.js";
export * from "./key/client-policy.js";
// API key record (docs/06) — hash + prefix only, never plaintext.
export {
  type ApiKeyRecord,
  ApiKeyRecordSchema,
  type CreateKeyRequest,
  CreateKeyRequestSchema,
  effectiveMemoryProjectId,
  type KeyRole,
  KeyRoleSchema,
  type MemoryThreadSource,
  MemoryThreadSourceSchema,
  type OverBudgetBehavior,
  OverBudgetBehaviorSchema,
  type PortalMemorySettingsRequest,
  PortalMemorySettingsRequestSchema,
  type RequestContentMode,
  RequestContentModeSchema,
  type UpdateKeyRequest,
  UpdateKeyRequestSchema,
  type WeeklyBudgetStatus,
  WeeklyBudgetStatusSchema,
} from "./key/schema.js";
// Memory middleware background-job queue contracts (docs/08 Phase 2).
export {
  type MemoryJobEnqueueInput,
  MemoryJobEnqueueInputSchema,
  type MemoryJobRow,
  MemoryJobRowSchema,
  type MemoryJobType,
  MemoryJobTypeSchema,
} from "./memory/jobs.js";
// Memory middleware storage contracts (docs/08) — POST-MVP persistence floor.
export {
  type AssembledMessage,
  AssembledMessageSchema,
  type AssembledMessageSource,
  AssembledMessageSourceSchema,
  type EvidenceRef,
  EvidenceRefSchema,
  type Fact,
  type FactListStatus,
  FactSchema,
  FactSourceSchema,
  type MemoryFactCreate,
  MemoryFactCreateSchema,
  type MemoryFactInput,
  MemoryFactInputSchema,
  type MemoryFactPatch,
  MemoryFactPatchSchema,
  type MemoryMessageInput,
  MemoryMessageInputSchema,
  type MemoryObservationInput,
  MemoryObservationInputSchema,
  type MemoryReflectionPatch,
  MemoryReflectionPatchSchema,
  type MemoryRole,
  MemoryRoleSchema,
  type MemoryScopeSummary,
  MemoryScopeSummarySchema,
  type MemoryStatus,
  MemoryStatusSchema,
  type MemoryThreadInput,
  MemoryThreadInputSchema,
  type Observation,
  ObservationSchema,
  type RawMessage,
  RawMessageSchema,
  type Reflection,
  ReflectionSchema,
  type ReflectionScope,
  ReflectionScopeSchema,
  type ReflectionUpsertInput,
  ReflectionUpsertInputSchema,
} from "./memory/schema.js";
export { decodeScopeId, encodeScopeId } from "./memory/scope-codec.js";
// Public model-listing model (GET /v1/models) — OpenAI-compatible discovery
// envelope; lanes are first-class, concrete aliases are key-gated (principle 6).
export {
  type ModelKind,
  ModelKindSchema,
  type ModelObject,
  ModelObjectSchema,
  type ModelsList,
  ModelsListSchema,
} from "./models/schema.js";
export {
  appendMutationList,
  cloneCarrierWithBody,
  createNativePassthroughCarrier,
  isNativePassthroughCarrier,
  type NativePassthroughInput,
  nativePassthroughBody,
  nativePassthroughMutations,
} from "./native-passthrough.js";
export { type AnthropicPlanType, AnthropicPlanTypeSchema } from "./oauth/anthropic-plan.js";
export * from "./oauth/anthropic-reset.js";
export {
  type ProviderUsageSnapshot,
  ProviderUsageSnapshotSchema,
  type UpstreamProviderUsage,
  UpstreamProviderUsageSchema,
} from "./oauth/provider-usage.js";
// Per-account OAuth subscription usage + quota observability (providers page).
// Fail-open artifacts: usage = today's served traffic; quota = latest rate-limit
// window snapshot; plus the (untrusted) Anthropic usage-endpoint response shape.
export {
  type AnthropicOAuthUsage,
  AnthropicOAuthUsageSchema,
  type CodexOAuthUsage,
  CodexOAuthUsageSchema,
  type CodexQuotaMetadata,
  CodexQuotaMetadataSchema,
  type CodexResetResult,
  CodexResetResultSchema,
  isCodexAccountWeeklyQuotaWindow,
  isCodexQuotaWindowPlaceholder,
  type OAuthQuotaSnapshot,
  OAuthQuotaSnapshotSchema,
  type OAuthQuotaWindow,
  OAuthQuotaWindowSchema,
  type OAuthResetPeriod,
  OAuthResetPeriodSchema,
  type OAuthUsageBucket,
  OAuthUsageBucketSchema,
  type OAuthUsagePeriod,
  OAuthUsagePeriodSchema,
  type OAuthUsagePeriods,
  OAuthUsagePeriodsSchema,
  type OAuthUsageRow,
  OAuthUsageRowSchema,
  packCodexQuotaMetadata,
  selectCodexAccountWeeklyQuotaWindows,
  unpackCodexQuotaMetadata,
} from "./oauth/usage-schema.js";
export {
  type ArkPublicTaskResult,
  ArkPublicTaskResultSchema,
} from "./request/ark-media-public-schema.js";
export * from "./request/ark-media-schema.js";
export * from "./request/audio-transcription.js";
export * from "./request/bailian-media.js";
export {
  type GrokImagineImageGenerationRequest,
  GrokImagineImageGenerationRequestSchema,
  type ImageEditRequest,
  ImageEditRequestSchema,
  type ImageGenerationRequest,
  ImageGenerationRequestSchema,
  type ImageGenerationResponse,
  ImageGenerationResponseSchema,
  ImageUsageSchema,
  isMiniMaxImageModel,
  MiniMaxImageEditSchema,
  MiniMaxImageGenerationSchema,
} from "./request/images-schema.js";
export {
  type InteractionInputBlock,
  InteractionInputBlockSchema,
  InteractionInputSchema,
  InteractionResponseFormatSchema,
  type InteractionsRequest,
  InteractionsRequestSchema,
  type InteractionsResponse,
  InteractionsResponseSchema,
} from "./request/interactions-schema.js";
export * from "./request/media-speech-schema.js";
export * from "./request/media-spend.js";
export * from "./request/minimax-video.js";
export {
  type RealtimeSession,
  RealtimeSessionSchema,
} from "./request/realtime-schema.js";
// Internal request structure (docs/02).
export {
  type InternalRequest,
  InternalRequestSchema,
  isEmptyNativeResponsesContinuation,
  isEmptyNativeResponsesPrewarm,
  type MemoryMode,
  MemoryModeSchema,
  type NativePassthroughCarrier,
  NativePassthroughCarrierSchema,
  type NativePassthroughMutationLedger,
  NativePassthroughMutationLedgerSchema,
  type OpenAIChatRequest,
  OpenAIChatRequestSchema,
  type Protocol,
  ProtocolSchema,
  type RequestMetadata,
  RequestMetadataSchema,
  responsesContinuationId,
  type TargetProviderProtocol,
  TargetProviderProtocolSchema,
} from "./request/schema.js";
export { type TtsSpeechRequest, TtsSpeechRequestSchema } from "./request/tts-schema.js";
export {
  type VideoExtensionRequest,
  VideoExtensionRequestSchema,
  type VideoGenerationRequest,
  VideoGenerationRequestSchema,
  type VideoGenerationResponse,
  VideoGenerationResponseSchema,
  type VideoRetrieveResponse,
  VideoRetrieveResponseSchema,
} from "./request/videos-schema.js";
export * from "./responses-tool-translation.js";
// Read-side session transcript reconstruction (shared by gateway + admin browser).
export {
  restoreSessionRequestJson,
  restoreSessionRevisionJson,
  type SessionRevisionForRestore,
} from "./session-delta.js";
// Routing signal (POST-MVP Agentic Signals feedback layer; docs/02 telemetry).
export { type RoutingSignal, RoutingSignalSchema } from "./signals/schema.js";
export * from "./timezone.js";
export { version } from "./version.js";
