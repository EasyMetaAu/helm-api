// What the portal tells the shared request page about words and names: an upstream account is
// only ever a pseudonym (`Account 1a2b3c4d`), a recorded value reads in the portal's own
// words, and there are no links to admin pages.
import type { AccountNaming, DetailDeps } from "@helm/ui";
import type { ServingAccountView } from "./api/request-trail.js";
import { clientKindLabel } from "./format/client-kind.js";
import { type EnumGroup, enumLabel } from "./format/enum-labels.js";
import {
  accountPseudonym,
  servingAccountLabel,
} from "./format/serving-account.js";

export function portalDetailDeps(
  t: (key: string, vars?: Record<string, string | number>) => string,
): DetailDeps {
  const pseudonym = (id: string): string => t("Account {id}", { id });
  const naming: AccountNaming = {
    label: (account) =>
      servingAccountLabel(account as ServingAccountView, pseudonym),
    title: (account) => account.account,
    candidate: (_providerId, account) => accountPseudonym(account, pseudonym),
    candidateTitle: (_providerId, account) => account,
  };
  return {
    naming,
    enumLabel: (group, value) => enumLabel(group as EnumGroup, value),
    clientLabel: (kind) => clientKindLabel(kind, t),
  };
}
