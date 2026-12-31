import { requestScopeOf } from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import { createClient } from "@asym/database/supabase/server";

import type { AccessPorts, AccessSubject } from "./data-tools-access";
import type { ImportCaller } from "./import-commands";
import { createImportQueries } from "./import-queries";
import type { ImportStatusView } from "./import-queries";

export type ReadImportStatus = (
  subject: AccessSubject,
  importId: string,
) => Promise<ImportStatusView | null>;

export const importStatusReader =
  (
    openClient: () => Promise<ImportCaller["client"]>,
    access: AccessPorts,
  ): ReadImportStatus =>
  async (subject, importId) => {
    try {
      const found = await createImportQueries({ access }).readStatus(
        { subject, client: await openClient() },
        importId,
      );

      return "outcome" in found ? null : found;
    } catch {
      return null;
    }
  };

export const signedInImportStatus = (
  auth: AuthContext,
  access: AccessPorts,
): ReadImportStatus =>
  importStatusReader(
    async () => await createClient(requestScopeOf(auth)),
    access,
  );
