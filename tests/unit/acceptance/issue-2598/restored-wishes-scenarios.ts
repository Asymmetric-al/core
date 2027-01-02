import { randomUUID } from "node:crypto";

import { importProfiles } from "@asym/lib/import/profiles";
import { beforeEach, describe, expect, test } from "vitest";

import type { PersonFound } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { drain } from "../issue-2547/harness";
import { pressConfirm, readImport, saved } from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { ANA, BEN, CARA, DORA, importsAgain } from "./importing-again";
import type { ImportingAgain } from "./importing-again";

const { chunkRows: BATCH } = importProfiles.current("staff-import");

type Row = Readonly<Record<string, string>>;

const WISH = { no_contact: "yes" };
const SILENT = { ...ANA, ...WISH };
const SAME_ADDRESS = { first_name: "Ana", email: "ana@example.org" };
const AT_HOME = { ...ANA, ...SAME_ADDRESS };

const NOT_EDITABLE = "This row won't be written: you can't edit No contact.";

const IN_ORDER = ["restriction_added", "person_unarchived"];

const newPeople = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    first_name: `New ${index}`,
    donor: `N-${index}`,
  }));

export function describeRestoredWishes(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;
    let s: Stage;
    let file: ImportingAgain;

    beforeEach(async () => {
      world = await makeWorld();
      ({ s, file } = await importsAgain(world));
    });

    const archivedAna = async (row: Row = ANA) => {
      const [ana = ""] = await file.importedBefore([row]);
      s.crm.archive(ana, "import_reversal");

      return ana;
    };

    const isSilent = (person: string) =>
      s.crm.personOf(person).restrictions.has("no_contact");

    const whenRestored = (person: string) => {
      const silent: boolean[] = [];

      s.crm.hooks.after = ({ port, request }) => {
        if (port === "restorePerson" && request.personId === person) {
          silent.push(isSilent(person));
        }
      };

      return silent;
    };

    const lock = (...keys: readonly string[]) => {
      s.answers.mayEdit = (field) => !keys.includes(field);
    };

    const known = (id: string) =>
      ({
        id,
        revision: `r${s.crm.personOf(id).version}`,
        firstName: "agrees",
      }) as const;

    const findsAtHome = (found: PersonFound) => {
      const { find } = s.answers;

      s.answers.find = (person) =>
        person.values.some(({ value }) => value === SAME_ADDRESS.email)
          ? found
          : (find?.(person) ?? { found: "nobody" });
    };

    const withTwoPeople = async () => {
      const [ana = "", ben = ""] = await file.importedBefore([ANA, BEN]);
      await file.alsoBind({ sourceId: "D-9" });
      await file.alsoBind({
        sourceId: "D-9",
        bindingRole: "contact",
        target: { kind: "person", id: ben },
      });
      s.crm.archive(ana, "import_reversal");

      return { ana, ben };
    };

    const noticesIn = async (importId: string) =>
      (await file.rowsIn(importId, "fill_in")).rows.map(({ row, notice }) => [
        row,
        notice,
      ]);

    test.each([
      ["the next row", 0],
      ["a row of a later batch", BATCH],
    ])(
      "saves what %s asks for before it restores a person",
      async (_, between) => {
        const ana = await archivedAna();
        const silent = whenRestored(ana);

        const { id } = await file.plan([ANA, ...newPeople(between), SILENT]);
        await file.decide(id, "use_match");
        await file.run(id);

        expect(silent[0]).toBe(true);
        expect(file.portsFor(ana)[0]).toBe("restrictPerson");
        expect(file.isArchived(ana)).toBe(false);
        expect(
          (await file.stored(id)).filter(([, outcome]) => outcome !== "added"),
        ).toEqual([
          [2, "filled_in", null],
          [between + 3, "not_filled_in", "nothing_written"],
        ]);
      },
    );

    test("saves each wish once before it restores a person, whichever rows ask for it", async () => {
      const ana = await archivedAna();
      const { id } = await file.plan([SILENT, { ...SILENT, no_mail: "yes" }]);
      await file.decide(id, "use_match");
      await file.run(id);

      const ports = file.portsFor(ana);

      expect(ports.slice(0, ports.indexOf("restorePerson"))).toEqual([
        "restrictPerson",
        "restrictPerson",
      ]);
      expect([...s.crm.personOf(ana).restrictions].toSorted()).toEqual([
        "no_contact",
        "no_mail",
      ]);
    });

    test("leaves a person archived for all of their rows when one of them asks for what can't be saved", async () => {
      const ana = await archivedAna();
      const { id } = await file.plan([ANA, SILENT, BEN]);
      await file.decide(id, "use_match");
      lock("no_contact");
      await file.run(id, ["no_contact"]);

      await expect(file.stored(id)).resolves.toEqual([
        [2, "not_filled_in", "restriction_not_saved"],
        [3, "not_filled_in", "restriction_not_saved"],
        [4, "added", null],
      ]);
      expect(file.isArchived(ana)).toBe(true);
      expect(file.portsFor(ana)).toEqual([]);
    });

    test("says before the import who stays archived, and why", async () => {
      await archivedAna();
      const { id } = await file.plan([ANA, SILENT, BEN]);
      await file.decide(id, "use_match");
      await expect(noticesIn(id)).resolves.toEqual([
        [2, undefined],
        [3, undefined],
      ]);

      lock("no_contact");

      await expect(noticesIn(id)).resolves.toEqual([
        [2, NOT_EDITABLE],
        [3, NOT_EDITABLE],
      ]);
      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          confirm: "Add 1 person",
          confirmNote:
            "2 rows won't be written, because you can't edit a field they need.",
        },
      );
    });

    test("starts nothing when nobody else is in the file", async () => {
      await archivedAna();
      const { id } = await file.plan([ANA, SILENT]);
      await file.decide(id, "use_match");
      lock("no_contact");

      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          confirm: undefined,
          confirmNote: undefined,
          cannotConfirm: {
            happened:
              "You can't edit No contact, so you can't start this import.",
          },
        },
      );
      await expect(
        pressConfirm(s, id, { notWritten: ["no_contact"] }),
      ).resolves.toMatchObject({
        outcome: "refused",
        code: "nothing_editable",
      });
    });

    test("counts only the people it'll restore", async () => {
      const [ana = "", ben = ""] = await file.importedBefore([ANA, BEN]);
      s.crm.archive(ana, "import_reversal");
      s.crm.archive(ben, "import_reversal");
      const { id } = await file.plan([SILENT, BEN]);
      await file.decide(id, "use_match");
      lock("no_contact");

      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          confirm: "Update 1 person",
          confirmNote:
            "1 archived person will be restored. 1 row won't be written, because you can't edit a field it needs.",
        },
      );
      await file.run(id, ["no_contact"]);

      expect([ana, ben].map(file.isArchived)).toEqual([true, false]);
    });

    describe("for somebody who can't open everybody", () => {
      const withoutCara = async (rows: Parameters<typeof file.plan>[0]) => {
        const people = await file.importedBefore();

        for (const person of people) {
          s.crm.archive(person, "import_reversal");
        }

        const { id } = await file.plan(rows);
        await file.decide(id, "use_match");
        const { sight } = s.answers;
        await s.handToColleague();
        const cara = people.at(2);

        s.answers.sight = (person, viewer) =>
          person === cara
            ? { sight: "hidden" }
            : (sight?.(person, viewer) ?? { sight: "hidden" });
        lock("no_contact");

        return { id, people };
      };

      test("counts only the people they can open and it'll restore", async () => {
        const { id, people } = await withoutCara([
          ANA,
          SILENT,
          { ...BEN, no_mail: "yes" },
          CARA,
        ]);

        await expect(
          s.queries.readImport(s.caller(), id),
        ).resolves.toMatchObject({
          confirm: "Add or update people you can access",
          confirmNote: "1 archived person will be restored.",
        });
        await file.run(id, ["no_contact"]);

        expect(people.map(file.isArchived)).toEqual([true, false, true]);
      });

      test("starts nothing when none of these people can be restored", async () => {
        const { id } = await withoutCara([ANA, SILENT, CARA]);

        await expect(
          s.queries.readImport(s.caller(), id),
        ).resolves.toMatchObject({
          confirm: undefined,
          confirmNote: undefined,
          cannotConfirm: { happened: "There are no rows you can write." },
        });
        await expect(
          pressConfirm(s, id, { notWritten: ["no_contact"] }),
        ).resolves.toMatchObject({
          outcome: "refused",
          code: "no_writable_rows",
        });
      });
    });

    test("joins the rows of a person who has two source IDs", async () => {
      const ana = await archivedAna();
      await file.alsoBind({ sourceId: "D-9" });
      const silent = whenRestored(ana);

      const { id } = await file.plan([ANA, { ...SILENT, donor: "D-9" }]);
      await file.decide(id, "use_match");
      await file.run(id);

      expect(silent[0]).toBe(true);
    });

    test.each([
      ["saves", [], true, false],
      ["needs", ["no_contact"], false, true],
    ] as const)(
      "%s what a row asks for that somebody matched to the person by hand",
      async (_, locked, saves, staysArchived) => {
        const [ana = "", ben = ""] = await file.importedBefore([ANA, BEN]);
        await file.alsoBind({ sourceId: "D-9" });
        await file.alsoBind({
          sourceId: "D-9",
          bindingRole: "contact",
          target: { kind: "person", id: ben },
        });
        s.crm.archive(ana, "import_reversal");
        const silent = whenRestored(ana);

        const { id } = await file.plan([
          ANA,
          { ...SILENT, donor: "D-9" },
          CARA,
        ]);

        await file.decide(id, "use_match");
        saved(await file.decideOne(id, 3, "use_match", ana));
        lock(...locked);
        await file.run(id, locked);

        expect(silent).toEqual(saves ? [true] : []);
        expect(file.isArchived(ana)).toBe(staysArchived);
      },
    );

    test.each([
      ["saves", [], [true], false, "added", null],
      ["needs", ["no_contact"], [], true, "not_added", "restriction_not_saved"],
    ] as const)(
      "%s what a row asks for that shares the address of a row matched to the person by hand",
      async (_, locked, restored, staysArchived, outcome, reason) => {
        const [ana = "", ben = ""] = await file.importedBefore([ANA, BEN]);
        await file.alsoBind({ sourceId: "D-9" });
        await file.alsoBind({
          sourceId: "D-9",
          bindingRole: "contact",
          target: { kind: "person", id: ben },
        });
        s.crm.archive(ana, "import_reversal");
        const silent = whenRestored(ana);

        const { id } = await file.plan([
          ANA,
          { ...AT_HOME, donor: "D-9" },
          { ...SAME_ADDRESS, ...WISH },
          CARA,
        ]);

        await file.decide(id, "use_match");
        saved(await file.decideOne(id, 3, "use_match", ana));
        lock(...locked);
        await file.run(id, locked);

        expect(silent).toEqual(restored);
        expect(file.isArchived(ana)).toBe(staysArchived);
        await expect(file.stored(id)).resolves.toContainEqual([
          4,
          outcome,
          reason,
        ]);
      },
    );

    test.each([
      ["saves", [], [true], false, "added", null],
      ["needs", ["no_contact"], [], true, "not_added", "restriction_not_saved"],
    ] as const)(
      "%s what a row asks for that shares the address of a row matched to the person without a decision",
      async (_, locked, restored, staysArchived, outcome, reason) => {
        const ana = await archivedAna();
        const silent = whenRestored(ana);
        findsAtHome({ found: "one_person", record: known(ana) });

        const { id } = await file.plan([
          ANA,
          SAME_ADDRESS,
          { ...SAME_ADDRESS, ...WISH, donor: "D-9" },
          CARA,
        ]);

        await file.decide(id, "use_match");
        saved(await file.decideOne(id, 4, "add_as_new"));
        lock(...locked);
        await file.run(id, locked);

        expect(silent).toEqual(restored);
        expect(file.isArchived(ana)).toBe(staysArchived);
        await expect(file.stored(id)).resolves.toContainEqual([
          4,
          outcome,
          reason,
        ]);
      },
    );

    test("takes nothing from the rows beside one that was matched to the person by hand and then left out", async () => {
      const [ana = "", ben = ""] = await file.importedBefore([ANA, BEN]);
      await file.alsoBind({ sourceId: "D-9" });
      await file.alsoBind({
        sourceId: "D-9",
        bindingRole: "contact",
        target: { kind: "person", id: ben },
      });
      s.crm.archive(ana, "import_reversal");

      const { id } = await file.plan([
        ANA,
        { ...AT_HOME, donor: "D-9" },
        { ...SAME_ADDRESS, ...WISH },
      ]);

      await file.decide(id, "use_match");
      saved(await file.decideOne(id, 3, "use_match", ana));
      await file.decideAgain(id, 3, "no_change", "leave_out");
      await file.run(id);

      expect(file.isArchived(ana)).toBe(false);
      expect(isSilent(ana)).toBe(false);
      expect(isSilent(file.personIn(id, 4))).toBe(true);
    });

    test.each([
      [
        "source ID",
        [],
        [ANA, { ...ANA, donor: "D-9" }, { ...BEN, ...WISH, donor: "D-9" }],
      ],
      [
        "source ID",
        ["no_contact"],
        [ANA, { ...ANA, donor: "D-9" }, { ...BEN, ...WISH, donor: "D-9" }],
      ],
      [
        "address",
        [],
        [ANA, { ...AT_HOME, donor: "D-9" }, { ...SAME_ADDRESS, ...WISH }],
      ],
      [
        "address",
        ["no_contact"],
        [ANA, { ...AT_HOME, donor: "D-9" }, { ...SAME_ADDRESS, ...WISH }],
      ],
    ] as const)(
      "asks for nothing that a row with the same %s asks for which staff matched to somebody else, when %j can't be saved",
      async (_, locked, rows) => {
        const { ana, ben } = await withTwoPeople();
        findsAtHome({
          found: "several_people",
          records: [known(ana), known(ben)],
        });

        const { id } = await file.plan(rows);
        await file.decide(id, "use_match");
        saved(await file.decideOne(id, 3, "use_match", ana));
        saved(await file.decideOne(id, 4, "use_match", ben));
        lock(...locked);
        await file.run(id, locked);

        expect(file.isArchived(ana)).toBe(false);
        expect(isSilent(ana)).toBe(false);
        expect(isSilent(ben)).toBe(locked.length === 0);
      },
    );

    test.each([
      ["saves", [], [true], false],
      ["needs", ["no_contact"], [], true],
    ] as const)(
      "%s what a row with the same address asks for that the check matched to somebody else",
      async (_, locked, restored, staysArchived) => {
        const { ana, ben } = await withTwoPeople();
        const silent = whenRestored(ana);
        findsAtHome({ found: "one_person", record: known(ben) });

        const { id } = await file.plan([
          AT_HOME,
          { ...SAME_ADDRESS, ...WISH },
          CARA,
        ]);

        await file.decide(id, "use_match");
        await file.keepAddress(id, 2);
        lock(...locked);
        await file.run(id, locked);

        expect(silent).toEqual(restored);
        expect(file.isArchived(ana)).toBe(staysArchived);
        expect(isSilent(ben)).toBe(locked.length === 0);
      },
    );

    test.each([
      ["saves", [], [true], false],
      ["needs", ["no_contact"], [], true],
    ] as const)(
      "%s what a row of an address service asks for that the check matched to somebody else",
      async (_, locked, restored, staysArchived) => {
        const { ana, ben } = await withTwoPeople();
        const silent = whenRestored(ana);
        findsAtHome({ found: "one_person", record: known(ben) });

        const { id } = await file.plan(
          [AT_HOME, { ...SAME_ADDRESS, ...WISH, street: "1 Main St" }, CARA],
          true,
        );

        await file.decide(id, "use_match");
        saved(await file.decideOne(id, 3, "use_match"));
        await file.keepAddress(id, 2);
        lock(...locked);
        await file.run(id, locked);

        expect(silent).toEqual(restored);
        expect(file.isArchived(ana)).toBe(staysArchived);
        expect(isSilent(ben)).toBe(locked.length === 0);
      },
    );

    test.each([
      ["saves", [], [true], false],
      ["needs", ["no_contact"], [], true],
    ] as const)(
      "%s what a row matched by hand asks for that the person still had when the file was checked",
      async (_, locked, restored, staysArchived) => {
        const { ana } = await withTwoPeople();
        const silent = whenRestored(ana);
        s.crm.personOf(ana).restrictions.add("no_contact");

        const { id } = await file.plan([
          ANA,
          { ...SILENT, donor: "D-9" },
          CARA,
        ]);

        await file.decide(id, "use_match");
        saved(await file.decideOne(id, 3, "use_match", ana));
        await expect(file.groupsOf(id)).resolves.toMatchObject({
          no_change: 1,
        });
        s.crm.personOf(ana).restrictions.delete("no_contact");
        lock(...locked);
        await file.run(id, locked);

        expect(silent).toEqual(restored);
        expect(file.isArchived(ana)).toBe(staysArchived);
      },
    );

    test("shares a wish between two archived people whom another row of the file joins", async () => {
      const twin = { first_name: ANA.first_name, donor: "D-7" };
      const people = await file.importedBefore([ANA, twin]);

      for (const person of people) {
        s.crm.archive(person, "import_reversal");
      }

      const { id } = await file.plan([
        AT_HOME,
        { ...SAME_ADDRESS, ...twin, ...WISH },
        SAME_ADDRESS,
      ]);

      await file.decide(id, "use_match");
      await file.keepAddress(id, 2);
      await file.run(id);

      expect(people.map(file.isArchived)).toEqual([false, false]);
      expect(people.map(isSilent)).toEqual([true, true]);
    });

    test("saves what a row matched by hand asks for, also while the person stays archived", async () => {
      const [ana = "", ben = ""] = await file.importedBefore([ANA, BEN]);
      await file.alsoBind({ sourceId: "D-9" });
      await file.alsoBind({
        sourceId: "D-9",
        bindingRole: "contact",
        target: { kind: "person", id: ben },
      });
      s.crm.archive(ana, "import_reversal");

      const { id } = await file.plan([
        SILENT,
        { ...ANA, donor: "D-9", no_mail: "yes" },
        CARA,
      ]);

      await file.decide(id, "use_match");
      saved(await file.decideOne(id, 3, "use_match", ana));
      lock("no_contact");

      await expect(noticesIn(id)).resolves.toEqual([
        [2, NOT_EDITABLE],
        [3, undefined],
      ]);
      await file.run(id, ["no_contact"]);

      await expect(file.stored(id)).resolves.toEqual([
        [2, "not_filled_in", "restriction_not_saved"],
        [3, "filled_in", null],
        [4, "added", null],
      ]);
      expect([...s.crm.personOf(ana).restrictions]).toEqual(["no_mail"]);
      expect(file.isArchived(ana)).toBe(true);
    });

    test.each([
      ["saves", [], "Add 2 people and update 1", "added", null],
      [
        "can't save",
        ["no_contact"],
        "Add 1 person and update 1",
        "not_added",
        "restriction_not_saved",
      ],
    ] as const)(
      "restores a person whose other row adds somebody new, when it %s what that row asks for",
      async (_, locked, confirm, outcome, reason) => {
        const ana = await archivedAna();
        const { find } = s.answers;

        s.answers.find = (person) =>
          person.values.some(({ value }) => value === "Ana")
            ? {
                found: "one_person",
                record: { id: ana, revision: "r1", firstName: "differs" },
              }
            : (find?.(person) ?? { found: "nobody" });

        const { id } = await file.plan([
          ANA,
          { first_name: "Ana", ...WISH },
          BEN,
        ]);

        await file.decide(id, "use_match");
        saved(await file.decideOne(id, 3, "add_as_new"));
        lock(...locked);

        await expect(
          s.queries.readImport(s.caller(), id),
        ).resolves.toMatchObject({ confirm });

        await file.run(id, locked);

        await expect(file.stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, outcome, reason],
          [4, "added", null],
        ]);
        expect(file.isArchived(ana)).toBe(false);
        expect(isSilent(ana)).toBe(false);
      },
    );

    test.each<readonly [string, readonly Row[]]>([
      ["that row asks for it", [AT_HOME, { ...SAME_ADDRESS, ...WISH }]],
      ["their own row asks for it", [{ ...AT_HOME, ...WISH }, SAME_ADDRESS]],
    ])(
      "shares a wish with a row that has only their name and email: %s",
      async (_, rows) => {
        const ana = await archivedAna();
        const silent = whenRestored(ana);
        const { id } = await file.plan(rows);
        await file.decide(id, "use_match");
        await file.keepAddress(id, 2);
        await file.run(id);

        await expect(file.stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, "added", null],
        ]);
        expect(silent[0]).toBe(true);
        expect(isSilent(file.personIn(id, 3))).toBe(true);
      },
    );

    test("leaves a person archived when a row with only their name and email asks for what can't be saved", async () => {
      const ana = await archivedAna();

      const { id } = await file.plan([
        AT_HOME,
        { ...SAME_ADDRESS, ...WISH },
        BEN,
      ]);

      await file.decide(id, "use_match");
      await file.keepAddress(id, 2);
      lock("no_contact");

      await expect(noticesIn(id)).resolves.toEqual([[2, NOT_EDITABLE]]);
      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          confirm: "Add 1 person",
        },
      );
      await file.run(id, ["no_contact"]);

      await expect(file.stored(id)).resolves.toEqual([
        [2, "not_filled_in", "restriction_not_saved"],
        [3, "not_added", "restriction_not_saved"],
        [4, "added", null],
      ]);
      expect(file.isArchived(ana)).toBe(true);
    });

    test("asks for nothing that another person's row asks for", async () => {
      const [ana = "", ben = ""] = await file.importedBefore([ANA, BEN]);
      s.crm.archive(ana, "import_reversal");
      s.crm.archive(ben, "import_reversal");
      const { id } = await file.plan([ANA, { ...BEN, no_contact: "yes" }]);
      await file.decide(id, "use_match");
      lock("no_contact");
      await file.run(id, ["no_contact"]);

      expect([ana, ben].map(file.isArchived)).toEqual([false, true]);
      expect([ana, ben].map(isSilent)).toEqual([false, false]);
    });

    test("restores a person whose wish is in Asym already", async () => {
      const ana = await archivedAna(SILENT);
      const { id } = await file.plan([ANA, SILENT]);
      await file.decide(id, "use_match");
      await file.run(id);

      expect(isSilent(ana)).toBe(true);
      await expect(file.kindsIn(id)).resolves.toEqual(["person_unarchived"]);
      await expect(file.stored(id)).resolves.toEqual([
        [2, "filled_in", null],
        [3, "not_filled_in", "nothing_written"],
      ]);
    });

    test("takes a yes from any row, whatever the row itself says", async () => {
      const ana = await archivedAna();
      const silent = whenRestored(ana);
      const { id } = await file.plan([{ ...ANA, no_contact: "no" }, SILENT]);
      await file.decide(id, "use_match");
      await file.run(id);

      expect(silent[0]).toBe(true);
    });

    test("saves what a row asks for that isn't written itself", async () => {
      const email = "home@example.org";
      file.inAsym.know("Dora");
      const ana = await archivedAna();
      const silent = whenRestored(ana);

      const { id } = await file.plan([
        ANA,
        { ...SILENT, email },
        { ...DORA, email },
      ]);

      await file.decide(id, "use_match");
      saved(await file.decideOne(id, 4, "use_match"));
      const open = await file.rowsIn(id, "needs_decision");

      saved(
        await s.commands.decideHolder(s.caller(), {
          operationId: randomUUID(),
          importId: id,
          planRevision: (await readImport(s, id)).plan?.revision,
          row: 4,
          seenAddress: open.rows[0]?.sharedAddress?.seen,
          keepsAddress: true,
        }),
      );

      const { sight } = s.answers;
      await s.handToColleague();

      s.answers.sight = (person, viewer) =>
        person === ana
          ? (sight?.(person, viewer) ?? { sight: "hidden" })
          : { sight: "hidden" };
      await file.run(id);

      await expect(file.stored(id)).resolves.toMatchObject([
        [2, "filled_in", null],
        [3, "not_filled_in", "changed_since_check"],
        [4, "not_filled_in", "changed_since_check"],
      ]);
      expect(silent).toEqual([true]);
    });

    test("leaves a person archived when the right to save it ends during the import", async () => {
      const ana = await archivedAna();
      const { id } = await file.plan([ANA, SILENT, BEN]);
      await file.decide(id, "use_match");
      await file.start(id);
      lock("no_contact");
      await drain(world.work, file.importJob(), s.planBox);

      await expect(file.stored(id)).resolves.toEqual([
        [2, "not_filled_in", "restriction_not_saved"],
        [3, "not_filled_in", "restriction_not_saved"],
        [4, "added", null],
      ]);
      expect(file.isArchived(ana)).toBe(true);
    });

    test.each([
      ["stays", []],
      ["ends", ["no_contact"]],
    ] as const)(
      "stores what it saved for another row when the answer got lost and the right %s",
      async (_, locked) => {
        const ana = await archivedAna();
        const { id } = await file.plan([ANA, SILENT]);
        await file.decide(id, "use_match");
        const goOn = await file.loseAnswerAbout(id, ana);
        lock(...locked);
        await goOn();

        await expect(file.kindsIn(id)).resolves.toEqual(IN_ORDER);
        await expect(file.stored(id)).resolves.toMatchObject([
          [2, "filled_in", null],
          [3, "not_filled_in", expect.any(String)],
        ]);
        expect(file.isArchived(ana)).toBe(false);
        expect(isSilent(ana)).toBe(true);
      },
    );
  });
}
