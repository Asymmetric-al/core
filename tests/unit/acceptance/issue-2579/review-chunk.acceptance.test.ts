import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { withJob } from "../../../../packages/api/src/admin/imports-migration/import-job-request";
import {
  identifier,
  readJob,
  sendJob,
} from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { CHUNK_RETRIES } from "../../../../packages/api/src/workflows/chunk-job";
import type { ChunkJob } from "../../../../packages/api/src/workflows/chunk-job";
import { deliver, outbox, recover } from "../issue-2547/harness";
import { memoryWorld } from "../issue-2547/memory-world";
import { stage } from "../issue-2553/harness";
import { readImport, turnOn } from "../issue-2557/harness";
import { nextEvent } from "../issue-2557/job-scenarios";
import { memoryWorld as importsWorld } from "../issue-2557/memory-world";
import { finishedWithHeld } from "./expiry-scenarios";

async function queuedReview(chunks = 1) {
  const world = memoryWorld();
  const s = stage(world, { chunks });
  s.holdAll(s.confirmer);
  const place = { ...s.place, chunk: 1, personId: s.confirmer };

  const subject = {
    type: "import_review",
    id: identifier(randomUUID()),
  } as const;

  const requestId = await s.queue(
    s.carrier.chunkRequest({ ...place, subject }),
  );

  const event = s.nextEvent();

  const onGivenUp = vi
    .fn<NonNullable<ChunkJob["onGivenUp"]>>()
    .mockResolvedValue(undefined);

  const job: ChunkJob = {
    ...s.job,
    subjectType: subject.type,
    sendsWaiting: true,
    waitingSubjects: [
      {
        types: ["import"],
        resolveId: async (ref) =>
          ref.tenantId === world.A &&
          ref.dispatchRequestId === requestId &&
          ref.subject.id === subject.id
            ? s.importId
            : undefined,
      },
    ],
    onGivenUp,
  };

  const parent = s.carrier.chunkRequest(place);
  await world.create(
    s.carrier.chunkRequest({ ...place, importId: subject.id }),
  );
  const waiting = await world.create(parent);
  await world.create({ ...parent, tenantId: world.B });
  await world.create(
    s.carrier.chunkRequest({
      ...place,
      subject: { type: "import_review", id: identifier(randomUUID()) },
    }),
  );

  const wake = {
    id: `workflows/chunk.requested:${waiting?.id}:${requestId}`,
    data: { tenantId: world.A, subject: { type: "import", id: s.importId } },
  };

  return { ...s, world, job, requestId, event, onGivenUp, wake };
}

describe("#2579 held review chunks", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sends and reads the review subject separately from its import and dispatch", async () => {
    const world = importsWorld();
    await turnOn(world);
    const s = await finishedWithHeld(world);
    const record = await readImport(s, s.id);
    const reviewId = randomUUID();
    const dispatchId = randomUUID();
    const reviewer = identifier(randomUUID());

    const { job } = withJob(
      { outcome: "recorded", import: record, request_id: dispatchId },
      {
        type: "import_review",
        id: reviewId,
        personId: reviewer,
        planRevision: 3,
      },
    );

    if (!job) {
      throw new Error("No review job");
    }

    await expect(sendJob(job, s.box.dispatcher)).resolves.toBe(true);
    expect(readJob(nextEvent(s).data)).toEqual({
      workflowName: "workflows/chunk.requested",
      tenantId: world.A,
      dispatchRequestId: dispatchId,
      subject: { type: "import_review", id: reviewId },
      facts: { planRevision: 3, chunk: 1, actorId: reviewer },
    });
  });

  it("keys the chunk by review request while keeping the reviewer and plan", () => {
    const s = stage(memoryWorld());
    const reviewId = identifier(randomUUID());

    const request = s.carrier.chunkRequest({
      ...s.place,
      subject: { type: "import_review", id: reviewId },
      chunk: 1,
      personId: s.resumer,
    });

    expect(request).toEqual({
      tenantId: s.place.tenantId,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import_review", id: reviewId },
      idempotencyKey: `workflow-chunk/import_review/${reviewId}/1/1`,
      context: { planRevision: 1, chunk: 1, actorId: s.resumer },
    });
  });

  it("wakes the import after completion and replays the same wake without new work", async () => {
    const { world, box, job, event, wake, owner } = await queuedReview();

    await expect(deliver(world, job, box, event)).resolves.toMatchObject({
      outcome: "completed",
      replayed: false,
    });
    expect(box.events).toMatchObject([wake]);
    const writes = [...owner.writes];
    const replay = outbox();

    await expect(deliver(world, job, replay, event)).resolves.toMatchObject({
      outcome: "completed",
      replayed: true,
    });
    expect(owner.writes).toEqual(writes);
    expect(replay.events).toEqual(box.events);
  });

  it("wakes the import after a stop", async () => {
    const { world, box, job, event, wake, record } = await queuedReview();
    record.current = undefined;

    await expect(deliver(world, job, box, event)).resolves.toMatchObject({
      outcome: "stopped",
    });
    expect(box.events).toMatchObject([wake]);
  });

  it("wakes nothing when the review has no known parent", async () => {
    const { world, box, job, event } = await queuedReview();
    job.waitingSubjects = [
      { types: ["import"], resolveId: async () => undefined },
    ];
    await expect(deliver(world, job, box, event)).resolves.toMatchObject({
      outcome: "completed",
    });
    expect(box.events).toEqual([]);
  });

  it("can wake the ministry's import queue only after the last review chunk", async () => {
    const {
      world,
      box,
      job,
      event,
      nextEvent: takeNext,
    } = await queuedReview(2);

    job.waitingSubjects = [{ types: ["import"] }];

    await expect(deliver(world, job, box, event)).resolves.toMatchObject({
      outcome: "completed",
      next: "dispatched",
    });
    expect(box.events).toMatchObject([
      { data: { subject: event.data.subject, context: { chunk: 2 } } },
    ]);
    await expect(deliver(world, job, box, takeNext())).resolves.toMatchObject({
      outcome: "completed",
      next: "none",
    });

    const importEvent = {
      data: { tenantId: world.A, subject: { type: "import" } },
    };

    expect(box.events).toMatchObject([importEvent, importEvent]);
  });

  it("wakes the import after recovery gives up on the review", async () => {
    const { world, box, job, requestId, wake, onGivenUp } =
      await queuedReview();

    await world.setDeadline(requestId, 1);

    await expect(
      recover(world, box, { maxSends: 1, jobs: [job] }),
    ).resolves.toMatchObject({ abandoned: 1 });
    expect(onGivenUp).toHaveBeenCalledOnce();
    expect(box.events).toMatchObject([wake]);
  });

  it("pauses a fresh or recovered claim for 30 seconds without completing or waking", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const s = await queuedReview();
    const { world, box, job } = s;

    const waiting: ChunkJob = {
      ...job,
      processChunk: s.carrier.actingStep(async () => ({ paused: true })),
    };

    let event = s.event;

    for (const attempt of [0, CHUNK_RETRIES]) {
      await expect(
        deliver(world, waiting, box, event, attempt),
      ).resolves.toEqual({
        outcome: "paused",
      });
      expect(s.onGivenUp).not.toHaveBeenCalled();
      expect(box.events).toEqual([]);
      await expect(world.leases()).resolves.toMatchObject([
        {
          status: "leased",
          result: null,
          lease_expires_at: new Date().toISOString(),
        },
      ]);

      vi.setSystemTime(Date.now() + 29_999);
      await expect(recover(world, box)).resolves.toMatchObject({ scanned: 0 });
      vi.setSystemTime(Date.now() + 1);
      await expect(recover(world, box)).resolves.toMatchObject({
        dispatched: 1,
      });
      event = s.nextEvent();
      expect(event.data.dispatchRequestId).toBe(s.requestId);
    }

    await expect(deliver(world, job, box, event)).resolves.toMatchObject({
      outcome: "completed",
      replayed: false,
    });
    expect(box.events).toMatchObject([s.wake]);
  });
});
