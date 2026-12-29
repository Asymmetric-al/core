import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  fixtureJob,
  outbox,
  deliver,
  drain,
  send,
  start,
  SUBJECT_TYPE,
} from "../issue-2547/harness";
import type { World } from "../issue-2547/harness";
import { memoryWorld } from "../issue-2547/memory-world";

const job = { ...fixtureJob({ total: 1 }), sendsWaiting: true };

const oneToEnd = async (world: World) => {
  const box = outbox();
  await send(
    world,
    box,
    await start(world, { tenantId: world.A, subjectId: "ends" }),
  );

  return box;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("#2571 the requests that a job sends when it ends", () => {
  it("uses the request that ended to distinguish a second send of the waiter", async () => {
    const world = memoryWorld();
    const box = await oneToEnd(world);
    const end = box.events.shift();

    if (!end) {
      throw new Error("No chunk to finish");
    }

    const id = await start(world, { tenantId: world.A, subjectId: "waits" });
    await send(world, box, id);
    const early = box.events.shift();

    expect(early?.id).toBe(`workflows/chunk.requested:${id}`);
    await deliver(world, job, box, end);
    await deliver(world, job, box, end);
    const finished = z.string().parse(end.data.dispatchRequestId);
    expect(box.events).toEqual([{ ...early, id: `${early?.id}:${finished}` }]);
  });

  it("are the open ones of the same kind of work in the same ministry", async () => {
    const world = memoryWorld();
    const box = await oneToEnd(world);

    await start(world, { tenantId: world.A, subjectId: "waits" });
    await start(world, { tenantId: world.B, subjectId: "neighbour" });

    const closed = await start(world, {
      tenantId: world.A,
      subjectId: "closed",
    });

    await world.setRequest(closed, { lease_expires_at: null });
    await world.create({
      tenantId: world.A,
      productArea: "fixtures",
      workflowName: "workflows/chunk.requested",
      subject: { type: "other_record", id: "other" },
      idempotencyKey: "other",
      context: { planRevision: 1, chunk: 1 },
    });

    await drain(world, job, box);

    const requests = await world.requests();

    expect(
      requests
        .filter(({ status }) => status === "dispatched")
        .map(({ subject_type: type, subject_id: id }) => [type, id]),
    ).toEqual([
      [SUBJECT_TYPE, "ends"],
      [SUBJECT_TYPE, "waits"],
    ]);
  });

  it("change nothing about its own end when they can't be read", async () => {
    const world = memoryWorld();
    const box = await oneToEnd(world);
    await start(world, { tenantId: world.A, subjectId: "waits" });
    const logged = vi.spyOn(console, "error").mockReturnValue();

    const unreadable: World = {
      ...world,
      read: async (query) => {
        if (query.has("status")) {
          throw new Error("The ledger can't be read");
        }

        return await world.read(query);
      },
    };

    await expect(drain(unreadable, job, box)).resolves.toMatchObject([
      { outcome: "completed" },
    ]);
    expect(logged).toHaveBeenCalledExactlyOnceWith(
      "[workflows] chunk_waiting_send_failed",
    );
  });
});
