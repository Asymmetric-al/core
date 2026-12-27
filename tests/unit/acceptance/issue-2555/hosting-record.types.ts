import { expectTypeOf } from "vitest";

import type { HostingRecord } from "../../../../packages/api/src/admin/imports-migration/retention-ports";

expectTypeOf<HostingRecord["backupWindowDays"]>().toEqualTypeOf<
  () => Promise<number | undefined>
>();

expectTypeOf<HostingRecord["region"]>().toEqualTypeOf<
  (tenantId: string) => Promise<string | undefined>
>();
