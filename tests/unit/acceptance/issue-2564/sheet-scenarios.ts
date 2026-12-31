import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  createFileRecords,
  readFileValues,
} from "../../../../packages/api/src/admin/imports-migration/import-file-records";

import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { openImportReview } from "../../../../packages/api/src/identity/tenant-guard";
import { clientOf as serviceClient, drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import { failingOnce, recoverImport } from "../issue-2557/job-scenarios";
import { LEAVE_OUT, PERSON } from "../issue-2560/harness";
import { row, text, workbook } from "../issue-2087/harness";
import type { Fixture } from "../issue-2087/harness";
import {
  checkRows,
  FILE,
  PEOPLE_FIELDS,
  pressConfirm,
  previewOf,
  readImport,
  readSentFile,
  saved,
  sendFile,
  stage,
  start as startImport,
  target,
  toColumns,
  toReview,
  turnOn,
  upload,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import {
  fileOf,
  LISTED,
  NAMES,
  nameSheetRow,
  ONE_SHEET,
  people,
  readSheet,
  rowsOf,
  THREE_COLUMNS,
  THREE_SHEETS,
  uploadWorkbook,
} from "./harness";

const refused = (code: string) => ({ outcome: "refused", code });

const planSchema = z.looseObject({
  sheet: z.unknown().optional(),
  separator: z.unknown().optional(),
  mapping: z.looseObject({ columns: z.array(z.unknown()) }),
});

const twoSheets = (first: string, second: string): Fixture => ({
  sheets: [
    { name: "May", rows: first },
    { name: "June", rows: second },
  ],
});

export function describeSheets(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;
    let s: Stage;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
      s = stage(world);
    });

    const matched = async (record: ReturnType<typeof saved>) =>
      saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(record),
          columns: THREE_COLUMNS,
        }),
      );

    const checked = async (
      record: ReturnType<typeof saved>,
      sheet: number,
      headerRow: number,
    ) =>
      await checkRows(
        s,
        target(
          await matched(saved(await nameSheetRow(s, record, sheet, headerRow))),
        ),
      );

    const review = () =>
      openImportReview(s.caller().assignment, serviceClient(world.work));

    const storedFile = async (importId: string) => {
      const { client, subject } = s.caller();

      const direct = await createFileRecords(client, subject.tenantId).read(
        importId,
      );

      if (direct.outcome === "refused" || direct.file === undefined) {
        throw new Error("The import has no file");
      }

      const found = await readFileValues(
        review(),
        subject.tenantId,
        importId,
        direct.file.id,
      );

      if (found.outcome === "refused" || found.file === undefined) {
        throw new Error("The import has no file");
      }

      return found.file;
    };

    const planOf = async (importId: string, revision: number) => {
      const content = z
        .string()
        .parse(await world.storedPlan(importId, revision));

      return planSchema.parse(JSON.parse(content));
    };

    it("keeps a restriction on its own sheet through a round trip", async () => {
      s.offer(PERSON);
      const first = rowsOf([NAMES, ["Ana", "Reyes", "yes"]]);
      const second = rowsOf([NAMES, ["Ben", "Okoro", "ben@example.org"]]);
      const { id } = await uploadWorkbook(s, twoSheets(first, second));

      const choose = async (sheet: number) => {
        saved(await readSheet(s, await readImport(s, id), sheet));

        return saved(await nameSheetRow(s, await readImport(s, id), sheet, 1));
      };

      saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(await choose(1)),
          columns: [
            ...THREE_COLUMNS.slice(0, 2),
            { column: 3, field: "no_mail" },
          ],
        }),
      );
      const other = await choose(2);
      s.answers.mayEdit = (key) => key !== "no_mail";

      const preview = await s.queries.readFileStart(s.caller(), {
        ...previewOf(other),
        sheet: 2,
      });

      expect(preview).toEqual({
        separator: null,
        rows: [
          { row: 1, cells: ["First name", "Last name", ""] },
          { row: 2, cells: ["Ben", "Okoro", ""] },
        ],
      });
      const view = await s.queries.readImport(s.caller(), id);

      expect(JSON.stringify(view)).not.toMatch(/ben@example/u);
      await expect(
        s.commands.confirmColumns(s.caller(), {
          ...target(other),
          columns: THREE_COLUMNS,
        }),
      ).resolves.toMatchObject({
        outcome: "refused",
        code: "restriction_required",
        present: { columns: [3] },
      });

      s.answers.mayEdit = () => true;
      await matched(other);

      const back = await choose(1);

      await expect(
        s.commands.confirmColumns(s.caller(), {
          ...target(back),
          columns: [...THREE_COLUMNS.slice(0, 2), { column: 3, ...LEAVE_OUT }],
        }),
      ).resolves.toMatchObject({
        outcome: "refused",
        code: "restriction_required",
        present: { columns: [3] },
      });
    });

    it("uses the selected header to distinguish a locked heading from a first name on another sheet", async () => {
      s.offer(PERSON);

      const { id } = await uploadWorkbook(
        s,
        twoSheets(
          rowsOf([
            ["First name", "Last name", "May"],
            ["Ana", "Reyes", "yes"],
          ]),
          rowsOf([
            ["New members"],
            [...NAMES, " May "],
            ["May", "Okoro", "may@example.org", "no"],
          ]),
        ),
      );

      saved(await readSheet(s, await readImport(s, id), 1));
      saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(
            saved(await nameSheetRow(s, await readImport(s, id), 1, 1)),
          ),
          columns: [
            ...THREE_COLUMNS.slice(0, 2),
            { column: 3, field: "no_mail" },
          ],
        }),
      );
      s.answers.mayEdit = (key) => key !== "no_mail";
      saved(await readSheet(s, await readImport(s, id), 2));
      const second = await readImport(s, id);

      await expect(
        s.queries.readFileStart(s.caller(), { ...previewOf(second), sheet: 2 }),
      ).resolves.toMatchObject({
        rows: [
          { row: 1 },
          { row: 2, cells: ["", "Last name", "Email", ""] },
          { row: 3, cells: ["", "Okoro", "may@example.org", ""] },
        ],
      });

      const named = saved(await nameSheetRow(s, second, 2, 2));

      await expect(
        s.queries.readFileStart(s.caller(), { ...previewOf(named), sheet: 2 }),
      ).resolves.toMatchObject({
        rows: [
          { row: 1 },
          { row: 2, cells: [...NAMES, ""] },
          { row: 3, cells: ["May", "Okoro", "may@example.org", ""] },
        ],
      });
    });

    it.each([
      { restricted: "Preference", afterRevocation: "Email" },
      { restricted: "Email", afterRevocation: "Column 3" },
    ])(
      "keeps the headings after Confirm while allowed to edit $restricted from an earlier sheet",
      async ({ restricted, afterRevocation }) => {
        s.offer(PERSON);

        const { id } = await uploadWorkbook(
          s,
          twoSheets(
            rowsOf([
              [...NAMES.slice(0, 2), restricted],
              ["Ana", "Reyes", "yes"],
            ]),
            rowsOf([
              [...NAMES, "Shoe size"],
              ["Ben", "Okoro", "ben@example.org", "41"],
            ]),
          ),
        );

        saved(await readSheet(s, await readImport(s, id), 1));
        saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(
              saved(await nameSheetRow(s, await readImport(s, id), 1, 1)),
            ),
            columns: [
              ...THREE_COLUMNS.slice(0, 2),
              { column: 3, field: "no_mail" },
            ],
          }),
        );
        saved(await readSheet(s, await readImport(s, id), 2));

        const named = saved(
          await nameSheetRow(s, await readImport(s, id), 2, 1),
        );

        await checkRows(
          s,
          target(
            saved(
              await s.commands.confirmColumns(s.caller(), {
                ...target(named),
                columns: [...THREE_COLUMNS, { column: 4, ...LEAVE_OUT }],
              }),
            ),
          ),
        );

        const headings = async () => {
          const view = await s.queries.readImport(s.caller(), id);

          return view.outcome === "found"
            ? view.prepared?.mapping?.columns.map(({ header }) => header)
            : view.code;
        };

        await expect(headings()).resolves.toEqual([...NAMES, "Shoe size"]);
        expect((await pressConfirm(s, id)).outcome).toBe("recorded");
        await expect(headings()).resolves.toEqual([...NAMES, "Shoe size"]);

        s.answers.mayEdit = (key) => key !== "no_mail";
        await expect(headings()).resolves.toEqual([
          "First name",
          "Last name",
          afterRevocation,
          "Shoe size",
        ]);
      },
    );

    it.each([false, true])(
      "uses only the chosen rows after losing a worker (stop requested %s)",
      async (stop) => {
        const first = rowsOf([
          ["Old list"],
          NAMES,
          ["Old", "List", "old@example.org"],
        ]);

        const second = rowsOf([
          ["June list"],
          NAMES,
          ["Ana", "Reyes 😀", "ana@example.org"],
        ]);

        const { id } = await uploadWorkbook(s, twoSheets(first, second));

        saved(await readSheet(s, await readImport(s, id), 2));
        await checked(await readImport(s, id), 2, 2);

        const confirmed = await pressConfirm(s, id);

        if (confirmed.outcome === "refused" || confirmed.job === undefined) {
          throw new Error("Confirm gave no job");
        }

        const worker = () =>
          createPeopleImportJob({
            owners: s.owners,
            access: s.ports.access,
            registry: REGISTRY,
          });

        const box = s.planBox;
        await sendJob(confirmed.job, box.dispatcher);
        await expect(
          drain(
            failingOnce(world.work, "record_import_outcomes", "before"),
            worker(),
            box,
          ),
        ).rejects.toThrow("unexpected_failure");

        if (stop) {
          await expect(
            s.commands.end(s.caller(), {
              operationId: randomUUID(),
              importId: id,
              wish: "stop",
            }),
          ).resolves.toMatchObject({ import: { status: "stopping" } });
        }

        await recoverImport(world, box);
        await drain(world.work, worker(), box);

        expect(s.asked).toHaveLength(stop ? 1 : 2);

        for (const person of s.asked) {
          expect(person).toMatchObject({
            origin: { importId: id, row: 3 },
            values: [
              { field: "first_name", value: "Ana" },
              { field: "last_name", value: "Reyes 😀" },
              { field: "email", value: "ana@example.org" },
            ],
          });
        }

        expect(s.people.size).toBe(1);
        await expect(world.outcomes(id)).resolves.toMatchObject([
          {
            row_number: 3,
            outcome: "added",
            added_record_id: [...s.people.values()][0],
          },
        ]);
      },
    );

    it("goes on by itself with a workbook of one sheet", async () => {
      const { id } = await uploadWorkbook(s, ONE_SHEET);

      await expect(fileOf(s, id)).resolves.toMatchObject({
        state: "read",
        sheets: [{ ordinal: 1, name: "People", hidden: false }],
        sheet: 1,
        separator: undefined,
        otherSeparator: false,
        summary: {
          rows: 251,
          columns: 3,
          sheet: "People",
          text: undefined,
          formulas: 0,
        },
        letters: undefined,
      });

      const record = await checked(await readImport(s, id), 1, 1);

      expect(record.plan).toMatchObject({ rows: 250, new: 250 });
    });

    it("asks for the sheet before it reads a column, a heading or an example", async () => {
      const { id } = await uploadWorkbook(s, THREE_SHEETS);

      await expect(fileOf(s, id)).resolves.toMatchObject({
        state: "sheet_needed",
        sheets: LISTED,
        sheet: undefined,
        readAgain: false,
        otherSeparator: false,
        summary: undefined,
        advice: {
          happened: "This file has more than one sheet.",
          nextStep: "Choose the sheet to import.",
        },
      });
      await expect(storedFile(id)).resolves.toMatchObject({
        rowCount: undefined,
        columnEnds: undefined,
        samples: undefined,
        formulaCells: undefined,
      });
      await expect(
        s.queries.readFileStart(s.caller(), previewOf(await readImport(s, id))),
      ).resolves.toMatchObject({ rows: [] });
      await expect(
        nameSheetRow(s, await readImport(s, id), 3, 3),
      ).resolves.toMatchObject(refused("sheet_needed"));
    });

    it("counts the rows of the chosen sheet below its header row, with the numbers of Excel", async () => {
      const { id } = await uploadWorkbook(s, THREE_SHEETS);

      saved(await readSheet(s, await readImport(s, id), 3));

      const start = await s.queries.readFileStart(s.caller(), {
        ...previewOf(await readImport(s, id)),
        sheet: 3,
      });

      expect(start).toMatchObject({
        separator: null,
        rows: [
          { row: 1, cells: ["Members of the mission"] },
          { row: 3, cells: NAMES },
          { row: 4, cells: ["Ana1", "Reyes 😀", "ana1@example.org"] },
          {},
          {},
          {},
          {},
          {},
          {},
          {},
        ],
      });

      const record = await checked(await readImport(s, id), 3, 3);

      expect(record.plan).toMatchObject({ rows: 98, new: 98 });
      await expect(
        planOf(id, record.plan?.revision ?? 0),
      ).resolves.toMatchObject({
        sheet: { ordinal: 3, name: "Members 😀 2027" },
        headerRow: 3,
      });

      const rows = await s.queries.readRows(
        s.caller(),
        {
          importId: id,
          planRevision: record.plan?.revision ?? 0,
          group: "new",
        },
        { hidden: false },
      );

      expect(rows).toHaveProperty("rows.0.row", 4);
      expect(rows).toHaveProperty(
        "rows.0.cells",
        expect.arrayContaining([
          expect.objectContaining({ value: "Reyes 😀" }),
        ]),
      );
    });

    it("reads another sheet as another reading, and forgets the columns and the check", async () => {
      const { id } = await uploadWorkbook(
        s,
        twoSheets(rowsOf([NAMES, ...people(3)]), rowsOf([NAMES, ...people(5)])),
      );

      saved(await readSheet(s, await readImport(s, id), 1));

      const first = await checked(await readImport(s, id), 1, 1);
      const { readRevision } = await storedFile(id);

      expect(first.plan).toMatchObject({ rows: 3 });
      saved(await readSheet(s, first, 2));

      const second = await readImport(s, id);

      expect(second).toMatchObject({
        plan: undefined,
        mappingVersion: undefined,
      });
      expect(second.revision).toBeGreaterThan(first.revision);
      await expect(storedFile(id)).resolves.toMatchObject({
        sheet: 2,
        readRevision: (readRevision ?? 0) + 1,
      });
      await expect(nameSheetRow(s, second, 1, 1)).resolves.toMatchObject(
        refused("changed_elsewhere"),
      );

      const again = await checked(second, 2, 1);

      expect(again.plan).toMatchObject({ rows: 5 });
    });

    it("keeps the columns when the same sheet is read again", async () => {
      const { id } = await uploadWorkbook(s, ONE_SHEET);

      const named = saved(await nameSheetRow(s, await readImport(s, id), 1, 1));

      saved(await readSheet(s, named, 1));
      await expect(readImport(s, id)).resolves.toMatchObject({
        mappingVersion: named.mappingVersion,
      });
    });

    it("takes no answer for a sheet from a page that is out of date, and none for a sheet the file doesn't have", async () => {
      const { id } = await uploadWorkbook(s, THREE_SHEETS);
      const seen = await readImport(s, id);

      await expect(readSheet(s, seen, 4)).resolves.toMatchObject(
        refused("changed_elsewhere"),
      );
      saved(await readSheet(s, seen, 2));
      await expect(readSheet(s, seen, 3)).resolves.toMatchObject(
        refused("changed_elsewhere"),
      );
      await expect(storedFile(id)).resolves.toMatchObject({ sheet: 2 });
    });

    it("knows no file of another ministry", async () => {
      const { id, revision } = await uploadWorkbook(s, THREE_SHEETS);
      const { id: uploadId } = await storedFile(id);

      const asked = {
        operationId: randomUUID(),
        importId: id,
        expectedRevision: revision,
        readRevision: (await storedFile(id)).readRevision,
        uploadId,
        sheet: 3,
      };

      await expect(
        s.commands.readAgain(s.caller(world.B), asked),
      ).resolves.toMatchObject(refused("import_not_found"));
    });

    it("takes a sheet or a separator, never both, and each only for its own type of file", async () => {
      const { id } = await uploadWorkbook(s, THREE_SHEETS);
      const record = await readImport(s, id);

      const ask = async (given: { sheet?: number; separator?: string }) =>
        await s.commands.readAgain(s.caller(), {
          ...target(record),
          readRevision: (await storedFile(record.id)).readRevision,
          uploadId: record.file?.id ?? "",
          ...given,
        });

      await expect(ask({ sheet: 1, separator: "," })).resolves.toMatchObject(
        refused("request_refused"),
      );
      await expect(ask({ separator: "," })).resolves.toMatchObject(
        refused("changed_elsewhere"),
      );

      const csv = await uploadWorkbook(
        s,
        new TextEncoder().encode("First name,Last name,Email\nAna,Reyes,"),
        { fileName: "people.csv", fileType: "csv" },
      );

      await expect(readSheet(s, csv, 1)).resolves.toMatchObject(
        refused("changed_elsewhere"),
      );
    });

    it("gives the same plan for the same people as CSV and as an Excel file", async () => {
      const lines = [NAMES, ...people(12), ["Bo", "Okoro"], ["Cy"]];

      const text1 = await toReview(
        s,
        lines.map((line) => line.join(",")).join("\n"),
        1,
        THREE_COLUMNS,
      );

      const { id } = await uploadWorkbook(s, {
        sheets: [{ name: "People", rows: rowsOf(lines) }],
      });

      const excel = await checked(await readImport(s, id), 1, 1);

      expect(excel.plan).toEqual(text1.plan);

      const [fromText, fromExcel] = await Promise.all([
        planOf(text1.id, text1.plan?.revision ?? 0),
        planOf(excel.id, excel.plan?.revision ?? 0),
      ]);

      expect(fromExcel.mapping).toEqual(fromText.mapping);
      expect(fromText).toMatchObject({ separator: ",", encoding: "utf-8" });
      expect(fromText).not.toHaveProperty("sheet");
      expect(fromExcel).toMatchObject({
        sheet: { ordinal: 1, name: "People" },
      });
      expect(fromExcel).not.toHaveProperty("separator");
      expect(fromExcel).not.toHaveProperty("encoding");

      const rowsIn = async (record: ReturnType<typeof saved>) => {
        const pages = await Promise.all(
          (["new", "needs_fixing"] as const).map(
            async (group) =>
              await s.queries.readRows(
                s.caller(),
                {
                  importId: record.id,
                  planRevision: record.plan?.revision ?? 0,
                  group,
                },
                { hidden: false },
              ),
          ),
        );

        return pages;
      };

      await expect(rowsIn(excel)).resolves.toEqual(await rowsIn(text1));
    });

    it("matches a hidden heading against current labels, never against its placeholder", async () => {
      const hidden = "CLASS  OF 2025";

      const lines = [
        [...NAMES, hidden, "SSN"],
        ["Ana", "Reyes", "ana@example.org", "North", ""],
      ];

      const { id } = await uploadWorkbook(s, {
        sheets: [{ name: "People", rows: rowsOf(lines) }],
      });

      const decoy = {
        key: "decoy",
        label: "Column 4",
        cardinality: "single",
        kind: "text",
        required: false,
      } as const;

      s.offer([
        ...PEOPLE_FIELDS,
        decoy,
        { ...decoy, key: "class_year", label: "Class of 2025", required: true },
      ]);
      s.calls.length = 0;

      const excel = saved(await nameSheetRow(s, await readImport(s, id), 1, 1));

      expect(s.calls).not.toContain("read");

      const csv = await toColumns(
        s,
        lines.map((line) => line.join(",")).join("\n"),
        1,
      );

      const check = async (record: typeof excel) => {
        const view = await s.queries.readImport(s.caller(), record.id);

        expect(view).toMatchObject({
          prepared: {
            mapping: {
              columns: [
                {},
                {},
                {},
                { header: "Column 4", proposed: "class_year" },
                { proposed: null },
              ],
            },
          },
        });

        const confirmed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(record),
            columns: [
              ...THREE_COLUMNS,
              { column: 4, field: "class_year" },
              { column: 5, field: null },
            ],
          }),
        );

        const result = await checkRows(s, target(confirmed));

        const rows = await s.queries.readRows(
          s.caller(),
          {
            importId: record.id,
            planRevision: result.plan?.revision ?? 0,
            group: "new",
          },
          { hidden: false },
        );

        expect(rows).toHaveProperty("rows.length", 1);
        expect(rows).toHaveProperty(
          "rows.0.cells",
          expect.arrayContaining([
            expect.objectContaining({ column: 4, value: "North" }),
          ]),
        );

        return {
          rows,
          mapping: (await planOf(record.id, result.plan?.revision ?? 0))
            .mapping,
        };
      };

      const fromText = await check(csv);
      const fromSheet = await check(excel);

      expect(fromSheet).toEqual(fromText);

      const { client, subject } = s.caller();

      const header = await createFileRecords(
        client,
        subject.tenantId,
      ).readHeader(review(), id, await storedFile(id), 1);

      expect(header).toMatchObject({
        header: { cells: [...NAMES, "CLASS  OF ••••", "SSN"] },
      });
      expect(
        JSON.stringify([
          header,
          fromSheet,
          await world.recorded(),
          await world.work.requests(),
        ]),
      ).not.toContain(hidden);

      const literal = await uploadWorkbook(s, {
        sheets: [
          {
            name: "People",
            rows: rowsOf([
              [...NAMES, "Column 4"],
              ["Ana", "Reyes", "", "South"],
            ]),
          },
        ],
      });

      saved(await nameSheetRow(s, await readImport(s, literal.id), 1, 1));
      await expect(
        s.queries.readImport(s.caller(), literal.id),
      ).resolves.toMatchObject({
        prepared: { mapping: { columns: [{}, {}, {}, { proposed: "decoy" }] } },
      });
    });

    const formats = [
      "00000",
      "[&lt;=99999]00000;00000-0000",
      "[&lt;10000]00000;0",
      "[>=10000]0;[>1.5]00000;00000",
    ];

    it.each(formats)("stops a padded ID without a peer in %s", async (code) => {
      s.offer([
        ...PEOPLE_FIELDS,
        {
          key: "source",
          label: "Source ID",
          cardinality: "single",
          kind: "source_id",
          required: false,
        },
        {
          key: "postal",
          label: "Postal code",
          cardinality: "single",
          kind: "postal_code",
          required: false,
        },
      ]);

      const existing = { id: randomUUID(), revision: "r1" };

      s.answers.match = ({ sourceId }) =>
        sourceId === "1234"
          ? { match: "matched", by: "source_id", record: existing }
          : { match: "none" };

      const { id } = await uploadWorkbook(s, {
        styles: `<numFmts><numFmt numFmtId="170" formatCode="${code}"/></numFmts><cellXfs><xf/><xf numFmtId="170"/></cellXfs>`,
        sheets: [
          {
            name: "People",
            rows: [
              rowsOf([[...NAMES, "Source ID", "Postal code"]]),
              row(
                17,
                text("A17", "Ana"),
                text("B17", "Reyes"),
                '<c r="D17" s="1"><v>1234</v></c>',
              ),
              row(
                22,
                text("A22", "Bo"),
                text("B22", "Reyes"),
                '<c r="E22" s="1"><v>2134</v></c>',
              ),
            ].join(""),
          },
        ],
      });

      const named = saved(await nameSheetRow(s, await readImport(s, id), 1, 1));

      const proposed = await s.queries.readImport(s.caller(), id);

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(named),
          columns: [
            ...THREE_COLUMNS,
            { column: 4, field: "source" },
            { column: 5, field: "postal" },
          ],
          addressService: false,
          source: { name: "Old donor system" },
        }),
      );

      const view = await s.queries.readImport(s.caller(), id);
      const record = await checkRows(s, target(confirmed));

      expect(s.matched.map(({ row: number }) => number)).toEqual([22]);
      expect(record.plan).toMatchObject({ needsFixing: 1, new: 1, updates: 0 });

      const nextStep =
        "Format the column as text in Excel and put the zeros back before saving the file.";

      const report = [
        {
          column: 4,
          problems: [
            {
              happened:
                "Row 17 has an ID with leading zeros that Excel shows but did not save.",
              nextStep,
            },
          ],
        },
        {
          column: 5,
          problems: [
            {
              happened:
                "Row 22 has a postal code with leading zeros that Excel shows but did not save.",
              nextStep,
            },
          ],
        },
      ];

      expect(proposed).toMatchObject({ prepared: { idReport: report } });
      expect(view).toMatchObject({ prepared: { idReport: report } });
    });

    it("keeps four-byte letters whole at the preview limit and stages the full text", async () => {
      const values = ["😀", "𐐀"].flatMap((letter) =>
        [198, 199, 200].map((length) => `${"a".repeat(length)}${letter}z`),
      );

      const { id } = await uploadWorkbook(s, {
        sheets: [
          {
            name: "People",
            rows: rowsOf([
              NAMES,
              ...values.map((value, index) => [
                value,
                "Reyes",
                `test${index}@example.org`,
              ]),
            ]),
          },
        ],
      });

      const preview = await s.queries.readFileStart(s.caller(), {
        ...previewOf(await readImport(s, id)),
        sheet: 1,
      });

      expect(preview).toMatchObject({
        rows: [
          {},
          ...["😀", "𐐀"].flatMap((letter) =>
            [
              `${"a".repeat(198)}${letter}…`,
              `${"a".repeat(199)}…`,
              `${"a".repeat(200)}…`,
            ].map((value) => ({ cells: [value, "Reyes", expect.any(String)] })),
          ),
        ],
      });

      const record = await checked(await readImport(s, id), 1, 1);

      const rows = await s.queries.readRows(
        s.caller(),
        {
          importId: id,
          planRevision: record.plan?.revision ?? 0,
          group: "new",
        },
        { hidden: false },
      );

      expect(rows).toHaveProperty("rows.length", values.length);

      for (const [index, value] of values.entries()) {
        expect(rows).toHaveProperty(
          `rows.${index}.cells`,
          expect.arrayContaining([expect.objectContaining({ value })]),
        );
      }
    });

    it("counts the cells with a formula, and imports their text and never a result", async () => {
      const { id } = await uploadWorkbook(s, {
        sheets: [
          {
            name: "People",
            rows:
              rowsOf([NAMES]) +
              row(
                2,
                '<c r="A2" t="str"><f>D2&amp;"!"</f><v>COMPUTED</v></c>',
                text("B2", "Reyes"),
              ),
          },
        ],
      });

      await expect(fileOf(s, id)).resolves.toMatchObject({
        state: "read",
        summary: { formulas: 1 },
      });

      const record = await checked(await readImport(s, id), 1, 1);

      const rows = await s.queries.readRows(
        s.caller(),
        {
          importId: id,
          planRevision: record.plan?.revision ?? 0,
          group: "new",
        },
        { hidden: false },
      );

      expect(JSON.stringify(rows)).toContain(String.raw`=D2&\"!\"`);
      expect(JSON.stringify(rows)).not.toContain("COMPUTED");
    });

    it("doesn't take a short row beside a protected column for a shifted one", async () => {
      const { id } = await uploadWorkbook(s, {
        sheets: [
          {
            name: "People",
            rows:
              rowsOf([
                ["First name", "Last name", "Email", "SSN"],
                ["Ana", "Reyes", "ana@example.org"],
                ["Bo", "Okoro", null, "900-00-0000"],
              ]) +
              row(4, text("A4", "Cy"), text("B4", "Lind"), text("E4", "more")),
          },
        ],
      });

      const named = saved(await nameSheetRow(s, await readImport(s, id), 1, 1));

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(named),
          columns: [...THREE_COLUMNS, { column: 4, field: null }],
        }),
      );

      const record = await checkRows(s, target(confirmed));

      expect(record.plan).toMatchObject({ rows: 3, new: 2, needsFixing: 1 });
      await expect(
        s.queries.readProblems(s.caller(), { importId: id }),
      ).resolves.toMatchObject({ rows: [{ row: 4 }] });
    });

    it("lets a person choose another sheet when the chosen one has no rows", async () => {
      const { id } = await uploadWorkbook(
        s,
        twoSheets("", rowsOf([NAMES, ...people(2)])),
      );

      saved(await readSheet(s, await readImport(s, id), 1));
      await expect(fileOf(s, id)).resolves.toMatchObject({
        state: "stopped",
        sheet: 1,
        sheets: [{ name: "May" }, { name: "June" }],
        readAgain: false,
        advice: {
          happened: "This sheet has no rows to add.",
          nextStep: "Choose another sheet.",
        },
      });
      saved(await readSheet(s, await readImport(s, id), 2));
      await expect(fileOf(s, id)).resolves.toMatchObject({ state: "read" });
    });

    it("keeps the names of the sheets only as long as the file is prepared", async () => {
      const { id } = await uploadWorkbook(s, THREE_SHEETS);

      saved(await readSheet(s, await readImport(s, id), 3));

      const record = await checked(await readImport(s, id), 3, 3);

      saved(
        await s.commands.confirm(s.caller(), {
          expectedRevision: record.revision,
          operationId: randomUUID(),
          importId: id,
          planRevision: record.plan?.revision ?? 0,
        }),
      );
      await expect(storedFile(id)).resolves.toMatchObject({
        sheets: undefined,
        sheet: 3,
      });
      await expect(fileOf(s, id)).resolves.toMatchObject({
        summary: { sheet: "Members 😀 2027" },
      });
    });

    it.each([
      [
        "a CSV file that is named .xlsx",
        "First name,Last name\nAna,Reyes",
        "xlsx",
        "This file's name ends in .xlsx, but it isn't an Excel file.",
      ],
      [
        "an Excel file that is named .csv",
        workbook(ONE_SHEET),
        "csv",
        "This is an Excel file, but its name says that it's a text file.",
      ],
      [
        "an older Excel file, or one with a password",
        new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1, 2]),
        "xlsx",
        "We can't read this kind of spreadsheet file, such as an older Excel file or one with a password.",
      ],
    ])(
      "refuses %s with its own sentence",
      async (_, content, type, happened) => {
        const { id } = await uploadWorkbook(
          s,
          content instanceof Uint8Array
            ? content
            : new TextEncoder().encode(content),
          { fileName: `people.${type}`, fileType: type },
        );

        await expect(fileOf(s, id)).resolves.toMatchObject({
          state: "stopped",
          advice: { happened },
          readAgain: false,
          otherSeparator: false,
          summary: undefined,
        });
      },
    );

    it("refuses a workbook that unpacks to more than 100 times its size, and stores nothing of it", async () => {
      const { id } = await uploadWorkbook(s, {
        sheets: [
          { name: "Secret", rows: rowsOf([NAMES]), after: " ".repeat(500_000) },
        ],
      });

      await expect(fileOf(s, id)).resolves.toMatchObject({
        state: "stopped",
        advice: {
          happened: "This Excel file unpacks to more than 100 times its size.",
        },
        sheets: [],
      });
      await expect(storedFile(id)).resolves.toMatchObject({
        rowCount: undefined,
        sheets: undefined,
      });
    });

    it("omits empty nameless columns from header reads, previews, and mappings while keeping column numbers and summary counts", async () => {
      const xfd = {
        sheets: [
          {
            name: "Sparse",
            rows: [
              row(1, text("A1", "First name"), text("XFD1", "Last name")),
              row(2, text("A2", "Ana"), text("XFD2", "Reyes")),
              row(3, text("A3", "Ben"), text("XFD3", "Okoro")),
            ].join(""),
          },
        ],
      };

      const uploaded = await uploadWorkbook(s, xfd);
      const stored = await storedFile(uploaded.id);

      await expect(fileOf(s, uploaded.id)).resolves.toMatchObject({
        state: "read",
        summary: { rows: 3, columns: 16_384 },
      });

      await expect(
        s.queries.readFileStart(s.caller(), {
          ...previewOf(await readImport(s, uploaded.id)),
          sheet: 1,
        }),
      ).resolves.toEqual({
        separator: null,
        rows: [
          { row: 1, cells: ["First name", "Last name"] },
          { row: 2, cells: ["Ana", "Reyes"] },
          { row: 3, cells: ["Ben", "Okoro"] },
        ],
      });

      const { client, subject } = s.caller();

      const header = await createFileRecords(
        client,
        subject.tenantId,
      ).readHeader(review(), uploaded.id, stored, 1);

      expect(header).toMatchObject({
        outcome: "found",
        header: {
          row: 1,
          rowCount: 2,
          columns: [
            { column: 1, header: "First name", empty: false },
            { column: 16_384, header: "Last name", empty: false },
          ],
        },
      });

      if (
        header.outcome !== "found" ||
        !header.header ||
        !("columns" in header.header)
      ) {
        throw new Error("Expected header columns");
      }

      expect(header.header.columns).toHaveLength(2);

      const mapped = saved(await nameSheetRow(s, uploaded, 1, 1));
      const view = await s.queries.readImport(s.caller(), uploaded.id);

      expect(view).toMatchObject({
        prepared: {
          mapping: {
            columns: [
              { column: 1, header: "First name", proposed: "first_name" },
              { column: 16_384, header: "Last name", proposed: "last_name" },
            ],
          },
        },
      });

      if (view.outcome === "refused" || !view.prepared?.mapping) {
        throw new Error("Expected prepared mapping");
      }

      expect(view.prepared.mapping.columns).toHaveLength(2);

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: [
            { column: 1, field: "first_name" },
            { column: 16_384, field: "last_name" },
          ],
        }),
      );

      await expect(checkRows(s, target(confirmed))).resolves.toMatchObject({
        status: "ready_to_review",
        plan: { rows: 2, new: 2, needsFixing: 0 },
      });

      const csv = await toColumns(
        s,
        "First name,,Last name,\nAna,,Reyes,\nBen,,Okoro,\n",
        1,
      );

      await expect(fileOf(s, csv.id)).resolves.toMatchObject({
        state: "read",
        summary: { rows: 2, allRows: 3, columns: 3 },
      });
      await expect(
        s.queries.readFileStart(s.caller(), previewOf(csv)),
      ).resolves.toEqual({
        separator: ",",
        rows: [
          { row: 1, cells: ["First name", "Last name"] },
          { row: 2, cells: ["Ana", "Reyes"] },
          { row: 3, cells: ["Ben", "Okoro"] },
        ],
      });

      const csvView = await s.queries.readImport(s.caller(), csv.id);

      expect(csvView).toMatchObject({
        prepared: {
          mapping: {
            columns: [
              { column: 1, header: "First name", proposed: "first_name" },
              { column: 3, header: "Last name", proposed: "last_name" },
            ],
          },
        },
      });

      if (csvView.outcome === "refused" || !csvView.prepared?.mapping) {
        throw new Error("Expected CSV prepared mapping");
      }

      expect(csvView.prepared.mapping.columns).toHaveLength(2);

      const csvConfirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(csv),
          columns: [
            { column: 1, field: "first_name" },
            { column: 3, field: "last_name" },
          ],
        }),
      );

      await expect(checkRows(s, target(csvConfirmed))).resolves.toMatchObject({
        status: "ready_to_review",
        plan: { rows: 2, new: 2, needsFixing: 0 },
      });
    });

    it("refuses a sheet whose first rows are too large before storing anything, keeping other sheets available", async () => {
      const columnLetters = (n: number) => {
        let letters = "";
        let value = n;

        while (value > 0) {
          value -= 1;
          letters = String.fromCodePoint(65 + (value % 26)) + letters;
          value = Math.floor(value / 26);
        }

        return letters;
      };

      const wideRows = Array.from({ length: 10 }, (_, rowIndex) =>
        row(
          rowIndex + 1,
          ...Array.from({ length: 16_384 }, (__, colIndex) =>
            text(
              `${columnLetters(colIndex + 1)}${rowIndex + 1}`,
              rowIndex === 0 ? `H${colIndex + 1}` : `V${rowIndex}_${colIndex}`,
            ),
          ),
        ),
      ).join("");

      const uploaded = await uploadWorkbook(s, {
        sheets: [
          { name: "Wide", rows: wideRows },
          { name: "Small", rows: rowsOf([NAMES, ...people(1)]) },
        ],
      });

      const chosen = saved(await readSheet(s, uploaded, 1));

      await expect(fileOf(s, chosen.id)).resolves.toMatchObject({
        state: "stopped",
        advice: {
          happened:
            "The first rows of this file hold too much to read at once.",
          nextStep: "Delete the columns you don't need.",
        },
        sheets: [
          { ordinal: 1, name: "Wide", hidden: false },
          { ordinal: 2, name: "Small", hidden: false },
        ],
      });
      await expect(storedFile(chosen.id)).resolves.toMatchObject({
        rowCount: undefined,
      });
    });

    it("refuses empty or >255-character sheet names on read, and accepts a 255-character non-BMP sheet name through header confirmation", async () => {
      for (const badName of ["", "A".repeat(256), "😀".repeat(256)]) {
        const uploaded = await uploadWorkbook(s, {
          sheets: [{ name: badName, rows: rowsOf([NAMES, ...people(1)]) }],
        });

        await expect(fileOf(s, uploaded.id)).resolves.toMatchObject({
          state: "stopped",
          advice: { happened: "We couldn't read this Excel file." },
        });
      }

      const astral = "😀".repeat(255);

      const ok = await uploadWorkbook(s, {
        sheets: [{ name: astral, rows: rowsOf([NAMES, ...people(1)]) }],
      });

      await expect(fileOf(s, ok.id)).resolves.toMatchObject({
        state: "read",
        summary: { sheet: astral },
      });
      await expect(nameSheetRow(s, ok, 1, 1)).resolves.toMatchObject({
        outcome: "recorded",
      });
    });

    it("answers existing on a duplicate read request only for the same current file, sheet, and separator", async () => {
      const uploaded = await uploadWorkbook(s, THREE_SHEETS);
      const oldFileId = uploaded.file?.id ?? "";
      const readRevision = (await fileOf(s, uploaded.id)).readRevision;

      const chooseSheet2 = {
        ...target(uploaded),
        readRevision,
        uploadId: oldFileId,
        sheet: 2,
      };

      const first = await s.commands.readAgain(s.caller(), chooseSheet2);
      expect(first.outcome).toBe("recorded");

      await expect(
        s.commands.readAgain(s.caller(), chooseSheet2),
      ).resolves.toMatchObject({ outcome: "existing" });

      await expect(
        s.commands.readAgain(s.caller(), { ...chooseSheet2, sheet: 3 }),
      ).resolves.toEqual(refused("request_refused"));

      await expect(
        s.commands.readAgain(s.caller(), {
          ...chooseSheet2,
          sheet: undefined,
          separator: ",",
        }),
      ).resolves.toEqual(refused("request_refused"));

      const latest = await readImport(s, uploaded.id);

      await sendFile(
        s,
        {
          ...target(latest),
          fileName: "replacement.csv",
          fileType: "csv",
        },
        new TextEncoder().encode("First name,Last name\nAna,Reyes\n"),
      );

      const requestsBefore = await world.work.requests();

      await expect(
        s.commands.readAgain(s.caller(), chooseSheet2),
      ).resolves.toEqual(refused("changed_elsewhere"));
      await expect(world.work.requests()).resolves.toHaveLength(
        requestsBefore.length,
      );
    });

    it.each([
      {
        file: "a CSV file whose separator was found",
        send: async () => saved(await upload(s, await startImport(s), FILE)),
        kept: { separator: "," },
      },
      {
        file: "a workbook whose sheet was chosen",
        send: async () =>
          saved(await readSheet(s, await uploadWorkbook(s, THREE_SHEETS), 3)),
        kept: { sheet: 3 },
      },
    ])(
      "answers a repeated request that names neither for $file, before its read and after it",
      async ({ send, kept }) => {
        const record = await send();

        const again = {
          ...target(record),
          readRevision: (await fileOf(s, record.id)).readRevision,
          uploadId: record.file?.id ?? "",
        };

        const first = await s.commands.readAgain(s.caller(), again);
        expect(first.outcome).toBe("recorded");
        await expect(
          s.commands.readAgain(s.caller(), again),
        ).resolves.toMatchObject({ outcome: "existing" });
        await readSentFile(s, first);
        await expect(fileOf(s, record.id)).resolves.toMatchObject({
          state: "read",
          ...kept,
        });
        await expect(
          s.commands.readAgain(s.caller(), again),
        ).resolves.toMatchObject({ outcome: "existing" });
      },
    );

    it("clears row decisions and What changed on another sheet name, while keeping them on the same sheet name or a replacing CSV", async () => {
      s.answers.match = (person) =>
        person.values.some(({ value }) => value === "shared@example.org")
          ? { match: "uncertain", reason: "shared_mailbox" }
          : { match: "none" };

      const may = rowsOf([
        NAMES,
        ["Ana", "Reyes", "shared@example.org"],
        ["Ben", "Okoro", "ben@example.org"],
      ]);

      const june = rowsOf([
        NAMES,
        ["Ana", "Reyes", "shared@example.org"],
        ["Cy", "Lindqvist", "cy@example.org"],
        ["Di", "Moss", "di@example.org"],
      ]);

      const uploaded = await uploadWorkbook(s, twoSheets(may, june));
      const sheet1 = saved(await readSheet(s, uploaded, 1));
      const plannedMay = await checked(sheet1, 1, 1);

      expect(plannedMay.plan?.groups).toMatchObject({
        new: 1,
        needs_decision: 1,
        left_out: 0,
      });

      const decidedMay = saved(
        await s.commands.decideRow(s.caller(), {
          operationId: randomUUID(),
          importId: uploaded.id,
          planRevision: plannedMay.plan?.revision ?? 0,
          row: 2,
          choice: "leave_out",
          seenDecision: null,
        }),
      );

      expect(decidedMay.plan?.groups).toMatchObject({
        needs_decision: 0,
        left_out: 1,
      });

      const sheet2 = saved(await readSheet(s, decidedMay, 2));
      const plannedJune = await checked(sheet2, 2, 1);

      expect(plannedJune.plan?.groups).toMatchObject({
        new: 2,
        needs_decision: 1,
        left_out: 0,
      });

      const juneView = await s.queries.readImport(s.caller(), uploaded.id);

      expect(juneView).toMatchObject({
        outcome: "found",
        whatChanged: undefined,
      });

      const decidedJune = saved(
        await s.commands.decideRow(s.caller(), {
          operationId: randomUUID(),
          importId: uploaded.id,
          planRevision: plannedJune.plan?.revision ?? 0,
          row: 2,
          choice: "leave_out",
          seenDecision: null,
        }),
      );

      const backToMay = saved(await readSheet(s, decidedJune, 1));
      const replannedMay = await checked(backToMay, 1, 1);

      expect(replannedMay.plan?.groups).toMatchObject({
        new: 1,
        needs_decision: 1,
        left_out: 0,
      });
      await expect(
        s.queries.readImport(s.caller(), uploaded.id),
      ).resolves.toMatchObject({
        outcome: "found",
        whatChanged: undefined,
      });

      const decidedMayAgain = saved(
        await s.commands.decideRow(s.caller(), {
          operationId: randomUUID(),
          importId: uploaded.id,
          planRevision: replannedMay.plan?.revision ?? 0,
          row: 2,
          choice: "leave_out",
          seenDecision: null,
        }),
      );

      const sameNameSent = await sendFile(
        s,
        {
          ...target(decidedMayAgain),
          fileName: "may-updated.xlsx",
          fileType: "xlsx",
        },
        workbook({
          sheets: [
            {
              name: "May",
              rows: rowsOf([
                NAMES,
                ["Ana", "Reyes", "shared@example.org"],
                ["Ben", "Okoro", "ben@example.org"],
                ["Eli", "Park", "eli@example.org"],
              ]),
            },
          ],
        }),
      );

      await readSentFile(s, sameNameSent);
      const sameNamePlanned = await checked(saved(sameNameSent), 1, 1);

      expect(sameNamePlanned.plan?.groups).toMatchObject({
        new: 2,
        needs_decision: 0,
        left_out: 1,
      });
      await expect(
        s.queries.readImport(s.caller(), uploaded.id),
      ).resolves.toMatchObject({
        outcome: "found",
        whatChanged: [{ group: "new", label: "New", before: 1, now: 2 }],
      });

      const csvSent = await sendFile(
        s,
        {
          ...target(sameNamePlanned),
          fileName: "may-updated.csv",
          fileType: "csv",
        },
        new TextEncoder().encode(
          [
            NAMES.join(","),
            "Ana,Reyes,shared@example.org",
            "Ben,Okoro,ben@example.org",
          ].join("\n"),
        ),
      );

      await readSentFile(s, csvSent);

      const csvHeader = saved(
        await s.commands.confirmHeader(s.caller(), {
          ...target(saved(csvSent)),
          headerRow: 1,
          separator: ",",
        }),
      );

      const csvPlanned = await checkRows(s, target(await matched(csvHeader)));

      expect(csvPlanned.plan?.groups).toMatchObject({
        new: 1,
        needs_decision: 0,
        left_out: 1,
      });
      await expect(
        s.queries.readImport(s.caller(), uploaded.id),
      ).resolves.toMatchObject({
        outcome: "found",
        whatChanged: [{ group: "new", label: "New", before: 2, now: 1 }],
      });
    });

    it("refuses integers above 2^31 - 1 across import command and query schemas", async () => {
      const over = 2_147_483_648;
      const uploaded = await uploadWorkbook(s, THREE_SHEETS);
      const fileId = uploaded.file?.id ?? "";
      const readRevision = (await fileOf(s, uploaded.id)).readRevision;
      const base = target(uploaded);

      const calls = [
        [
          "startUpload.expectedRevision",
          () =>
            s.commands.startUpload(s.caller(), {
              ...base,
              expectedRevision: over,
              fileName: "people.xlsx",
              fileType: "xlsx",
              sizeBytes: 10,
            }),
        ],
        [
          "readAgain.expectedRevision",
          () =>
            s.commands.readAgain(s.caller(), {
              ...base,
              expectedRevision: over,
              readRevision,
              uploadId: fileId,
              sheet: 1,
            }),
        ],
        [
          "readAgain.readRevision",
          () =>
            s.commands.readAgain(s.caller(), {
              ...base,
              readRevision: over,
              uploadId: fileId,
              sheet: 1,
            }),
        ],
        [
          "readAgain.sheet",
          () =>
            s.commands.readAgain(s.caller(), {
              ...base,
              readRevision,
              uploadId: fileId,
              sheet: over,
            }),
        ],
        [
          "readFileStart.expectedRevision",
          () =>
            s.queries.readFileStart(s.caller(), {
              importId: uploaded.id,
              fileId,
              expectedRevision: over,
              sheet: 1,
            }),
        ],
        [
          "readFileStart.sheet",
          () =>
            s.queries.readFileStart(s.caller(), {
              importId: uploaded.id,
              fileId,
              expectedRevision: uploaded.revision,
              sheet: over,
            }),
        ],
        [
          "confirmHeader.expectedRevision",
          () =>
            s.commands.confirmHeader(s.caller(), {
              ...base,
              expectedRevision: over,
              headerRow: 1,
              sheet: 1,
            }),
        ],
        [
          "confirmHeader.headerRow",
          () =>
            s.commands.confirmHeader(s.caller(), {
              ...base,
              headerRow: over,
              sheet: 1,
            }),
        ],
        [
          "confirmHeader.sheet",
          () =>
            s.commands.confirmHeader(s.caller(), {
              ...base,
              headerRow: 1,
              sheet: over,
            }),
        ],
        [
          "confirmColumns.expectedRevision",
          () =>
            s.commands.confirmColumns(s.caller(), {
              ...base,
              expectedRevision: over,
              columns: [{ column: 1, field: null }],
            }),
        ],
        [
          "confirmColumns.column",
          () =>
            s.commands.confirmColumns(s.caller(), {
              ...base,
              columns: [{ column: over, field: null }],
            }),
        ],
        [
          "buildPlan.expectedRevision",
          () =>
            s.commands.buildPlan(s.caller(), {
              ...base,
              expectedRevision: over,
            }),
        ],
        [
          "decideRow.planRevision",
          () =>
            s.commands.decideRow(s.caller(), {
              operationId: randomUUID(),
              importId: uploaded.id,
              planRevision: over,
              choice: "leave_out",
              row: 1,
              seenDecision: null,
            }),
        ],
        [
          "decideRow.row",
          () =>
            s.commands.decideRow(s.caller(), {
              operationId: randomUUID(),
              importId: uploaded.id,
              planRevision: 1,
              choice: "leave_out",
              row: over,
              seenDecision: null,
            }),
        ],
        [
          "decideRow.seenDecision",
          () =>
            s.commands.decideRow(s.caller(), {
              operationId: randomUUID(),
              importId: uploaded.id,
              planRevision: 1,
              choice: "leave_out",
              row: 1,
              seenDecision: over,
            }),
        ],
        [
          "decideReason.planRevision",
          () =>
            s.commands.decideReason(s.caller(), {
              operationId: randomUUID(),
              importId: uploaded.id,
              planRevision: over,
              choice: "leave_out",
              reason: "shared_mailbox",
              seenRevision: 1,
            }),
        ],
        [
          "decideReason.seenRevision",
          () =>
            s.commands.decideReason(s.caller(), {
              operationId: randomUUID(),
              importId: uploaded.id,
              planRevision: 1,
              choice: "leave_out",
              reason: "shared_mailbox",
              seenRevision: over,
            }),
        ],
        [
          "confirm.expectedRevision",
          () =>
            s.commands.confirm(s.caller(), {
              ...base,
              expectedRevision: over,
              planRevision: 1,
            }),
        ],
        [
          "confirm.planRevision",
          () =>
            s.commands.confirm(s.caller(), {
              ...base,
              planRevision: over,
            }),
        ],
        [
          "readProblems.afterRow",
          () =>
            s.queries.readProblems(s.caller(), {
              importId: uploaded.id,
              afterRow: over,
            }),
        ],
        [
          "readOutcomes.afterRow",
          () =>
            s.queries.readOutcomes(s.caller(), {
              importId: uploaded.id,
              outcome: "added",
              afterRow: over,
            }),
        ],
        [
          "readRows.planRevision",
          () =>
            s.queries.readRows(s.caller(), {
              importId: uploaded.id,
              planRevision: over,
              group: "new",
              afterRow: 0,
            }),
        ],
        [
          "readRows.afterRow",
          () =>
            s.queries.readRows(s.caller(), {
              importId: uploaded.id,
              planRevision: 1,
              group: "new",
              afterRow: over,
            }),
        ],
      ] as const;

      for (const [label, run] of calls) {
        await expect(run(), label).resolves.toEqual(refused("request_refused"));
      }
    });
  });
}
