import { createMigrationHealthRoute } from "@asym/api/health/db";

import { readAdminPayloadPoolVerdict } from "@/src/cms/payload-pool-verdict";

export const GET = createMigrationHealthRoute("admin", {
  readCmsPool: readAdminPayloadPoolVerdict,
});
