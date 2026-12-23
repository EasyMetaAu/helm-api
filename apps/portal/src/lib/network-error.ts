// Turns what a failed request throws into text a person can act on. The browser's own
// wording ("Failed to fetch", "Load failed", "NetworkError…") is technical and never
// translated, so connection failures, timeouts and aborts are replaced by one plain
// message, and the portal client's own status messages by the caller's sentence.
// Anything else (a message the server sent for the person) is shown as it is.
export const NETWORK_ERROR_MESSAGE =
  "Cannot reach the gateway. Check your network and try again.";

const BROWSER_NETWORK_TEXT =
  /failed to fetch|networkerror|network request failed|network error|load failed|fetch failed/i;

// What the portal client throws for a bad HTTP status ("portal api 500", "mcp 502", ...).
// They name a status code for developers, so the page shows its own sentence instead.
const STATUS_MESSAGE =
  /^(?:portal api \d{3}|mcp \d{3}|unauthorized|no api key|memory not enabled)$/;

export function isNetworkFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  // DOMException (abort / timeout) is not always an Error subclass, so match on its name.
  const name = (error as { name?: unknown }).name;
  if (name === "AbortError" || name === "TimeoutError") return true;
  return error instanceof TypeError && BROWSER_NETWORK_TEXT.test(error.message);
}

/**
 * A failure kept for later drawing: `key` is an English source sentence that the page
 * translates WHEN IT DRAWS it (so a failure that happens before the language file has
 * loaded still shows in the person's language); `raw` is a message the server wrote for the
 * person, shown as it is.
 */
export type Problem = { key: string; raw?: string };

export function problem(error: unknown, fallbackKey: string): Problem {
  if (isNetworkFailure(error)) return { key: NETWORK_ERROR_MESSAGE };
  if (!(error instanceof Error) || STATUS_MESSAGE.test(error.message))
    return { key: fallbackKey };
  return { key: fallbackKey, raw: error.message };
}

export function problemText(
  found: Problem,
  translate: (key: string) => string,
): string {
  return found.raw ?? translate(found.key);
}

/** The text to show for a failed action: plain network text, the server's message, or `fallback`. */
export function errorText(
  error: unknown,
  fallback: string,
  translate: (key: string) => string,
): string {
  if (isNetworkFailure(error)) return translate(NETWORK_ERROR_MESSAGE);
  if (!(error instanceof Error) || STATUS_MESSAGE.test(error.message))
    return fallback;
  return error.message;
}
