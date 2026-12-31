import { DonorPortalBrand } from "./donor-portal-brand";

import { readRequestOrganization } from "@/lib/auth/address-organization";

export async function RequestPortalBrand() {
  return <DonorPortalBrand organization={await readRequestOrganization()} />;
}
