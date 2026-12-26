import type { MessagesIdentity } from "../routes/messages.js";

// Account-level CLI access cannot bypass lane restrictions or per-key budgets.
export function isUnrestrictedRoot(identity: MessagesIdentity) {
  const caps = identity.caps;
  return (
    identity.role === "root" &&
    caps?.allowedLanes == null &&
    !caps?.blockedModels?.length &&
    caps?.budget?.requests == null &&
    caps?.budget?.tokens == null &&
    caps?.budget?.spendUsd == null
  );
}
