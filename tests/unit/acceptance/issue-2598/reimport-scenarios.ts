import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, test } from "vitest";

import type { ImportOwners } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import type {
  ReviewGroup,
  RowChoice,
} from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  pressConfirm,
  readImport,
  saved,
  stage,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { recoverImport } from "../issue-2557/job-scenarios";
import { csv, findKnownPeople, knownPeople } from "../issue-2568/known-people";
import { boundSources } from "../issue-2569/people";

const ARCHIVED = "archived_by_import";
const CHANGED = "changed_since_check";

type Row = Readonly<Record<string, string>>;

const ANA = { first_name: "Ana", donor: "D-1", phone: "555-0101" };
const BEN = { first_name: "Ben", donor: "D-2", phone: "555-0102" };
const CARA = { first_name: "Cara", donor: "D-3", phone: "555-0103" };

const FILE = [ANA, BEN, CARA];

const refused = (code: string) => ({ outcome: "refused", code });

export function describeReimport(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;
    let bindings: ReturnType<typeof boundSources>;
    let s: Stage;
    let inAsym: ReturnType<typeof knownPeople>;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      bindings = boundSources();
      s = stage(world, undefined, bindings);
      inAsym = knownPeople(s);
      findKnownPeople(s, inAsym, (name) => name === "Dora");
    });

    const plan = async (rows: readonly Row[]) => {
      const { file, columns } = csv(rows);

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(await toColumns(s, file, 1)),
          columns,
          source: { name: "Sitestacker" },
        }),
      );

      return await checkRows(s, target(confirmed));
    };

    const importJob = (owners?: Partial<ImportOwners>) =>
      createPeopleImportJob({
        owners: { ...s.owners, ...owners },
        sources: bindings.sources,
        access: s.ports.access,
        registry: REGISTRY,
      });

    const run = async (
      importId: string,
      notWritten: readonly string[] = [],
    ) => {
      const confirmed = await pressConfirm(s, importId, {
        notWritten: [...notWritten],
      });

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("Confirm gave no job");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);
      await drain(world.work, importJob(), s.planBox);
    };

    const personIn = (importId: string, row: number) => {
      const id = s.people.get(`${world.A}/import/${importId}/row/${row}`);

      if (id === undefined) {
        throw new Error("The row added nobody");
      }

      return id;
    };

    const importedBefore = async (rows: readonly Row[] = FILE) => {
      const { id } = await plan(rows);
      await run(id);

      return rows.map((_, index) => personIn(id, index + 2));
    };

    const archivedBefore = async () => {
      const [ana = "", ben = "", cara = ""] = await importedBefore();
      s.crm.archive(ana, "import_reversal");
      s.crm.archive(ben, "import_reversal");

      return { ana, ben, cara };
    };

    const again = async (rows: readonly Row[] = FILE) => {
      const people = await archivedBefore();
      const record = await plan(rows);

      return { ...people, id: record.id, record };
    };

    const rowsIn = async (importId: string, group: ReviewGroup) => {
      const { plan: known } = await readImport(s, importId);

      const found = await s.queries.readRows(s.caller(), {
        importId,
        planRevision: known?.revision,
        group,
        afterRow: 0,
      });

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found;
    };

    const decide = async (
      importId: string,
      choice: RowChoice,
      seenRevision?: number,
    ) => {
      const { plan: known, revision } = await readImport(s, importId);

      return await s.commands.decideReason(s.caller(), {
        operationId: randomUUID(),
        importId,
        planRevision: known?.revision,
        seenRevision: seenRevision ?? revision,
        reason: ARCHIVED,
        choice,
      });
    };

    const groupsOf = async (importId: string) =>
      (await readImport(s, importId)).plan?.groups;

    const stored = async (importId: string) =>
      (await world.outcomes(importId)).map(
        ({ row_number: row, outcome, reason_code: reason }) => [
          row,
          outcome,
          reason,
        ],
      );

    const restoredIn = async (importId: string) => {
      const { effects } = await world.captured(importId);

      return effects.flatMap(
        ({ row_number: row, part, kind, record_id: person }) =>
          kind === "person_unarchived" ? [[row, part, person]] : [],
      );
    };

    const isArchived = (id: string) => s.crm.archived.has(id);

    const portsFor = (id: string) =>
      s.crm.asked.flatMap(({ port, request }) =>
        ("record" in request ? request.record.id : request.personId) === id
          ? [port]
          : [],
      );

    test("offers the people an import reversal archived as one decision", async () => {
      const { id } = await again();

      await expect(groupsOf(id)).resolves.toMatchObject({
        needs_decision: 2,
        no_change: 1,
        new: 0,
        needs_fixing: 0,
      });

      const found = await rowsIn(id, "needs_decision");

      expect(found.reasons).toMatchObject([
        {
          code: ARCHIVED,
          rows: 2,
          choices: [
            { choice: "use_match", rows: 2 },
            { choice: "leave_out", rows: 2 },
          ],
        },
      ]);

      expect(found.rows).toMatchObject(
        [2, 3].map((row) => ({
          row,
          reason: { code: ARCHIVED },
          match: { record: "A person" },
          choices: [],
        })),
      );
    });

    test("shows what the file changes, and says nothing about a person who is only restored", async () => {
      const { id } = await again([{ ...ANA, employer: "North" }, BEN]);

      const shown = [
        { row: 2, changes: [{ label: "Employer", result: "North" }] },
        { row: 3, changes: undefined },
      ];

      expect((await rowsIn(id, "needs_decision")).rows).toMatchObject(shown);
      await decide(id, "use_match");
      expect((await rowsIn(id, "fill_in")).rows).toMatchObject(shown);
    });

    test("restores and adds nobody while the decision is open", async () => {
      const { ana, ben, id, record } = await again();
      const known = s.people.size;

      await expect(pressConfirm(s, id)).resolves.toMatchObject({
        outcome: "refused",
      });

      for (const choice of ["add_as_new", "use_match", "leave_out"] as const) {
        await expect(
          s.commands.decideRow(s.caller(), {
            operationId: randomUUID(),
            importId: id,
            planRevision: record.plan?.revision,
            row: 2,
            seenDecision: null,
            choice,
          }),
        ).resolves.toMatchObject(refused("changed_elsewhere"));
      }

      await expect(groupsOf(id)).resolves.toMatchObject({ needs_decision: 2 });
      expect([ana, ben].map(isArchived)).toEqual([true, true]);
      expect(s.people.size).toBe(known);
    });

    test("restores all of them with one decision, and adds nobody", async () => {
      const { ana, ben, id } = await again();
      const known = s.people.size;

      await expect(decide(id, "use_match")).resolves.toMatchObject({
        outcome: "recorded",
        decided: 2,
        others: 0,
        notPossible: 0,
      });
      await expect(groupsOf(id)).resolves.toMatchObject({
        needs_decision: 0,
        fill_in: 2,
        no_change: 1,
      });
      expect([ana, ben].map(isArchived)).toEqual([true, true]);

      await run(id);

      await expect(stored(id)).resolves.toEqual([
        [2, "filled_in", null],
        [3, "filled_in", null],
      ]);
      expect([ana, ben].map(isArchived)).toEqual([false, false]);
      expect(s.people.size).toBe(known);
      await expect(restoredIn(id)).resolves.toEqual([
        [2, "person", ana],
        [3, "person", ben],
      ]);
    });

    test("says before and after the import that people are restored", async () => {
      const { id } = await again();
      await decide(id, "use_match");

      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          confirm: "Update 2 people",
          confirmNote: "2 archived people will be restored.",
        },
      );

      await run(id);

      await expect(
        s.queries.readOutcomes(s.caller(), {
          importId: id,
          outcome: "filled_in",
          afterRow: 0,
        }),
      ).resolves.toMatchObject({
        rows: [2, 3].map((row) => ({
          row,
          happened: "Filled in",
          notes: ["Restored: an Import reversal had archived this person."],
        })),
      });
    });

    test("leaves all of them out with one decision", async () => {
      const { ana, ben, id } = await again();

      await expect(decide(id, "leave_out")).resolves.toMatchObject({
        outcome: "recorded",
        decided: 2,
      });
      await expect(groupsOf(id)).resolves.toMatchObject({
        needs_decision: 0,
        left_out: 2,
      });
      await expect(pressConfirm(s, id)).resolves.toMatchObject({
        outcome: "refused",
      });
      expect([ana, ben].map(isArchived)).toEqual([true, true]);
    });

    test("changes the decision for all rows until the import is confirmed", async () => {
      const { ana, id } = await again();

      for (const [choice, group, other] of [
        ["use_match", "fill_in", "leave_out"],
        ["leave_out", "left_out", "use_match"],
        ["use_match", "fill_in", "leave_out"],
      ] as const) {
        await expect(decide(id, choice)).resolves.toMatchObject({
          outcome: "recorded",
          decided: 2,
        });

        const found = await rowsIn(id, group);

        expect(found.reasons).toMatchObject([
          { code: ARCHIVED, rows: 2, choices: [{ choice: other, rows: 2 }] },
        ]);
        expect(found.rows).toMatchObject(
          [2, 3].map((row) => ({ row, decision: { choice }, choices: [] })),
        );
      }

      await run(id);
      expect(isArchived(ana)).toBe(false);

      await expect(decide(id, "leave_out")).resolves.toMatchObject(
        refused("changed_elsewhere"),
      );
    });

    test("asks about the restored people alone where rows are already decided", async () => {
      inAsym.know("Dora");

      const { id, record } = await again([
        ANA,
        BEN,
        { first_name: "Dora", donor: "D-4", phone: "555-0104" },
      ]);

      saved(
        await s.commands.decideRow(s.caller(), {
          operationId: randomUUID(),
          importId: id,
          planRevision: record.plan?.revision,
          row: 4,
          seenDecision: null,
          choice: "leave_out",
        }),
      );

      const alone = await rowsIn(id, "left_out");
      expect(alone.rows.map(({ row }) => row)).toEqual([4]);
      expect(alone.reasons).toBeUndefined();

      await decide(id, "leave_out");
      const both = await rowsIn(id, "left_out");
      expect(both.rows.map(({ row }) => row)).toEqual([2, 3, 4]);
      expect(both.reasons).toMatchObject([{ code: ARCHIVED, rows: 2 }]);
    });

    test("doesn't replace a newer decision of a colleague", async () => {
      const { id, record } = await again();
      await s.handToColleague();
      await decide(id, "leave_out");
      await s.handToColleague();

      await expect(
        decide(id, "use_match", record.revision),
      ).resolves.toMatchObject({ decided: 0, others: 2, notPossible: 0 });
      await expect(groupsOf(id)).resolves.toMatchObject({ left_out: 2 });
    });

    test("asks again when the rows are checked again", async () => {
      const { id } = await again();
      await decide(id, "use_match");
      await checkRows(s, target(await readImport(s, id)));

      await expect(groupsOf(id)).resolves.toMatchObject({
        needs_decision: 2,
        fill_in: 0,
      });
    });

    test("offers no decision to somebody who can't open all of the people", async () => {
      const { ben, id } = await again();
      const { sight } = s.answers;
      await s.handToColleague();
      const colleague = world.personOf(world.A);

      s.answers.sight = (person, viewer) =>
        person === ben && viewer === colleague
          ? { sight: "hidden" }
          : (sight?.(person, viewer) ?? { sight: "hidden" });

      const found = await rowsIn(id, "needs_decision");

      expect(found.rows.map(({ row }) => row)).toEqual([2]);
      expect(found.notOpen).toMatchObject({ rows: 1 });
      expect(found.reasons).toMatchObject([
        {
          code: ARCHIVED,
          rows: 1,
          nextStep: "Ask somebody who can open all of these people to decide.",
          choices: [],
        },
      ]);
      await expect(decide(id, "use_match")).resolves.toMatchObject(
        refused("changed_elsewhere"),
      );
      await expect(groupsOf(id)).resolves.toMatchObject({ needs_decision: 2 });
    });

    test.each([
      [
        "was archived by hand",
        (ana: string) => {
          s.crm.archive(ana, "person");
        },
      ],
      [
        "may not be restored by the person who imports",
        () => {
          s.answers.mayRestore = () => false;
        },
      ],
    ])("adds and offers nobody when a person %s", async (_, change) => {
      const [ana = ""] = await importedBefore([ANA]);
      const known = s.people.size;
      s.crm.archive(ana, "import_reversal");
      change(ana);
      const { id } = await plan([ANA]);

      await expect(groupsOf(id)).resolves.toMatchObject({
        needs_fixing: 1,
        needs_decision: 0,
        new: 0,
      });
      expect(isArchived(ana)).toBe(true);
      expect(s.people.size).toBe(known);
    });

    test("leaves a person archived whom somebody changed after the check", async () => {
      const { ana, ben, id } = await again();
      await decide(id, "use_match");
      s.crm.archive(ana, "person");
      await run(id);

      await expect(stored(id)).resolves.toEqual([
        [2, "not_filled_in", CHANGED],
        [3, "filled_in", null],
      ]);
      expect([ana, ben].map(isArchived)).toEqual([true, false]);
    });

    test("writes to a person whom somebody restored after the check", async () => {
      const [ana = ""] = await importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");
      const { id } = await plan([{ ...ANA, employer: "North" }]);
      await decide(id, "use_match");
      s.crm.archived.delete(ana);
      await run(id);

      await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      expect(s.crm.personOf(ana).fields.get("employer")?.value).toBe("North");
    });

    test("restricts a person first, then restores them, then fills them in", async () => {
      const [ana = ""] = await importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");

      const { id } = await plan([
        { ...ANA, employer: "North", no_mail: "yes" },
      ]);

      await decide(id, "use_match");
      await run(id);

      await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      expect(portsFor(ana)).toEqual([
        "restrictPerson",
        "restorePerson",
        "fillInPerson",
      ]);
    });

    test("restores a person once when a batch is repeated", async () => {
      const { ana, ben, id } = await again();
      await decide(id, "use_match");
      const confirmed = await pressConfirm(s, id);

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("Confirm gave no job");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);

      s.crm.hooks.after = ({ port, request }) => {
        if (port === "restorePerson" && request.personId === ben) {
          throw new Error("The answer was lost");
        }
      };

      const job = importJob();
      await expect(drain(world.work, job, s.planBox)).rejects.toThrow(
        "unexpected_failure",
      );
      s.crm.hooks.after = undefined;
      await recoverImport(world, s.planBox);
      await drain(world.work, job, s.planBox);

      await expect(stored(id)).resolves.toEqual([
        [2, "filled_in", null],
        [3, "filled_in", null],
      ]);
      expect([ana, ben].map(isArchived)).toEqual([false, false]);

      const askedToRestore = s.crm.asked.flatMap(({ port, request }) =>
        port === "restorePerson" ? [[request.personId, request.identity]] : [],
      );

      const [forAna, forBen] = askedToRestore;
      expect(askedToRestore).toEqual([forAna, forBen, forBen]);
      expect([forAna?.[0], forBen?.[0]]).toEqual([ana, ben]);
      await expect(restoredIn(id)).resolves.toEqual([
        [2, "person", ana],
        [3, "person", ben],
      ]);
    });

    test("restores somebody whose other values may not be edited", async () => {
      const [ana = ""] = await importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");
      const { id } = await plan([{ ...ANA, employer: "North" }]);
      await decide(id, "use_match");
      s.answers.mayEdit = (field) => field !== "employer";
      await run(id, ["employer"]);

      await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      expect(isArchived(ana)).toBe(false);
      expect(s.crm.personOf(ana).fields.has("employer")).toBe(false);
    });

    test("leaves somebody archived whose wish not to be contacted can't be saved", async () => {
      const [ana = ""] = await importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");
      const { id } = await plan([{ ...ANA, no_mail: "yes" }, BEN]);
      await decide(id, "use_match");
      s.answers.mayEdit = (field) => field !== "no_mail";
      await run(id, ["no_mail"]);

      await expect(stored(id)).resolves.toEqual([
        [2, "not_filled_in", "restriction_not_saved"],
        [3, "added", null],
      ]);
      expect(isArchived(ana)).toBe(true);
      expect(portsFor(ana)).toEqual([]);
    });

    test("restores one person for two rows with two source IDs", async () => {
      const [ana = ""] = await importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");
      await bindings.owners.bindingCommand.record({
        ...(() => {
          const [own] = bindings.saved();

          if (own === undefined) {
            throw new Error("Nothing was bound");
          }

          return own;
        })(),
        sourceId: "D-9",
      });

      const { id } = await plan([ANA, { ...ANA, donor: "D-9" }]);

      await expect(groupsOf(id)).resolves.toMatchObject({ needs_decision: 2 });
      await decide(id, "use_match");
      await run(id);

      expect(isArchived(ana)).toBe(false);
      await expect(stored(id)).resolves.toEqual([
        [2, "filled_in", null],
        [3, "not_filled_in", "nothing_written"],
      ]);
    });
  });
}
