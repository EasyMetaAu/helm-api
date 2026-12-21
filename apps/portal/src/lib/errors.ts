import { get } from "svelte/store";
import { t } from "$lib/i18n";
import { errorText as plainErrorText } from "./network-error";

/**
 * Message for a failed request, in the current language: connection problems become one
 * plain sentence, server-provided messages stay as they are, otherwise `fallback`
 * (already translated by the caller).
 */
export function errorText(error: unknown, fallback: string): string {
  return plainErrorText(error, fallback, get(t));
}
