import type { Json } from "@asym/database/types";
import { z } from "zod";

import { openImportReversal } from "../../identity/tenant-guard";
import { createDataToolsAccess } from "./data-tools-access";
import type { AccessPorts } from "./data-tools-access";
import { refusedBy } from "./import-commands";
import type { ReviewCaller } from "./import-commands";
import { nextJob, startedJob } from "./import-job-request";
import type { StartedJob } from "./import-job-request";
import { LIVE_PEOPLE_CORRECTION } from "./people-reversal";
import type { PeopleCorrection } from "./people-reversal";
import { reversalCounts } from "./reversal-answers";
import type {
  ChangedReversalAnswer,
  PreparedReversalAnswer,
} from "./reversal-answers";
import { createReversalRecords } from "./reversal-records";
import type { ReversalRecords } from "./reversal-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import { checkImportReversal, staffSwitchReader } from "./switch-state";
import { identifier } from "./telemetry";

const REVERSE = { key: "imports.reverse" } as const;

const madeId = z
  .guid()
  .refine((id) => id !== "00000000-0000-0000-0000-000000000000");

const pressed = { importId: z.guid(), operationId: madeId };

const prepareSchema = z.strictObject({
  ...pressed,
  expectedRevision: z.int32().positive(),
});

const editSchema = z.strictObject({
  ...pressed,
  reversalId: madeId,
  expectedVersion: z.int().positive(),
  expectedImportRevision: z.int32().positive(),
});

const confirmSchema = z.strictObject({
  ...editSchema.shape,
  counts: reversalCounts,
});

export interface ReversalCommandPorts {
  readonly people?: PeopleCorrection | undefined;
  readonly access?: AccessPorts;
  readonly openReversal?: typeof openImportReversal;
}

interface WithJob {
  readonly job: StartedJob | undefined;
}

export type PreparedReversal = (PreparedReversalAnswer & WithJob) | Refused;

export type ChangedReversal = (ChangedReversalAnswer & WithJob) | Refused;

interface Pressed {
  readonly importId: string;
  readonly operationId: string;
}

interface Button<Request extends Pressed, Answer> {
  readonly schema: z.ZodType<Request>;
  readonly starts: boolean;
  readonly save: (
    records: ReversalRecords,
    request: Request,
    caller: ReviewCaller,
  ) => Promise<Answer | Refused>;
}

type Begun = Exclude<
  Awaited<ReturnType<ReversalRecords["confirm" | "resume"]>>,
  Refused
>;

const running = (
  { subject: { tenantId, personId } }: ReviewCaller,
  begun: Begun,
): StartedJob | undefined =>
  begun.outcome === "existing"
    ? undefined
    : startedJob(tenantId, begun.request_id, {
        type: "import_reversal",
        id: begun.reversal_id,
        planRevision: begun.generation,
        personId,
      });

const PREPARE: Button<
  z.output<typeof prepareSchema>,
  Exclude<PreparedReversal, Refused>
> = {
  schema: prepareSchema,
  starts: true,
  save: async (records, request, { subject: { tenantId, personId } }) => {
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
  },
};

const CONFIRM: Button<
  z.output<typeof confirmSchema>,
  Exclude<ChangedReversal, Refused>
> = {
  schema: confirmSchema,
  starts: true,
  save: async (records, request, caller) => {
    const saved = await records.confirm(request);

    return saved.outcome === "refused"
      ? saved
      : {
          outcome: "recorded",
          reversalId: saved.reversal_id,
          version: saved.version,
          job: running(caller, saved),
        };
  },
};

const STOP: Button<
  z.output<typeof editSchema>,
  Exclude<ChangedReversal, Refused>
> = {
  schema: editSchema,
  starts: false,
  save: async (records, request, { subject: { tenantId } }) => {
    const saved = await records.stop(request);

    return saved.outcome === "refused"
      ? saved
      : {
          outcome: "stopped",
          reversalId: saved.reversal_id,
          version: saved.version,
          job: nextJob(tenantId, saved.request),
        };
  },
};

const RESUME: Button<
  z.output<typeof editSchema>,
  Exclude<ChangedReversal, Refused>
> = {
  schema: editSchema,
  starts: true,
  save: async (records, request, caller) => {
    const saved = await records.resume(request);

    return saved.outcome === "refused"
      ? saved
      : {
          outcome: "resumed",
          reversalId: saved.reversal_id,
          version: saved.version,
          job: running(caller, saved),
        };
  },
};

export function createReversalCommands({
  people = LIVE_PEOPLE_CORRECTION,
  access,
  openReversal = openImportReversal,
}: ReversalCommandPorts = {}) {
  const dataTools = createDataToolsAccess(access);

  const save = async <Request extends Pressed, Answer>(
    caller: ReviewCaller,
    { starts, save: saveWith }: Button<Request, Answer>,
    request: Request,
  ): Promise<Answer | Refused> => {
    const { subject, assignment, client } = caller;
    const { importId, operationId } = request;

    const records = createReversalRecords(
      openReversal(assignment),
      subject.tenantId,
    );

    const known = await records.find(importId);

    if (known.outcome === "refused") {
      return known;
    }

    if (starts) {
      const reversal = await checkImportReversal(
        staffSwitchReader(client),
        subject.tenantId,
      );

      if (!reversal.on) {
        return refuse(reversal.code);
      }
    }

    const denied = refusedBy(
      await dataTools.use(subject, REVERSE, {
        importId: identifier(importId),
        operationId: identifier(operationId),
      }),
    );

    return denied ?? (await saveWith(records, request, caller));
  };

  const press =
    <Request extends Pressed, Answer>(button: Button<Request, Answer>) =>
    async (caller: ReviewCaller, given: Json): Promise<Answer | Refused> => {
      const denied = refusedBy(await dataTools.decide(caller.subject, REVERSE));

      if (denied !== undefined) {
        return denied;
      }

      const request = button.schema.safeParse(given);

      if (!request.success) {
        return refuse("request_refused");
      }

      if (button.starts && people === undefined) {
        return refuse("temporarily_unavailable");
      }

      try {
        return await save(caller, button, request.data);
      } catch {
        return refuse("temporarily_unavailable");
      }
    };

  return {
    prepare: press(PREPARE),
    confirm: press(CONFIRM),
    stop: press(STOP),
    resume: press(RESUME),
  };
}
