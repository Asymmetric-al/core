import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { openImportReview } from "../../../../packages/api/src/identity/tenant-guard";
import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { clientOf } from "../issue-2547/harness";
import { change as changeSwitch } from "../issue-2552/harness";
import {
  MATCHES,
  PEOPLE_FIELDS,
  pressConfirm,
  readImport,
  stage,
  target,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { confirmedImport, failingOnce } from "../issue-2557/job-scenarios";
import type { Confirmed } from "../issue-2557/job-scenarios";
import {
  fileOf,
  knownPeople,
  NOW_VALUE,
  personName,
  recordIdOf,
} from "../issue-2561/people";
import type { KindName } from "../issue-2561/people";
import {
  confirmAndRun,
  endReviewIn,
  EXPIRED_WORDS,
  expire,
  finishedWithHeld,
  KINDS_WITH_HELD,
  listedIn,
  listedOf,
  openDownload,
  reasonsIn,
  resumeRemaining,
  REVIEW_TIME,
  statesOf,
  stoppedWithHeld,
  viewOf,
} from "./expiry-scenarios";
import {
  giveLevel,
  leaveOutRow,
  LEFT_OUT_WORDS,
  listHeld,
} from "./held-review";

export const NOTHING_TO_REVIEW = {
  outcome: "found",
  rows: [],
  nextAfterRow: null,
};

const RECORDED = { outcome: "recorded" };
const refused = (code: string) => ({ outcome: "refused", code });

const shownRow = (row: number) => {
  const name = personName("Held", row);
  const previewId: unknown = expect.stringMatching(/^[a-f0-9]{64}$/u);

  return {
    row,
    choices: ["bring_in", "leave_out"],
    notes: [],
    replaces: 0,
    previewId,
    changes: [
      {
        label: "Email",
        now: NOW_VALUE,
        inYourFile: `${name.toLowerCase()}@file.example.org`,
        result: `${name.toLowerCase()}@asym.example.org`,
        note: "Will be added beside what is in Asym now.",
      },
    ],
    cells: [
      { column: 1, label: "First name", value: name },
      { column: 2, label: "Last name", value: "Reyes" },
      {
        column: 3,
        label: "Email",
        value: `${name.toLowerCase()}@file.example.org`,
      },
    ],
    person: {
      label: `Person ${recordIdOf(name).slice(0, 8)}`,
      now: [
        { label: "First name", value: null },
        { label: "Last name", value: null },
        { label: "Email", value: NOW_VALUE },
      ],
    },
  };
};

const rowsOf = async (...asked: Parameters<typeof listHeld>) => {
  const page = await listHeld(...asked);

  if (page.outcome === "refused") {
    throw new Error(page.code);
  }

  return page.rows.map(({ row }) => row);
};

const total = (counted: readonly { count?: number; rows?: number }[]) =>
  counted.reduce((sum, { count = 0, rows = 0 }) => sum + count + rows, 0);

const besideTheImport = async (s: Confirmed) =>
  structuredClone({
    added: [...s.people],
    people: [...s.crm.people],
    asked: [...s.crm.asked, ...s.asked],
    sent: s.crm.outbox,
    filed: s.filed,
    events: s.box.events,
    requests: await s.world.work.requests(),
    outcomes: await s.world.outcomes(s.id),
  });

export function describeHeldReview(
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

    const setting = async (kinds?: readonly KindName[]) => {
      const s = await finishedWithHeld(world, kinds);
      const people = knownPeople(s);
      giveLevel(s);

      return { s, people };
    };

    const seatReviewer = async (s: Stage, name: string) => {
      const sitDown = await s.seat(name);
      giveLevel(s);

      return sitDown;
    };

    it("offers each held row to a person with Manage who sees its match, with the name and the values of today", async () => {
      const { s, people } = await setting();
      expect(await viewOf(s, s.id)).toMatchObject({ reviewsHeld: true });
      await expect(listHeld(s, s.id)).resolves.toStrictEqual({
        outcome: "found",
        rows: [shownRow(3), shownRow(5)],
        nextAfterRow: null,
      });
      await expect(
        listHeld(s, s.id, { changes: { afterRow: 3 } }),
      ).resolves.toMatchObject({ rows: [{ row: 5 }] });

      people.hide("Held3x", {
        sight: "seen",
        label: "Grace Field",
        now: [
          { field: "email", value: "grace@example.org" },
          { field: "email", value: "field@example.org" },
          { field: "last_name", value: "Field" },
          { field: "phone", value: "+66 80 000 0000" },
        ],
        doNotContact: true,
      });
      await expect(listHeld(s, s.id)).resolves.toMatchObject({
        rows: [
          {
            row: 3,
            person: {
              label: "Grace Field",
              now: [
                { label: "First name", value: null },
                { label: "Last name", value: "Field" },
                {
                  label: "Email",
                  value: "grace@example.org, field@example.org",
                },
              ],
              note: "This person asked not to be contacted. That stays as it is.",
            },
          },
          { row: 5 },
        ],
      });
    });

    it("lets the person who prepared the import review a row once they see the person", async () => {
      const { s, people } = await setting();
      people.hide("Held3x");
      people.hide("Held5x");
      await expect(rowsOf(s, s.id)).resolves.toEqual([]);

      people.show("Held3x");
      await expect(rowsOf(s, s.id)).resolves.toEqual([3]);
      await expect(leaveOutRow(s, s.id, 3)).resolves.toMatchObject(RECORDED);
    });

    it("gives a person who sees no match the answer of an import without held rows", async () => {
      const { s, people } = await setting();
      const seen = await viewOf(s, s.id);
      people.hide("Held3x");
      people.hide("Held5x", { sight: "alias", alias: "Protected 7" });

      const without = await finishedWithHeld(world, ["Fresh", "Gone"]);
      giveLevel(without);

      for (const hidden of [false, true]) {
        await expect(
          listHeld(without, without.id, { hidden }),
        ).resolves.toStrictEqual(NOTHING_TO_REVIEW);
        await expect(listHeld(s, s.id, { hidden })).resolves.toStrictEqual(
          NOTHING_TO_REVIEW,
        );
      }

      await expect(viewOf(s, s.id)).resolves.toStrictEqual(seen);
    });

    it("counts a page in the rows a person sees, and gives a next page only when there is one", async () => {
      const kinds = Array.from({ length: 102 }, (_, index) =>
        index === 0 ? ("Fresh" as const) : ("Held" as const),
      );

      const { s, people } = await setting(kinds);
      const all = Array.from({ length: 101 }, (_, index) => index + 3);
      const first = await listHeld(s, s.id);

      expect(first).toMatchObject({ outcome: "found", nextAfterRow: 102 });
      await expect(rowsOf(s, s.id)).resolves.toEqual(all.slice(0, 100));
      await expect(
        listHeld(s, s.id, { changes: { afterRow: 102 } }),
      ).resolves.toStrictEqual({
        outcome: "found",
        rows: [shownRow(103)],
        nextAfterRow: null,
      });

      people.hide("Held103x");
      await expect(listHeld(s, s.id)).resolves.toMatchObject({
        nextAfterRow: null,
      });
      await expect(rowsOf(s, s.id)).resolves.toEqual(all.slice(0, 100));

      people.show("Held103x");
      people.hide("Held4x");
      await expect(rowsOf(s, s.id)).resolves.toEqual(
        all.filter((row) => row !== 4),
      );
    });

    it("goes on after more than a thousand rows that a person doesn't see", async () => {
      const { s, people } = await setting([
        "Fresh",
        ...Array.from({ length: 1002 }, () => "Held" as const),
      ]);

      for (let row = 3; row < 1004; row += 1) {
        people.hide(`Held${row}x`);
      }

      await expect(listHeld(s, s.id)).resolves.toStrictEqual({
        outcome: "found",
        rows: [shownRow(1004)],
        nextAfterRow: null,
      });
      await expect(leaveOutRow(s, s.id, 1004)).resolves.toMatchObject(RECORDED);
      await expect(listHeld(s, s.id)).resolves.toStrictEqual(NOTHING_TO_REVIEW);
    });

    it("stops a download when a held row is left out and the last page is full", async () => {
      const { s } = await setting([
        "Fresh",
        "Held",
        ...Array.from({ length: 1000 }, () => "Gone" as const),
      ]);

      const stream = await openDownload(s, s.id, [], "left_out");
      await expect(leaveOutRow(s, s.id, 3)).resolves.toMatchObject(RECORDED);
      await expect(new Response(stream).arrayBuffer()).rejects.toThrow(
        "changed_elsewhere",
      );
      await expect(
        reasonsIn(await openDownload(s, s.id, [], "left_out")),
      ).resolves.toHaveLength(1001);
    });

    it("refuses a person without Manage, and offers them nothing", async () => {
      const { s } = await setting();
      const before = await world.recorded();

      const without: readonly (readonly DataToolsKey[])[] = [
        ["imports.view"],
        ["imports.view", "imports.prepare"],
        [],
      ];

      for (const keys of without) {
        const reader = stage(world, keys);
        knownPeople(reader);

        if (keys.length === 0) {
          giveLevel(reader, "view");
        }

        const asked = keys.join(" and ");
        await expect(listHeld(reader, s.id), asked).resolves.toEqual(
          refused("access_refused"),
        );
        await expect(leaveOutRow(reader, s.id, 3), asked).resolves.toEqual(
          refused("access_refused"),
        );
        await expect(viewOf(reader, s.id), asked).resolves.not.toHaveProperty(
          "reviewsHeld",
        );
      }

      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("leaves a column that is closed to the person out on both sides", async () => {
      const closed = {
        key: "no_mail",
        label: "No mail",
        cardinality: "single",
        kind: "restriction",
        required: false,
      } as const;

      const s = stage(world);
      knownPeople(s);
      s.offer([...PEOPLE_FIELDS, closed]);

      const [header = "", ...lines] = fileOf(["Fresh", "Held"]).split("\n");

      const { id } = await toReview(
        s,
        [`${header},Wishes`, ...lines.map((line) => `${line},yes`)].join("\n"),
        1,
        [...MATCHES, { column: 5, field: closed.key }],
      );

      await confirmAndRun(s, id);
      giveLevel(s);

      s.answers.sight = () => ({
        sight: "seen",
        label: "Grace Field",
        now: [{ field: closed.key, value: "no" }],
      });

      const both = async () => {
        const page = await listHeld(s, id);

        if (page.outcome === "refused") {
          throw new Error(page.code);
        }

        return page.rows.map(({ cells, person }) => ({
          file: cells.map(({ label, value }) => [label, value]),
          now: person.now.map(({ label, value }) => [label, value]),
        }));
      };

      const file = [
        ["First name", "Held3x"],
        ["Last name", "Reyes"],
        ["Email", "held3x@file.example.org"],
      ];

      const now = file.map(([label]) => [label, null]);

      await expect(both()).resolves.toEqual([
        {
          file: [...file, ["No mail", "yes"]],
          now: [...now, ["No mail", "no"]],
        },
      ]);

      s.answers.mayEdit = (field) => field !== closed.key;
      await expect(both()).resolves.toEqual([{ file, now }]);
    });

    it("leaves a row out once, moves its count with it and changes nobody", async () => {
      const { s, people } = await setting();
      const before = await viewOf(s, s.id);
      const beside = await besideTheImport(s);

      await expect(leaveOutRow(s, s.id, 3)).resolves.toMatchObject({
        ...RECORDED,
        import: { id: s.id, revision: before.revision },
      });

      const view = await viewOf(s, s.id);

      expect(view).toMatchObject({
        status: { code: "needs_attention", label: "Needs attention" },
        revision: before.revision,
        summary: [
          { code: "added", count: 2 },
          { code: "not_added", count: 0 },
          { code: "left_out", count: 2 },
          { code: "held", count: 1 },
        ],
        leftOutInReview: 1,
        notReviewedInTime: 0,
        reviewDeadline: before.reviewDeadline,
        reviewEnded: false,
        reviewsHeld: true,
      });
      expect(before).toMatchObject({ leftOutInReview: 0 });
      expect(total(view.summary)).toBe(5);
      expect(total(view.groups)).toBe(5);
      await expect(listedOf(s, s.id)).resolves.toMatchObject({
        status: { code: "needs_attention" },
        rows: 5,
        outcomes: view.summary,
      });
      await expect(rowsOf(s, s.id)).resolves.toEqual([5]);
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "reviewed"],
        [1, 5, "held"],
      ]);
      await expect(besideTheImport(s)).resolves.toEqual(beside);

      people.hide("Held3x");
      people.hide("Held5x");
      await expect(viewOf(s, s.id)).resolves.toStrictEqual(view);
    });

    it("tells a person with View how many rows were reviewed", async () => {
      const { s } = await setting();
      await expect(leaveOutRow(s, s.id, 3)).resolves.toMatchObject(RECORDED);
      const { summary } = await viewOf(s, s.id);
      const reader = stage(world, ["imports.view"]);

      await expect(viewOf(reader, s.id)).resolves.toMatchObject({
        summary,
        leftOutInReview: 1,
        notReviewedInTime: 0,
      });
    });

    it("gives the same person the first result again for the same row, and stores it once", async () => {
      const { s } = await setting();
      const operationId = randomUUID();
      await expect(
        leaveOutRow(s, s.id, 3, { changes: { operationId } }),
      ).resolves.toMatchObject(RECORDED);

      const stored = await world.recorded();

      const askAgain = async () => {
        for (const repeated of [operationId, randomUUID()]) {
          await expect(
            leaveOutRow(s, s.id, 3, { changes: { operationId: repeated } }),
          ).resolves.toMatchObject({
            outcome: "existing",
            import: { id: s.id },
          });
        }
      };

      await askAgain();
      await expect(
        leaveOutRow(s, s.id, 5, { changes: { operationId } }),
      ).resolves.toEqual(refused("request_refused"));
      await expect(world.recorded()).resolves.toEqual(stored);

      await endReviewIn(world, s.id, -1000);
      await askAgain();

      const first = world.assignmentOf(world.A).userId;
      await seatReviewer(s, "Ada Moss");
      await expect(leaveOutRow(s, s.id, 3)).resolves.toEqual(
        refused("held_row_already_reviewed"),
      );
      await expect(world.heldReviews(s.id)).resolves.toMatchObject([
        {
          plan_revision: 1,
          row_number: 3,
          operation_id: operationId,
          actor_id: first,
          decision: "leave_out",
          outcome: "left_out",
        },
      ]);
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        leftOutInReview: 1,
      });
    });

    it("lets one of two people decide about a row", async () => {
      const { s } = await setting();
      const first = s.caller();
      await seatReviewer(s, "Ada Moss");
      const second = s.caller();

      const answers = await Promise.all(
        [first, second].map(
          async (by) => await leaveOutRow(s, s.id, 3, { by }),
        ),
      );

      expect(answers).toMatchObject([
        RECORDED,
        refused("held_row_already_reviewed"),
      ]);
      await expect(world.heldReviews(s.id)).resolves.toMatchObject([
        { row_number: 3, actor_id: first.assignment.userId },
      ]);
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        leftOutInReview: 1,
      });
    });

    it("gives one answer for each row it may not show, whatever became of it, and writes nothing", async () => {
      const { s, people } = await setting([
        "Fresh",
        "Held",
        "Fresh",
        "Held",
        "Held",
        "Fresh",
      ]);

      const other = await finishedWithHeld(world, [
        "Fresh",
        "Fresh",
        "Fresh",
        "Fresh",
        "Fresh",
        "Held",
      ]);

      await expect(statesOf(world, other.id)).resolves.toEqual([
        [1, 7, "held"],
      ]);
      await expect(leaveOutRow(s, s.id, 5)).resolves.toMatchObject(RECORDED);
      people.hide("Held3x", { sight: "alias", alias: "Protected 7" });
      people.hide("Held5x");
      people.hide("Held6x");
      const before = await world.recorded();

      const askForEach = async () => {
        for (const row of [99, 2, 7, 3, 5, 6]) {
          await expect(
            leaveOutRow(s, s.id, row),
            `row ${row}`,
          ).resolves.toEqual(refused("held_row_not_found"));
        }
      };

      await askForEach();

      giveLevel(s, "manage", world.B);

      for (const [importId, by] of [
        [randomUUID(), s.caller()],
        [s.id, s.caller(world.B)],
      ] as const) {
        await expect(leaveOutRow(s, importId, 3, { by })).resolves.toEqual(
          refused("import_not_found"),
        );
        await expect(listHeld(s, importId, { by })).resolves.toEqual(
          refused("import_not_found"),
        );
      }

      await expect(world.recorded()).resolves.toEqual(before);

      await endReviewIn(world, s.id, -1000);
      await askForEach();
      await expire(world);
      await askForEach();
    });

    it("refuses a review after its date, also before the expiry step ran", async () => {
      const { s } = await setting();
      await endReviewIn(world, s.id, -1000);
      const before = await world.recorded();
      const view = await viewOf(s, s.id);

      expect(view).toMatchObject({ reviewEnded: true, leftOutInReview: 0 });
      expect(view).not.toHaveProperty("reviewsHeld");
      await expect(listHeld(s, s.id)).resolves.toStrictEqual(NOTHING_TO_REVIEW);
      await expect(leaveOutRow(s, s.id, 3)).resolves.toEqual(
        refused("not_reviewed_in_time"),
      );
      await expect(world.recorded()).resolves.toEqual(before);

      await expect(expire(world)).resolves.toMatchObject({ expired: 2 });
      await expect(leaveOutRow(s, s.id, 3)).resolves.toEqual(
        refused("not_reviewed_in_time"),
      );
      await expect(world.heldReviews(s.id)).resolves.toEqual([]);

      const { rows } = await listedIn(s, s.id, "left_out");

      expect(rows.map(({ row, notice }) => [row, notice])).toEqual([
        [3, EXPIRED_WORDS],
        [5, EXPIRED_WORDS],
      ]);
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        leftOutInReview: 0,
        notReviewedInTime: 2,
      });
    });

    it("keeps a reviewed row out of the expiry step, and asks nobody after the last row", async () => {
      const { s } = await setting();
      await leaveOutRow(s, s.id, 3);
      await endReviewIn(world, s.id, -1000);
      await expect(expire(world)).resolves.toEqual({
        expired: 1,
        finished: true,
      });
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "reviewed"],
        [1, 5, "expired"],
      ]);
      const mixed = await viewOf(s, s.id);
      expect(mixed).toMatchObject({
        status: { code: "needs_attention" },
        leftOutInReview: 1,
        notReviewedInTime: 1,
        reviewDeadline: null,
      });
      expect(total(mixed.summary)).toBe(5);

      const { s: later } = await setting();
      await leaveOutRow(later, later.id, 3);
      await leaveOutRow(later, later.id, 5);
      const reviewed = await viewOf(later, later.id);

      expect(reviewed).toMatchObject({
        status: { code: "needs_attention" },
        summary: [
          { code: "added", count: 2 },
          { code: "not_added", count: 0 },
          { code: "left_out", count: 3 },
        ],
        leftOutInReview: 2,
        notReviewedInTime: 0,
        reviewDeadline: null,
        reviewEnded: false,
      });
      expect(reviewed).not.toHaveProperty("reviewsHeld");
      await expect(listHeld(later, later.id)).resolves.toStrictEqual(
        NOTHING_TO_REVIEW,
      );

      await endReviewIn(world, later.id, -1000);
      const before = await world.recorded();
      await expect(expire(world)).resolves.toMatchObject({ expired: 0 });
      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("takes the ministry, the reviewer and the time from nobody's request", async () => {
      const { s } = await setting();
      const began = Date.now();
      const claimed = "2020-01-01T00:00:00.000Z";

      await expect(
        leaveOutRow(s, s.id, 3, {
          changes: {
            tenantId: world.B,
            actorId: world.assignmentOf(world.B).userId,
            reviewerId: world.assignmentOf(world.B).userId,
            membershipId: world.assignmentOf(world.B).assignmentId,
            reviewedAt: claimed,
            recordId: recordIdOf("Held5x"),
          },
        }),
      ).resolves.toMatchObject(RECORDED);

      const [stored] = await world.heldReviews(s.id);
      expect(stored).toMatchObject({
        row_number: 3,
        actor_id: world.assignmentOf(world.A).userId,
      });
      expect(Date.parse(stored?.reviewed_at ?? "")).toBeGreaterThan(
        began - 1000,
      );
    });

    it("isn't available while permissions or people can't be read, and keeps the row", async () => {
      const { s } = await setting();
      const before = await world.recorded();
      const down = refused("temporarily_unavailable");

      const bothAre = async (
        reviewer: Parameters<typeof listHeld>[0],
        what: string,
      ) => {
        await expect(listHeld(reviewer, s.id), what).resolves.toEqual(down);
        await expect(leaveOutRow(reviewer, s.id, 3), what).resolves.toEqual(
          down,
        );
      };

      const owned = (changes: Partial<Stage["owners"]>) => ({
        caller: s.caller,
        ports: { ...s.ports, owners: { ...s.owners, ...changes } },
      });

      await bothAre(
        owned({
          sightOf: async () =>
            await Promise.reject(new Error(recordIdOf("Held3x"))),
        }),
        "an owner that fails",
      );
      await bothAre(
        owned({ sightOf: async () => await Promise.resolve([]) }),
        "an owner that answers for nobody",
      );
      await bothAre(
        { caller: s.caller, ports: { ...s.ports, owners: undefined } },
        "no owner",
      );

      const without = (command: string) => ({
        caller: s.caller,
        ports: {
          ...s.ports,
          openReview: ((person) =>
            openImportReview(
              person,
              clientOf(failingOnce(world.work, command, "before")),
            )) satisfies Stage["ports"]["openReview"],
        },
      });

      await bothAre(without("read_held_import_rows"), "no list");
      await expect(
        leaveOutRow(without("leave_out_held_import_row"), s.id, 3),
      ).resolves.toEqual(down);

      for (const state of ["unavailable", "absent"] as const) {
        s.permissions.setState(state);
        await bothAre(s, `permissions that are ${state}`);
      }

      s.permissions.setState("present");
      await expect(world.recorded()).resolves.toEqual(before);
      await expect(rowsOf(s, s.id)).resolves.toEqual([3, 5]);
    });

    it("names each reviewer once in the history, and says on the row and in the workbook who left it out", async () => {
      const { s } = await setting([
        "Fresh",
        "Held",
        "Held",
        "Held",
        "Held",
        "Held",
        "Gone",
      ]);

      const ada = await seatReviewer(s, "Ada Moss");
      const ben = await seatReviewer(s, "Ben Okoro");

      for (const [row, sitDown] of [
        [3, ada],
        [4, ben],
        [5, ada],
        [6, ben],
      ] as const) {
        sitDown();
        await expect(leaveOutRow(s, s.id, row)).resolves.toMatchObject(
          RECORDED,
        );
      }

      const { history } = await viewOf(s, s.id);
      const lines = history.map(({ did }) => did);
      expect(lines.slice(0, 2)).toEqual([
        "Left out held rows",
        "Left out held rows",
      ]);
      expect(lines.filter((did) => did === "Left out held rows")).toHaveLength(
        2,
      );
      expect(lines).toContain("Confirmed the import");
      expect(history.slice(0, 2).map(({ who }) => who)).toEqual([
        "Ben Okoro",
        "Ada Moss",
      ]);

      const stored = await world.heldReviews(s.id);
      const [last] = history;
      expect(Object.keys(last ?? {}).sort()).toEqual([
        "at",
        "did",
        "revision",
        "when",
        "who",
      ]);
      expect(Date.parse(last?.at ?? "")).toBe(
        Date.parse(stored.at(-1)?.reviewed_at ?? ""),
      );

      const { rows } = await listedIn(s, s.id, "left_out");
      expect(rows.map(({ row, notice }) => [row, notice])).toEqual(
        [3, 4, 5, 6].map((row) => [row, LEFT_OUT_WORDS]),
      );
      await expect(reasonsIn(await openDownload(s, s.id))).resolves.toEqual([
        ...[3, 4, 5, 6].map((row) => [personName("Held", row), LEFT_OUT_WORDS]),
        ["Gone8x", "Left out"],
        ["Held7x", "Held for review"],
      ]);
    });

    it("keeps the newest two hundred reviewers in the history", async () => {
      const rows = Array.from({ length: 202 }, (_, index) => index + 3);

      const { s } = await setting([
        "Fresh",
        ...rows.map(() => "Held" as const),
      ]);

      for (const row of rows) {
        await seatReviewer(s, `Reviewer ${row}`);
        await expect(leaveOutRow(s, s.id, row)).resolves.toMatchObject(
          RECORDED,
        );
      }

      const { history } = await viewOf(s, s.id);
      expect(history.map(({ did, who }) => `${who}: ${did}`)).toEqual(
        rows
          .slice(2)
          .reverse()
          .map((row) => `Reviewer ${row}: Left out held rows`),
      );
    });

    it("works on a stopped import, and leaves Resume the revision the page has", async () => {
      const s = await stoppedWithHeld(world);
      giveLevel(s);
      const page = target(await readImport(s, s.id));

      await expect(rowsOf(s, s.id)).resolves.toEqual([104]);
      await expect(leaveOutRow(s, s.id, 104)).resolves.toMatchObject(RECORDED);
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        revision: page.expectedRevision,
        resume: { remaining: 2 },
        reviewDeadline: null,
      });

      await resumeRemaining(s, page);
      await s.drain();
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        status: { code: "needs_attention" },
        summary: [
          { code: "added", count: 102 },
          { code: "not_added", count: 0 },
          { code: "left_out", count: 1 },
        ],
        leftOutInReview: 1,
      });
    });

    it("answers a repeated decision with the first result also after the import went on", async () => {
      const s = await stoppedWithHeld(world);
      giveLevel(s);
      const { revision } = await viewOf(s, s.id);
      const operationId = randomUUID();
      const changes = { operationId };

      const first = await leaveOutRow(s, s.id, 104, { changes });
      expect(first).toMatchObject({
        ...RECORDED,
        import: { id: s.id, revision },
      });

      const askAgain = async () => {
        const later = await viewOf(s, s.id);
        expect(later.revision).toBeGreaterThan(revision);

        for (const repeated of [operationId, randomUUID()]) {
          await expect(
            leaveOutRow(s, s.id, 104, { changes: { operationId: repeated } }),
          ).resolves.toMatchObject({
            outcome: "existing",
            import: { id: s.id, revision },
          });
        }

        await expect(viewOf(s, s.id)).resolves.toStrictEqual(later);
      };

      await resumeRemaining(s);
      await askAgain();
      await s.drain();
      await askAgain();
      await expect(world.heldReviews(s.id)).resolves.toMatchObject([
        { row_number: 104, import_revision: revision },
      ]);
    });

    it("goes on while a stopped import runs again", async () => {
      const s = await stoppedWithHeld(world);
      giveLevel(s);
      await resumeRemaining(s);

      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        status: { code: "importing" },
        reviewsHeld: true,
      });
      await expect(rowsOf(s, s.id)).resolves.toEqual([104]);
      await expect(leaveOutRow(s, s.id, 104)).resolves.toMatchObject(RECORDED);
      await s.drain();
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        status: { code: "needs_attention" },
        leftOutInReview: 1,
        reviewDeadline: null,
      });
    });

    it("offers no review before an import finished, and none when it was canceled", async () => {
      const s = stage(world);
      knownPeople(s);
      giveLevel(s);
      const draft = await toReview(s, fileOf(KINDS_WITH_HELD), 1);

      const isNotOffered = async (importId: string) => {
        await expect(viewOf(s, importId)).resolves.not.toHaveProperty(
          "reviewsHeld",
        );
        await expect(leaveOutRow(s, importId, 3)).resolves.toEqual(
          refused("changed_elsewhere"),
        );
      };

      await isNotOffered(draft.id);
      await expect(listHeld(s, draft.id)).resolves.toEqual(
        refused("changed_elsewhere"),
      );

      const running = await confirmedImport(
        world,
        fileOf(KINDS_WITH_HELD),
        1,
        (prepared) => {
          knownPeople(prepared);
        },
      );

      await isNotOffered(running.id);
      await expect(listHeld(s, running.id)).resolves.toStrictEqual(
        NOTHING_TO_REVIEW,
      );

      await expect(pressConfirm(s, draft.id)).resolves.toMatchObject(RECORDED);
      await isNotOffered(draft.id);
      await s.commands.end(s.caller(), {
        operationId: randomUUID(),
        importId: draft.id,
        wish: "cancel",
      });
      await world.finishAt(draft.id, new Date(Date.now() - 2 * REVIEW_TIME));
      await isNotOffered(draft.id);
      await expect(listHeld(s, draft.id)).resolves.toStrictEqual(
        NOTHING_TO_REVIEW,
      );
      await expect(world.heldReviews(draft.id)).resolves.toEqual([]);
    });

    it("refuses while the kind is switched off, and offers nothing", async () => {
      const { s } = await setting();
      await changeSwitch(world, world.A, "people_import", false);
      const before = await world.recorded();

      await expect(viewOf(s, s.id)).resolves.not.toHaveProperty("reviewsHeld");
      await expect(leaveOutRow(s, s.id, 3)).resolves.toEqual(
        refused("not_switched_on"),
      );
      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("shows no row and takes no decision while values are hidden", async () => {
      const { s } = await setting();
      const before = await world.recorded();

      await expect(listHeld(s, s.id, { hidden: true })).resolves.toStrictEqual({
        ...NOTHING_TO_REVIEW,
        valuesHidden: true,
      });
      await expect(leaveOutRow(s, s.id, 3, { hidden: true })).resolves.toEqual(
        refused("review_hidden"),
      );
      await expect(leaveOutRow(s, s.id, 2, { hidden: true })).resolves.toEqual(
        refused("review_hidden"),
      );
      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("says on every later page that values are hidden, also when no row is left there", async () => {
      const { s } = await setting();

      const pageAfter = async (afterRow: number) =>
        await listHeld(s, s.id, { hidden: true, changes: { afterRow } });

      const hidden = { ...NOTHING_TO_REVIEW, valuesHidden: true };

      await expect(pageAfter(3)).resolves.toStrictEqual(hidden);
      await expect(pageAfter(5)).resolves.toStrictEqual(hidden);

      for (const row of [3, 5]) {
        await expect(leaveOutRow(s, s.id, row)).resolves.toMatchObject(
          RECORDED,
        );
      }

      await expect(pageAfter(0)).resolves.toStrictEqual(NOTHING_TO_REVIEW);
      await expect(pageAfter(3)).resolves.toStrictEqual(hidden);
    });

    it("refuses a request it can't use", async () => {
      const { s } = await setting();
      const before = await world.recorded();
      const unusable = refused("request_refused");

      for (const changes of [
        { planRevision: 0 },
        { afterRow: -1 },
        { importId: "x" },
      ]) {
        await expect(
          listHeld(s, s.id, { changes }),
          JSON.stringify(changes),
        ).resolves.toEqual(unusable);
      }

      for (const changes of [
        { choice: "bring_in" },
        { row: 0 },
        { operationId: "x" },
        { planRevision: null },
      ]) {
        await expect(
          leaveOutRow(s, s.id, 3, { changes }),
          JSON.stringify(changes),
        ).resolves.toEqual(unusable);
      }

      await expect(
        listHeld(s, s.id, { changes: { planRevision: 2 } }),
      ).resolves.toEqual(refused("changed_elsewhere"));
      await expect(
        leaveOutRow(s, s.id, 3, { changes: { planRevision: 2 } }),
      ).resolves.toEqual(refused("changed_elsewhere"));
      await expect(world.recorded()).resolves.toEqual(before);
    });
  });
}
