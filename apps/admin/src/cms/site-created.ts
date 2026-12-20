import { ensureSitePresentation } from "./site-presentation-step";

import type { SiteCreatedStep } from "@asym/api/admin/sites/settings";

export function createSitePresenter(
  getPayloadClient: () => Promise<Parameters<typeof ensureSitePresentation>[0]>,
  present: typeof ensureSitePresentation,
): SiteCreatedStep {
  return async ({ siteId, tenantId, readSite }) => {
    const payload = await getPayloadClient();
    await present(payload, { siteId, readSite, actingTenantId: tenantId });
  };
}

export const presentCreatedSite = createSitePresenter(async () => {
  const { getPayloadClient } = await import("./get-payload");

  return await getPayloadClient();
}, ensureSitePresentation);
