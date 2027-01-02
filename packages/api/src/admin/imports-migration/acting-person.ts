import { NonRetriableError } from "inngest";

import { chunkDispatchRequest } from "../../workflows/chunk-job";
import type {
  ChunkBoundary,
  ChunkJob,
  ChunkJobClient,
  ChunkRef,
  ChunkWork,
  WaitingSubject,
} from "../../workflows/chunk-job";
import type { ChunkRequestRef } from "../../workflows/chunk-lease";
import { createDataToolsAccess } from "./data-tools-access";
import type {
  AccessNeed,
  AccessPorts,
  AccessSubject,
} from "./data-tools-access";
import { runImportsStep } from "./job-step";
import type { OutcomeCode } from "./outcome-codes";
import { identifier, jobPayload } from "./telemetry";
import type { Identifier, TelemetryPorts } from "./telemetry";

const PRODUCT_AREA = "imports-migration";

export const HEAVY_JOBS: readonly WaitingSubject[] = [
  { type: "import" },
  { type: "import_reversal" },
];

const AUTHORITY_LOST = "authority_lost" as const satisfies OutcomeCode;
const REQUEST_REFUSED = "job_request_refused" as const satisfies OutcomeCode;

const SUSPENDED = "organization_suspended" as const satisfies OutcomeCode;

export type CarrierStop =
  | typeof AUTHORITY_LOST
  | typeof REQUEST_REFUSED
  | typeof SUSPENDED;

type ChunkRequest = ReturnType<typeof chunkDispatchRequest>;

export interface JobAuthority {
  readonly actingPerson: AccessSubject;
  readonly needs: readonly [AccessNeed, ...AccessNeed[]];
  readonly isStopping?: boolean;
  readonly settlesLoss?: boolean;
  readonly settlesPause?: boolean;
}

export type AuthorityAnswer =
  | { readonly authority: "intact"; readonly endsAt: Date | null }
  | { readonly authority: "lost" }
  | { readonly authority: "unknown" };

export type ImportJob = ChunkJob<OutcomeCode>;

export interface CarrierPorts<Records> {
  readonly readAuthority: (
    ref: ChunkRef & ChunkRequestRef,
    client: ChunkJobClient,
  ) => Promise<
    | JobAuthority
    | typeof AUTHORITY_LOST
    | typeof SUSPENDED
    | "paused"
    | undefined
  >;
  readonly openRecords: (
    client: ChunkJobClient,
    chunk: Pick<ChunkWork, "tenantId" | "dispatchRequestId" | "fencingToken">,
  ) => Records;
  readonly access?: AccessPorts;
  readonly telemetry?: TelemetryPorts;
}

export interface ImportChunk {
  readonly tenantId: Identifier;
  readonly importId: Identifier;
  readonly planRevision: number;
  readonly chunk: number;
}

export type ActingWork = Omit<ChunkWork, "client" | "actorId">;

export interface HandOver {
  readonly place: ImportChunk;
  readonly to: AccessSubject;
  readonly needs: JobAuthority["needs"];
  readonly resumeId: Identifier;
  readonly save: (
    actingPerson: AccessSubject,
    request: ChunkRequest,
  ) => Promise<void>;
}

export type HandOverAnswer =
  | {
      readonly handedOver: true;
      readonly endsAt: Date | null;
      readonly request: ChunkRequest;
    }
  | {
      readonly handedOver: false;
      readonly code: Extract<
        OutcomeCode,
        "access_refused" | "temporarily_unavailable"
      >;
    };

function chunkRequest({
  tenantId,
  importId,
  planRevision,
  chunk,
  personId,
  resumeId,
  subject: requestedSubject,
}: ImportChunk & {
  readonly personId: Identifier;
  readonly resumeId?: Identifier;
  readonly subject?: {
    readonly type: "import_review";
    readonly id: Identifier;
  };
}): ChunkRequest {
  const { subject, context } = jobPayload({
    workflowName: "workflows/chunk.requested",
    tenantId,
    subject: requestedSubject ?? { type: "import", id: importId },
    facts: { planRevision, chunk, actorId: personId },
  });

  return {
    ...chunkDispatchRequest({
      tenantId,
      productArea: PRODUCT_AREA,
      subject,
      planRevision,
      chunk,
      resumeId,
    }),
    context,
  };
}

export function createActingPersonCarrier<Records>({
  readAuthority,
  openRecords,
  access,
  telemetry,
}: CarrierPorts<Records>) {
  const { decide } = createDataToolsAccess(access);

  const checkAuthority = async (
    tenantId: string,
    { actingPerson, needs }: JobAuthority,
  ): Promise<AuthorityAnswer> => {
    if (actingPerson.tenantId !== tenantId) {
      return { authority: "lost" };
    }

    const decisions = await Promise.all(
      needs.map(async (need) => await decide(actingPerson, need)),
    );

    if (
      decisions.some(
        (decision) => !decision.allowed && decision.reason === "not_held",
      )
    ) {
      return { authority: "lost" };
    }

    if (decisions.some(({ allowed }) => !allowed)) {
      return { authority: "unknown" };
    }

    const ends = decisions.flatMap((decision) =>
      decision.allowed && decision.endsAt !== null
        ? [decision.endsAt.getTime()]
        : [],
    );

    return {
      authority: "intact",
      endsAt: ends.length === 0 ? null : new Date(Math.min(...ends)),
    };
  };

  return {
    mismatchReason: REQUEST_REFUSED,
    chunkRequest,
    checkAuthority,

    boundaryCheck: async (
      ref: ChunkRef & ChunkRequestRef,
      client: ChunkJobClient,
    ): Promise<ChunkBoundary<CarrierStop>> => {
      const recorded = await runImportsStep(
        {
          tenantId: identifier(ref.tenantId),
          requestId: identifier(ref.dispatchRequestId),
        },
        async () => await readAuthority(ref, client),
        telemetry,
      );

      if (recorded === "paused") {
        return { proceed: false, paused: true };
      }

      if (recorded === AUTHORITY_LOST || recorded === SUSPENDED) {
        return ref.actorId === undefined
          ? { proceed: false, reason: recorded }
          : { proceed: false, reason: recorded, actorId: ref.actorId };
      }

      if (
        recorded === undefined ||
        recorded.actingPerson.personId !== ref.actorId
      ) {
        return { proceed: false, reason: REQUEST_REFUSED };
      }

      if (recorded.isStopping === true) {
        return { proceed: true };
      }

      const { authority } = await checkAuthority(ref.tenantId, recorded);

      if (authority === "unknown") {
        return recorded.settlesPause === true
          ? { proceed: true }
          : { proceed: false, paused: true };
      }

      return authority === "intact" || recorded.settlesLoss === true
        ? { proceed: true }
        : {
            proceed: false,
            reason: AUTHORITY_LOST,
            actorId: recorded.actingPerson.personId,
          };
    },

    actingStep:
      (
        step: (
          work: ActingWork,
          authority: AccessSubject,
          records: Records,
        ) => ReturnType<ImportJob["processChunk"]>,
      ): ImportJob["processChunk"] =>
      async ({ client, actorId, ...work }) => {
        if (actorId === undefined) {
          throw new NonRetriableError("job_request_refused");
        }

        return await step(
          work,
          {
            tenantId: identifier(work.tenantId),
            personId: identifier(actorId),
          },
          openRecords(client, work),
        );
      },

    async handOver({
      place,
      to,
      needs,
      resumeId,
      save,
    }: HandOver): Promise<HandOverAnswer> {
      const answer = await checkAuthority(place.tenantId, {
        actingPerson: to,
        needs,
      });

      if (answer.authority !== "intact") {
        return {
          handedOver: false,
          code:
            answer.authority === "lost"
              ? "access_refused"
              : "temporarily_unavailable",
        };
      }

      const request = chunkRequest({
        ...place,
        personId: to.personId,
        resumeId,
      });

      await save(to, request);

      return { handedOver: true, endsAt: answer.endsAt, request };
    },
  };
}
