import { randomUUID } from "node:crypto";

import { createActingPersonCarrier } from "../../../../packages/api/src/admin/imports-migration/acting-person";
import type {
  ActingWork,
  JobAuthority,
} from "../../../../packages/api/src/admin/imports-migration/acting-person";
import type { AccessSubject } from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import type { ChunkJob } from "../../../../packages/api/src/workflows/chunk-job";
import type { CreateDispatchRequestInput } from "../../../../packages/api/src/workflows/ledger";
import { dataToolsModule } from "../issue-2548/data-tools-module";
import { deliver, drain, outbox, recover, send } from "../issue-2547/harness";
import type { SentEvent, World } from "../issue-2547/harness";

export const NOW = new Date("2027-04-01T09:00:00.000Z");
export const SOON = new Date("2027-04-01T10:00:00.000Z");
export const LATER = new Date("2027-05-01T09:00:00.000Z");
export const LAST_ATTEMPT = 4;
const ROWS_PER_CHUNK = 2;
const SETTLE_ROUNDS = 6;

export const NEEDS: JobAuthority["needs"] = [
  { key: "imports.run" },
  { key: "imports.replace_values", also: ["clearance"] },
];

interface Steps {
  during?: (work: ActingWork) => Promise<void>;
}

interface ImportRecord {
  current: JobAuthority | undefined;
}

interface OwnerWrite {
  readonly row: number;
  readonly personId: string;
}

export function ownerDouble() {
  const writes: OwnerWrite[] = [];

  return {
    writes,
    save: async (row: number, authority?: AccessSubject) => {
      if (authority === undefined) {
        throw new Error("The owner needs the acting person's authority.");
      }

      await Promise.resolve(writes.push({ row, personId: authority.personId }));
    },
  };
}

export function stage(world: World, { chunks = 5 }: { chunks?: number } = {}) {
  const phase12 = dataToolsModule({ ownerGroups: {}, now: NOW });
  const confirmer = identifier(randomUUID());
  const resumer = identifier(randomUUID());
  const importId = identifier(randomUUID());
  const tenantId = identifier(world.A);
  const place = { tenantId, importId, planRevision: 1 };
  const owner = ownerDouble();
  const box = outbox();
  const asked: string[] = [];
  const steps: Steps = {};

  const record: ImportRecord = {
    current: { actingPerson: { tenantId, personId: confirmer }, needs: NEEDS },
  };

  const carrier = createActingPersonCarrier({
    access: {
      ...phase12.ports,
      readAccess: async (subject) => {
        asked.push(subject.personId);

        return await phase12.ports.readAccess(subject);
      },
    },
    readAuthority: async () => await Promise.resolve(record.current),
    openRecords: () => record,
  });

  const job: ChunkJob = {
    subjectType: "import",
    mismatchReason: carrier.mismatchReason,
    boundaryCheck: carrier.boundaryCheck,
    limits: async () =>
      await Promise.resolve({ chunkSize: ROWS_PER_CHUNK, leaseSeconds: 40 }),
    processChunk: carrier.actingStep(async (work, authority) => {
      for (let row = 0; row < work.chunkSize; row += 1) {
        await owner.save(work.offset + row, authority);
      }

      await steps.during?.(work);

      return {
        result: { saved: work.chunkSize },
        hasNext: work.chunk < chunks,
      };
    }),
  };

  const holdAll = (personId: string, endsAt: Date | null = null) => ({
    run: phase12.grant(personId, "imports.run", {
      tenantId: world.A,
      endsAt,
    }),
    replace: phase12.grant(personId, "imports.replace_values", {
      tenantId: world.A,
    }),
    clearance: phase12.grant(personId, "clearance", { tenantId: world.A }),
  });

  const queue = async (request: CreateDispatchRequestInput) => {
    const row = await world.create(request);

    if (row === undefined) {
      throw new Error("The request exists already");
    }

    await send(world, box, row.id);

    return row.id;
  };

  const resume = async (
    personId: JobAuthority["actingPerson"]["personId"],
    chunk: number,
  ) => {
    const saved: CreateDispatchRequestInput[] = [];

    const answer = await carrier.handOver({
      place: { ...place, chunk },
      to: { tenantId, personId },
      needs: NEEDS,
      resumeId: identifier(randomUUID()),
      save: async (actingPerson, request) => {
        record.current = { actingPerson, needs: NEEDS };
        await Promise.resolve(saved.push(request));
      },
    });

    const [request] = saved;

    if (!answer.handedOver || request === undefined) {
      throw new Error("The hand-over was refused");
    }

    return await queue(request);
  };

  const settle = async () => {
    for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
      await drain(world, job, box);
      await world.expireLeases();
      await recover(world, box);
    }

    await drain(world, job, box);
  };

  const nextEvent = (): SentEvent => {
    const event = box.events.shift();

    if (event === undefined) {
      throw new Error("No event was sent");
    }

    return event;
  };

  return {
    asked,
    box,
    carrier,
    confirmer,
    holdAll,
    importId,
    job,
    nextEvent,
    owner,
    phase12,
    place,
    queue,
    record,
    resume,
    resumer,
    settle,
    steps,
    begin: async () =>
      await queue(
        carrier.chunkRequest({ ...place, chunk: 1, personId: confirmer }),
      ),
    run: async (event: SentEvent, attempt = 0) =>
      await deliver(world, job, box, event, attempt),
    leases: async () => {
      const rows = await world.leases();

      return rows
        .filter((row) => row.subject_id === importId)
        .toSorted((first, second) => first.chunk_key - second.chunk_key);
    },
    requests: async () => {
      const rows = await world.requests();

      return rows.filter((row) => row.subject_id === importId);
    },
  };
}
