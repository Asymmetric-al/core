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
    waitingSubjects: HEAVY_JOBS,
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

  const ending = async (subjectId: string) => {
    const id = await start(world, { tenantId: world.A, subjectId });
    await send(world, box, id);
    const [sent] = box.events.splice(0);

    if (sent === undefined) {
      throw new Error("The job that ends was not sent");
    }

    return { id, sent };
  };

  const { id: ends, sent: event } = await ending("ends");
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
    ending,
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

    for (let count = 0; count < 12; count += 1) {
      await wait("import_reversal");
    }

    const last = await wait("import");
    await deliver(world, job, box, event);
    expect(sent()).toContain(last);
  });

  it("holds the reversal that waits longest, also when its first sending failed", async () => {
    const { world, box, job, event, waiting, wait, sent } = await queueOf();
    const [, first] = waiting;

    for (const answer of [
      {
        p_dispatched: false,
        p_error_code: "send_failed",
        p_error_message: "The queue did not answer",
        p_retry_backoff_seconds: 60,
      },
      {
        p_dispatched: true,
        p_error_code: null,
        p_error_message: null,
        p_retry_backoff_seconds: null,
      },
    ]) {
      await world.rpc("record_workflow_dispatch_outcome", {
        p_request_id: first,
        p_event_ids: null,
        p_attempt_already_counted: false,
        ...answer,
      });
    }

    for (let count = 0; count < 12; count += 1) {
      await wait("import_reversal");
    }

    await deliver(world, job, box, event);
    expect(sent()).toContain(first);
  });

  it("is asked for by every job that takes the ministry's one place", () => {
    expect(
      CHUNK_JOBS.filter(({ sendsWaiting }) => sendsWaiting === true).map(
        ({ subjectType, waitingSubjects }) => ({
          subjectType,
          waiting: waitingSubjects?.map(({ type }) => type),
        }),
      ),
    ).toEqual([
      { subjectType: "import", waiting: ["import", "import_reversal"] },
      { subjectType: "import_review", waiting: ["import", "import_reversal"] },
      {
        subjectType: "import_reversal",
        waiting: ["import", "import_reversal", "import_reversal_notice"],
      },
    ]);
  });
});
