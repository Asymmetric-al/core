import type { Json } from "@asym/database/types";
import { z } from "zod";

import { openImportReversal } from "../../identity/tenant-guard";
import { createDataToolsAccess } from "./data-tools-access";
import type { AccessPorts } from "./data-tools-access";
import { refusedBy } from "./import-commands";
import type { ReviewCaller } from "./import-commands";
import { startedJob } from "./import-job-request";
import type { StartedJob } from "./import-job-request";
import { LIVE_PEOPLE_CORRECTION } from "./people-reversal";
import type { PeopleCorrection } from "./people-reversal";
import type { PreparedReversalAnswer } from "./reversal-answers";
import { createReversalRecords } from "./reversal-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import { checkImportReversal, staffSwitchReader } from "./switch-state";
import { identifier } from "./telemetry";

export const REVERSE = { key: "imports.reverse" } as const;

const prepareSchema = z.strictObject({
  importId: z.guid(),
  operationId: z
    .guid()
    .refine((id) => id !== "00000000-0000-0000-0000-000000000000"),
  expectedRevision: z.int32().positive(),
});

export interface ReversalCommandPorts {
  readonly people?: PeopleCorrection | undefined;
  readonly access?: AccessPorts;
  readonly openReversal?: typeof openImportReversal;
}

export type PreparedReversal =
  | (PreparedReversalAnswer & { readonly job: StartedJob | undefined })
  | Refused;

export function createReversalCommands({
  people = LIVE_PEOPLE_CORRECTION,
  access,
  openReversal = openImportReversal,
}: ReversalCommandPorts = {}) {
  const dataTools = createDataToolsAccess(access);

  const prepare = async (
    { subject, assignment, client }: ReviewCaller,
    request: z.output<typeof prepareSchema>,
  ): Promise<PreparedReversal> => {
    const { importId, operationId } = request;
    const { tenantId, personId } = subject;
    const records = createReversalRecords(openReversal(assignment), tenantId);
    const known = await records.find(importId);

    if (known.outcome === "refused") {
      return known;
    }

    const reversal = await checkImportReversal(
      staffSwitchReader(client),
      tenantId,
    );

    if (!reversal.on) {
      return refuse(reversal.code);
    }

    const denied = refusedBy(
      await dataTools.use(subject, REVERSE, {
        importId: identifier(importId),
        operationId: identifier(operationId),
      }),
    );

    if (denied !== undefined) {
      return denied;
    }

    const saved = await records.prepare(request);

    if (saved.outcome === "refused") {
      return saved;
    }

    const { reversal_id: reversalId, version } = saved;

    return saved.outcome === "preparing"
      ? {
          reversalId,
          version,
          state: saved.outcome,
          job: startedJob(tenantId, saved.request_id, {
            type: "import_reversal",
            id: reversalId,
            planRevision: 1,
            personId,
          }),
        }
      : { reversalId, version, state: saved.state, job: undefined };
  };

  return {
    async prepare(
      caller: ReviewCaller,
      given: Json,
    ): Promise<PreparedReversal> {
      const denied = refusedBy(await dataTools.decide(caller.subject, REVERSE));

      if (denied !== undefined) {
        return denied;
      }

      const request = prepareSchema.safeParse(given);

      if (!request.success) {
        return refuse("request_refused");
      }

      if (people === undefined) {
        return refuse("temporarily_unavailable");
      }

      try {
        return await prepare(caller, request.data);
      } catch {
        return refuse("temporarily_unavailable");
      }
    },
  };
}
