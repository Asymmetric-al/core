import { requestHost } from "@asym/auth/organization-name";
import { readServerAccountTenantState } from "@asym/auth/tenant-server";
import { headers } from "next/headers";
import { addressName } from "../address-name";

import type { AccountTenantState } from "@asym/auth/request-headers";

export async function readAddressOrganization(
  account: AccountTenantState,
): Promise<string | null> {
  if (account.kind !== "valid") {
    return null;
  }

  return await addressName(
    requestHost({ headers: await headers() }),
    account.tenantId,
  );
}

export async function readRequestOrganization(): Promise<string | null> {
  return await readAddressOrganization(await readServerAccountTenantState());
}
