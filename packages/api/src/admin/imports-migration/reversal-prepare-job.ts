import type { RpcClient } from "@asym/database/types";
import { importProfiles } from "@asym/lib/import/profiles";

import { createActingPersonCarrier } from "./acting-person";
import type { ImportJob, JobAuthority } from "./acting-person";
import type { AccessPorts, AccessSubject } from "./data-tools-access";
import type { Anchor } from "./import-job-records";
import { leasedStep } from "./job-step";
import type { OutcomeCode } from "./outcome-codes";
import { LIVE_PEOPLE_CORRECTION, PASS_CODES } from "./people-reversal";
import type {
  PeopleCorrection,
  ReversalCheck,
  ReversalUnit,
} from "./people-reversal";
import {
  giveUpReversal,
  openReversalPage,
  readReversalJob,
} from "./reversal-job-records";
import type { AbandonCode, Decision } from "./reversal-job-records";
import { checkImportReversal, jobSwitchReader } from "./switch-state";
import { identifier, signalImportFailure } from "./telemetry";
import type { TelemetryPorts } from "./telemetry";

const SUBJECT = "import_reversal";
const REVERSE = { key: "imports.reverse" } as const;
const CHANGES_PER_PAGE = 1000;

const STOPPED_AS = {
  superseded: "reversal_out_of_date",
  window_closed: "reversal_window_closed",
  authority_lost: "authority_lost",
  import_reversal_off: "import_reversal_off",
  evidence_unavailable: "reversal_evidence_missing",
  repeated_failure: "repeated_failure",
} as const satisfies Readonly<Record<AbandonCode, OutcomeCode>>;

export interface ReversalPrepareJobPorts {
  readonly people?: Pick<PeopleCorrection, "inspect"> | undefined;
  readonly access?: AccessPorts;
  readonly telemetry?: TelemetryPorts;
}

type Part = Awaited<ReturnType<ImportJob["processChunk"]>>;

const openRecords = (
  client: RpcClient,
  anchor: Anchor & { readonly fencingToken: number },
) => ({
  ...openReversalPage(client, anchor),
  switchState: async () =>
    await checkImportReversal(
      jobSwitchReader(client, anchor.dispatchRequestId),
      anchor.tenantId,
    ),
});

type Records = ReturnType<typeof openRecords>;

const factsOf = (
  { tenantId, dispatchRequestId }: Anchor,
  reversalId: string,
) => ({
  tenantId: identifier(tenantId),
  requestId: identifier(dispatchRequestId),
  reversalId: identifier(reversalId),
});

const seal = async (records: Records, code: AbandonCode): Promise<Part> => {
  const sealed = await records.interrupt(code);

  return { stopped: sealed ? STOPPED_AS[sealed] : "job_request_refused" };
};

function decisionsOf(
  units: Extract<
    NonNullable<Awaited<ReturnType<Records["read"]>>>,
    { units: object }
  >["units"],
  checks: ReadonlyMap<ReversalUnit, ReversalCheck | undefined>,
): readonly Decision[] {
  return units.map((unit) => {
    const { row_number, ordinal } = unit;

    if ("code" in unit) {
      return { row_number, ordinal, code: unit.code };
    }

    const check = checks.get(unit);

    if (check?.answer === "passes") {
      return { row_number, ordinal, code: PASS_CODES[unit.target] };
    }

    if (check?.answer !== "stays") {
      throw new Error("unexpected_failure");
    }

    return { row_number, ordinal, code: check.code };
  });
}

export function createReversalPrepareJob({
  people = LIVE_PEOPLE_CORRECTION,
  access,
  telemetry,
}: ReversalPrepareJobPorts = {}): ImportJob {
  const carrier = createActingPersonCarrier({
    access,
    telemetry,
    openRecords,
    readAuthority: async (
      ref,
      client,
    ): Promise<JobAuthority | "paused" | undefined> => {
      const job = await readReversalJob(client, ref);

      if (
        !job ||
        job.refusal === "gone" ||
        ref.subject.type !== SUBJECT ||
        ref.subject.id !== job.reversal_id ||
        ref.planRevision !== job.generation ||
        ref.chunk !== job.chunk
      ) {
        return undefined;
      }

      const isStopping = Boolean(job.refusal);

      if (!people && !isStopping) {
        return "paused";
      }

      return {
        actingPerson: {
          tenantId: identifier(job.tenant_id),
          personId: identifier(job.acting_profile_id),
        },
        needs: [REVERSE],
        isStopping,
        settlesLoss: true,
      };
    },
  });

  const refusedNow = async (
    actingPerson: AccessSubject,
    records: Records,
  ): Promise<Part | undefined> => {
    const reversal = await records.switchState();

    if (!reversal.on) {
      return reversal.code === "import_reversal_off"
        ? await seal(records, reversal.code)
        : { paused: true };
    }

    const { authority } = await carrier.checkAuthority(actingPerson.tenantId, {
      actingPerson,
      needs: [REVERSE],
    });

    if (authority === "intact") {
      return undefined;
    }

    return authority === "lost"
      ? await seal(records, "authority_lost")
      : { paused: true };
  };

  const inspect = async (
    actingPerson: AccessSubject,
    records: Records,
  ): Promise<Part | { readonly decisions: readonly Decision[] }> => {
    const page = await records.read();

    if (!page || page.acting_profile_id !== actingPerson.personId) {
      return { stopped: "job_request_refused" };
    }

    if (page.refusal) {
      return page.refusal === "gone" || page.refusal === "replayed"
        ? { stopped: "job_request_refused" }
        : await seal(records, page.refusal);
    }

    const refused = await refusedNow(actingPerson, records);

    if (refused || !people) {
      return refused ?? { paused: true };
    }

    const units = page.units.flatMap((unit) => ("code" in unit ? [] : [unit]));

    const checks =
      units.length === 0
        ? []
        : await people.inspect(
            {
              actingPerson,
              importId: page.import_id,
              reversalId: page.reversal_id,
            },
            units,
          );

    if (checks.length !== units.length) {
      throw new Error("unexpected_failure");
    }

    if (checks.some(({ answer }) => answer === "authority_lost")) {
      return await seal(records, "authority_lost");
    }

    if (checks.some(({ answer }) => answer === "paused")) {
      return { paused: true };
    }

    return {
      decisions: decisionsOf(
        page.units,
        new Map(units.map((unit, index) => [unit, checks[index]])),
      ),
    };
  };

  const publish = async (
    actingPerson: AccessSubject,
    records: Records,
    decisions: readonly Decision[],
  ): Promise<Part> => {
    const refused = await refusedNow(actingPerson, records);

    if (refused) {
      return refused;
    }

    const answer = await records.record(decisions);

    if (!answer) {
      return { stopped: "job_request_refused" };
    }

    return answer.outcome === "abandoned"
      ? { stopped: STOPPED_AS[answer.code] }
      : {
          result: { processed: answer.processed },
          hasNext: answer.has_next,
        };
  };

  return {
    subjectType: SUBJECT,
    mismatchReason: carrier.mismatchReason,
    boundaryCheck: carrier.boundaryCheck,
    limits: async () =>
      await Promise.resolve({
        chunkSize: CHANGES_PER_PAGE,
        leaseSeconds: importProfiles.current("staff-import").leaseSeconds,
      }),
    onGivenUp: async (ref, client, token) => {
      const failure = await giveUpReversal(client, ref, token);

      if (failure) {
        signalImportFailure(
          telemetry,
          ref.tenantId,
          failure.import_id,
          failure.code,
        );
      }
    },
    processChunk: carrier.actingStep(async (work, actingPerson, records) => {
      const step = leasedStep(work, factsOf(work, work.subject.id), telemetry);

      const inspected = await step(
        async () => await inspect(actingPerson, records),
      );

      if (!("decisions" in inspected)) {
        return inspected;
      }

      await work.renew();

      return await step(
        async () => await publish(actingPerson, records, inspected.decisions),
      );
    }),
  };
}
