import { importProfiles } from "@asym/lib/import/profiles";

import { createActingPersonCarrier } from "./acting-person";
import type { ImportJob } from "./acting-person";
import type { ActivationRegistry } from "./activation-registry";
import type { AccessPorts } from "./data-tools-access";
import {
  openFileChunk,
  readFileJob,
  recordVerdict,
  stopFileRead,
} from "./import-file-records";
import type { StoredFile } from "./import-file-records";
import {
  holdsSameBytes,
  openCleanFile,
  PROFILE,
  readFacts,
} from "./import-files";
import { LIVE_IMPORT_OWNERS } from "./import-owners";
import type { CustodyVerdict, ImportOwners } from "./import-owners";
import {
  endedPart,
  isOver,
  keptAlive,
  leaseKeeper,
  usable,
} from "./import-plan-job";
import { runImportsStep } from "./job-step";
import type { OutcomeCode } from "./outcome-codes";
import { checkTarget, jobSwitchReader } from "./switch-state";
import { identifier } from "./telemetry";
import type { TelemetryPorts } from "./telemetry";

export interface ImportFileJobPorts {
  readonly owners?: Pick<ImportOwners, "custody"> | undefined;
  readonly access?: AccessPorts;
  readonly registry?: ActivationRegistry;
  readonly telemetry?: TelemetryPorts;
}

type Boundary = Awaited<ReturnType<ImportJob["boundaryCheck"]>>;

type Ref = Parameters<ImportJob["boundaryCheck"]>[0];

type Client = Parameters<ImportJob["boundaryCheck"]>[1];

const PAUSED = { proceed: false, paused: true } as const satisfies Boundary;

const stopped = (reason: OutcomeCode): Boundary => ({
  proceed: false,
  reason,
});

const NOT_SAFE = {
  infected: "file_infected",
  refused: "file_not_safe",
} as const satisfies Readonly<Record<string, OutcomeCode>>;

const settledState = (
  verdict: Exclude<CustodyVerdict, { readonly state: "checking" }>,
  file: StoredFile,
): "clean" | "infected" | "refused" =>
  verdict.state === "clean" && !holdsSameBytes(verdict, file)
    ? "refused"
    : verdict.state;

export function createImportFileJob({
  owners = LIVE_IMPORT_OWNERS,
  access,
  registry,
  telemetry,
}: ImportFileJobPorts = {}): ImportJob {
  const carrier = createActingPersonCarrier({
    readAuthority: async (ref, client) => {
      const job = await readFileJob(client, ref);

      return job === "replaced" ? undefined : job;
    },
    openRecords: openFileChunk,
    access,
    telemetry,
  });

  const stopWith = async (
    ref: Ref,
    client: Client,
    reason: OutcomeCode,
    heldToken?: number,
  ) => {
    if (reason !== carrier.mismatchReason) {
      const stop = await stopFileRead(client, ref, reason, heldToken);

      if (heldToken !== undefined && stop === "lease_lost") {
        await stopFileRead(client, ref, reason);
      }
    }

    return stopped(reason);
  };

  const findFile = async (ref: Ref, client: Client, heldToken?: number) => {
    const job = await readFileJob(client, ref);

    if (job === "replaced") {
      return { held: stopped("changed_elsewhere") };
    }

    if (job === "authority_lost") {
      return { held: stopped(job) };
    }

    if (job === undefined) {
      return { held: stopped(carrier.mismatchReason) };
    }

    const { file } = job;

    if (file.state === "infected" || file.state === "refused") {
      return { held: stopped(NOT_SAFE[file.state]) };
    }

    if (owners === undefined) {
      return { held: PAUSED };
    }

    const kind = await checkTarget(
      jobSwitchReader(client, ref.dispatchRequestId),
      ref.tenantId,
      "people_import",
      registry,
    );

    if (kind.on) {
      return { file, custody: owners.custody };
    }

    return {
      held:
        kind.code === "switch_unreadable"
          ? PAUSED
          : await stopWith(ref, client, kind.code, heldToken),
    };
  };

  const holdUnsafe = async (
    ref: Ref,
    client: Client,
    file: StoredFile,
    custody: ImportOwners["custody"],
  ): Promise<Boundary | undefined> => {
    if (file.state === "clean") {
      return undefined;
    }

    const verdict = await custody.verdict({
      tenantId: file.tenantId,
      fileId: file.id,
    });

    if (verdict.state === "checking") {
      return PAUSED;
    }

    const state = settledState(verdict, file);
    const recorded = await recordVerdict(client, ref, state);

    if (recorded === "replaced") {
      return stopped("changed_elsewhere");
    }

    if (recorded === "authority_lost") {
      return stopped(recorded);
    }

    if (recorded === "lease_lost" || recorded === "refused") {
      return stopped(carrier.mismatchReason);
    }

    return state === "clean" ? undefined : stopped(NOT_SAFE[state]);
  };

  return {
    subjectType: "import_file",
    mismatchReason: carrier.mismatchReason,

    boundaryCheck: async (ref, client, heldToken) =>
      await runImportsStep(
        {
          tenantId: identifier(ref.tenantId),
          requestId: identifier(ref.dispatchRequestId),
        },
        async () => {
          const found = await findFile(ref, client, heldToken);

          if (found.held !== undefined) {
            return found.held;
          }

          const answer = await carrier.boundaryCheck(ref, client);

          if (answer.proceed) {
            const { file, custody } = found;

            return (await holdUnsafe(ref, client, file, custody)) ?? answer;
          }

          return "reason" in answer
            ? await stopWith(ref, client, answer.reason, heldToken)
            : answer;
        },
        telemetry,
      ),

    limits: async () => {
      const { chunkRows, leaseSeconds } = importProfiles.current(PROFILE);

      return await Promise.resolve({ chunkSize: chunkRows, leaseSeconds });
    },

    processChunk: carrier.actingStep(
      async (work, actingPerson, records) =>
        await runImportsStep(
          {
            tenantId: identifier(work.tenantId),
            requestId: identifier(work.dispatchRequestId),
            actorId: actingPerson.personId,
            chunk: work.chunk,
          },
          async () => {
            if (owners === undefined) {
              throw new Error("people_import_not_ready");
            }

            const { custody } = owners;
            const stored = await usable(work, await records.readFile());

            if (isOver(stored)) {
              return endedPart(stored, actingPerson);
            }

            const keep = leaseKeeper(work);

            const file = await openCleanFile(
              {
                custody: {
                  ...custody,
                  read: (held) => keptAlive(custody.read(held), keep),
                },
              },
              stored,
              [],
            );

            const facts =
              "outcome" in file ? file : await readFacts(file, keep);

            if ("outcome" in facts) {
              const recorded = await usable(
                work,
                await records.stop(facts.code),
              );

              return isOver(recorded)
                ? endedPart(recorded, actingPerson)
                : { result: { rows: 0 }, hasNext: false };
            }

            const kept = await usable(work, await records.finish(facts));

            return isOver(kept)
              ? endedPart(kept, actingPerson)
              : { result: { rows: facts.rowCount }, hasNext: false };
          },
          telemetry,
        ),
    ),
  };
}
