import { lookUpDonorAccountName } from "@asym/auth/donor-account-name";
import { requestHost } from "@asym/auth/organization-name";
import { headers } from "next/headers";

import type { AccountTenantState } from "@asym/auth/request-headers";

export async function readAddressOrganization(
  account: AccountTenantState,
): Promise<string | null> {
  if (account.kind !== "valid") {
    return null;
  }

  const name = await lookUpDonorAccountName(
    requestHost({ headers: await headers() }),
  );

  return name.kind === "named" && name.tenantId === account.tenantId
    ? name.displayName
    : null;
}
