import { lookUpDonorAccountName } from "@asym/auth/donor-account-name";
import { cache } from "react";

const lookUpOnce = cache(
  async (host: string) => await lookUpDonorAccountName(host),
);

export async function addressName(
  host: string,
  tenantId: string,
): Promise<string> {
  const name = await lookUpOnce(host);

  if (name.kind !== "named" || name.tenantId !== tenantId) {
    throw new Error("The name of this address's organization is not readable.");
  }

  return name.displayName;
}
