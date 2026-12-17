import { createSitePost } from "@asym/api/admin/sites/settings";

import { presentCreatedSite } from "../src/cms/site-created";

export function createAdminSitePost(factory: typeof createSitePost) {
  return factory(presentCreatedSite);
}

export const adminSitePost = createAdminSitePost(createSitePost);
