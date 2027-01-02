import { beforeEach, describe, expect, test } from "vitest";

import { saved } from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { idOf } from "../issue-2568/known-people";
import { importsAgain } from "./importing-again";
import type { ImportingAgain } from "./importing-again";

type Row = Readonly<Record<string, string>>;

const ID = { first_name: "Nora", donor: "N-77" };
const ADDRESS = { first_name: "Nora", email: "nora@example.org" };
const BOTH = { ...ID, ...ADDRESS };
const ELSEWHERE = { first_name: "Nora", email: "nora@example.net" };
const SILENT = { no_contact: "yes" };
const OLAF = { first_name: "Olaf", donor: "N-78" };

const NOT_EDITABLE = "This row won't be written: you can't edit No contact.";

const KINDS = ["id", "address", "both"] as const;

type Kind = (typeof KINDS)[number];

const ORDERS = KINDS.flatMap((first) =>
  KINDS.flatMap((second) =>
    KINDS.flatMap((third) =>
      new Set([first, second, third]).size === 3
        ? [[first, second, third] as const]
        : [],
    ),
  ),
);

const PEOPLE = ORDERS.flatMap((order) =>
  order.map((silent, place) => ({
    name: `${order.join(", ")}: row ${place + 1} asks`,
    order,
    silent,
  })),
);

const rowOf = (kind: Kind, person: number, asks: boolean) => ({
  first_name: "Nora",
  ...(kind !== "address" && { donor: `N-${100 + person}` }),
  ...(kind !== "id" && { email: `nora${person}@example.org` }),
  ...(asks && SILENT),
});

const ROWS = PEOPLE.flatMap(({ order, silent }, person) =>
  order.map((kind) => rowOf(kind, person, kind === silent)),
);

const firstRowOf = (person: number) => person * KINDS.length + 2;

const LOCKS = [
  ["everything", []],
  ["no source ID", ["donor"]],
  ["no email", ["email"]],
  ["neither source ID nor email", ["donor", "email"]],
] as const;

const CHAINS: readonly (readonly [string, readonly Row[]])[] = [
  [
    "one source ID at two addresses",
    [{ ...ADDRESS, ...SILENT }, ID, BOTH, { ...ID, ...ELSEWHERE }, ELSEWHERE],
  ],
  [
    "two addresses before their source ID",
    [ELSEWHERE, { ...ADDRESS, ...SILENT }, ID, { ...ID, ...ELSEWHERE }, BOTH],
  ],
];

const MATCHED: readonly Readonly<{
  wishes: readonly string[];
  values: Row;
  row: Row;
}>[] = [
  { wishes: [], values: {}, row: { employer: "North" } },
  { wishes: [], values: {}, row: {} },
  {
    wishes: ["no_contact"],
    values: { employer: "South" },
    row: { employer: "North" },
  },
  { wishes: ["no_contact"], values: {}, row: {} },
];

const PLACES = ["id", "later", "address"] as const;

const KNOWN = MATCHED.flatMap(({ row, ...known }, kind) =>
  PLACES.map((place) => {
    const name = `${place}-${kind}`;
    const donor = `K-${name}`;
    const email = `${name}@example.org`;
    const own = { first_name: name, donor, ...SILENT, ...row };
    const other = { first_name: "N.", donor };

    const rows: Readonly<Record<(typeof PLACES)[number], readonly Row[]>> = {
      id: [own, other],
      later: [other, own],
      address: [
        { ...own, email },
        { first_name: `${name} Ann`, email },
      ],
    };

    return { ...known, name, rows: rows[place] };
  }),
);

export function describeOnePerson(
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
      [...s.crm.personOf(file.personIn(importId, row)).restrictions].join(", ");

    const lock = (keys: readonly string[]) => {
      s.answers.mayEdit = (field) => !keys.includes(field);
    };

    const wishesIn = async (importId: string) =>
      (await file.stored(importId)).flatMap(([row, outcome]) =>
        outcome === "added" ? [[row, wishesOf(importId, row)]] : [],
      );

    const wishesAfter = async (
      rows: readonly Row[],
      locked: readonly string[] = [],
    ) => {
      const { id } = await file.plan(rows);
      lock(locked);
      await file.run(id, locked);

      return await wishesIn(id);
    };

    test.each(LOCKS)(
      "gives each of them what any row asks for, in every order, when the import saves %s",
      async (_, locked) => {
        const { id } = await file.plan(ROWS);
        lock(locked);
        await file.run(id, locked);
        const added = new Map<number, Set<string>>();

        for (const [row, outcome] of await file.stored(id)) {
          if (outcome === "added") {
            const person = Math.floor((row - firstRowOf(0)) / KINDS.length);
            const wishes = added.get(person) ?? new Set();
            added.set(person, wishes.add(wishesOf(id, row)));
          }
        }

        expect(
          PEOPLE.map(({ name }, person) => [
            name,
            [...(added.get(person) ?? [])],
          ]),
        ).toEqual(PEOPLE.map(({ name }) => [name, ["no_contact"]]));
      },
    );

    test.each([
      ["only that", ["no_contact"]],
      ["that and the source ID", ["no_contact", "donor"]],
      ["that and the email", ["no_contact", "email"]],
      ["any of the three", ["no_contact", "donor", "email"]],
    ])(
      "adds none of them when what one row asks for can't be saved, in every order: %s",
      async (_, locked) => {
        const { id } = await file.plan([...ROWS, OLAF]);
        lock(locked);

        const last = firstRowOf(PEOPLE.length);
        const waiting = ROWS.map((_row, index) => index + firstRowOf(0));

        expect(
          (await file.rowsIn(id, "new")).rows.flatMap(({ row, notice }) =>
            row < last ? [[row, notice]] : [],
          ),
        ).toEqual(waiting.map((row) => [row, NOT_EDITABLE]));

        await expect(
          s.queries.readImport(s.caller(), id),
        ).resolves.toMatchObject({ confirm: "Add 1 person" });

        await file.run(id, locked);

        await expect(file.stored(id)).resolves.toEqual([
          ...waiting.map((row) => [row, "not_added", "restriction_not_saved"]),
          [last, "added", null],
        ]);
      },
    );

    test.each(
      CHAINS.flatMap(([name, rows]) =>
        LOCKS.map(([saves, locked]) => ({ name, saves, rows, locked })),
      ),
    )(
      "follows them through $name, when the import saves $saves",
      async ({ rows, locked }) => {
        const found = await wishesAfter(rows, locked);

        expect(found.length).toBeGreaterThan(0);
        expect(found).toEqual(found.map(([row]) => [row, "no_contact"]));
      },
    );

    test.each<readonly [string, readonly Row[], readonly string[]]>([
      [
        "a row without a source ID fits two people",
        [BOTH, { ...BOTH, donor: "N-79" }, { ...ADDRESS, ...SILENT }],
        ["no_contact", "no_contact"],
      ],
      [
        "only one of two rows has a second name",
        [
          { ...ADDRESS, ...SILENT },
          { ...BOTH, first_name: "Nora Ann" },
        ],
        ["no_contact", "no_contact"],
      ],
      [
        "two rows have different source IDs",
        [
          { ...BOTH, ...SILENT },
          { ...BOTH, donor: "N-79" },
        ],
        ["no_contact", ""],
      ],
      [
        "two rows have different source IDs, and somebody else's row has none",
        [
          { ...BOTH, ...SILENT },
          { ...BOTH, donor: "N-79" },
          { ...ADDRESS, first_name: "Olaf" },
        ],
        ["no_contact", "", ""],
      ],
      [
        "two rows have different first names",
        [
          { ...ADDRESS, ...SILENT },
          { ...ADDRESS, first_name: "Olaf" },
        ],
        ["no_contact", ""],
      ],
    ])(
      "decides who gets a wish at a shared address when %s",
      async (_, rows, wishes) => {
        const { id } = await file.plan(rows);
        await file.keepAddress(id, 2);
        await file.run(id);

        expect((await wishesIn(id)).map(([, asked]) => asked)).toEqual(wishes);
      },
    );

    test.each<readonly [string, readonly Row[], number, number]>([
      [
        "asks for something",
        [ID, { ...ID, first_name: "Dora", ...SILENT }],
        3,
        2,
      ],
      [
        "comes in first",
        [
          { ...ID, first_name: "Dora" },
          { ...ID, ...SILENT },
        ],
        2,
        2,
      ],
    ])(
      "keeps the wish when a row that %s was left out, checked again and taken back",
      async (_, rows, left, first) => {
        file.inAsym.know("Dora");
        const { id } = await file.plan(rows);
        saved(await file.decideOne(id, left, "leave_out"));
        await file.checkAgain(id);
        await file.takeBack(id, left);
        await file.run(id);

        await expect(wishesIn(id)).resolves.toEqual([[first, "no_contact"]]);
      },
    );

    test("learns from a row that was left out who shares its address, when the file is checked again", async () => {
      file.inAsym.know("Dora");

      const { id } = await file.plan(
        [BOTH, { ...BOTH, donor: "N-79", ...SILENT }, ADDRESS].map((row) => ({
          ...row,
          first_name: "Dora",
        })),
      );

      saved(await file.decideOne(id, 2, "add_as_new"));
      saved(await file.decideOne(id, 3, "add_as_new"));
      saved(await file.decideOne(id, 4, "leave_out"));
      await file.keepAddress(id, 2);
      await file.checkAgain(id);

      await expect(file.groupsOf(id)).resolves.toMatchObject({
        new: 2,
        left_out: 1,
      });

      await file.run(id);

      await expect(wishesIn(id)).resolves.toEqual([
        [2, "no_contact"],
        [3, "no_contact"],
      ]);
    });

    test.each<readonly [string, readonly Row[], readonly string[]]>([
      ["first", [{ ...ID, ...SILENT }, ID], ["no_contact", ""]],
      ["second", [ID, { ...ID, ...SILENT }], ["", "no_contact"]],
    ])(
      "forgets that an earlier check of the file joined them, when the %s row asks",
      async (_, rows, wishes) => {
        const { id } = await file.plan(rows);
        await file.checkWithout(id, rows, "donor");
        await file.run(id);

        expect((await wishesIn(id)).map(([, asked]) => asked)).toEqual(wishes);
      },
    );

    test("takes nothing from the rows of another import", async () => {
      await file.plan([{ ...ID, ...SILENT }]);

      await expect(
        wishesAfter([OLAF, { first_name: "Paul", ...SILENT }]),
      ).resolves.toEqual([
        [2, ""],
        [3, "no_contact"],
      ]);
    });

    describe("when the check finds one of them in Asym", () => {
      const rows = KNOWN.flatMap((known) => known.rows);

      const rowsThat = (ask: boolean) =>
        rows.flatMap((row, index) =>
          "no_contact" in row === ask ? [index + 2] : [],
        );

      const planned = async () => {
        for (const { name, values, wishes } of KNOWN) {
          const person = s.crm.personOf(file.inAsym.know(name, values));

          for (const wish of wishes) {
            person.restrictions.add(wish);
          }
        }

        const { id } = await file.plan([...rows, OLAF]);

        for (const row of rowsThat(true)) {
          if ("email" in (rows[row - 2] ?? {})) {
            await file.keepAddress(id, row);
          }
        }

        await expect(file.groupsOf(id)).resolves.toMatchObject({
          new: 13,
          fill_in: 7,
          kept: 3,
          no_change: 2,
        });

        return id;
      };

      test.each([
        ["what links them can't be saved", ["donor", "email"], []],
        [
          "they aren't there any more",
          ["donor"],
          KNOWN.map(({ name }) => name),
        ],
      ])(
        "adds nobody without what their rows ask for when %s",
        async (_, locked, gone) => {
          const id = await planned();

          for (const name of gone) {
            s.crm.gone.add(idOf(name));
          }

          lock(locked);
          await file.run(id, locked);

          await expect(wishesIn(id)).resolves.toEqual([
            ...rowsThat(false).map((row) => [row, "no_contact"]),
            [rows.length + 2, ""],
          ]);
        },
      );

      test("adds nobody else when what their rows ask for can't be saved", async () => {
        const id = await planned();
        lock(["no_contact"]);

        expect(
          (await file.rowsIn(id, "new")).rows.map(({ row, notice }) => [
            row,
            notice,
          ]),
        ).toEqual([
          ...rowsThat(false).map((row) => [row, NOT_EDITABLE]),
          [rows.length + 2, undefined],
        ]);

        await expect(
          s.queries.readImport(s.caller(), id),
        ).resolves.toMatchObject({ confirm: "Add 1 person" });

        await file.run(id, ["no_contact"]);

        await expect(wishesIn(id)).resolves.toEqual([[rows.length + 2, ""]]);
      });

      test("still updates them when only another row asks for what can't be saved", async () => {
        file.inAsym.know("Nora");

        const { id } = await file.plan([
          { ...ID, employer: "North" },
          { ...ID, ...SILENT, first_name: "N." },
        ]);

        lock(["no_contact"]);

        await expect(
          s.queries.readImport(s.caller(), id),
        ).resolves.toMatchObject({ confirm: "Update 1 person" });

        await file.run(id, ["no_contact"]);

        await expect(file.stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, "not_added", "restriction_not_saved"],
        ]);
      });
    });

    test("gives somebody in Asym only what their own row asks for when staff matched it by hand", async () => {
      file.inAsym.know("Dora");

      const { id } = await file.plan(
        [
          { ...ADDRESS, no_mail: "yes" },
          { ...ADDRESS, ...SILENT },
        ].map((row) => ({ ...row, first_name: "Dora" })),
      );

      saved(await file.decideOne(id, 2, "use_match"));
      saved(await file.decideOne(id, 3, "add_as_new"));
      await file.keepAddress(id, 2);
      await file.run(id);

      expect([...s.crm.personOf(idOf("Dora")).restrictions]).toEqual([
        "no_mail",
      ]);
      await expect(wishesIn(id)).resolves.toEqual([[3, "no_contact, no_mail"]]);
    });

    test("asks for nothing by a row that was left out, but still learns from it who belongs together", async () => {
      file.inAsym.know("Dora");

      const { id } = await file.plan(
        [
          { ...ID, no_mail: "yes" },
          { ...BOTH, no_contact: "yes" },
          ADDRESS,
        ].map((row) => ({ ...row, first_name: "Dora" })),
      );

      saved(await file.decideOne(id, 2, "add_as_new"));
      saved(await file.decideOne(id, 3, "leave_out"));
      saved(await file.decideOne(id, 4, "add_as_new"));
      await file.run(id);

      await expect(wishesIn(id)).resolves.toEqual([
        [2, "no_mail"],
        [4, "no_mail"],
      ]);
    });
  });
}
