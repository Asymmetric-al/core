import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LIVE_IMPORT_NOTICES } from "../../../../packages/api/src/admin/imports-migration/import-notices";
import type { ImportNotices } from "../../../../packages/api/src/admin/imports-migration/import-notices";
import { createReversalNoticeJob } from "../../../../packages/api/src/admin/imports-migration/reversal-notice-job";
import { CHUNK_JOBS } from "../../../../packages/api/src/workflows/chunk-jobs";
import { DEFERRED_ACTIONS } from "../../../../packages/api/src/workflows/deferred-actions";
import { recordedTelemetry } from "../issue-2545/harness";
import { deliver, LEASE_LOST, outbox, send } from "../issue-2547/harness";
import type { Answer, World } from "../issue-2547/harness";
import { memoryWorld } from "../issue-2547/memory-world";

const READ = "read_reversal_notice";
const ACKNOWLEDGE = "ack_reversal_notice";
const REQUEST_REFUSED = { outcome: "stopped", reason: "job_request_refused" };

async function noticeWorld({ isConnected = true } = {}) {
  const work = memoryWorld();
  const { A: tenantId } = work;
  const reversalId = randomUUID();
  const reports = recordedTelemetry();
  const box = outbox();

  const facts = {
    import_id: randomUUID(),
    reversal_id: reversalId,
    recipient_user_id: randomUUID(),
    end_state: "finished_left",
    occurrence: `import_reversal:${reversalId}:finished_left`,
  };

  const request = await work.create({
    tenantId,
    productArea: "imports-migration",
    workflowName: "workflows/chunk.requested",
    subject: { type: "import_reversal_notice", id: reversalId },
    idempotencyKey: `workflow-chunk/import_reversal_notice/${reversalId}/1/1`,
    context: { planRevision: 1, chunk: 1, actorId: randomUUID() },
  });

  if (!request) {
    throw new Error("The request was not stored");
  }

  const state = {
    read: { outcome: "found", ...facts } as JsonObject,
    acknowledges: { outcome: "accepted" } as JsonObject,
    onAcknowledge: async () => await Promise.resolve(),
  };

  const asks: { name: string; args: JsonObject }[] = [];

  const accept = vi.fn<ImportNotices["accept"]>().mockResolvedValue("accepted");

  const underLease = async (
    args: JsonObject,
    run: () => Promise<Answer>,
  ): Promise<Answer> => {
    const lease = (await work.leases()).find(
      ({ dispatch_request_id: id }) => id === args.p_dispatch_request_id,
    );

    return lease?.fencing_token === args.p_fencing_token &&
      Date.parse(lease?.lease_expires_at ?? "") > Date.now()
      ? await run()
      : LEASE_LOST;
  };

  const answers = new Map<string, (args: JsonObject) => Promise<Answer>>([
    [
      READ,
      async (args) =>
        await underLease(
          args,
          async () =>
            await Promise.resolve({
              data: { tenant_id: tenantId, ...state.read },
            }),
        ),
    ],
    [
      ACKNOWLEDGE,
      async (args) => {
        await state.onAcknowledge();

        return await underLease(args, async () => {
          if (state.acknowledges.outcome === "accepted") {
            await work.rpc("complete_workflow_chunk", {
              p_expected_tenant_id: tenantId,
              p_dispatch_request_id: args.p_dispatch_request_id ?? null,
              p_fencing_token: args.p_fencing_token ?? null,
              p_result: { accepted: true },
              p_has_next: false,
            });
          }

          return { data: { tenant_id: tenantId, ...state.acknowledges } };
        });
      },
    ],
  ]);

  const world: World = {
    ...work,
    rpc: async (name, args) => {
      asks.push({ name, args });

      return await (answers.get(name)?.(args) ?? work.rpc(name, args));
    },
  };

  const job = createReversalNoticeJob({
    notices: isConnected ? { accept } : undefined,
    telemetry: reports.ports,
  });

  await send(world, box, request.id);
  const event = box.events.shift();

  if (!event) {
    throw new Error("No notice event");
  }

  return {
    world,
    tenantId,
    reversalId,
    facts,
    request,
    reports,
    box,
    state,
    asks,
    accept,
    asked: (name: string) => asks.filter((ask) => ask.name === name),
    run: async (attempt = 0) => await deliver(world, job, box, event, attempt),
  };
}

describe("#2598 the notice that an Import reversal has finished", () => {
  let r: Awaited<ReturnType<typeof noticeWorld>>;

  beforeEach(async () => {
    r = await noticeWorld();
  });

  it("is a job of its own whose receiver is fixed when the reversal finishes", () => {
    expect(CHUNK_JOBS.map(({ subjectType }) => subjectType)).toContain(
      "import_reversal_notice",
    );
    expect(DEFERRED_ACTIONS).toContainEqual({
      name: "workflows/chunk.requested/import_reversal_notice",
      class: "decided_when_asked",
      reason:
        "The receiver and the result are fixed when the Import reversal finishes. The job only passes the notice on.",
    });
  });

  it("goes to the person who confirmed, in the app, and by mail only while unread", async () => {
    await expect(r.run()).resolves.toMatchObject({
      outcome: "completed",
      result: { accepted: true },
      next: "none",
    });

    expect(r.accept.mock.calls).toEqual([
      [
        {
          tenantId: r.tenantId,
          occurrence: r.facts.occurrence,
          recipientUserId: r.facts.recipient_user_id,
          importId: r.facts.import_id,
          kind: "finished",
          inApp: true,
          email: "if_unread",
        },
      ],
    ]);
  });

  it("is acknowledged once the notices have taken it, under the same lease", async () => {
    r.accept.mockImplementation(async () => {
      expect(r.asked(ACKNOWLEDGE)).toEqual([]);

      return await Promise.resolve("accepted");
    });

    await r.run();

    const fence = {
      p_expected_tenant_id: r.tenantId,
      p_dispatch_request_id: r.request.id,
      p_fencing_token: 1,
    };

    expect(r.asked(READ)).toEqual([{ name: READ, args: fence }]);
    expect(r.asked(ACKNOWLEDGE)).toEqual([{ name: ACKNOWLEDGE, args: fence }]);
  });

  it("has no receiver connected yet", () => {
    expect(LIVE_IMPORT_NOTICES).toBeUndefined();
  });

  it("waits while nothing can take it, and goes no other way", async () => {
    r = await noticeWorld({ isConnected: false });

    await expect(r.run()).resolves.toEqual({ outcome: "paused" });
    expect(r.asked(READ)).toEqual([]);
    expect(r.asked(ACKNOWLEDGE)).toEqual([]);
    expect(r.reports.ports.captureError).not.toHaveBeenCalled();
  });

  it("waits while the notices are unavailable", async () => {
    r.accept.mockResolvedValue("unavailable");

    await expect(r.run()).resolves.toEqual({ outcome: "paused" });
    expect(r.asked(ACKNOWLEDGE)).toEqual([]);
  });

  it("is the same notice again after a lost answer", async () => {
    r.state.onAcknowledge = async () =>
      await Promise.reject(new Error("The answer was lost"));

    await expect(r.run()).rejects.toThrow("unexpected_failure");
    await r.world.expireLeases();

    r.state.onAcknowledge = async () => await Promise.resolve();
    r.accept.mockResolvedValue("existing");

    await expect(r.run(1)).resolves.toMatchObject({
      outcome: "completed",
      result: { accepted: true },
    });

    const [first, second] = r.accept.mock.calls;
    expect(r.accept).toHaveBeenCalledTimes(2);
    expect(second).toEqual(first);
  });

  it("isn't passed on again once it was taken", async () => {
    r.state.read = { outcome: "already_accepted" };

    await expect(r.run()).resolves.toMatchObject({
      outcome: "completed",
      result: { accepted: true },
    });
    expect(r.accept).not.toHaveBeenCalled();
  });

  it("is dropped when the reversal is no longer there", async () => {
    r.state.read = { outcome: "not_found" };

    await expect(r.run()).resolves.toMatchObject(REQUEST_REFUSED);
    expect(r.accept).not.toHaveBeenCalled();
  });

  it("is dropped when the reversal disappears before it is acknowledged", async () => {
    r.state.acknowledges = { outcome: "not_found" };

    await expect(r.run()).resolves.toMatchObject(REQUEST_REFUSED);
  });

  it("doesn't acknowledge what another worker holds now", async () => {
    r.state.onAcknowledge = r.world.expireLeases;

    await expect(r.run()).resolves.toMatchObject({ outcome: "lease_lost" });
    expect(r.reports.ports.captureError).not.toHaveBeenCalled();
  });

  it("changes nothing about the reversal when the notices keep failing", async () => {
    r.accept.mockRejectedValue(new Error("Ana North can't be reached"));

    await expect(r.run(4)).rejects.toThrow("unexpected_failure");

    expect(r.asks.map(({ name }) => name)).not.toContain("give_up_reversal");
    expect(r.asked(ACKNOWLEDGE)).toEqual([]);
    expect(r.reports.ports.captureError).toHaveBeenCalledOnce();
    expect(r.reports.written()).not.toContain("North");
  });

  it("sends no other job when it ends", async () => {
    const waiting = await r.world.create({
      tenantId: r.tenantId,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import", id: randomUUID() },
      idempotencyKey: randomUUID(),
      context: { planRevision: 1, chunk: 1 },
    });

    await r.run();

    expect(waiting).toBeDefined();
    expect(r.box.events).toEqual([]);
  });
});
