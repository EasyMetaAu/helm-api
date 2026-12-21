// Which of the My key page's settings differ from the default. The page shows the
// ordinary ones quietly and sets the unusual ones apart, so the few rules that shape
// this key stand out from a list of "all" and "no limit". Pure, so it is unit-tested.
import type { Me } from "./api/portal";

type KeySettings = Pick<
  Me,
  | "client_policy"
  | "allowed_lanes"
  | "rate_limit"
  | "concurrency_limit"
  | "allow_custom_model"
  | "allow_fast_mode"
  | "request_content"
>;

export interface AccountHighlights {
  clients: boolean;
  lanes: boolean;
  rateLimit: boolean;
  concurrency: boolean;
  customModel: boolean;
  fastMode: boolean;
  recording: boolean;
  retention: boolean;
}

export function accountHighlights(me: KeySettings): AccountHighlights {
  return {
    clients: me.client_policy != null,
    lanes: me.allowed_lanes != null,
    rateLimit: me.rate_limit?.rpm != null,
    concurrency: me.concurrency_limit != null,
    customModel: me.allow_custom_model === true,
    fastMode: me.allow_fast_mode === true,
    recording: me.request_content != null && me.request_content.mode !== "none",
    retention: me.request_content?.retention_days != null,
  };
}
