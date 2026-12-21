// Turns what a failed request throws into text a person can act on. The browser's own
// wording ("Failed to fetch", "Load failed", "NetworkError…") is technical and never
// translated, so connection failures, timeouts and aborts are replaced by one plain
// message. Anything else (a message the server sent) is shown as it is.
export const NETWORK_ERROR_MESSAGE =
  "Cannot reach the gateway. Check your network and try again.";

const BROWSER_NETWORK_TEXT =
  /failed to fetch|networkerror|network request failed|network error|load failed|fetch failed/i;

export function isNetworkFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  // DOMException (abort / timeout) is not always an Error subclass, so match on its name.
  const name = (error as { name?: unknown }).name;
  if (name === "AbortError" || name === "TimeoutError") return true;
  return error instanceof TypeError && BROWSER_NETWORK_TEXT.test(error.message);
}

/** The text to show for a failed action: plain network text, the server's message, or `fallback`. */
export function errorText(
  error: unknown,
  fallback: string,
  translate: (key: string) => string,
): string {
  if (isNetworkFailure(error)) return translate(NETWORK_ERROR_MESSAGE);
  return error instanceof Error ? error.message : fallback;
}
