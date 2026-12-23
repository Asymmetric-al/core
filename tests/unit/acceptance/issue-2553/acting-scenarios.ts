import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createActingPersonCarrier } from "../../../../packages/api/src/admin/imports-migration/acting-person";
import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { dataToolsModule } from "../issue-2548/data-tools-module";
import {
  claimArgs,
  completeArgs,
  dataOf,
  drain,
  recover,
} from "../issue-2547/harness";
import type { SentEvent, World } from "../issue-2547/harness";
import {
  LAST_ATTEMPT,
  LATER,
  NEEDS,
  NOW,
  SOON,
  ownerDouble,
  stage,
} from "./harness";

const failureOf = async (work: Promise<unknown>) =>
  z
    .object({
      name: z.string(),
      message: z.string(),
      retryAfter: z.string().optional(),
    })
    .parse(await work.catch((error: unknown) => error));

export function describeActingPerson(label: string, open: () => World) {
  describe(`#2553 payload, ${label}`, () => {
    it("names the acting person by identifier in every event, and nothing more", async () => {
      const world = open();
      const s = stage(world, { chunks: 3 });
      s.holdAll(s.confirmer);
      await s.begin();
      const seen: SentEvent[] = [];
      let crash = true;

      s.steps.during = async ({ chunk }) => {
        if (chunk === 3 && crash) {
          crash = false;
          throw new Error("worker lost");
        }

        await Promise.resolve();
      };

      for (const chunk of [1, 2]) {
        const event = s.nextEvent();
        seen.push(event);
        await expect(s.run(event)).resolves.toMatchObject({
          outcome: "completed",
          result: { saved: 2 },
        });
        expect(chunk).toBe(seen.length);
      }

      const lost = s.nextEvent();
      seen.push(lost);
      await expect(s.run(lost)).rejects.toThrow("worker lost");
      await world.expireLeases();
      await recover(world, s.box);
      seen.push(...s.box.events);

      expect(seen.map(({ data }) => data)).toEqual(
        [{ chunk: 1 }, { chunk: 2 }, { chunk: 3 }, { chunk: 3, fence: 2 }].map(
          (place, index) => ({
            tenantId: world.A,
            workflowName: "workflows/chunk.requested",
            schemaVersion: 1,
            subject: { type: "import", id: s.importId },
            dispatchRequestId: seen[index]?.data.dispatchRequestId,
            context: { planRevision: 1, actorId: s.confirmer, ...place },
          }),
        ),
      );
    });

    it("refuses an event that names anyone but its stored request, before any job code", async () => {
      const world = open();
      const s = stage(world);
      s.holdAll(s.confirmer);
      s.holdAll(s.resumer);
      await s.begin();
      const event = s.nextEvent();
      const context = z.record(z.string(), z.json()).parse(event.data.context);
      const { actorId, ...nobody } = context;
      const before = [await world.leases(), await world.requests()];
      expect(actorId).toBe(s.confirmer);

      for (const forged of [{ ...context, actorId: s.resumer }, nobody]) {
        await expect(
          failureOf(
            s.run({ ...event, data: { ...event.data, context: forged } }),
          ),
        ).resolves.toMatchObject({
          name: "NonRetriableError",
          message: "job_request_refused",
        });
      }

      expect(s.asked).toEqual([]);
      expect(s.owner.writes).toEqual([]);
      expect([await world.leases(), await world.requests()]).toEqual(before);
    });

    it.each(["another person", "nobody", "no record"])(
      "refuses a stored request when the job's record names %s, and does not try it again",
      async (named) => {
        const world = open();
        const s = stage(world);
        s.holdAll(s.confirmer);
        s.holdAll(s.resumer);

        if (named === "nobody") {
          const request = s.carrier.chunkRequest({
            ...s.place,
            chunk: 1,
            personId: s.confirmer,
          });

          await s.queue({ ...request, context: { planRevision: 1, chunk: 1 } });
        } else {
          await s.begin();
        }

        if (named === "another person") {
          s.record.current = {
            actingPerson: { tenantId: s.place.tenantId, personId: s.resumer },
            needs: NEEDS,
          };
        }

        if (named === "no record") {
          s.record.current = undefined;
        }

        await expect(s.run(s.nextEvent())).resolves.toEqual({
          outcome: "stopped",
          reason: "job_request_refused",
        });
        await world.expireLeases();
        await expect(recover(world, s.box)).resolves.toMatchObject({
          scanned: 0,
        });
        await expect(s.leases()).resolves.toEqual([]);
        expect(s.asked).toEqual([]);
        expect(s.owner.writes).toEqual([]);
      },
    );
  });

  describe(`#2553 check before every chunk, ${label}`, () => {
    it("goes on while the person holds everything, and asks again for each chunk", async () => {
      const world = open();
      const s = stage(world, { chunks: 3 });
      s.holdAll(s.confirmer);
      await s.begin();
      await drain(world, s.job, s.box);

      expect(s.asked).toEqual(
        Array.from({ length: 3 * NEEDS.length }, () => s.confirmer),
      );
      expect(s.owner.writes).toEqual(
        [0, 1, 2, 3, 4, 5].map((row) => ({ row, personId: s.confirmer })),
      );

      const leases = await s.leases();

      expect(
        leases.map(({ status, acting_person_id }) => [
          status,
          acting_person_id,
        ]),
      ).toEqual(Array.from({ length: 3 }, () => ["completed", s.confirmer]));
    });

    it.each(["run", "replace", "clearance"] as const)(
      "finishes chunk 3 when %s is revoked while it writes, and never starts chunk 4",
      async (lost) => {
        const world = open();
        const s = stage(world);
        const grants = s.holdAll(s.confirmer);
        await s.begin();

        s.steps.during = async ({ chunk }) => {
          if (chunk === 3) {
            grants[lost].revoke();
          }

          await Promise.resolve();
        };

        const outcomes = await drain(world, s.job, s.box);

        expect(outcomes.map(({ outcome }) => outcome)).toEqual([
          "completed",
          "completed",
          "completed",
          "stopped",
        ]);
        expect(outcomes.at(-1)).toEqual({
          outcome: "stopped",
          reason: "authority_lost",
          actorId: s.confirmer,
        });

        await world.expireLeases();
        await expect(recover(world, s.box)).resolves.toMatchObject({
          scanned: 0,
        });

        const leases = await s.leases();

        expect(leases.map(({ chunk_key }) => chunk_key)).toEqual([1, 2, 3]);
        expect(s.owner.writes).toHaveLength(6);
      },
    );

    it("stops the same way when a time-limited grant ends", async () => {
      const world = open();
      const s = stage(world);
      s.holdAll(s.confirmer, SOON);
      await s.begin();

      s.steps.during = async ({ chunk }) => {
        s.phase12.moveClockTo(chunk === 2 ? SOON : NOW);
        await Promise.resolve();
      };

      const outcomes = await drain(world, s.job, s.box);

      expect(outcomes).toHaveLength(3);
      expect(outcomes.at(-1)).toEqual({
        outcome: "stopped",
        reason: "authority_lost",
        actorId: s.confirmer,
      });
      await expect(s.leases()).resolves.toHaveLength(2);
    });

    it("never answers from another organization", async () => {
      const world = open();
      const s = stage(world);

      for (const permission of [
        "imports.run",
        "imports.replace_values",
        "clearance",
      ] as const) {
        s.phase12.grant(s.confirmer, permission, { tenantId: world.B });
      }

      await s.begin();
      const event = s.nextEvent();

      const lost = {
        outcome: "stopped",
        reason: "authority_lost",
        actorId: s.confirmer,
      };

      await expect(s.run(event)).resolves.toEqual(lost);

      s.asked.length = 0;
      s.record.current = {
        actingPerson: {
          tenantId: identifier(world.B),
          personId: s.confirmer,
        },
        needs: NEEDS,
      };
      await expect(s.run(event)).resolves.toEqual(lost);
      expect(s.asked).toEqual([]);
      await expect(s.leases()).resolves.toEqual([]);
    });

    it("asks again after a crash and its recovery", async () => {
      const world = open();
      const s = stage(world);
      const grants = s.holdAll(s.confirmer);
      await s.begin();

      s.steps.during = async () => {
        await Promise.reject(new Error("worker lost"));
      };

      await expect(s.run(s.nextEvent())).rejects.toThrow("worker lost");
      grants.run.revoke();
      await world.expireLeases();
      await recover(world, s.box);

      await expect(s.run(s.nextEvent())).resolves.toMatchObject({
        outcome: "stopped",
        reason: "authority_lost",
      });
      await expect(s.leases()).resolves.toMatchObject([
        { status: "leased", acting_person_id: null },
      ]);
    });

    it("stops, and does not pause, when one permission is gone and another cannot be read", async () => {
      const world = open();
      const s = stage(world);
      s.phase12.grant(s.confirmer, "imports.run", { tenantId: world.A });
      await s.begin();
      await expect(s.run(s.nextEvent(), LAST_ATTEMPT)).resolves.toMatchObject({
        outcome: "stopped",
        reason: "authority_lost",
      });
    });

    it("gives a job step no client of its own, and never starts it for nobody", async () => {
      const s = stage(open(), { chunks: 1 });
      const step = s.job.processChunk;
      const refused: unknown[] = [];
      const given: string[] = [];

      s.holdAll(s.confirmer);
      s.steps.during = async (work) => {
        await Promise.resolve(given.push(...Object.keys(work)));
      };

      s.job.processChunk = async (work) => {
        refused.push(await failureOf(step({ ...work, actorId: undefined })));

        return await step(work);
      };

      await s.begin();
      await s.run(s.nextEvent());

      expect(refused).toEqual([
        { name: "NonRetriableError", message: "job_request_refused" },
      ]);
      expect(s.owner.writes).toHaveLength(2);
      expect(given).toContain("fencingToken");
      expect(given).not.toContain("client");
    });
  });

  describe(`#2553 pause, ${label}`, () => {
    it.each(["unavailable", "absent"] as const)(
      "waits while the permission module is %s, however long, and then goes on by itself",
      async (state) => {
        const world = open();
        const s = stage(world, { chunks: 2 });
        s.holdAll(s.confirmer);
        await s.begin();
        await s.run(s.nextEvent());
        s.phase12.setState(state);
        const event = s.nextEvent();

        for (let attempt = 0; attempt < LAST_ATTEMPT; attempt += 1) {
          const failure = await failureOf(s.run(event, attempt));
          expect(failure).toMatchObject({
            name: "RetryAfterError",
            message: "workflow_chunk_paused",
          });
          expect(Number(failure.retryAfter)).toBeGreaterThanOrEqual(30);
        }

        await expect(s.run(event, LAST_ATTEMPT)).resolves.toEqual({
          outcome: "paused",
        });
        await expect(s.leases()).resolves.toHaveLength(1);
        await expect(recover(world, s.box)).resolves.toMatchObject({
          scanned: 0,
        });

        for (let scan = 0; scan < 15; scan += 1) {
          await world.expireLeases();
          await expect(recover(world, s.box)).resolves.toMatchObject({
            dispatched: 1,
            abandoned: 0,
          });
          await expect(s.run(s.nextEvent(), LAST_ATTEMPT)).resolves.toEqual({
            outcome: "paused",
          });
        }

        expect(s.owner.writes).toHaveLength(2);
        const waiting = await s.requests();
        expect(waiting.at(-1)).toMatchObject({
          status: "dispatched",
          dispatch_attempts: 0,
        });

        s.phase12.setState("present");
        await world.expireLeases();
        await recover(world, s.box);
        await expect(s.run(s.nextEvent())).resolves.toMatchObject({
          outcome: "completed",
          next: "none",
        });
        expect(s.owner.writes).toHaveLength(4);
      },
    );

    it("leaves a chunk that another worker holds or completed, and one given up", async () => {
      const world = open();
      const s = stage(world);
      s.holdAll(s.confirmer);
      const id = await s.begin();
      const event = s.nextEvent();
      s.phase12.setState("unavailable");

      const claim = async () =>
        dataOf(await world.rpc("claim_workflow_chunk", claimArgs(world.A, id)));

      await expect(claim()).resolves.toMatchObject({ fencing_token: 1 });

      const unchanged = async () => {
        const before = [await world.leases(), await world.requests()];
        await expect(s.run(event, LAST_ATTEMPT)).resolves.toEqual({
          outcome: "paused",
        });
        expect([await world.leases(), await world.requests()]).toEqual(before);
      };

      await unchanged();
      dataOf(
        await world.rpc(
          "complete_workflow_chunk",
          completeArgs(world.A, id, 1),
        ),
      );
      await unchanged();

      const other = stage(world);
      other.phase12.setState("unavailable");
      const given = await other.begin();
      const late = other.nextEvent();
      await world.setRequest(given, { status: "dead_letter" });
      const before = await world.requests();
      await other.run(late, LAST_ATTEMPT);
      await expect(world.requests()).resolves.toEqual(before);
    });

    it("ends the lease its own caller holds, and gives back one send at most", async () => {
      const world = open();
      const s = stage(world);
      const id = await s.begin();

      const pause = async () =>
        dataOf(
          await world.rpc("pause_workflow_chunk", {
            p_expected_tenant_id: world.A,
            p_dispatch_request_id: id,
            p_held_token: 1,
            p_pause_seconds: 60,
          }),
        );

      const claim = async () =>
        dataOf(await world.rpc("claim_workflow_chunk", claimArgs(world.A, id)));

      await expect(claim()).resolves.toMatchObject({ fencing_token: 1 });
      await pause();
      await pause();
      await expect(s.requests()).resolves.toMatchObject([
        { dispatch_attempts: 0 },
      ]);
      await expect(claim()).resolves.toMatchObject({ fencing_token: 2 });
    });

    it("never reaches a request of another organization", async () => {
      const world = open();
      const s = stage(world);
      const id = await s.begin();
      const before = await world.requests();

      expect(
        dataOf(
          await world.rpc("pause_workflow_chunk", {
            p_expected_tenant_id: world.B,
            p_dispatch_request_id: id,
            p_held_token: null,
            p_pause_seconds: 60,
          }),
        ),
      ).toEqual({ outcome: "unknown_anchor" });
      await expect(world.requests()).resolves.toEqual(before);
    });
  });

  describe(`#2553 resume by another person, ${label}`, () => {
    const stopped = async (world: World) => {
      const s = stage(world, { chunks: 4 });
      const grants = s.holdAll(s.confirmer);
      await s.begin();

      s.steps.during = async ({ chunk }) => {
        if (chunk === 2) {
          grants.run.revoke();
        }

        await Promise.resolve();
      };

      await drain(world, s.job, s.box);

      const handOver = async (resumeId = identifier(randomUUID())) =>
        await s.carrier.handOver({
          place: { ...s.place, chunk: 3 },
          to: { tenantId: s.place.tenantId, personId: s.resumer },
          needs: NEEDS,
          resumeId,
          save: async (actingPerson) => {
            s.record.current = { actingPerson, needs: NEEDS };
            await Promise.resolve();
          },
        });

      return { s, handOver };
    };

    it("takes only a person who holds every needed permission at that moment", async () => {
      const world = open();
      const { s, handOver } = await stopped(world);
      const refused = { handedOver: false, code: "access_refused" };
      const before = s.record.current;

      await expect(handOver()).resolves.toEqual(refused);

      const grants = s.holdAll(s.resumer);
      grants.clearance.revoke();
      await expect(handOver()).resolves.toEqual(refused);

      s.phase12.setState("unavailable");
      await expect(handOver()).resolves.toEqual({
        handedOver: false,
        code: "temporarily_unavailable",
      });
      expect(s.record.current).toBe(before);
    });

    it("keeps the first chunks with the confirmer and writes the rest for the resumer", async () => {
      const world = open();
      const { s, handOver } = await stopped(world);
      s.holdAll(s.resumer);
      const answer = await handOver();

      if (!answer.handedOver) {
        throw new Error("The hand-over was refused");
      }

      await s.queue(answer.request);
      const outcomes = await drain(world, s.job, s.box);

      expect(outcomes.map(({ outcome }) => outcome)).toEqual([
        "completed",
        "completed",
      ]);

      const leases = await s.leases();

      expect(
        leases.map((row) => [row.idempotency_key, row.acting_person_id]),
      ).toEqual([
        [`import/${s.importId}/1/1`, s.confirmer],
        [`import/${s.importId}/1/2`, s.confirmer],
        [`import/${s.importId}/1/3`, s.resumer],
        [`import/${s.importId}/1/4`, s.resumer],
      ]);
      expect(
        s.owner.writes.map(({ row, personId }) => [row, personId]),
      ).toEqual(
        [0, 1, 2, 3, 4, 5, 6, 7].map((row) => [
          row,
          row < 4 ? s.confirmer : s.resumer,
        ]),
      );
    });

    it("uses one request for one resume, and a new one for the next", async () => {
      const world = open();
      const { s, handOver } = await stopped(world);
      s.holdAll(s.resumer);
      const resumeId = identifier(randomUUID());

      const answers = [
        await handOver(resumeId),
        await handOver(resumeId),
        await handOver(),
      ];

      const keys = answers.map((answer) =>
        answer.handedOver ? answer.request.idempotencyKey : "",
      );

      expect(keys[0]).toBe(
        `workflow-chunk/import/${s.importId}/1/3/${resumeId}`,
      );
      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).not.toBe(keys[0]);
    });

    it("refuses the confirmer's old request after the hand-over", async () => {
      const world = open();
      const s = stage(world);
      s.holdAll(s.confirmer);
      s.holdAll(s.resumer);
      await s.begin();
      const old = s.nextEvent();
      s.record.current = {
        actingPerson: { tenantId: s.place.tenantId, personId: s.resumer },
        needs: NEEDS,
      };

      await expect(s.run(old)).resolves.toMatchObject({
        outcome: "stopped",
        reason: "job_request_refused",
      });
      expect(s.owner.writes).toEqual([]);
    });

    it("lets the confirmer's running chunk finish under their name, and goes on for the resumer", async () => {
      const world = open();
      const s = stage(world, { chunks: 3 });
      s.holdAll(s.confirmer);
      s.holdAll(s.resumer);
      await s.begin();

      s.steps.during = async ({ chunk }) => {
        if (chunk === 1) {
          const answer = await s.carrier.handOver({
            place: { ...s.place, chunk: 1 },
            to: { tenantId: s.place.tenantId, personId: s.resumer },
            needs: NEEDS,
            resumeId: identifier(randomUUID()),
            save: async (actingPerson) => {
              s.record.current = { actingPerson, needs: NEEDS };
              await Promise.resolve();
            },
          });

          if (answer.handedOver) {
            await s.queue(answer.request);
          }
        }
      };

      await drain(world, s.job, s.box);
      const leases = await s.leases();

      expect(leases.map((row) => [row.status, row.acting_person_id])).toEqual([
        ["completed", s.confirmer],
        ["completed", s.resumer],
        ["completed", s.resumer],
      ]);
      expect(s.owner.writes.map(({ row }) => row)).toEqual([0, 1, 2, 3, 4, 5]);
    });
  });

  describe(`#2553 attribution, ${label}`, () => {
    it("never changes the person of a completed chunk", async () => {
      const world = open();
      const s = stage(world, { chunks: 1 });
      s.holdAll(s.confirmer);
      const id = await s.begin();
      await drain(world, s.job, s.box);
      const before = await s.leases();

      const request = await world.create(
        s.carrier.chunkRequest({
          ...s.place,
          chunk: 1,
          personId: s.resumer,
          resumeId: identifier(randomUUID()),
        }),
      );

      for (const requestId of [id, request?.id ?? ""]) {
        expect(
          dataOf(
            await world.rpc(
              "complete_workflow_chunk",
              completeArgs(world.A, requestId, 1),
            ),
          ),
        ).toMatchObject({ outcome: "replayed" });
      }

      await expect(s.leases()).resolves.toEqual(before);
      expect(before).toMatchObject([{ acting_person_id: s.confirmer }]);
    });

    it("names the same person in the one request it queues for the next chunk", async () => {
      const world = open();
      const s = stage(world);
      const id = await s.begin();

      await world.rpc("claim_workflow_chunk", claimArgs(world.A, id));
      dataOf(
        await world.rpc(
          "complete_workflow_chunk",
          completeArgs(world.A, id, 1, { saved: 1 }, true),
        ),
      );

      const requests = await s.requests();
      expect(requests.map(({ context }) => context)).toEqual([
        { planRevision: 1, chunk: 1, actorId: s.confirmer },
        { planRevision: 1, chunk: 2, actorId: s.confirmer },
      ]);
    });

    it("records nobody for a request that names nobody", async () => {
      const world = open();
      const s = stage(world);

      const request = s.carrier.chunkRequest({
        ...s.place,
        chunk: 1,
        personId: s.confirmer,
      });

      const id = await s.queue({
        ...request,
        context: { planRevision: 1, chunk: 1 },
      });

      await world.rpc("claim_workflow_chunk", claimArgs(world.A, id));
      dataOf(
        await world.rpc(
          "complete_workflow_chunk",
          completeArgs(world.A, id, 1, { saved: 1 }, true),
        ),
      );
      await expect(s.leases()).resolves.toMatchObject([
        { status: "completed", acting_person_id: null },
      ]);
      const requests = await s.requests();
      expect(requests.at(-1)?.context).toEqual({ planRevision: 1, chunk: 2 });
    });
  });
}

export function describeAuthorityAnswers() {
  describe("#2553 end time and owner ports", () => {
    it.each([
      ["the first", SOON, LATER, SOON],
      ["the second", LATER, SOON, SOON],
      ["neither", null, null, null],
      ["only the second", null, LATER, LATER],
    ])(
      "gives the earliest end across all needs when %s ends first",
      async (_name, runEnds, clearanceEnds, endsAt) => {
        const tenantId = identifier(randomUUID());
        const personId = identifier(randomUUID());
        const phase12 = dataToolsModule({ ownerGroups: {}, now: NOW });
        phase12.grant(personId, "imports.run", { tenantId, endsAt: runEnds });
        phase12.grant(personId, "imports.replace_values", { tenantId });
        phase12.grant(personId, "clearance", {
          tenantId,
          endsAt: clearanceEnds,
        });
        phase12.grant(personId, "imports.view", { tenantId, endsAt: NOW });

        const carrier = createActingPersonCarrier({
          access: phase12.ports,
          readAuthority: async () => await Promise.resolve(undefined),
        });

        await expect(
          carrier.checkAuthority(tenantId, {
            actingPerson: { tenantId, personId },
            needs: NEEDS,
          }),
        ).resolves.toEqual({ authority: "intact", endsAt });
      },
    );

    it("meets an owner that refuses a call without the acting person", async () => {
      const owner = ownerDouble();

      await expect(owner.save(1)).rejects.toThrow("authority");
      expect(owner.writes).toEqual([]);
    });
  });
}
