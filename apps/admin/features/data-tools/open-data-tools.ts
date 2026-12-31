import { accessSubject } from "@asym/api/admin/imports-migration/data-tools-access";
import { createDataToolsArea } from "@asym/api/admin/imports-migration/data-tools-area";
import { signedInImportStatus } from "@asym/api/admin/imports-migration/signed-in-import-status";
import { signedInKindCheck } from "@asym/api/admin/imports-migration/signed-in-switches";
import type { AuthContext } from "@asym/auth/context";

import { bindDataTools } from "@/features/data-tools/bindings";

import type { BindDataTools, ReadCookie } from "./binding-types";

export async function openDataTools(
  auth: AuthContext,
  readCookie: ReadCookie,
  bind: BindDataTools = bindDataTools,
) {
  const binding = await bind(readCookie);

  if (binding === null || auth.tenantId === null || auth.profileId === null) {
    return null;
  }

  const subject = accessSubject({
    tenantId: auth.tenantId,
    profileId: auth.profileId,
  });

  const area = createDataToolsArea({
    access: binding.access,
    findImport: binding.findImport,
    accessRequests: binding.accessRequests,
    checkAnyKind: binding.checkAnyKind ?? signedInKindCheck(auth),
    hasClearedManageHolder: binding.hasClearedManageHolder,
  });

  const decision = await area.decide(subject);

  return decision.state === "absent"
    ? null
    : {
        area,
        binding,
        decision,
        subject,
        readStatus:
          binding.readStatus ?? signedInImportStatus(auth, binding.access),
      };
}

export type OpenedDataTools = NonNullable<
  Awaited<ReturnType<typeof openDataTools>>
>;

export const addedTab = (
  opened: OpenedDataTools | null,
  address: readonly string[],
) =>
  opened?.binding.addedTabs?.find(
    ({ href }) => href === `/data-tools/${address.join("/")}`,
  );
