import { requestScopeOf } from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import { createClient } from "@asym/database/supabase/server";

import type { AccessPorts, AccessSubject } from "./data-tools-access";
import type { ImportCaller, ReviewCaller } from "./import-commands";
import { createImportQueries } from "./import-queries";
import type { ImportStatusView } from "./import-queries";
import type { SecondLabel } from "./reversal-answers";
import { createReversalQueries } from "./reversal-queries";
import type { ReversalQueryPorts } from "./reversal-queries";

export interface ShownImportStatus extends ImportStatusView {
  readonly reversalLabel?: SecondLabel | undefined;
}

export type ReadImportStatus = (
  subject: AccessSubject,
  importId: string,
) => Promise<ShownImportStatus | null>;

interface StatusPorts extends ReversalQueryPorts {
  readonly access: AccessPorts;
}

async function secondLabelOf(
  caller: ReviewCaller,
  importId: string,
  ports: StatusPorts,
): Promise<SecondLabel | undefined> {
  try {
    const labels = await createReversalQueries(ports).labels(caller, [
      importId,
    ]);

    return labels.get(importId);
  } catch {
    return undefined;
  }
}

export const importStatusReader =
  (
    openClient: () => Promise<ImportCaller["client"]>,
    ports: StatusPorts,
    assignment: ReviewCaller["assignment"] | undefined,
  ): ReadImportStatus =>
  async (subject, importId) => {
    try {
      const caller = { subject, client: await openClient() };

      const [found, reversalLabel] = await Promise.all([
        createImportQueries({ access: ports.access }).readStatus(
          caller,
          importId,
        ),
        assignment === undefined
          ? undefined
          : secondLabelOf({ ...caller, assignment }, importId, ports),
      ]);

      return "outcome" in found ? null : { ...found, reversalLabel };
    } catch {
      return null;
    }
  };

const actingPerson = ({
  assignment,
  userId,
}: AuthContext): ReviewCaller["assignment"] | undefined =>
  assignment && userId
    ? { assignmentId: assignment.assignmentId, userId }
    : undefined;

export const signedInImportStatus = (
  auth: AuthContext,
  access: AccessPorts,
): ReadImportStatus =>
  importStatusReader(
    async () => await createClient(requestScopeOf(auth)),
    { access },
    actingPerson(auth),
  );
