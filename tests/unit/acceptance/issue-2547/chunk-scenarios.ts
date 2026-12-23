import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { chunkDispatchRequest } from "../../../../packages/api/src/workflows/chunk-job";
import {
  LEASE_LOST,
  LEASE_SECONDS,
  SUBJECT_TYPE,
  claimArgs,
  completeArgs,
  dataOf,
  deliver,
  drain,
  fixtureJob,
  outbox,
  recover,
  renewArgs,
  send,
} from "./harness";
import type { StopReason, World } from "./harness";

const leaseOf = async (world: World, subjectId: string, chunk = 1) => {
  const rows = await world.leases();

  return rows.find(
    (row) => row.subject_id === subjectId && row.chunk_key === chunk,
  );
};

const requestOf = async (world: World, id: string) => {
  const rows = await world.requests();

  return rows.find((row) => row.id === id);
};

async function begin(world: World) {
  const subjectId = randomUUID();
  const id = await world.start({ tenantId: world.A, subjectId });
  const box = outbox();
  await send(world, box, id);

  return { subjectId, id, box };
}

export function describeChunkLease(label: string, open: () => World) {
  describe(`#2547 lease, ${label}`, () => {
    it("gives a chunk to one of two workers and tells the other", async () => {
      const world = open();
      const subjectId = randomUUID();
      const id = await world.start({ tenantId: world.A, subjectId });

      expect(
        dataOf(await world.rpc("claim_workflow_chunk", claimArgs(world.A, id))),
      ).toMatchObject({
        outcome: "claimed",
        tenant_id: world.A,
        fencing_token: 1,
      });

      const before = [await world.leases(), await world.requests()];

      const second = dataOf(
        await world.rpc("claim_workflow_chunk", claimArgs(world.A, id)),
      );

      expect(second).toMatchObject({ outcome: "not_acquired" });
      expect(second).not.toHaveProperty("fencing_token");
      expect([await world.leases(), await world.requests()]).toEqual(before);
    });

    it("renews only for the current token, and refuses a taken over lease", async () => {
      const world = open();
      const subjectId = randomUUID();
      const id = await world.start({ tenantId: world.A, subjectId });
      await world.rpc("claim_workflow_chunk", claimArgs(world.A, id));
      const first = await leaseOf(world, subjectId);

      expect(
        await world.rpc("renew_workflow_chunk", renewArgs(world.A, id, 2)),
      ).toMatchObject(LEASE_LOST);
      expect(await leaseOf(world, subjectId)).toEqual(first);

      dataOf(
        await world.rpc("renew_workflow_chunk", renewArgs(world.A, id, 1)),
      );
      const renewed = await leaseOf(world, subjectId);

      expect(Date.parse(renewed?.lease_expires_at ?? "")).toBeGreaterThan(
        Date.parse(first?.lease_expires_at ?? ""),
      );

      dataOf(
        await world.rpc("renew_workflow_chunk", renewArgs(world.A, id, 1, 1)),
      );
      expect(await leaseOf(world, subjectId)).toEqual(renewed);

      await world.expireLeases();
      expect(
        await world.rpc("renew_workflow_chunk", renewArgs(world.A, id, 1)),
      ).toMatchObject(LEASE_LOST);
      expect(
        await world.rpc(
          "complete_workflow_chunk",
          completeArgs(world.A, id, 1),
        ),
      ).toMatchObject(LEASE_LOST);

      expect(
        dataOf(await world.rpc("claim_workflow_chunk", claimArgs(world.A, id))),
      ).toMatchObject({ outcome: "claimed", fencing_token: 2 });

      const taken = await leaseOf(world, subjectId);

      for (const answer of [
        await world.rpc("renew_workflow_chunk", renewArgs(world.A, id, 1)),
        await world.rpc(
          "complete_workflow_chunk",
          completeArgs(world.A, id, 1),
        ),
      ]) {
        expect(answer).toMatchObject(LEASE_LOST);
      }

      expect(await leaseOf(world, subjectId)).toEqual(taken);
    });

    it("lets only the named token hand a live lease over, and raises the token", async () => {
      const world = open();

      const id = await world.start({
        tenantId: world.A,
        subjectId: randomUUID(),
      });

      const claim = async (held: number | null) =>
        dataOf(
          await world.rpc("claim_workflow_chunk", claimArgs(world.A, id, held)),
        );

      expect(await claim(null)).toMatchObject({ fencing_token: 1 });
      expect(await claim(7)).toMatchObject({ outcome: "not_acquired" });
      expect(await claim(1)).toMatchObject({ fencing_token: 2 });
      expect(await claim(1)).toMatchObject({ outcome: "not_acquired" });
      expect(
        await world.rpc("renew_workflow_chunk", renewArgs(world.A, id, 1)),
      ).toMatchObject(LEASE_LOST);
    });

    it("returns the first result for the same key, whoever asks", async () => {
      const world = open();
      const subjectId = randomUUID();
      const id = await world.start({ tenantId: world.A, subjectId });

      const again = await world.start({
        tenantId: world.A,
        subjectId,
      });

      await world.rpc("claim_workflow_chunk", claimArgs(world.A, id));

      const first = dataOf(
        await world.rpc(
          "complete_workflow_chunk",
          completeArgs(world.A, id, 1, { z: 1, a: [2, 1], saved: 3 }, true),
        ),
      );

      expect(first).toMatchObject({ outcome: "completed" });
      const before = [await world.leases(), await world.requests()];

      for (const [requestId, token] of [
        [id, 1],
        [id, 9],
        [again, 1],
      ] as const) {
        const replay = dataOf(
          await world.rpc(
            "complete_workflow_chunk",
            completeArgs(world.A, requestId, token, { saved: 99 }, false),
          ),
        );

        expect(JSON.stringify(replay.result)).toBe(
          JSON.stringify(first.result),
        );
        expect(replay).toEqual({ ...first, outcome: "replayed" });
      }

      const claimed = dataOf(
        await world.rpc("claim_workflow_chunk", claimArgs(world.A, again)),
      );

      expect(claimed).toEqual({ ...first, outcome: "completed" });
      expect([await world.leases(), await world.requests()]).toEqual(before);
    });

    it("keys a chunk by record, plan revision and chunk", async () => {
      const world = open();
      const subjectId = randomUUID();

      for (const [planRevision, chunk] of [
        [1, 1],
        [2, 1],
        [1, 2],
      ] as const) {
        const id = await world.start({
          tenantId: world.A,
          subjectId,
          planRevision,
          chunk,
        });

        expect(
          dataOf(
            await world.rpc("claim_workflow_chunk", claimArgs(world.A, id)),
          ),
        ).toMatchObject({ outcome: "claimed", fencing_token: 1 });
      }

      const leases = await world.leases();

      expect(
        leases
          .filter((row) => row.subject_id === subjectId)
          .map((row) => row.idempotency_key)
          .toSorted(),
      ).toEqual([
        `${SUBJECT_TYPE}/${subjectId}/1/1`,
        `${SUBJECT_TYPE}/${subjectId}/1/2`,
        `${SUBJECT_TYPE}/${subjectId}/2/1`,
      ]);
    });

    it("never reaches a chunk of another organization", async () => {
      const world = open();
      const subjectId = randomUUID();
      const id = await world.start({ tenantId: world.B, subjectId });
      await world.rpc("claim_workflow_chunk", claimArgs(world.B, id));
      const before = [await world.leases(), await world.requests()];

      for (const [name, args] of [
        ["claim_workflow_chunk", claimArgs(world.A, id, 1)],
        ["claim_workflow_chunk", claimArgs(world.A, id, null, 5)],
        ["renew_workflow_chunk", renewArgs(world.A, id, 1)],
        ["complete_workflow_chunk", completeArgs(world.A, id, 1)],
        ["claim_workflow_chunk", claimArgs(world.B, randomUUID())],
      ] as const) {
        expect(dataOf(await world.rpc(name, args))).toEqual({
          outcome: "unknown_anchor",
        });
      }

      expect([await world.leases(), await world.requests()]).toEqual(before);

      const own = await world.start({ tenantId: world.A, subjectId });

      expect(
        dataOf(
          await world.rpc("claim_workflow_chunk", claimArgs(world.A, own)),
        ),
      ).toMatchObject({ outcome: "claimed", fencing_token: 1 });
    });
  });

  describe(`#2547 continuation driver, ${label}`, () => {
    it("runs every chunk from its own events, with identifiers only", async () => {
      const world = open();
      const { subjectId, box } = await begin(world);
      const job = fixtureJob();
      const seen = [...box.events];
      const outcomes = [];

      while (box.events.length > 0) {
        const [event] = box.events.splice(0, 1);

        if (event !== undefined) {
          outcomes.push(await deliver(world, job, box, event));
          seen.push(...box.events);
        }
      }

      expect(outcomes.map(({ outcome }) => outcome)).toEqual([
        "completed",
        "completed",
        "completed",
      ]);
      expect(job.processed).toEqual([1, 2, 3]);
      expect(job.boundaries).toEqual([1, 2, 3]);
      expect([...job.writes.values()]).toEqual(job.rows.map(() => 1));
      expect(seen).toHaveLength(3);

      for (const [index, event] of seen.entries()) {
        expect(event.data).toEqual({
          tenantId: world.A,
          workflowName: "workflows/chunk.requested",
          schemaVersion: 1,
          subject: { type: SUBJECT_TYPE, id: subjectId },
          dispatchRequestId: event.data.dispatchRequestId,
          context: { planRevision: 1, chunk: index + 1 },
        });
      }

      const requests = await world.requests();

      expect(
        requests
          .filter((row) => row.subject_id === subjectId)
          .map((row) => [row.status, row.lease_expires_at]),
      ).toEqual([
        ["dispatched", null],
        ["dispatched", null],
        ["dispatched", null],
      ]);
    });

    it("writes nothing twice when the acknowledgement of a chunk is lost", async () => {
      const world = open();
      const { box } = await begin(world);
      const job = fixtureJob({ total: 2 });
      const [event] = box.events;

      if (event === undefined) {
        throw new Error("no event");
      }

      const first = await deliver(world, job, box, event);
      const second = await deliver(world, job, box, event, 1);

      expect(first).toMatchObject({ outcome: "completed", replayed: false });
      expect(second).toEqual({ ...first, replayed: true });
      expect(job.processed).toEqual([1]);
      expect([...job.writes.values()]).toEqual([1, 1]);
    });

    it("sends the next chunk again when only its hand-over was lost", async () => {
      const world = open();
      const { box, subjectId } = await begin(world);
      const job = fixtureJob({ total: 6 });
      const [event] = box.events.splice(0, 1);

      if (event === undefined) {
        throw new Error("no event");
      }

      box.state.down = true;
      expect(await deliver(world, job, box, event)).toMatchObject({
        outcome: "completed",
        next: "failed",
      });
      expect(box.events).toEqual([]);

      const rows = await world.requests();

      expect(
        rows.find(
          (row) => row.subject_id === subjectId && row.context.chunk === 2,
        ),
      ).toMatchObject({ status: "failed", dispatch_attempts: 1 });

      box.state.down = false;
      expect(await deliver(world, job, box, event, 1)).toMatchObject({
        outcome: "completed",
        next: "dispatched",
      });
      await drain(world, job, box);
      expect(job.processed).toEqual([1, 2]);
    });

    it("continues from the remaining chunks after a crash", async () => {
      const world = open();
      const { box, subjectId } = await begin(world);
      let crash = true;

      const job = fixtureJob({
        during: async ({ chunk }) => {
          if (chunk === 2 && crash) {
            crash = false;
            throw new Error("worker lost");
          }

          await Promise.resolve();
        },
      });

      await expect(drain(world, job, box)).rejects.toThrow("worker lost");
      expect(await recover(world, box)).toEqual({
        scanned: 0,
        dispatched: 0,
        failed: 0,
        abandoned: 0,
        skipped: 0,
      });

      await world.expireLeases();
      expect(await recover(world, box)).toMatchObject({
        scanned: 1,
        dispatched: 1,
      });
      expect(box.events).toMatchObject([
        { data: { context: { planRevision: 1, chunk: 2, fence: 2 } } },
      ]);
      expect(await recover(world, box)).toMatchObject({ scanned: 0 });

      await drain(world, job, box);
      expect(job.processed).toEqual([1, 2, 2, 3]);

      const leases = await world.leases();

      expect(
        leases
          .filter((row) => row.subject_id === subjectId)
          .toSorted((first, second) => first.chunk_key - second.chunk_key)
          .map((row) => [row.chunk_key, row.status, row.fencing_token]),
      ).toEqual([
        [1, "completed", 1],
        [2, "completed", 3],
        [3, "completed", 1],
      ]);
    });

    it("recovers again when nobody takes up a recovered chunk, then gives up", async () => {
      const world = open();
      const { box, id } = await begin(world);

      const job = fixtureJob({
        during: async () => {
          await Promise.reject(new Error("always"));
        },
      });

      await expect(drain(world, job, box)).rejects.toThrow("always");

      for (const expected of [
        { dispatched: 1, abandoned: 0 },
        { dispatched: 1, abandoned: 0 },
        { dispatched: 0, abandoned: 1 },
      ]) {
        await world.expireLeases();
        expect(await recover(world, box, { maxAttempts: 3 })).toMatchObject(
          expected,
        );
      }

      expect(await requestOf(world, id)).toMatchObject({
        status: "dead_letter",
        dispatch_attempts: 3,
        last_error_code: "workflow_chunk_abandoned",
        lease_expires_at: null,
      });
      expect(new Set(box.events.map((event) => event.id)).size).toBe(2);
    });

    it("reports a failed recovery hand-over and tries again later", async () => {
      const world = open();
      const { box } = await begin(world);

      const job = fixtureJob({
        during: async () => {
          await Promise.reject(new Error("once"));
        },
      });

      await expect(drain(world, job, box)).rejects.toThrow("once");
      await world.expireLeases();
      box.state.down = true;
      expect(await recover(world, box)).toMatchObject({
        dispatched: 0,
        failed: 1,
      });

      box.state.down = false;
      await world.expireLeases();
      expect(await recover(world, box)).toMatchObject({ dispatched: 1 });
    });

    it("keeps a paused worker from recording over the new worker", async () => {
      const world = open();
      const { box, subjectId } = await begin(world);
      const fast = fixtureJob({ total: 2 });

      const slow = fixtureJob({
        total: 2,
        during: async () => {
          await world.expireLeases();
          await recover(world, box);
          const [event] = box.events.splice(0, 1);

          if (event !== undefined) {
            await deliver(world, fast, box, event);
          }
        },
      });

      const [event] = box.events.splice(0, 1);

      if (event === undefined) {
        throw new Error("no event");
      }

      const outcome = await deliver(world, slow, box, event);
      const lease = await leaseOf(world, subjectId);

      expect(outcome).toMatchObject({ outcome: "completed", replayed: true });
      expect(lease).toMatchObject({ status: "completed", fencing_token: 3 });
      expect(outcome).toMatchObject({ result: lease?.result });
    });

    it("stops a worker whose lease was taken over and not completed", async () => {
      const world = open();
      const { box, subjectId, id } = await begin(world);

      const job = fixtureJob({
        during: async ({ renew }) => {
          await renew();
          await world.expireLeases();
          await world.rpc("claim_workflow_chunk", claimArgs(world.A, id));
        },
      });

      expect(await drain(world, job, box)).toEqual([{ outcome: "lease_lost" }]);
      expect(await leaseOf(world, subjectId)).toMatchObject({
        status: "leased",
        fencing_token: 2,
        result: null,
      });
      expect(box.events).toEqual([]);
    });

    it("tells a second delivery it did not get the chunk, and a retry when to return", async () => {
      const world = open();
      const { box, id } = await begin(world);
      const job = fixtureJob();
      const [event] = box.events;

      if (event === undefined) {
        throw new Error("no event");
      }

      await world.rpc("claim_workflow_chunk", claimArgs(world.A, id));
      expect(await deliver(world, job, box, event)).toEqual({
        outcome: "not_acquired",
      });

      const error: unknown = await deliver(world, job, box, event, 1).catch(
        (error_: unknown) => error_,
      );

      const { name, retryAfter } = z
        .object({ name: z.string(), retryAfter: z.string() })
        .parse(error);

      const wait = Number(retryAfter);
      expect(name).toBe("RetryAfterError");
      expect(wait).toBeGreaterThan(0);
      expect(wait).toBeLessThanOrEqual(LEASE_SECONDS + 1);
      expect(job.processed).toEqual([]);
    });

    it.each(["authority_lost", "kind_off"] satisfies StopReason[])(
      "stops after the current chunk with the reason %s",
      async (reason) => {
        const world = open();
        const { box, subjectId } = await begin(world);

        const job = fixtureJob({
          boundary: (chunk) =>
            chunk < 2 ? { proceed: true } : { proceed: false, reason },
        });

        const outcomes = await drain(world, job, box);

        expect(outcomes).toHaveLength(2);
        expect(outcomes[0]).toMatchObject({ outcome: "completed" });
        expect(outcomes[1]).toEqual({ outcome: "stopped", reason });
        expect(job.boundaries).toEqual([1, 2]);
        expect(job.processed).toEqual([1]);
        expect(await leaseOf(world, subjectId, 2)).toBeUndefined();

        await world.expireLeases();
        expect(await recover(world, box)).toMatchObject({ scanned: 0 });
      },
    );

    it("refuses an event without its request or with a content-like key", async () => {
      const world = open();
      const { box } = await begin(world);
      const job = fixtureJob();
      const [event] = box.events;

      if (event === undefined) {
        throw new Error("no event");
      }

      for (const data of [
        { ...event.data, dispatchRequestId: randomUUID() },
        { ...event.data, tenantId: world.B },
        {
          ...event.data,
          context: { planRevision: 1, chunk: 1, donorName: "x" },
        },
        { ...event.data, subject: { type: "nobody", id: "1" } },
        { ...event.data, batchHandle: "x" },
      ]) {
        await expect(
          deliver(world, job, box, { ...event, data }),
        ).rejects.toMatchObject({ name: "NonRetriableError" });
      }

      expect(job.processed).toEqual([]);
    });

    it("builds the first request with the key the database gives the next one", async () => {
      const world = open();
      const { box, subjectId } = await begin(world);
      await drain(world, fixtureJob(), box);
      const rows = await world.requests();

      const second = rows.find(
        (row) => row.subject_id === subjectId && row.context.chunk === 2,
      );

      expect(
        chunkDispatchRequest({
          tenantId: world.A,
          productArea: "fixtures",
          subject: { type: SUBJECT_TYPE, id: subjectId },
          planRevision: 1,
          chunk: 2,
        }),
      ).toEqual({
        tenantId: world.A,
        productArea: second?.product_area,
        workflowName: second?.workflow_name,
        subject: { type: second?.subject_type, id: second?.subject_id },
        idempotencyKey: second?.idempotency_key,
        context: second?.context,
      });
    });
  });
}
