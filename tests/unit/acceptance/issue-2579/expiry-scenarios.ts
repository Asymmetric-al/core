import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { createImportsList } from "../../../../packages/api/src/admin/imports-migration/import-list";
import { wantedIn } from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import { momentIn } from "../../../../packages/api/src/admin/imports-migration/import-list-words";
import type { ReviewGroup } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import type { SafeFacts } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { expireHeldRows } from "../../../../packages/api/src/workflows/held-row-expiry";
import { clientOf, drain } from "../issue-2547/harness";
import { inspect } from "../issue-2550/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  pressConfirm,
  readImport,
  stage,
  target,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { confirmedImport, nextEvent } from "../issue-2557/job-scenarios";
import { fileOf, knownPeople } from "../issue-2561/people";
import type { KindName } from "../issue-2561/people";
import { giveLevel, leaveOutRow } from "./held-review";

export const EXPIRED_WORDS = "Left out: not reviewed in time";

const HOUR = 3_600_000;
export const REVIEW_TIME = 30 * 24 * HOUR;

export const KINDS_WITH_HELD: readonly KindName[] = [
  "Fresh",
  "Held",
  "Gone",
  "Held",
  "Fresh",
];

type People = ReturnType<typeof knownPeople>;

const nothing = () => undefined;

export async function finishedWithHeld(
  world: World,
  kinds: readonly KindName[] = KINDS_WITH_HELD,
  arrange: (people: People) => void = nothing,
) {
  const s = await confirmedImport(world, fileOf(kinds), 1, (prepared) => {
    arrange(knownPeople(prepared));
  });

  await s.start();
  await s.drain();

  return s;
}

export async function stoppedWithHeld(
  world: World,
  confirmed: (s: Stage) => void = nothing,
) {
  const kinds: KindName[] = Array.from({ length: 102 }, () => "Fresh");
  kinds.push("Held");

  const s = await confirmedImport(world, fileOf(kinds), 1, (prepared) => {
    knownPeople(prepared);
  });

  confirmed(s);
  await s.start();
  await s.run(nextEvent(s));
  nextEvent(s);

  const stop = await s.commands.end(s.caller(), {
    operationId: randomUUID(),
    importId: s.id,
    wish: "stop",
  });

  expect(stop.outcome).toBe("recorded");

  return s;
}

export async function resumeRemaining(
  s: Awaited<ReturnType<typeof stoppedWithHeld>>,
  given?: ReturnType<typeof target>,
) {
  const resumed = await s.commands.resume(
    s.caller(),
    given ?? target(await readImport(s, s.id)),
  );

  expect(resumed.outcome).toBe("recorded");

  if (resumed.outcome === "refused" || !resumed.job) {
    throw new Error("The last two rows need a resume job.");
  }

  await sendJob(resumed.job, s.box.dispatcher);
}

export async function confirmAndRun(s: Stage, importId: string) {
  const confirmed = await pressConfirm(s, importId);

  if (confirmed.outcome === "refused" || confirmed.job === undefined) {
    throw new Error("The import did not start");
  }

  await sendJob(confirmed.job, s.planBox.dispatcher);
  await drain(
    s.world.work,
    createPeopleImportJob({
      owners: s.owners,
      access: s.ports.access,
      registry: REGISTRY,
    }),
    s.planBox,
  );
}

export async function endReviewIn(
  world: World,
  importId: string,
  milliseconds: number,
) {
  const deadline = new Date(Date.now() + milliseconds);
  await world.finishAt(importId, new Date(deadline.getTime() - REVIEW_TIME));

  return momentIn(deadline.toISOString(), "Asia/Bangkok");
}

export const viewOf = async (s: Stage, importId: string) => {
  const answer = await s.queries.readImport(s.caller(), importId);

  if (answer.outcome === "refused") {
    throw new Error(answer.code);
  }

  return answer;
};

export const listedOf = async ({ ports, caller }: Stage, importId: string) => {
  const answer = await createImportsList(ports).read(
    caller(),
    wantedIn(new URLSearchParams()),
  );

  if ("outcome" in answer) {
    throw new Error(answer.code);
  }

  return answer.imports.find(({ id }) => id === importId);
};

export const listedIn = async (
  s: Stage,
  importId: string,
  group: ReviewGroup,
) => {
  const { plan } = await viewOf(s, importId);

  const answer = await s.queries.readRows(s.caller(), {
    importId,
    planRevision: plan?.revision ?? 0,
    group,
  });

  if (answer.outcome === "refused") {
    throw new Error(answer.code);
  }

  return answer;
};

export const openDownload = async (
  s: Stage,
  importId: string,
  audited: SafeFacts[] = [],
  group?: ReviewGroup,
) => {
  const { plan } = await viewOf(s, importId);

  const answer = await s.commands.downloadRows(
    s.caller(),
    {
      importId,
      planRevision: plan?.revision ?? 0,
      ...(group !== undefined && { group }),
    },
    {
      record: async ({ facts }) => {
        audited.push(facts);
        await Promise.resolve();
      },
    },
  );

  if (answer.outcome === "refused") {
    throw new Error(answer.code);
  }

  return answer.stream;
};

export const reasonsIn = async (stream: ReadableStream) => {
  const cells = inspect(
    Buffer.from(await new Response(stream).arrayBuffer()),
  ).cells();

  const reasons: [string | undefined, string | undefined][] = [];

  for (let row = 2; cells.has(`A${row}`); row += 1) {
    reasons.push([cells.get(`A${row}`)?.value, cells.get(`E${row}`)?.value]);
  }

  return reasons;
};

export const requestOf = async (world: World, tenantId = world.A) => {
  const requests = await world.work.requests();
  const own = requests.find(({ tenant_id: owner }) => owner === tenantId);

  if (own === undefined) {
    throw new Error("The ministry has no stored request.");
  }

  return own.id;
};

export const expire = async (
  world: World,
  limits?: Parameters<typeof expireHeldRows>[2],
) =>
  await expireHeldRows(
    clientOf(world.work),
    { tenantId: world.A, requestId: await requestOf(world) },
    limits,
  );

export const statesOf = async (world: World, importId: string) =>
  (await world.heldRows(importId)).map(
    ({ plan_revision: plan, row_number: row, state }) => [plan, row, state],
  );

export function describeHeldExpiry(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
    });

    const endsIn = async (importId: string, milliseconds: number) =>
      await endReviewIn(world, importId, milliseconds);

    it.each([true, false])(
      "preserves the held row deadline when staff resume the other rows (expiry already recorded: %s)",
      async (expired) => {
        const s = await stoppedWithHeld(world);
        const deadline = await endsIn(s.id, expired ? -HOUR : HOUR);
        const { reversalDeadline, ...before } = await viewOf(s, s.id);
        expect(reversalDeadline).not.toBeNull();
        expect(before).toMatchObject({
          status: { code: "needs_attention" },
          reviewDeadline: deadline,
        });

        if (expired) {
          await expect(expire(world)).resolves.toMatchObject({ expired: 1 });
        }

        await resumeRemaining(s);
        await s.drain();
        const final = await viewOf(s, s.id);

        expect(final).toMatchObject({
          status: { code: "needs_attention" },
          reviewDeadline: expired ? null : deadline,
          reversalDeadline,
          notReviewedInTime: expired ? 1 : 0,
        });
        expect(final.summary).toMatchObject([
          { code: "added", count: 102 },
          { code: "not_added", count: 0 },
          { code: expired ? "left_out" : "held", count: 1 },
        ]);
        await expect(expire(world)).resolves.toMatchObject({ expired: 0 });
      },
    );

    it("shows the review deadline while rows are held, and leaves nothing out before it", async () => {
      const s = await finishedWithHeld(world);
      const deadline = await endsIn(s.id, HOUR);
      const before = await world.recorded();

      await expect(expire(world)).resolves.toEqual({
        expired: 0,
        finished: true,
      });
      await expect(world.recorded()).resolves.toEqual(before);
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        status: { code: "needs_attention", label: "Needs attention" },
        summary: [
          { code: "added", count: 2 },
          { code: "not_added", count: 0 },
          { code: "left_out", count: 1 },
          { code: "held", count: 2 },
        ],
        reviewDeadline: deadline,
        reviewEnded: false,
        notReviewedInTime: 0,
      });
      expect(deadline).toContain("Indochina Time");
    });

    it("says that the review time ended before any row was moved", async () => {
      const s = await finishedWithHeld(world);
      const deadline = await endsIn(s.id, -1000);

      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        status: { code: "needs_attention" },
        reviewDeadline: deadline,
        reviewEnded: true,
        notReviewedInTime: 0,
        groups: expect.arrayContaining([
          { group: "held", label: "Held for review", rows: 2 },
        ]) as unknown,
      });
    });

    it("leaves out every row that is still held once, and keeps the plan and every total", async () => {
      const s = await finishedWithHeld(world);
      await endsIn(s.id, -1000);
      const plan = await readImport(s, s.id);
      const outcomes = await world.outcomes(s.id);

      await expect(expire(world)).resolves.toEqual({
        expired: 2,
        finished: true,
      });

      const view = await viewOf(s, s.id);

      expect(view).toMatchObject({
        status: { code: "needs_attention" },
        revision: plan.revision,
        plan: { revision: 1, rows: 5, new: 2 },
        summary: [
          { code: "added", count: 2 },
          { code: "not_added", count: 0 },
          { code: "left_out", count: 3 },
        ],
        reviewDeadline: null,
        reviewEnded: false,
        notReviewedInTime: 2,
      });
      expect(view.summary.reduce((sum, { count }) => sum + count, 0)).toBe(5);
      expect(view.groups.reduce((sum, { rows }) => sum + rows, 0)).toBe(5);
      expect(
        view.groups.filter(({ rows }) => rows > 0).map(({ group }) => group),
      ).toEqual(["new", "left_out"]);
      await expect(listedOf(s, s.id)).resolves.toMatchObject({
        status: { code: "needs_attention" },
        rows: 5,
        outcomes: view.summary,
      });
      await expect(world.outcomes(s.id)).resolves.toEqual(outcomes);
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "expired"],
        [1, 5, "expired"],
      ]);

      const after = await world.recorded();
      await expect(expire(world)).resolves.toEqual({
        expired: 0,
        finished: true,
      });
      await expect(world.recorded()).resolves.toEqual(after);
    });

    it("gives each left-out row its own reason, on the import and in the workbook", async () => {
      const s = await finishedWithHeld(world);
      const audited: SafeFacts[] = [];
      await endsIn(s.id, -1000);

      await expect(
        reasonsIn(await openDownload(s, s.id, audited)),
      ).resolves.toEqual([
        ["Gone4x", "Left out"],
        ["Held3x", "Held for review"],
        ["Held5x", "Held for review"],
      ]);

      await expire(world);

      await expect(listedIn(s, s.id, "held")).resolves.toMatchObject({
        rows: [],
        notOpen: undefined,
      });

      const { rows, notOpen } = await listedIn(s, s.id, "left_out");

      expect(
        rows.map(({ row, group, notice, match, reason }) => [
          row,
          group,
          notice,
          match,
          reason,
        ]),
      ).toEqual([
        [3, "left_out", EXPIRED_WORDS, undefined, undefined],
        [5, "left_out", EXPIRED_WORDS, undefined, undefined],
      ]);
      expect(notOpen?.rows).toBe(1);
      await expect(
        reasonsIn(await openDownload(s, s.id, audited)),
      ).resolves.toEqual([
        ["Held3x", EXPIRED_WORDS],
        ["Gone4x", "Left out"],
        ["Held5x", EXPIRED_WORDS],
      ]);
      expect(audited).toEqual([
        { rowCount: 3, heldCount: 2, planRevision: 1 },
        { rowCount: 3, heldCount: 0, planRevision: 1 },
      ]);
    });

    it("explains expired rows to a View-only reader without showing file or match details", async () => {
      const s = await finishedWithHeld(world);
      await endsIn(s.id, -1000);
      await expire(world);

      const reader = stage(world, ["imports.view"]);
      await world.limitAssignment(world.A, ["imports.view"]);

      const answer = await reader.queries.readRows(
        reader.caller(),
        { importId: s.id, planRevision: 1, group: "left_out" },
        { hidden: true },
      );

      if (answer.outcome === "refused") {
        throw new Error(answer.code);
      }

      expect(
        answer.rows.map(({ row, notice, cells, match, reason }) => [
          row,
          notice,
          cells,
          match,
          reason,
        ]),
      ).toEqual([
        [3, EXPIRED_WORDS, undefined, undefined, undefined],
        [5, EXPIRED_WORDS, undefined, undefined, undefined],
      ]);
    });

    it("says the same for every reason a row can be held", async () => {
      const s = await finishedWithHeld(
        world,
        ["Filled", "Filled", "Filled", "Fresh"],
        (people) => {
          people.hide("Filled2x");
          people.joinStaff("Filled3x");
          people.markDeceased("Filled4x");
        },
      );

      await endsIn(s.id, -1000);
      await expire(world);

      const { rows } = await listedIn(s, s.id, "left_out");
      const told = rows.map(({ row: _, cells: __, ...rest }) => rest);
      expect(told).toHaveLength(3);
      expect(told[1]).toEqual(told[0]);
      expect(told[2]).toEqual(told[0]);
      expect(told[0]).toMatchObject({ notice: EXPIRED_WORDS });
    });

    it("moves a bounded number of rows at a time, and goes on after it was cut off", async () => {
      const s = await finishedWithHeld(world, [
        "Fresh",
        "Held",
        "Held",
        "Held",
        "Held",
        "Held",
      ]);

      await endsIn(s.id, -1000);

      await expect(
        expire(world, { rowsAtOnce: 2, batches: 2 }),
      ).resolves.toEqual({ expired: 4, finished: false });
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        summary: [
          { code: "added", count: 1 },
          { code: "not_added", count: 0 },
          { code: "left_out", count: 4 },
          { code: "held", count: 1 },
        ],
        reviewEnded: true,
        notReviewedInTime: 4,
      });
      await expect(
        expire(world, { rowsAtOnce: 2, batches: 2 }),
      ).resolves.toEqual({ expired: 1, finished: true });
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        reviewDeadline: null,
        notReviewedInTime: 5,
      });
    });

    it("leaves a reviewed row alone and doesn't count it", async () => {
      const s = await finishedWithHeld(world);
      giveLevel(s);
      await expect(leaveOutRow(s, s.id, 3)).resolves.toMatchObject({
        outcome: "recorded",
      });
      await endsIn(s.id, -1000);

      await expect(expire(world)).resolves.toEqual({
        expired: 1,
        finished: true,
      });
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "reviewed"],
        [1, 5, "expired"],
      ]);
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        notReviewedInTime: 1,
      });
    });

    it("counts only still-held rows across gaps and earlier review decisions", async () => {
      const s = await finishedWithHeld(world, [
        "Fresh",
        "Held",
        "Gone",
        "Held",
        "Held",
        "Held",
      ]);

      giveLevel(s);
      await expect(leaveOutRow(s, s.id, 5)).resolves.toMatchObject({
        outcome: "recorded",
      });
      await endsIn(s.id, -1000);

      const batch = () => expire(world, { rowsAtOnce: 2, batches: 1 });
      await expect(batch()).resolves.toEqual({ expired: 2, finished: false });
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "expired"],
        [1, 5, "reviewed"],
        [1, 6, "expired"],
        [1, 7, "held"],
      ]);
      await expect(batch()).resolves.toMatchObject({ expired: 1 });
      await expect(batch()).resolves.toEqual({ expired: 0, finished: true });
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        notReviewedInTime: 3,
      });
    });

    it("moves only the rows of the plan that was confirmed", async () => {
      const s = stage(world);
      knownPeople(s);
      const first = await toReview(s, fileOf(KINDS_WITH_HELD), 1);
      await checkRows(s, target(first));

      await confirmAndRun(s, first.id);
      await expect(viewOf(s, first.id)).resolves.toMatchObject({
        status: { code: "needs_attention" },
      });
      await endsIn(first.id, -1000);

      await expect(expire(world)).resolves.toEqual({
        expired: 2,
        finished: true,
      });
      await expect(statesOf(world, first.id)).resolves.toEqual([
        [1, 3, "held"],
        [1, 5, "held"],
        [2, 3, "expired"],
        [2, 5, "expired"],
      ]);
    });

    it("gives no deadline to an import that is prepared, waits, runs or was canceled", async () => {
      const without = { reviewDeadline: null, reviewEnded: false };
      const s = stage(world);
      knownPeople(s);
      const draft = await toReview(s, fileOf(KINDS_WITH_HELD), 1);
      await expect(viewOf(s, draft.id)).resolves.toMatchObject({
        status: { code: "ready_to_review" },
        ...without,
      });

      const running = await confirmedImport(
        world,
        fileOf(KINDS_WITH_HELD),
        1,
        (prepared) => {
          knownPeople(prepared);
        },
      );

      await expect(viewOf(s, running.id)).resolves.toMatchObject({
        status: { code: "importing" },
        ...without,
      });

      await expect(pressConfirm(s, draft.id)).resolves.toMatchObject({
        outcome: "recorded",
      });
      await expect(viewOf(s, draft.id)).resolves.toMatchObject({
        status: { code: "waiting_to_start" },
        ...without,
      });

      await s.commands.end(s.caller(), {
        operationId: randomUUID(),
        importId: draft.id,
        wish: "cancel",
      });
      await world.finishAt(draft.id, new Date(Date.now() - 2 * REVIEW_TIME));
      await expect(viewOf(s, draft.id)).resolves.toMatchObject({
        status: { code: "stopped" },
        ...without,
      });

      const before = await world.recorded();
      await expect(expire(world)).resolves.toEqual({
        expired: 0,
        finished: true,
      });
      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("gives the same totals to everyone who may open the import", async () => {
      const s = await finishedWithHeld(world);
      await endsIn(s.id, -1000);

      const totals = async (keys?: readonly DataToolsKey[]) => {
        const reader = stage(world, keys);
        const view = await viewOf(reader, s.id);
        const listed = await listedOf(reader, s.id);

        return [
          view.summary,
          view.groups,
          view.reviewDeadline,
          view.reviewEnded,
          view.notReviewedInTime,
          listed?.outcomes,
        ];
      };

      const seen = async () => {
        const everything = await totals();
        await expect(totals(["imports.view"])).resolves.toEqual(everything);
        await expect(
          totals(["imports.view", "imports.prepare"]),
        ).resolves.toEqual(everything);

        return everything;
      };

      const before = await seen();
      await expire(world);
      await expect(seen()).resolves.not.toEqual(before);
    });

    it("moves nothing for a request that is unknown or of another ministry", async () => {
      const s = await finishedWithHeld(world);
      await endsIn(s.id, -1000);

      const requestId = await requestOf(world);
      const before = await world.recorded();

      for (const asked of [
        { tenantId: world.B, requestId },
        { tenantId: world.A, requestId: randomUUID() },
      ]) {
        await expect(
          expireHeldRows(clientOf(world.work), asked),
        ).rejects.toThrow("held_row_expiry_failed");
      }

      await expect(world.recorded()).resolves.toEqual(before);
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "held"],
        [1, 5, "held"],
      ]);
    });

    it("stops a download that started before the rows were moved", async () => {
      const s = await finishedWithHeld(world);
      await endsIn(s.id, -1000);
      const stream = await openDownload(s, s.id);
      await expire(world);

      await expect(new Response(stream).arrayBuffer()).rejects.toThrow(
        "changed_elsewhere",
      );
    });
  });
}
