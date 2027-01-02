import { beforeEach, describe, expect, test } from "vitest";

import type {
  ReviewGroup,
  RowChoice,
} from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import { PAGE_ROWS } from "../../../../packages/api/src/admin/imports-migration/row-cells";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { drain } from "../issue-2547/harness";
import {
  checkRows,
  pressConfirm,
  readImport,
  saved,
  target,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { recoverImport } from "../issue-2557/job-scenarios";
import { giveLevel, listHeld } from "../issue-2579/held-review";
import { ANA, ARCHIVED, BEN, DORA, importsAgain } from "./importing-again";
import type { ImportingAgain } from "./importing-again";

const CHANGED = "changed_since_check";

const refused = (code: string) => ({ outcome: "refused", code });

const RESTORED = "Restored: an Import reversal had archived this person.";

const IN_ORDER = ["restriction_added", "person_unarchived", "field_filled"];

export function describeReimport(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;
    let s: Stage;
    let file: ImportingAgain;
    let readsFor: Awaited<ReturnType<typeof importsAgain>>["readsFor"];

    beforeEach(async () => {
      world = await makeWorld();
      ({ s, file, readsFor } = await importsAgain(world));
    });

    test("offers the people an import reversal archived as one decision", async () => {
      const { id } = await file.again();

      await expect(file.groupsOf(id)).resolves.toMatchObject({
        needs_decision: 2,
        no_change: 1,
        new: 0,
        needs_fixing: 0,
      });

      const found = await file.rowsIn(id, "needs_decision");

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
          notPossible: [],
        })),
      );
    });

    test("shows what the file changes, and says nothing about a person who is only restored", async () => {
      const { id } = await file.again([{ ...ANA, employer: "North" }, BEN]);

      const shown = [
        { row: 2, changes: [{ label: "Employer", result: "North" }] },
        { row: 3, changes: undefined },
      ];

      expect((await file.rowsIn(id, "needs_decision")).rows).toMatchObject(
        shown,
      );
      await file.decide(id, "use_match");
      expect((await file.rowsIn(id, "fill_in")).rows).toMatchObject(shown);
    });

    const refuseAddressClaims = () => {
      const { validate } = s.answers;

      s.answers.validate = (person) => {
        if (person.emailMatch !== undefined) {
          throw new Error("Nobody searched for this address");
        }

        return validate?.(person) ?? { outcome: "accepted", changes: [] };
      };
    };

    test("asks about a person whom it found by their source ID, also when the file brings a new address", async () => {
      const [ana = ""] = await file.importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");
      refuseAddressClaims();
      const { id } = await file.plan([{ ...ANA, email: "new@example.org" }]);

      await expect(file.groupsOf(id)).resolves.toMatchObject({
        needs_decision: 1,
      });
      expect((await file.rowsIn(id, "needs_decision")).rows).toMatchObject([
        {
          row: 2,
          reason: { code: ARCHIVED },
          changes: [{ label: "Email", result: "new@example.org" }],
        },
      ]);
    });

    test("searches for no address either while the person with this source ID is still in Asym", async () => {
      await file.importedBefore([ANA]);
      refuseAddressClaims();
      const { id } = await file.plan([{ ...ANA, email: "new@example.org" }]);

      await expect(file.groupsOf(id)).resolves.toMatchObject({
        fill_in: 1,
        needs_decision: 0,
      });
    });

    test("reads these people as one group, however many they are", async () => {
      const { id } = await file.again();

      const opens = (group: ReviewGroup) =>
        readsFor(async () => await file.rowsIn(id, group));

      const decides = (choice: RowChoice) =>
        readsFor(async () => await file.decide(id, choice));

      const looks = () =>
        readsFor(async () => await s.queries.readImport(s.caller(), id));

      const whole = (group: ReviewGroup) => ["records", group, null];
      const oneRow = ["rows", ARCHIVED, 1];

      await expect(opens("needs_decision")).resolves.toEqual([
        whole("needs_decision"),
        ["rows", "needs_decision", PAGE_ROWS],
      ]);
      await expect(decides("use_match")).resolves.toEqual([
        whole("needs_decision"),
        oneRow,
      ]);
      await expect(looks()).resolves.toEqual([whole("fill_in")]);
      await expect(opens("fill_in")).resolves.toEqual([
        ["rows", "fill_in", PAGE_ROWS],
        whole("fill_in"),
        whole("needs_decision"),
      ]);
      await expect(decides("leave_out")).resolves.toEqual([
        whole("fill_in"),
        oneRow,
      ]);
      await expect(opens("left_out")).resolves.toEqual([
        ["rows", "left_out", PAGE_ROWS],
        whole("left_out"),
      ]);
      await expect(decides("use_match")).resolves.toEqual([
        whole("left_out"),
        oneRow,
      ]);
      await expect(
        readsFor(async () => await pressConfirm(s, id)),
      ).resolves.toEqual([whole("fill_in")]);
    });

    test("reads single rows only where somebody decided about each of them", async () => {
      file.inAsym.know("Dora");
      const { id } = await file.again([ANA, BEN, DORA]);
      await file.decide(id, "use_match");
      saved(await file.decideOne(id, 4, "add_as_new"));

      await expect(
        readsFor(async () => await s.queries.readImport(s.caller(), id)),
      ).resolves.toEqual([
        ["records", "new", null],
        ["records", "fill_in", null],
        ["rows", "new", 1000],
      ]);
    });

    test("restores and adds nobody while the decision is open", async () => {
      const { ana, ben, id } = await file.again();
      const known = s.people.size;

      await expect(pressConfirm(s, id)).resolves.toMatchObject({
        outcome: "refused",
      });

      for (const choice of ["add_as_new", "use_match", "leave_out"] as const) {
        await expect(file.decideOne(id, 2, choice)).resolves.toMatchObject(
          refused("changed_elsewhere"),
        );
      }

      await expect(file.groupsOf(id)).resolves.toMatchObject({
        needs_decision: 2,
      });
      expect([ana, ben].map(file.isArchived)).toEqual([true, true]);
      expect(s.people.size).toBe(known);
    });

    test("restores all of them with one decision, and adds nobody", async () => {
      const { ana, ben, id } = await file.again();
      const known = s.people.size;

      await expect(file.decide(id, "use_match")).resolves.toMatchObject({
        outcome: "recorded",
        decided: 2,
        others: 0,
        notPossible: 0,
      });
      await expect(file.groupsOf(id)).resolves.toMatchObject({
        needs_decision: 0,
        fill_in: 2,
        no_change: 1,
      });
      expect([ana, ben].map(file.isArchived)).toEqual([true, true]);

      await file.run(id);

      await expect(file.stored(id)).resolves.toEqual([
        [2, "filled_in", null],
        [3, "filled_in", null],
      ]);
      expect([ana, ben].map(file.isArchived)).toEqual([false, false]);
      expect(s.people.size).toBe(known);
      await expect(file.restoredIn(id)).resolves.toEqual([
        [2, "person", ana],
        [3, "person", ben],
      ]);
    });

    const notesIn = async (
      importId: string,
      outcome: "filled_in" | "not_filled_in",
    ) => {
      const found = await s.queries.readOutcomes(s.caller(), {
        importId,
        outcome,
        afterRow: 0,
      });

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found.rows.map(({ row, notes }) => [row, notes]);
    };

    test("says before and after the import that people are restored", async () => {
      const { id } = await file.again();
      await file.decide(id, "use_match");

      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          confirm: "Update 2 people",
          confirmNote: "2 archived people will be restored.",
        },
      );

      await file.run(id);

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
          notes: [RESTORED],
        })),
      });
    });

    test("says so as well when the rows were checked more than once", async () => {
      const { id } = await file.again();
      await checkRows(s, target(await readImport(s, id)));
      await file.decide(id, "use_match");
      await file.run(id);

      await expect(notesIn(id, "filled_in")).resolves.toEqual([
        [2, [RESTORED]],
        [3, [RESTORED]],
      ]);
    });

    test("says only of the row that restored a person that they were restored", async () => {
      const [ana = ""] = await file.importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");

      const { id } = await file.plan([
        { ...ANA, employer: "North" },
        { ...ANA, phone: "555-0199" },
      ]);

      await file.decide(id, "use_match");
      await file.run(id);

      await expect(file.restoredIn(id)).resolves.toEqual([[2, "person", ana]]);
      await expect(notesIn(id, "filled_in")).resolves.toEqual([
        [2, [RESTORED]],
        [3, []],
      ]);
    });

    test("leaves all of them out with one decision", async () => {
      const { ana, ben, id } = await file.again();

      await expect(file.decide(id, "leave_out")).resolves.toMatchObject({
        outcome: "recorded",
        decided: 2,
      });
      await expect(file.groupsOf(id)).resolves.toMatchObject({
        needs_decision: 0,
        left_out: 2,
      });
      await expect(pressConfirm(s, id)).resolves.toMatchObject({
        outcome: "refused",
      });
      expect([ana, ben].map(file.isArchived)).toEqual([true, true]);
    });

    test("changes the decision for all rows until the import is confirmed", async () => {
      const { ana, id } = await file.again();

      for (const [choice, group, other] of [
        ["use_match", "fill_in", "leave_out"],
        ["leave_out", "left_out", "use_match"],
        ["use_match", "fill_in", "leave_out"],
      ] as const) {
        await expect(file.decide(id, choice)).resolves.toMatchObject({
          outcome: "recorded",
          decided: 2,
        });

        const found = await file.rowsIn(id, group);

        expect(found.reasons).toMatchObject([
          { code: ARCHIVED, rows: 2, choices: [{ choice: other, rows: 2 }] },
        ]);
        expect(found.rows).toMatchObject(
          [2, 3].map((row) => ({ row, decision: { choice }, choices: [] })),
        );
      }

      await file.run(id);
      expect(file.isArchived(ana)).toBe(false);

      const after = await file.rowsIn(id, "fill_in");
      expect(after.rows.map(({ row }) => row)).toEqual([2, 3]);
      expect(after.reasons).toBeUndefined();

      await expect(file.decide(id, "leave_out")).resolves.toMatchObject(
        refused("changed_elsewhere"),
      );
    });

    test("asks about the restored people alone where rows are already decided", async () => {
      file.inAsym.know("Dora");

      const { id } = await file.again([ANA, BEN, DORA]);
      saved(await file.decideOne(id, 4, "leave_out"));

      const alone = await file.rowsIn(id, "left_out");
      expect(alone.rows.map(({ row }) => row)).toEqual([4]);
      expect(alone.reasons).toBeUndefined();

      await file.decide(id, "leave_out");
      const both = await file.rowsIn(id, "left_out");
      expect(both.rows.map(({ row }) => row)).toEqual([2, 3, 4]);
      expect(both.reasons).toMatchObject([{ code: ARCHIVED, rows: 2 }]);
    });

    test("keeps one decision while a restored person waits for a shared address", async () => {
      const email = "home@example.org";

      const { id } = await file.again([
        { ...ANA, email },
        BEN,
        { first_name: "Eve", donor: "D-5", email },
      ]);

      await expect(file.decide(id, "use_match")).resolves.toMatchObject({
        decided: 2,
      });
      await expect(file.groupsOf(id)).resolves.toMatchObject({
        needs_decision: 2,
        fill_in: 1,
        new: 0,
      });

      const restored = {
        code: ARCHIVED,
        rows: 2,
        decided: "Restore the person in Asym",
        choices: [{ choice: "leave_out", rows: 2 }],
      };

      const waiting = await file.rowsIn(id, "needs_decision");
      expect(waiting.rows.map(({ row }) => row)).toEqual([2, 4]);
      expect(waiting.reasons).toMatchObject([
        { code: "same_address", rows: 2 },
        restored,
      ]);

      const ready = await file.rowsIn(id, "fill_in");
      expect(ready.rows.map(({ row }) => row)).toEqual([3]);
      expect(ready.reasons).toMatchObject([restored]);

      await expect(file.decide(id, "leave_out")).resolves.toMatchObject({
        decided: 2,
      });
      await expect(file.groupsOf(id)).resolves.toMatchObject({
        needs_decision: 0,
        fill_in: 0,
        left_out: 2,
        new: 1,
      });
    });

    test("doesn't replace a newer decision of a colleague", async () => {
      const { id, record } = await file.again();
      await s.handToColleague();
      await file.decide(id, "leave_out");
      await s.handToColleague();

      await expect(
        file.decide(id, "use_match", record.revision),
      ).resolves.toMatchObject({ decided: 0, others: 2, notPossible: 0 });
      await expect(file.groupsOf(id)).resolves.toMatchObject({ left_out: 2 });
    });

    test.each([
      ["leave_out", 2],
      ["use_match", 0],
    ] as const)(
      "keeps an own newer decision when an older page asks to %s",
      async (choice, decided) => {
        const { id, record } = await file.again();
        await file.decide(id, "leave_out");

        await expect(
          file.decide(id, choice, record.revision),
        ).resolves.toMatchObject({ decided, others: 0, notPossible: 0 });
        await expect(file.groupsOf(id)).resolves.toMatchObject({ left_out: 2 });
      },
    );

    test("asks again when the rows are checked again", async () => {
      const { id } = await file.again();
      await file.decide(id, "use_match");
      await checkRows(s, target(await readImport(s, id)));

      await expect(file.groupsOf(id)).resolves.toMatchObject({
        needs_decision: 2,
        fill_in: 0,
      });
      await expect(file.decide(id, "leave_out")).resolves.toMatchObject({
        outcome: "recorded",
        decided: 2,
      });
    });

    test("decides about one file and not about another with the same people", async () => {
      const { id: first } = await file.again();
      const { id: second } = await file.plan([ANA, BEN]);

      await expect(file.decide(second, "leave_out")).resolves.toMatchObject({
        outcome: "recorded",
        decided: 2,
      });
      await expect(file.groupsOf(second)).resolves.toMatchObject({
        needs_decision: 0,
        left_out: 2,
      });
      await expect(file.groupsOf(first)).resolves.toMatchObject({
        needs_decision: 2,
        left_out: 0,
      });
    });

    test("offers no decision to somebody who can't open all of the people", async () => {
      const { ben, id } = await file.again();
      const { sight } = s.answers;
      await s.handToColleague();
      const colleague = world.personOf(world.A);

      s.answers.sight = (person, viewer) =>
        person === ben && viewer === colleague
          ? { sight: "hidden" }
          : (sight?.(person, viewer) ?? { sight: "hidden" });

      const found = await file.rowsIn(id, "needs_decision");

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
      await expect(file.decide(id, "use_match")).resolves.toMatchObject(
        refused("changed_elsewhere"),
      );
      await expect(file.groupsOf(id)).resolves.toMatchObject({
        needs_decision: 2,
      });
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
      const [ana = ""] = await file.importedBefore([ANA]);
      const known = s.people.size;
      s.crm.archive(ana, "import_reversal");
      change(ana);
      const { id } = await file.plan([{ ...ANA, employer: "School" }]);

      await expect(file.groupsOf(id)).resolves.toMatchObject({
        no_change: 1,
        fill_in: 0,
        needs_decision: 0,
        new: 0,
      });
      expect(file.isArchived(ana)).toBe(true);
      expect(s.people.size).toBe(known);
    });

    test("lets somebody import whom they can see, and leaves the others archived", async () => {
      const { ana, ben, id } = await file.again([
        { ...ANA, employer: "North" },
        BEN,
      ]);

      await file.decide(id, "use_match");
      const { sight } = s.answers;
      await s.handToColleague();
      const colleague = world.personOf(world.A);

      s.answers.sight = (person, viewer) =>
        person === ben && viewer === colleague
          ? { sight: "hidden" }
          : (sight?.(person, viewer) ?? { sight: "hidden" });
      s.answers.mayEdit = (field, viewer) =>
        field !== "employer" || viewer !== colleague;

      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          confirm: "Add or update people you can access",
          confirmNote: "1 archived person will be restored.",
        },
      );
      await file.run(id, ["employer"]);

      await expect(file.stored(id)).resolves.toEqual([
        [2, "filled_in", null],
        [3, "not_filled_in", CHANGED],
      ]);
      expect([ana, ben].map(file.isArchived)).toEqual([false, true]);
      expect(file.portsFor(ben)).toEqual([]);
    });

    test("leaves a person archived whom somebody changed after the check", async () => {
      const { ana, ben, id } = await file.again([
        { ...ANA, employer: "North" },
        BEN,
      ]);

      await file.decide(id, "use_match");
      s.crm.archive(ana, "person");
      await file.run(id);

      await expect(file.stored(id)).resolves.toEqual([
        [2, "not_filled_in", CHANGED],
        [3, "filled_in", null],
      ]);
      expect([ana, ben].map(file.isArchived)).toEqual([true, false]);
      expect(file.portsFor(ana)).toEqual(["restorePerson"]);
    });

    test("writes to a person whom somebody restored after the check", async () => {
      const [ana = ""] = await file.importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");
      const { id } = await file.plan([{ ...ANA, employer: "North" }]);
      await file.decide(id, "use_match");
      s.crm.archived.delete(ana);
      await file.run(id);

      await expect(file.stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      expect(s.crm.personOf(ana).fields.get("employer")?.value).toBe("North");
      await expect(notesIn(id, "filled_in")).resolves.toEqual([[2, []]]);
    });

    test("restricts a person first, then restores them, then fills them in", async () => {
      const [ana = ""] = await file.importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");

      const { id } = await file.plan([
        { ...ANA, employer: "North", no_mail: "yes" },
      ]);

      await file.decide(id, "use_match");
      await file.run(id);

      await expect(file.stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      expect(file.portsFor(ana)).toEqual([
        "restrictPerson",
        "restorePerson",
        "fillInPerson",
      ]);
      await expect(file.kindsIn(id)).resolves.toEqual(IN_ORDER);
    });

    const askedToRestore = () =>
      s.crm.asked.flatMap(({ port, request }) =>
        port === "restorePerson" ? [[request.personId, request.identity]] : [],
      );

    test("restores a person once when a batch is repeated", async () => {
      const { ana, ben, id } = await file.again();
      await file.decide(id, "use_match");
      const goOn = await file.loseAnswerAbout(id, ben);
      await goOn();

      await expect(file.stored(id)).resolves.toEqual([
        [2, "filled_in", null],
        [3, "filled_in", null],
      ]);
      expect([ana, ben].map(file.isArchived)).toEqual([false, false]);

      const [forAna, forBen] = askedToRestore();
      expect(askedToRestore()).toEqual([forAna, forBen, forBen]);
      expect([forAna?.[0], forBen?.[0]]).toEqual([ana, ben]);
      await expect(file.restoredIn(id)).resolves.toEqual([
        [2, "person", ana],
        [3, "person", ben],
      ]);
    });

    test("keeps the order of the writes when a batch is repeated", async () => {
      const [ana = ""] = await file.importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");

      const { id } = await file.plan([
        { ...ANA, employer: "North", no_mail: "yes" },
      ]);

      await file.decide(id, "use_match");
      const goOn = await file.loseAnswerAbout(id, ana);
      await goOn();

      await expect(file.kindsIn(id)).resolves.toEqual(IN_ORDER);
    });

    test("keeps the order of the writes when they are found after a right was lost", async () => {
      const [ana = ""] = await file.importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");

      const { id } = await file.plan([
        { ...ANA, employer: "North", no_mail: "yes" },
      ]);

      await file.decide(id, "use_match");
      const goOn = await file.loseAnswerAbout(id, ana);
      s.answers.mayEdit = (field) => field !== "employer";
      await goOn();

      await expect(file.kindsIn(id)).resolves.toEqual(IN_ORDER.slice(0, 2));
    });

    test("restores nobody when that can't be recorded, and restores them on the next attempt", async () => {
      world = await makeWorld();
      ({ s, file, readsFor } = await importsAgain(world, {
        transactional: true,
      }));
      const [ana = ""] = await file.importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");
      const { id } = await file.plan([ANA]);
      await file.decide(id, "use_match");
      await world.failEffects(true);

      await expect(file.run(id)).rejects.toThrow();
      await s.settle();
      expect(file.portsFor(ana)[0]).toBe("restorePerson");
      expect(file.isArchived(ana)).toBe(true);
      await expect(file.stored(id)).resolves.toEqual([]);
      await expect(file.restoredIn(id)).resolves.toEqual([]);

      await world.failEffects(false);
      await recoverImport(world, s.planBox);
      await drain(s.world.work, file.importJob(), s.planBox);
      await s.settle();

      expect(file.isArchived(ana)).toBe(false);
      await expect(file.stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      await expect(file.restoredIn(id)).resolves.toEqual([[2, "person", ana]]);
    });

    test("stores who was restored when the answer and then a right got lost", async () => {
      const { ana, ben, id } = await file.again([
        ANA,
        { ...BEN, employer: "North" },
      ]);

      await file.decide(id, "use_match");
      const goOn = await file.loseAnswerAbout(id, ben);
      s.answers.mayEdit = (field) => field !== "employer";
      await goOn();

      expect(askedToRestore().map(([person]) => person)).toEqual([
        ana,
        ben,
        ben,
      ]);
      expect([ana, ben].map(file.isArchived)).toEqual([false, false]);
      expect(s.crm.personOf(ben).fields.has("employer")).toBe(false);
      await expect(file.stored(id)).resolves.toEqual([
        [2, "filled_in", null],
        [3, "filled_in", null],
      ]);
      await expect(file.restoredIn(id)).resolves.toEqual([
        [2, "person", ana],
        [3, "person", ben],
      ]);
    });

    test("stores no refusal about somebody who was already restored", async () => {
      const { ana, ben, id } = await file.again();
      await file.decide(id, "use_match");
      const goOn = await file.loseAnswerAbout(id, ben);
      s.answers.staff = (person) => person === ben;

      await expect(goOn()).resolves.toMatchObject([
        { outcome: "stopped", reason: "write_not_confirmed" },
      ]);
      await expect(file.stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      expect([ana, ben].map(file.isArchived)).toEqual([false, false]);

      const resumed = await s.commands.resume(
        s.caller(),
        target(await readImport(s, id)),
      );

      if (resumed.outcome === "refused" || resumed.job === undefined) {
        throw new Error("Resume gave no job");
      }

      await sendJob(resumed.job, s.planBox.dispatcher);
      await drain(world.work, file.importJob(), s.planBox);

      await expect(file.stored(id)).resolves.toEqual([
        [2, "filled_in", null],
        [3, "not_filled_in", "row_unfinished"],
      ]);
      await expect(file.restoredIn(id)).resolves.toEqual([
        [2, "person", ana],
        [3, "person", ben],
      ]);
      await expect(notesIn(id, "not_filled_in")).resolves.toEqual([
        [3, [RESTORED]],
      ]);
    });

    test("restores somebody whose other values may not be edited", async () => {
      const [ana = ""] = await file.importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");
      const { id } = await file.plan([{ ...ANA, employer: "North" }]);
      await file.decide(id, "use_match");
      s.answers.mayEdit = (field) => field !== "employer";
      await file.run(id, ["employer"]);

      await expect(file.stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      expect(file.isArchived(ana)).toBe(false);
      expect(s.crm.personOf(ana).fields.has("employer")).toBe(false);
    });

    test("leaves somebody archived whose wish not to be contacted can't be saved", async () => {
      const [ana = ""] = await file.importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");
      const { id } = await file.plan([{ ...ANA, no_mail: "yes" }, BEN]);
      await file.decide(id, "use_match");
      s.answers.mayEdit = (field) => field !== "no_mail";
      await file.run(id, ["no_mail"]);

      await expect(file.stored(id)).resolves.toEqual([
        [2, "not_filled_in", "restriction_not_saved"],
        [3, "added", null],
      ]);
      expect(file.isArchived(ana)).toBe(true);
      expect(file.portsFor(ana)).toEqual([]);
    });

    test("restores nobody when the source ID also belongs to somebody else", async () => {
      const [ana = "", ben = ""] = await file.importedBefore([ANA, BEN]);
      s.crm.archive(ana, "import_reversal");

      await file.alsoBind({
        bindingRole: "contact",
        target: { kind: "person", id: ben },
      });

      const { id } = await file.plan([{ ...ANA, employer: "School" }]);
      const found = await file.rowsIn(id, "needs_decision");

      expect(found.reasons).toMatchObject([{ code: "uncertain_match" }]);
      expect(found.rows).toMatchObject([
        { row: 2, reason: { code: "uncertain_match" } },
      ]);
      await expect(file.decideOne(id, 2, "add_as_new")).resolves.toMatchObject({
        outcome: "refused",
      });

      saved(await file.decideOne(id, 2, "use_match", ana));

      await expect(file.groupsOf(id)).resolves.toMatchObject({
        no_change: 1,
        fill_in: 0,
      });
      expect(file.isArchived(ana)).toBe(true);
      expect(file.portsFor(ana)).toEqual([]);
      expect(s.people.size).toBe(2);
    });

    test("offers no value for a held row whose person is archived", async () => {
      const [ana = ""] = await file.importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");
      s.answers.staff = (id) => id === ana;

      const { id } = await file.plan([{ ...ANA, employer: "North" }, BEN]);

      await expect(file.groupsOf(id)).resolves.toMatchObject({
        held: 1,
        needs_decision: 0,
      });
      await file.run(id);

      s.answers.staff = undefined;
      giveLevel(s);

      await expect(listHeld(s, id)).resolves.toMatchObject({
        rows: [{ row: 2, changes: [] }],
      });
      expect(file.isArchived(ana)).toBe(true);
      expect(file.portsFor(ana)).toEqual([]);

      s.crm.archived.delete(ana);

      await expect(listHeld(s, id)).resolves.toMatchObject({
        rows: [{ row: 2, changes: [{ result: "North" }] }],
      });
    });

    test("restores one person for two rows with two source IDs", async () => {
      const [ana = ""] = await file.importedBefore([ANA]);
      s.crm.archive(ana, "import_reversal");
      await file.alsoBind({ sourceId: "D-9" });

      const shared = { ...ANA, email: "ana@example.org" };
      const { id } = await file.plan([shared, { ...shared, donor: "D-9" }]);

      await expect(file.groupsOf(id)).resolves.toMatchObject({
        needs_decision: 2,
      });
      await file.decide(id, "use_match");

      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        { confirmNote: "1 archived person will be restored." },
      );
      await file.run(id);

      expect(file.isArchived(ana)).toBe(false);
      await expect(file.stored(id)).resolves.toEqual([
        [2, "filled_in", null],
        [3, "not_filled_in", "nothing_written"],
      ]);
    });
  });
}
