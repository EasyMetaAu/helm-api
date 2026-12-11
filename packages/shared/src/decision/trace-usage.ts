import { z } from "zod";

export const TraceIdQuerySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);
const timestamp = z.iso
  .datetime({ offset: true })
  .refine(
    (value) => !/[.]\d{4,}(?:Z|[+-])/.test(value),
    "timestamps support at most millisecond precision",
  );
export const TraceUsageQuerySchema = z.strictObject({
  trace_ids: z.array(TraceIdQuerySchema).min(1).max(200),
  since: timestamp.optional(),
  until: timestamp.optional(),
});

const count = z.number().int().nonnegative();
export const TraceUsageSchema = z.object({
  trace_id: TraceIdQuerySchema,
  request_count: count,
  cost_usd: z.string().nullable(),
  cost_null_count: count,
  billed_count: count,
  estimated_count: count,
  prompt_tokens: count,
  cached_tokens: count,
  cache_creation_tokens: count,
  completion_tokens: count,
  first_at: timestamp.nullable(),
  last_at: timestamp.nullable(),
  pending_count: count.nullable(),
});
export type TraceUsage = z.infer<typeof TraceUsageSchema>;
export const TraceUsageResponseSchema = z.object({
  results: z.array(TraceUsageSchema),
  generated_at: timestamp,
});
