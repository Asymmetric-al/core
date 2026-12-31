import { readPasswordRecovery } from "@asym/auth/auth-screen";
import { readServerAccountTenantState } from "@asym/auth/tenant-server";

import type { ReactNode } from "react";

import { MAILBOX_PROOFS } from "@/lib/auth/mailbox-proofs";

export async function SetPasswordOffer({ children }: { children: ReactNode }) {
  if ((await readServerAccountTenantState()).kind !== "valid") {
    return null;
  }

  const proof = await readPasswordRecovery(MAILBOX_PROOFS);

  return proof === null || proof === "unavailable" ? null : await children;
}
