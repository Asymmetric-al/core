import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { HEAVY_JOBS } from "../../../../packages/api/src/admin/imports-migration/acting-person";
import { CHUNK_JOBS } from "../../../../packages/api/src/workflows/chunk-jobs";
import {
  deliver,
  fixtureJob,
  outbox,
  recover,
  send,
  start,
} from "../issue-2547/harness";
import { memoryWorld } from "../issue-2547/memory-world";

const OTHERS = ["import_file", "import_plan", "import_review"];

const queueOf = async (total = 1) => {
  const world = memoryWorld();
  const box = outbox();

  const job = {
    ...fixtureJob({ total }),
    sendsWaiting: true,
    waitingSubjects: [HEAVY_JOBS],
    onGivenUp: vi.fn(async () => {
      await Promise.resolve();
    }),
  };

  const wait = async (type: string, tenantId = world.A) => {
    const row = await world.create({
      tenantId,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type, id: randomUUID() },
      idempotencyKey: randomUUID(),
      context: { planRevision: 2, chunk: 1 },
    });

    return row?.id;
  };

  const ends = await start(world, { tenantId: world.A, subjectId: "ends" });
  await send(world, box, ends);
  const [event] = box.events.splice(0);

  if (event === undefined) {
    throw new Error("The job that ends was not sent");
  }

  const waiting = [await wait("import"), await wait("import_reversal")];

  for (const type of [...OTHERS, "other_record"]) {
    await wait(type);
  }

  await wait("import", world.B);
  await wait("import_reversal", world.B);

  return {
    world,
    box,
    job,
    ends,
    event,
    waiting,
    wait,
    sent: () => box.events.map(({ data }) => data.dispatchRequestId),
  };
};

describe("#2598 what the end of a heavy job sends", () => {
  it("is the waiting imports and reversals of its own ministry, and nothing else", async () => {
    const { world, box, job, event, waiting, sent } = await queueOf();
    await deliver(world, job, box, event);
    expect(sent()).toEqual(waiting);
  });

  it("is the same after recovery has given the job up", async () => {
    const { world, box, job, ends, waiting, sent } = await queueOf();
    await world.setDeadline(ends, 1);
    await expect(
      recover(world, box, { maxSends: 1, jobs: [job] }),
    ).resolves.toMatchObject({ abandoned: 1 });
    expect(job.onGivenUp).toHaveBeenCalledOnce();
    expect(sent()).toEqual(waiting);
  });

  it("is nothing while the job has more to do", async () => {
    const { world, box, job, event, waiting, sent } = await queueOf(100);
    await deliver(world, job, box, event);
    expect(sent()).toHaveLength(1);
    expect(waiting).not.toContain(sent()[0]);
  });

  it("does not let many waiting reversals hide an import", async () => {
    const { world, box, job, event, wait, sent } = await queueOf();

    for (let count = 0; count < 6; count += 1) {
      await wait("import_reversal");
    }

    const last = await wait("import");
    await deliver(world, job, box, event);
    expect(sent()).toContain(last);
  });

  it("is asked for by every job that takes the ministry's one place", () => {
    expect(
      CHUNK_JOBS.filter(({ sendsWaiting }) => sendsWaiting === true).map(
        ({ subjectType, waitingSubjects }) => ({
          subjectType,
          waiting: waitingSubjects?.map(({ types }) => types),
        }),
      ),
    ).toEqual([
      { subjectType: "import", waiting: [HEAVY_JOBS.types] },
      { subjectType: "import_review", waiting: [HEAVY_JOBS.types] },
      {
        subjectType: "import_reversal",
        waiting: [HEAVY_JOBS.types, ["import_reversal_notice"]],
      },
    ]);
    expect(HEAVY_JOBS).toEqual({ types: ["import", "import_reversal"] });
  });
});
