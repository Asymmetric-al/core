import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { DEFERRED_ACTIONS } from "../../../../packages/api/src/workflows/deferred-actions";
import { deliver } from "../issue-2547/harness";
import { reversalJobWorld } from "../issue-2586/reversal-job-world";
import type { ReversalJobWorld } from "../issue-2586/reversal-job-world";

const SWITCHES = "read_job_imports_switches";
const START = "start_waiting_reversal";
const RENEW = "renew_workflow_chunk";
const APPLY = "apply_reversal_chunk";
const INTERRUPT = "interrupt_reversal";
const COMPLETE = "complete_workflow_chunk";

const STEPS = new Set([SWITCHES, START, RENEW, APPLY, INTERRUPT]);

describe("#2598 the job that runs a confirmed Import reversal", () => {
  let r: ReversalJobWorld;

  beforeEach(async () => {
    r = await reversalJobWorld({ generation: 2 });
  });

  const steps = () => r.calls.filter((name) => STEPS.has(name));

  const ended = async (attempt?: number) => {
    const result = await r.run(attempt);

    return {
      outcome: result.outcome,
      reason: "reason" in result ? result.reason : undefined,
      interrupted: r.sealed,
      applied: r.calls.includes(APPLY),
    };
  };

  const stopped = (
    reason: string,
    interrupted: readonly string[] = [reason],
  ) => ({ outcome: "stopped", reason, interrupted, applied: false });

  const paused = (interrupted: readonly string[] = ["owner_unavailable"]) => ({
    outcome: "paused",
    reason: undefined,
    interrupted,
    applied: false,
  });

  it("is listed with the commands that prove the assignment again", () => {
    expect(DEFERRED_ACTIONS).toContainEqual({
      name: "workflows/chunk.requested/import_reversal",
      class: "proves_assignment",
      functions: [
        "tenant_guard.read_reversal_page",
        "tenant_guard.record_reversal_page",
        "tenant_guard.start_waiting_reversal",
        "tenant_guard.apply_reversal_chunk",
      ],
    });
  });

  it("checks the switch, the right and People, takes its turn and then applies one batch", async () => {
    await expect(r.run()).resolves.toMatchObject({
      outcome: "completed",
      result: { processed: 3, applied: 2, skipped: 1, ended: true },
      next: "none",
    });

    expect(steps()).toEqual([SWITCHES, START, RENEW, APPLY]);
    expect(r.calls).toContain(`works in ${r.tenantId}`);
    expect(r.questions).toEqual([]);
    expect(r.sealed).toEqual([]);
  });

  it("names nothing to the database but its own request and its lease", async () => {
    await r.run();

    const request = {
      p_expected_tenant_id: r.tenantId,
      p_dispatch_request_id: r.request.id,
    };

    expect(
      r.asks.filter(({ name }) => name === START || name === APPLY),
    ).toEqual([
      { name: START, args: { ...request, p_held_token: 1 } },
      { name: APPLY, args: { ...request, p_fencing_token: 1 } },
    ]);
  });

  it("works in smaller steps than the preparation", async () => {
    await r.run();
    const [run] = await r.world.leases();

    const other = await reversalJobWorld();
    await other.run();
    const [prepare] = await other.world.leases();

    expect(run?.chunk_size).toBe(200);
    expect(prepare?.chunk_size).toBe(1000);
  });

  it("goes on with the next batch for the same person on the same run", async () => {
    r.state.batches = [
      { applied: 200, skipped: 0 },
      { applied: 7, skipped: 4 },
    ];

    await expect(r.run()).resolves.toMatchObject({
      result: { processed: 200, applied: 200, skipped: 0, ended: false },
      next: "dispatched",
    });

    const [next] = r.box.events;

    expect(next?.data).toMatchObject({
      tenantId: r.tenantId,
      subject: { type: "import_reversal", id: r.reversalId },
      context: { planRevision: 2, chunk: 2, actorId: r.personId },
    });

    if (!next) {
      throw new Error("No second batch");
    }

    await expect(deliver(r.world, r.job, r.box, next)).resolves.toMatchObject({
      result: { processed: 11, applied: 7, skipped: 4, ended: true },
      next: "none",
    });

    expect(
      r.asks.flatMap(({ name, args }) =>
        name === COMPLETE ? [args.p_has_next] : [],
      ),
    ).toEqual([true, false]);
  });

  it("ends a run without anything left to change", async () => {
    r.state.batches = [];

    await expect(r.run()).resolves.toMatchObject({
      result: { processed: 0, applied: 0, skipped: 0, ended: true },
      next: "none",
    });
  });

  it("answers a batch that arrives twice from what is stored", async () => {
    await r.run();
    r.state.refusal = "replayed";
    r.permissions.setState("unavailable");

    await expect(r.run()).resolves.toMatchObject({
      outcome: "completed",
      replayed: true,
      result: { processed: 3, applied: 2, skipped: 1, ended: true },
    });
    expect(r.calls.filter((name) => name === APPLY)).toHaveLength(1);
  });

  it("answers from what is stored when the same lease asks again", async () => {
    r.state.applies = {
      outcome: "replayed",
      state: "running",
      processed: 3,
      applied: 2,
      skipped: 1,
      ended: true,
      has_next: false,
      request_id: null,
    };

    await expect(r.run()).resolves.toMatchObject({
      outcome: "completed",
      result: { processed: 3, applied: 2, skipped: 1, ended: true },
    });
  });

  describe("its turn", () => {
    it.each(["waiting", "busy"])(
      "hasn't come, so it waits and changes nothing: %s",
      async (outcome) => {
        r.state.starts = { outcome };

        await expect(ended()).resolves.toEqual(paused([]));
      },
    );

    it.each(["replay", "replaced"])(
      "belongs to a newer message, so it ends: %s",
      async (outcome) => {
        r.state.starts = { outcome };

        await expect(ended()).resolves.toEqual(
          stopped("job_request_refused", []),
        );
      },
    );

    it.each([
      ["authority_lost", "authority_lost"],
      ["organization_suspended", "organization_suspended"],
      ["import_reversal_off", "import_reversal_off"],
    ])(
      "is refused by the database, which has stopped the run: %s",
      async (code, reason) => {
        r.state.starts = { outcome: "stopped", code };

        await expect(ended()).resolves.toEqual(stopped(reason, []));
      },
    );

    it("is taken again by every batch", async () => {
      r.state.batches = [
        { applied: 1, skipped: 0 },
        { applied: 1, skipped: 0 },
      ];

      await r.run();
      const [next] = r.box.events;

      if (!next) {
        throw new Error("No second batch");
      }

      await deliver(r.world, r.job, r.box, next);

      expect(r.calls.filter((name) => name === START)).toHaveLength(2);
    });
  });

  describe("the right to reverse imports", () => {
    it("is needed for every batch, and its loss stops the run", async () => {
      r.right.revoke();

      await expect(ended()).resolves.toEqual(stopped("authority_lost"));
      expect(steps()).toEqual([SWITCHES, INTERRUPT]);
    });

    it("is asked again before the second batch, which then changes nothing", async () => {
      r.state.batches = [
        { applied: 200, skipped: 0 },
        { applied: 7, skipped: 4 },
      ];

      await expect(r.run()).resolves.toMatchObject({ next: "dispatched" });
      const [next] = r.box.events;

      if (!next) {
        throw new Error("No second batch");
      }

      r.right.revoke();

      await expect(deliver(r.world, r.job, r.box, next)).resolves.toMatchObject(
        {
          outcome: "stopped",
          reason: "authority_lost",
        },
      );
      expect(r.sealed).toEqual(["authority_lost"]);
      expect(r.calls.filter((name) => name === APPLY)).toHaveLength(1);
    });

    it("is checked again once the batch is taken", async () => {
      r.state.onSwitches = async () => {
        r.right.revoke();
        await Promise.resolve();
      };

      await expect(ended()).resolves.toEqual(stopped("authority_lost"));
    });

    it("isn't replaced by the rights to view, prepare and run imports", async () => {
      r.right.revoke();

      r.permissions.grantLevel(r.personId, "manage", {
        tenantId: r.tenantId,
      });

      await expect(ended()).resolves.toEqual(stopped("authority_lost"));
    });

    it.each(["unavailable", "absent"] as const)(
      "pauses the run and frees its place while the permission service is %s",
      async (state) => {
        r.permissions.setState(state);

        await expect(ended()).resolves.toEqual(paused());
        expect(steps()).toEqual([SWITCHES, INTERRUPT]);
      },
    );

    it("lets the run go on when the permission service answers again", async () => {
      r.permissions.setState("unavailable");
      await r.run();
      r.permissions.setState("present");

      await expect(r.run()).resolves.toMatchObject({ outcome: "completed" });
      expect(r.calls.filter((name) => name === APPLY)).toHaveLength(1);
    });
  });

  describe("the switches", () => {
    it.each([
      [
        "for the ministry",
        { switches: [{ target: "import_reversal", is_on: false }] },
      ],
      ["everywhere", { everywhere: false }],
    ])("stop the run when Import reversal is off %s", async (_, change) => {
      Object.assign(r.state, change);

      await expect(ended()).resolves.toEqual(stopped("import_reversal_off"));
    });

    it("stop the run when they can't be read", async () => {
      r.state.readable = false;

      await expect(ended()).resolves.toEqual(
        stopped("switch_unreadable", ["switch_unknown"]),
      );
    });

    it("don't matter when only the People import is off", async () => {
      r.state.switches = [{ target: "people_import", is_on: false }];

      await expect(r.run()).resolves.toMatchObject({ outcome: "completed" });
    });
  });

  describe("People", () => {
    it.each([
      ["isn't working", async () => await Promise.resolve(false)],
      [
        "can't be asked",
        async () => await Promise.reject(new Error("People is unavailable")),
      ],
    ])("pauses the run while it %s", async (_, works) => {
      r.state.works = works;

      await expect(ended()).resolves.toEqual(paused());
      expect(r.reports.ports.captureError).not.toHaveBeenCalled();
    });

    it("pauses the run while it isn't connected", async () => {
      r = await reversalJobWorld({ generation: 2, hasPeople: false });

      await expect(ended()).resolves.toEqual(paused());
    });

    it("pauses the run while it can't correct a batch", async () => {
      r.state.applies = { outcome: "paused", code: "owner_unavailable" };

      await expect(ended()).resolves.toMatchObject({
        outcome: "paused",
        interrupted: [],
      });
    });

    it("stops the run when it refuses the person", async () => {
      r.state.applies = { outcome: "stopped", code: "authority_lost" };

      await expect(ended()).resolves.toMatchObject({
        outcome: "stopped",
        reason: "authority_lost",
        interrupted: [],
      });
    });
  });

  it.each([
    ["authority_lost", "authority_lost"],
    ["organization_suspended", "organization_suspended"],
    ["import_reversal_off", "import_reversal_off"],
  ])(
    "settles what the database refuses, even without the permission service: %s",
    async (refusal, reason) => {
      r.state.refusal = refusal;
      r.permissions.setState("unavailable");

      await expect(ended()).resolves.toMatchObject({
        outcome: "stopped",
        reason,
        applied: false,
      });
    },
  );

  it.each(["unchanged", "not_found"])(
    "leaves a run alone that has moved on: %s",
    async (outcome) => {
      r.right.revoke();
      r.state.interrupts = { outcome };

      await expect(ended()).resolves.toEqual(
        stopped("job_request_refused", ["authority_lost"]),
      );
    },
  );

  it("ends when the database no longer knows the run", async () => {
    r.state.applies = { outcome: "not_found" };

    await expect(r.run()).resolves.toMatchObject({
      outcome: "stopped",
      reason: "job_request_refused",
    });
  });

  it.each([
    ["no longer belongs to the run", { refusal: "gone" }, {}],
    ["is of another Import reversal", {}, { reversal_id: randomUUID() }],
    ["is of another person", {}, { acting_profile_id: randomUUID() }],
    ["is of an earlier run", {}, { generation: 3 }],
    ["is of another batch", {}, { chunk: 7 }],
  ])("refuses a request that %s", async (_, change, job) => {
    Object.assign(r.state, change);
    r.state.job = { ...r.state.job, ...job };

    await expect(ended()).resolves.toEqual(stopped("job_request_refused", []));
    await expect(r.world.leases()).resolves.toEqual([]);
  });

  it("changes nothing after it has lost its lease", async () => {
    r.state.onApply = r.world.expireLeases;

    await expect(r.run()).resolves.toMatchObject({ outcome: "lease_lost" });
  });

  it("reports nothing when it has lost its lease at the last moment", async () => {
    r.state.onStart = r.world.expireLeases;

    await expect(r.run()).resolves.toMatchObject({ outcome: "paused" });
    expect(r.calls).not.toContain(APPLY);
    expect(r.reports.ports.captureError).not.toHaveBeenCalled();
  });

  it("raises one signal without a value when it gives up", async () => {
    r.state.onApply = async () =>
      await Promise.reject(new Error("employer of Ana North is unreadable"));

    await expect(r.run(4)).rejects.toThrow("unexpected_failure");

    expect(r.givenUp).toHaveLength(1);
    expect(r.reports.ports.captureMessage).toHaveBeenCalledOnce();
    expect(r.reports.written()).toContain(r.importId);
    expect(r.reports.written()).not.toContain("North");
  });

  it.each(["asked", "authority_lost", "import_reversal_off", "switch_unknown"])(
    "raises no signal when giving up only finished a stop: %s",
    async (code) => {
      r.state.givesUpAs = code;

      r.state.onApply = async () =>
        await Promise.reject(new Error("unreadable"));

      await expect(r.run(4)).rejects.toThrow("unexpected_failure");

      expect(r.givenUp).toHaveLength(1);
      expect(r.reports.ports.captureMessage).not.toHaveBeenCalled();
    },
  );
});

describe("#2598 the end of a run sends", () => {
  const queued = async () => {
    const r = await reversalJobWorld({ generation: 2 });

    const wait = async (type: string, id: string = randomUUID()) => {
      const row = await r.world.create({
        tenantId: r.tenantId,
        productArea: "imports-migration",
        workflowName: "workflows/chunk.requested",
        subject: { type, id },
        idempotencyKey: randomUUID(),
        context: { planRevision: 1, chunk: 1 },
      });

      return row?.id;
    };

    const waiting = [await wait("import"), await wait("import_reversal")];
    const notice = await wait("import_reversal_notice", r.reversalId);
    await wait("import_reversal_notice");

    return {
      r,
      waiting,
      notice,
      sent: () => r.box.events.map(({ data }) => data.dispatchRequestId),
    };
  };

  it("the next heavy jobs and its own notice, and no other notice", async () => {
    const { r, waiting, notice, sent } = await queued();
    await r.run();

    expect(sent()).toEqual([...waiting, notice]);
  });

  it("the next heavy jobs when it was stopped", async () => {
    const { r, waiting, sent } = await queued();
    r.right.revoke();
    await r.run();

    expect(sent()).toEqual(expect.arrayContaining(waiting));
  });

  it("nothing while it has more to do", async () => {
    const { r, waiting, sent } = await queued();

    r.state.batches = [
      { applied: 1, skipped: 0 },
      { applied: 1, skipped: 0 },
    ];

    await r.run();

    expect(sent()).toHaveLength(1);
    expect(waiting).not.toContain(sent()[0]);
  });

  it("nothing after a mere pause, so two paused jobs never wake each other", async () => {
    const { r, sent } = await queued();
    r.permissions.setState("unavailable");
    await r.run();

    expect(sent()).toEqual([]);
  });

  it("nothing while it only waits for its turn", async () => {
    const { r, sent } = await queued();
    r.state.starts = { outcome: "waiting" };
    await r.run();

    expect(sent()).toEqual([]);
  });
});
