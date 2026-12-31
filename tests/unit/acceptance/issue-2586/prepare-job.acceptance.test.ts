import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReversalCheck } from "../../../../packages/api/src/admin/imports-migration/people-reversal";
import { CHUNK_JOBS } from "../../../../packages/api/src/workflows/chunk-jobs";
import { DEFERRED_ACTIONS } from "../../../../packages/api/src/workflows/deferred-actions";
import { deliver } from "../issue-2547/harness";
import { passes, reversalJobWorld } from "./reversal-job-world";
import type { ReversalJobWorld } from "./reversal-job-world";

const earlier = { state: "value", write_id: randomUUID() };

const common = (row: number, target: string): JsonObject => ({
  row_number: row,
  ordinal: 1,
  target,
  record_id: randomUUID(),
  write_id: randomUUID(),
  covered: 1,
});

const employer = (row: number) => ({
  ...common(row, "field"),
  kind: "field_filled",
  field_key: "employer",
  before: { state: "empty", write_id: null },
});

const oneOfEach = (): JsonObject[] => [
  employer(2),
  { ...common(3, "tags"), before: earlier },
  {
    ...common(4, "contact"),
    field_key: "email",
    item_id: randomUUID(),
    main: { write_id: randomUUID(), before: earlier },
  },
  {
    ...common(5, "address"),
    field_key: "address",
    item_id: randomUUID(),
    ended: [
      { item_id: randomUUID(), write_id: randomUUID(), before: earlier },
      { item_id: randomUUID(), write_id: randomUUID(), before: earlier },
    ],
  },
  {
    ...common(6, "list"),
    field_key: "list",
    item_id: randomUUID(),
    parent_id: randomUUID(),
  },
  { ...common(7, "mailbox"), field_key: "email" },
  {
    ...common(8, "link"),
    item_id: randomUUID(),
    parent_id: randomUUID(),
  },
  { ...common(9, "person"), write_id: null },
  {
    ...common(10, "household"),
    item_id: randomUUID(),
    members: [
      { record_id: randomUUID(), link_id: randomUUID(), created: true },
    ],
  },
];

describe("#2586 the job that prepares an Import reversal", () => {
  let r: ReversalJobWorld;

  beforeEach(async () => {
    r = await reversalJobWorld();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const ended = async (attempt?: number) => {
    const result = await r.run(attempt);

    return {
      outcome: result.outcome,
      reason: "reason" in result ? result.reason : undefined,
      sealed: r.sealed,
      recorded: r.recorded,
    };
  };

  const stopped = (reason: string, sealed: readonly string[] = [reason]) => ({
    outcome: "stopped",
    reason,
    sealed,
    recorded: [],
  });

  const paused = {
    outcome: "paused",
    reason: undefined,
    sealed: [],
    recorded: [],
  };

  it("is registered as a job that runs under a stored assignment", () => {
    expect(CHUNK_JOBS.map(({ subjectType }) => subjectType)).toContain(
      "import_reversal",
    );
    expect(DEFERRED_ACTIONS).toContainEqual({
      name: "workflows/chunk.requested/import_reversal",
      class: "proves_assignment",
      functions: [
        "tenant_guard.read_reversal_page",
        "tenant_guard.record_reversal_page",
      ],
    });
  });

  describe("while People has not connected its part", () => {
    beforeEach(async () => {
      r = await reversalJobWorld({ hasPeople: false });
      r.state.pages = [[employer(2)]];
    });

    it("waits without taking the page", async () => {
      await expect(ended(4)).resolves.toEqual(paused);
      await expect(r.world.leases()).resolves.toEqual([]);
    });

    it("still ends an attempt that the database no longer accepts", async () => {
      r.state.refusal = "superseded";

      await expect(ended()).resolves.toEqual(
        stopped("reversal_out_of_date", ["superseded"]),
      );
    });
  });

  it("asks People about every correction of the page at once and stores one answer for each, in order", async () => {
    const units = oneOfEach();
    r.state.pages = [units];

    await expect(r.run()).resolves.toMatchObject({
      outcome: "completed",
      result: { processed: 9 },
      next: "none",
    });

    expect(r.questions).toEqual([
      {
        actingPerson: { tenantId: r.tenantId, personId: r.personId },
        importId: r.importId,
        reversalId: r.reversalId,
      },
    ]);
    expect(r.asked).toMatchObject([units.map(({ kind: _, ...unit }) => unit)]);
    expect(r.recorded).toEqual([
      [
        "last_write",
        "last_write",
        "unused",
        "unused",
        "unused",
        "unused",
        "unused",
        "untouched",
        "untouched",
      ].map((code, index) => ({ row_number: index + 2, ordinal: 1, code })),
    ]);
    expect(r.sealed).toEqual([]);
  });

  it("keeps what People says must stay", async () => {
    r.state.pages = [[employer(2), employer(3), employer(4)]];

    r.state.check = ({ row_number: row }) =>
      row === 3 ? { answer: "stays", code: "later_import" } : passes;

    await r.run();

    expect(r.recorded).toEqual([
      [
        { row_number: 2, ordinal: 1, code: "last_write" },
        { row_number: 3, ordinal: 1, code: "later_import" },
        { row_number: 4, ordinal: 1, code: "last_write" },
      ],
    ]);
  });

  it.each(["never_removed", "evidence_kept", "member_remains", "tags_changed"])(
    "doesn't ask People about a change that stays anyway: %s",
    async (code) => {
      r.state.pages = [
        [
          { ...common(2, "kept"), kind: "restriction_added", code },
          employer(3),
        ],
      ];

      r.state.check = () => ({ answer: "stays", code: "edited" });

      await r.run();

      expect(r.asked.map((units) => units.length)).toEqual([1]);
      expect(r.recorded).toEqual([
        [
          { row_number: 2, ordinal: 1, code },
          { row_number: 3, ordinal: 1, code: "edited" },
        ],
      ]);
    },
  );

  it("prepares an empty page without asking People anything", async () => {
    await expect(r.run()).resolves.toMatchObject({
      outcome: "completed",
      result: { processed: 0 },
    });
    expect(r.asked).toEqual([]);
    expect(r.recorded).toEqual([[]]);
  });

  it("sends the next page with the same three IDs and nothing else", async () => {
    r.state.pages = [[employer(2)], [employer(3)]];

    await expect(r.run()).resolves.toMatchObject({ next: "dispatched" });

    const [next] = r.box.events;

    expect(next?.data).toMatchObject({
      tenantId: r.tenantId,
      subject: { type: "import_reversal", id: r.reversalId },
      context: { planRevision: 1, chunk: 2, actorId: r.personId },
    });

    if (!next) {
      throw new Error("No second page");
    }

    await expect(deliver(r.world, r.job, r.box, next)).resolves.toMatchObject({
      outcome: "completed",
      next: "none",
    });
    expect(r.recorded.flat().map(({ row_number: row }) => row)).toEqual([2, 3]);
  });

  it("answers a page that arrives twice from what is stored", async () => {
    r.state.pages = [[employer(2)]];
    await r.run();
    r.state.refusal = "replayed";

    await expect(r.run()).resolves.toMatchObject({
      outcome: "completed",
      replayed: true,
      result: { processed: 1 },
    });
    expect(r.recorded).toHaveLength(1);
    expect(r.asked).toHaveLength(1);
  });

  it.each([
    ["one answer too few", (): ReversalCheck[] => [passes]],
    ["one answer too many", (): ReversalCheck[] => [passes, passes, passes]],
  ])("stores nothing when People gives %s", async (_, answer) => {
    r.state.pages = [[employer(2), employer(3)]];
    r.state.answer = answer();

    await expect(r.run()).rejects.toThrow("unexpected_failure");
    expect(r.recorded).toEqual([]);
    expect(r.sealed).toEqual([]);
  });

  it("stores nothing and tries again later when People can't tell for one correction", async () => {
    r.state.pages = [[employer(2), employer(3)]];

    r.state.check = ({ row_number: row }) =>
      row === 3 ? { answer: "paused" } : passes;

    await expect(ended(4)).resolves.toEqual(paused);

    r.state.check = () => passes;
    await expect(r.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(r.recorded).toHaveLength(1);
  });

  it("ends when People says that the person may no longer see this", async () => {
    r.state.pages = [[employer(2), employer(3)]];

    r.state.check = ({ row_number: row }) =>
      row === 3 ? { answer: "authority_lost" } : { answer: "paused" };

    await expect(ended()).resolves.toEqual(stopped("authority_lost"));
  });

  describe("the right to reverse imports", () => {
    beforeEach(() => {
      r.state.pages = [[employer(2)]];
    });

    it("is needed when the page starts", async () => {
      r.right.revoke();

      await expect(ended()).resolves.toEqual(stopped("authority_lost"));
      expect(r.asked).toEqual([]);
    });

    it("is needed again after People has answered", async () => {
      r.state.onInspect = async () => {
        r.right.revoke();
        await Promise.resolve();
      };

      await expect(ended()).resolves.toEqual(stopped("authority_lost"));
      expect(r.asked).toHaveLength(1);
    });

    it("isn't replaced by the rights to view, prepare and run imports", async () => {
      r.right.revoke();

      r.permissions.grantLevel(r.personId, "manage", {
        tenantId: r.tenantId,
      });

      await expect(ended()).resolves.toEqual(stopped("authority_lost"));
    });

    it("pauses the job while the permission service can't answer", async () => {
      r.permissions.setState("unavailable");

      await expect(ended(4)).resolves.toEqual(paused);
      expect(r.asked).toEqual([]);
    });

    it("pauses the job when the permission service fails after People has answered", async () => {
      r.state.onInspect = async () => {
        r.permissions.setState("unavailable");
        await Promise.resolve();
      };

      await expect(ended(4)).resolves.toEqual(paused);
    });
  });

  describe("the switches", () => {
    beforeEach(() => {
      r.state.pages = [[employer(2)]];
    });

    it("don't matter when only the People import is off", async () => {
      r.state.switches = [{ target: "people_import", is_on: false }];

      await expect(r.run()).resolves.toMatchObject({ outcome: "completed" });
    });

    it("end the job when Import reversal is off for the ministry", async () => {
      r.state.switches = [{ target: "import_reversal", is_on: false }];

      await expect(ended()).resolves.toEqual(stopped("import_reversal_off"));
      expect(r.asked).toEqual([]);
    });

    it("end the job when Import reversal is off everywhere", async () => {
      r.state.everywhere = false;

      await expect(ended()).resolves.toEqual(stopped("import_reversal_off"));
    });

    it("end the job when Import reversal goes off while People answers", async () => {
      r.state.onInspect = async () => {
        r.state.everywhere = false;
        await Promise.resolve();
      };

      await expect(ended()).resolves.toEqual(stopped("import_reversal_off"));
      expect(r.asked).toHaveLength(1);
    });

    it("pause the job while they can't be read", async () => {
      r.state.readable = false;

      await expect(ended(4)).resolves.toEqual(paused);
      expect(r.asked).toEqual([]);
    });
  });

  it.each([
    ["superseded", "reversal_out_of_date"],
    ["window_closed", "reversal_window_closed"],
    ["authority_lost", "authority_lost"],
    ["import_reversal_off", "import_reversal_off"],
    ["evidence_unavailable", "reversal_evidence_missing"],
  ])(
    "ends an attempt that the database no longer accepts: %s",
    async (refusal, reason) => {
      r.state.refusal = refusal;
      r.permissions.setState("unavailable");

      await expect(ended()).resolves.toEqual(stopped(reason, [refusal]));
      expect(r.asked).toEqual([]);
    },
  );

  it.each([
    ["superseded", "reversal_out_of_date"],
    ["window_closed", "reversal_window_closed"],
    ["evidence_unavailable", "reversal_evidence_missing"],
    ["repeated_failure", "repeated_failure"],
  ])(
    "says why the database ended the attempt instead of storing the page: %s",
    async (sealsAs, reason) => {
      r.state.pages = [[employer(2)]];
      r.state.sealsAs = sealsAs;

      await expect(r.run()).resolves.toMatchObject({
        outcome: "stopped",
        reason,
      });
      expect(r.recorded).toEqual([]);
      expect(r.sealed).toEqual([]);
    },
  );

  it.each([
    ["no longer belongs to an open attempt", { refusal: "gone" }, {}],
    ["is of another attempt", {}, { reversal_id: randomUUID() }],
    ["is of another person", {}, { acting_profile_id: randomUUID() }],
    ["is of another turn", {}, { generation: 2 }],
    ["is of another page", {}, { chunk: 7 }],
  ])("refuses a request that %s", async (_, change, job) => {
    r.state.pages = [[employer(2)]];
    Object.assign(r.state, change);
    r.state.job = { ...r.state.job, ...job };

    await expect(r.run()).resolves.toMatchObject({
      outcome: "stopped",
      reason: "job_request_refused",
    });
    await expect(r.world.leases()).resolves.toEqual([]);
    expect(r.asked).toEqual([]);
    expect(r.sealed).toEqual([]);
    expect(r.recorded).toEqual([]);
  });

  it("refuses a page that is of another person than the one it has checked", async () => {
    r.state.pages = [[employer(2)]];
    r.state.pageOf = { acting_profile_id: randomUUID() };

    await expect(r.run()).resolves.toMatchObject({
      outcome: "stopped",
      reason: "job_request_refused",
    });
    expect(r.asked).toEqual([]);
    expect(r.recorded).toEqual([]);
  });

  it("renews its lease after People has answered and before it stores anything", async () => {
    r.state.pages = [[employer(2)]];
    await r.run();

    const kept = ["inspect", "renew_workflow_chunk", "record_reversal_page"];

    expect(r.calls.filter((name) => kept.includes(name))).toEqual(kept);
  });

  it("stores nothing when it has lost its lease while People answered", async () => {
    r.state.pages = [[employer(2)]];
    r.state.onInspect = r.world.expireLeases;

    await expect(r.run()).resolves.toMatchObject({ outcome: "lease_lost" });
    expect(r.recorded).toEqual([]);
    expect(r.sealed).toEqual([]);
  });

  it("stores nothing and reports nothing when it has lost its lease at the last moment", async () => {
    r.state.pages = [[employer(2)]];

    r.state.onSwitches = async (times) => {
      if (times === 2) {
        await r.world.expireLeases();
      }
    };

    await expect(r.run()).resolves.toMatchObject({ outcome: "lease_lost" });
    expect(r.asked).toHaveLength(1);
    expect(r.recorded).toEqual([]);
    expect(r.reports.ports.captureError).not.toHaveBeenCalled();
  });

  it("raises one signal without a value when it gives up", async () => {
    r.state.pages = [[employer(2)]];

    r.state.onInspect = async () =>
      await Promise.reject(new Error("employer of Ana North is unreadable"));

    await expect(r.run(4)).rejects.toThrow("unexpected_failure");

    expect(r.givenUp).toHaveLength(1);
    expect(r.reports.ports.captureMessage).toHaveBeenCalledOnce();
    expect(r.reports.written()).toContain(r.importId);
    expect(r.reports.written()).toContain(r.reversalId);
    expect(r.reports.written()).not.toContain("North");
  });
});
