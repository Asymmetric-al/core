import { importProfiles } from "@asym/lib/import/profiles";
import { beforeEach, describe, expect, test } from "vitest";

import { pressConfirm } from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { CARA, importsAgain } from "./importing-again";
import type { ImportingAgain } from "./importing-again";

const { chunkRows: BATCH } = importProfiles.current("staff-import");

type Row = Readonly<Record<string, string>>;

const NORA = { first_name: "Nora", donor: "N-77" };
const SILENT = { ...NORA, no_contact: "yes" };
const OLAF = { first_name: "Olaf", donor: "N-78" };
const AT_ADDRESS = { first_name: "Nora", email: "nora@example.org" };

const NOT_EDITABLE = "This row won't be written: you can't edit No contact.";

const newPeople = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    first_name: `New ${index}`,
    donor: `N-1${index}`,
  }));

const FROM_ANOTHER_ROW = ["not_added", "same_person_in_file"];

export function describeAddedWishes(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let s: Stage;
    let file: ImportingAgain;

    beforeEach(async () => {
      ({ s, file } = await importsAgain(await makeWorld()));
    });

    const wishesOf = (importId: string, row: number) =>
      [...s.crm.personOf(file.personIn(importId, row)).restrictions].toSorted();

    const lock = (...keys: readonly string[]) => {
      s.answers.mayEdit = (field) => !keys.includes(field);
    };

    const refuseRow = (refused: number) => {
      s.answers.next = ({ origin }) =>
        origin.row === refused
          ? { outcome: "refused", code: "owner_refused" }
          : undefined;
    };

    test.each<readonly [string, readonly Row[]]>([
      ["the next row", [NORA, SILENT]],
      ["a row of a later batch", [NORA, ...newPeople(BATCH), SILENT]],
      [
        "a row that shares only the address",
        [
          { ...AT_ADDRESS, donor: "N-77" },
          { ...AT_ADDRESS, no_contact: "yes" },
        ],
      ],
      [
        "a row that is linked by another one",
        [
          AT_ADDRESS,
          { ...AT_ADDRESS, donor: "N-77" },
          { first_name: "N.", donor: "N-77", no_contact: "yes" },
        ],
      ],
    ])("is added together with what %s asks for", async (_, rows) => {
      const { id } = await file.plan(rows);
      await file.run(id);

      expect(wishesOf(id, 2)).toEqual(["no_contact"]);
      expect((await file.stored(id)).at(-1)).toEqual([
        rows.length + 1,
        ...FROM_ANOTHER_ROW,
      ]);
      expect(
        (await file.kindsIn(id)).filter((kind) => kind !== "person_created"),
      ).toEqual(["restriction_added"]);
    });

    test("is added with every wish of their rows, and each of them once", async () => {
      const { id } = await file.plan([
        { ...NORA, no_mail: "yes" },
        { ...SILENT, no_mail: "yes" },
        SILENT,
        OLAF,
      ]);

      await file.run(id);

      expect(
        s.asked.map(({ restrictions }) => restrictions.toSorted()),
      ).toEqual([["no_contact", "no_mail"], []]);
      expect(wishesOf(id, 2)).toEqual(["no_contact", "no_mail"]);
      expect(wishesOf(id, 5)).toEqual([]);
      await expect(file.kindsIn(id)).resolves.toEqual([
        "person_created",
        "restriction_added",
        "restriction_added",
        "person_created",
      ]);
    });

    test("is added with them by a later row when the first one is refused", async () => {
      const { id } = await file.plan([
        { ...NORA, no_mail: "yes" },
        NORA,
        SILENT,
      ]);

      refuseRow(2);
      await file.run(id);

      await expect(file.stored(id)).resolves.toEqual([
        [2, "not_added", "owner_refused"],
        [3, "added", null],
        [4, ...FROM_ANOTHER_ROW],
      ]);
      expect(wishesOf(id, 3)).toEqual(["no_contact", "no_mail"]);
    });

    test("isn't added while one of their rows asks for what can't be saved", async () => {
      const { id } = await file.plan([NORA, SILENT, OLAF]);
      lock("no_contact");
      await file.run(id, ["no_contact"]);

      await expect(file.stored(id)).resolves.toEqual([
        [2, "not_added", "restriction_not_saved"],
        [3, "not_added", "restriction_not_saved"],
        [4, "added", null],
      ]);
      expect(s.asked.map(({ origin }) => origin.row)).toEqual([4]);
    });

    test("is named before the import when they won't come in, and not counted", async () => {
      const { id } = await file.plan([NORA, SILENT, OLAF]);

      const notices = async () =>
        (await file.rowsIn(id, "new")).rows.map(({ row, notice }) => [
          row,
          notice,
        ]);

      await expect(notices()).resolves.toEqual([
        [2, undefined],
        [3, undefined],
        [4, undefined],
      ]);

      lock("no_contact");

      await expect(notices()).resolves.toEqual([
        [2, NOT_EDITABLE],
        [3, NOT_EDITABLE],
        [4, undefined],
      ]);
      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          confirm: "Add 1 person",
          confirmNote:
            "2 rows won't be written, because you can't edit a field they need.",
        },
      );
    });

    test("isn't named any more once the import was confirmed", async () => {
      const { id } = await file.plan([NORA, SILENT]);
      await file.start(id);
      lock("no_contact");

      expect(
        (await file.rowsIn(id, "new")).rows.map(({ row, notice }) => [
          row,
          notice,
        ]),
      ).toEqual([
        [2, undefined],
        [3, undefined],
      ]);
    });

    test("is held back only by the wishes that can't be saved", async () => {
      const { id } = await file.plan([NORA, { ...SILENT, no_mail: "yes" }]);
      lock("no_contact");

      expect((await file.rowsIn(id, "new")).rows).toMatchObject([
        { row: 2, notice: NOT_EDITABLE },
        { row: 3, notice: NOT_EDITABLE },
      ]);
    });

    test("is offered to nobody who can't open the other people and can't save that wish", async () => {
      await file.importedBefore([CARA]);

      const { id } = await file.plan([
        NORA,
        SILENT,
        { ...CARA, employer: "North" },
      ]);

      await s.handToColleague();
      s.answers.sight = () => ({ sight: "hidden" });

      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        { confirm: "Add or update people you can access" },
      );

      lock("no_contact");

      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          confirm: undefined,
          cannotConfirm: { happened: "There are no rows you can write." },
        },
      );
      await expect(
        pressConfirm(s, id, { notWritten: ["no_contact"] }),
      ).resolves.toMatchObject({
        outcome: "refused",
        code: "no_writable_rows",
      });
    });

    test("asks for nothing by a row that was left out", async () => {
      file.inAsym.know("Dora");

      const { id } = await file.plan([
        NORA,
        { first_name: "Dora", donor: "N-77", no_contact: "yes" },
      ]);

      await file.decideOne(id, 3, "leave_out");
      lock("no_contact");
      await file.run(id, ["no_contact"]);

      await expect(file.stored(id)).resolves.toEqual([[2, "added", null]]);
      expect(wishesOf(id, 2)).toEqual([]);
    });

    test.each<readonly [string, readonly Row[], string]>([
      ["a source ID", [NORA, SILENT], "donor"],
      [
        "a source ID and an address",
        [
          { ...NORA, ...AT_ADDRESS },
          { ...SILENT, ...AT_ADDRESS },
        ],
        "donor",
      ],
      [
        "an address",
        [AT_ADDRESS, { ...AT_ADDRESS, no_contact: "yes" }],
        "email",
      ],
    ])(
      "keeps the wish of every row that names them by %s, also when that can't be saved",
      async (_, rows, locked) => {
        const { id } = await file.plan(rows);
        lock(locked);
        await file.run(id, [locked]);

        const added = (await file.stored(id)).flatMap(([row, outcome]) =>
          outcome === "added" ? [wishesOf(id, row)] : [],
        );

        expect(added.length).toBeGreaterThan(0);
        expect(new Set(added.map((wishes) => wishes.join(",")))).toEqual(
          new Set(["no_contact"]),
        );
      },
    );

    test("doesn't come in by any row when neither the source ID nor the wish can be saved", async () => {
      const { id } = await file.plan([NORA, SILENT, OLAF]);
      const locked = ["donor", "no_contact"];
      lock(...locked);

      expect((await file.rowsIn(id, "new")).rows).toMatchObject([
        { row: 2, notice: NOT_EDITABLE },
        { row: 3, notice: NOT_EDITABLE },
        { row: 4 },
      ]);

      await file.run(id, locked);

      await expect(file.stored(id)).resolves.toEqual([
        [2, "not_added", "restriction_not_saved"],
        [3, "not_added", "restriction_not_saved"],
        [4, "added", null],
      ]);
    });
  });
}
