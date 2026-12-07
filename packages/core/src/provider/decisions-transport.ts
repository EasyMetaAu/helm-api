import { readResponseTextWithinBudget } from "../runtime/bounded-response.js";
import { numericRetryAfterMs } from "./retry.js";

export class JevError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export type NativeDecisionsPayload = { model: string; input: string; questions: unknown };
export type NativeDecisionsPost = (
  payload: NativeDecisionsPayload,
  signal: AbortSignal,
) => Promise<unknown>;

export async function postDecisions(
  endpoint: string,
  headers: Record<string, string>,
  request: unknown,
  fetcher: typeof fetch,
  signal: AbortSignal,
  readFailure?: (response: Response) => Promise<Error>,
): Promise<unknown> {
  const body = JSON.stringify(request);
  if (Buffer.byteLength(body, "utf8") > 32_000)
    throw new JevError(413, "Decisions input too large");
  const res = await fetcher(endpoint, {
    method: "POST",
    redirect: "error",
    signal,
    headers: { ...headers, "Content-Type": "application/json" },
    body,
  });
  if (!res.ok) {
    if (readFailure) throw await readFailure(res);
    await res.body?.cancel();
    throw new JevError(
      res.status,
      `Decisions HTTP ${res.status}`,
      numericRetryAfterMs(res.headers.get("retry-after")) ?? undefined,
    );
  }
  try {
    return JSON.parse(
      await readResponseTextWithinBudget(res, 256_000, undefined, signal),
    ) as unknown;
  } catch {
    if (signal.aborted) signal.throwIfAborted();
    throw new JevError(502, "invalid Decisions response");
  }
}
