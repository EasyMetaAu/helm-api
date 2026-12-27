import { z } from "zod";
export const slot = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);
const account = { account: slot };
const owner = { owner: z.string().min(1) };
const session = { ...owner, sessionId: z.uuid() };
export const modelId = z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/);
export const accountLabel = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((s) => !/\p{Cc}/u.test(s));
export const binding = z.strictObject({
  label: accountLabel.optional(),
  challenge: z.uuid(),
  code: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .regex(/^\S+$/)
    .refine((s) => !s.includes("\0")),
});
export const create = z.strictObject({ ...account, model: modelId.optional() });
export const prompt = z.strictObject({
  ...account,
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(32000)
    .refine((s) => !s.startsWith("/") && !s.includes("\0")),
});
export const command = z.discriminatedUnion("action", [
  z.strictObject({
    ...account,
    action: z.enum(["usage", "quota", "login", "logout", "models", "refresh"]),
  }),
  binding.extend({ ...account, action: z.literal("bind") }),
  create.extend({ ...owner, action: z.literal("sessions") }),
  prompt.extend({ ...session, action: z.literal("prompt") }),
  z.strictObject({ ...account, ...session, action: z.literal("cancel") }),
]);
export type Command = z.infer<typeof command>;

export const quota = z.object({
  windows: z.array(
    z.object({
      group: z.string(),
      id: z.string(),
      window: z.string(),
      remaining: z.number().min(0).max(100),
      reset: z.iso.datetime({ offset: true }).nullable(),
    }),
  ),
});
const usage = z.object({
  status: z.literal("SUCCESS"),
  command: z.object({
    name: z.literal("usage"),
    data: z.object({
      groups: z
        .array(
          z.object({
            name: z.string(),
            buckets: z.array(
              z.object({
                id: z.string(),
                window: z.string(),
                remaining_fraction: z.number().min(0).max(1),
                reset_time: z.iso.datetime({ offset: true }).nullish(),
              }),
            ),
          }),
        )
        .default([]),
    }),
  }),
});
export function parseUsage(input: unknown) {
  return usage.parse(input).command.data.groups.flatMap((g) =>
    g.buckets.map((b) => ({
      group: g.name,
      id: b.id,
      window: b.window,
      remaining: b.remaining_fraction * 100,
      reset: b.reset_time ?? null,
    })),
  );
}
export function parseModels(stdout: string) {
  const models = stdout.split(/\r?\n/).flatMap((line) => {
    const [id, name] = line.split("\t");
    return id && name && modelId.safeParse(id).success ? [{ id, name }] : [];
  });
  if (!models.length) throw Error("no_models");
  return models;
}
