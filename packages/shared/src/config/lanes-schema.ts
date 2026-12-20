import { z } from "zod";
import { JEV_DECISION_LANE, PinnedJevModelSchema } from "../decision-models.js";

// lanes.yaml schema — the single typed source of truth for "which lanes exist,
// how each is dialed, and what constraints apply". Per CLAUDE.md principle 2
// (config-as-code, Zod-validated, invalid => fail-closed), principle 5 (the two
// fallbacks are distinct: classification fallback terminates at `balanced`),
// and principle 6 (expose the lane abstraction). Single source of truth via
// z.infer — no hand-written interfaces. See docs/04-routing-and-lanes.md and
// docs/02-architecture.md.
//
// This schema lives in @helm/shared so it can be composed into HelmConfigSchema
// (config validates against the SAME shape the router consumes — schema-first,
// no duplicate definitions). @helm/core re-exports it for its routing modules.
//
// Scope: STATIC structure only. This module does NOT resolve `primary`/`fallback`
// references, detect cycles, or probe lane health — reference resolution and
// cycle handling live in `executor.fallback`; health is a runtime/circuit
// concern. It also performs NO file or YAML I/O: the input is already-parsed
// `unknown` (YAML->object is the config-loader's job), keeping shared/core
// framework-free and purely unit-testable (principle 1).

// Reasoning-effort tiers. MIRRORS `IR_REASONING_EFFORTS` in @helm/core
// (packages/core/src/protocol/ir.ts) — kept as a small literal list here so
// @helm/shared stays dependency-free of core. Unlike the request-path
// `IRReasoningEffortSchema` (which preprocesses unknowns to "high"), CONFIG is
// validated STRICT/fail-closed: an unknown lane reasoning_effort refuses to boot
// (principle 2) rather than silently normalizing.
export const ReasoningEffortSchema = z.enum([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

// Lane constraints: the Capability Filter narrows candidates by these. All
// optional; flags default false so an omitted `constraints` is a no-op filter.
export const LaneConstraintsSchema = z
  .strictObject({
    require_tools: z.boolean().default(false),
    require_json: z.boolean().default(false),
    require_vision: z.boolean().default(false),
    min_context_tokens: z.number().int().positive().optional(),
    max_latency_ms: z.number().int().positive().optional(),
  })
  // prefault (not default): runs the parse on `{}` so inner flag defaults
  // (require_* => false) are filled when `constraints` is omitted. A plain
  // `.default({})` would substitute a raw `{}` without filling inner defaults.
  .prefault({});
export type LaneConstraints = z.infer<typeof LaneConstraintsSchema>;

// A single lane: a declarative ordered chain primary -> fallback[]. Each
// `primary`/`fallback` element may be a model alias OR another lane name (e.g.
// `coding.fallback: [premium, balanced]`); we only validate non-empty strings
// here. NOTE: a `*/auto` provider alias should only appear at the tail of
// `fallback` (docs/02 security rule) — not enforced by the schema; review/lint
// guards it.
export const LaneSchema = z.strictObject({
  purpose: z.string().optional(), // human-readable; semantically required for default lanes
  primary: z.string().min(1),
  fallback: z.array(z.string().min(1)).default([]),
  constraints: LaneConstraintsSchema,
  // Operator-FORCED reasoning effort for this lane (issue: lane-forced-reasoning).
  // When set, the router overwrites the request's reasoning_effort so the CLIENT
  // value cannot win, and the value is applied across all 4 protocols (translated
  // out-mapping + native-passthrough body rewrite). Omitted => unforced (today's
  // request-driven behavior). Strict enum, fail-closed.
  reasoning_effort: ReasoningEffortSchema.optional(),
  // Opt-in: the selected lane is one account-priority pool. Absent preserves legacy routing.
  shared_account_priority: z.boolean().optional(),
  // Discovery only. Does not grant permission to select the lane.
  show_in_codex: z.boolean().optional(),
  show_in_claude: z.boolean().optional(),
});
export type Lane = z.infer<typeof LaneSchema>;

// lanes.yaml top level: lane name -> Lane. At least one lane must exist; the
// runtime.default_lane cross-reference is validated where both values are available.
export const LanesConfigSchema = z
  .record(z.string().min(1), LaneSchema)
  .refine((m) => Object.keys(m).length > 0, {
    message: "lanes.yaml must define at least one lane",
  })
  .refine(
    (lanes) => {
      const lane = lanes[JEV_DECISION_LANE];
      return (
        !lane ||
        (PinnedJevModelSchema.safeParse(lane.primary).success && lane.fallback.length === 0)
      );
    },
    {
      message:
        "jev-decision requires one supported, date-pinned Jev Decisions model and an empty fallback",
    },
  );
export type LanesConfig = z.infer<typeof LanesConfigSchema>;

// Parse + fail-closed: invalid input throws (ZodError); the startup sequence
// catches and refuses to boot. Never degrade to "no lanes is fine".
export function parseLanesConfig(raw: unknown): LanesConfig {
  return LanesConfigSchema.parse(raw);
}
