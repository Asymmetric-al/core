import { row, text } from "../issue-2087/harness";
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import {
  NAMES,
  THREE_COLUMNS,
  readSheet,
  rowsOf,
  uploadWorkbook,
} from "../issue-2564/harness";
import { inspect } from "../issue-2550/harness";
import {
  MATCHES,
  checkRows,
  confirmHeader,
  readImport,
  upload,
  saved,
  stage,
  target,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { knownPeople, HEADER } from "../issue-2561/people";
import type { SafeFacts } from "../../../../packages/api/src/admin/imports-migration/telemetry";

export function downloadScenarios(open: () => Promise<World>) {
  test("a spreadsheet error in a sparse physical column can be corrected", async () => {
    const world = await open();
    await turnOn(world);
    const s = stage(world, ["imports.prepare"]);

    const file = await uploadWorkbook(s, {
      sheets: [
        {
          name: "People",
          rows:
            row(
              1,
              text("A1", "First name"),
              text("D1", "Last name"),
              text("E1", "Email"),
            ) +
            row(
              2,
              text("A2", "Ana"),
              '<c r="D2" t="e"><v>#N/A</v></c>',
              text("E2", "a@file"),
            ) +
            row(3, text("A3", "Bea"), text("D3", "Lee"), text("E3", "b@file")),
        },
      ],
    });

    const read = saved(await readSheet(s, file, 1));

    const named = saved(
      await s.commands.confirmHeader(s.caller(), {
        ...target(read),
        sheet: 1,
        headerRow: 1,
      }),
    );

    const mapped = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(named),
        columns: [
          { column: 1, field: "first_name" },
          { column: 4, field: "last_name" },
          { column: 5, field: "email" },
        ],
      }),
    );

    const first = await checkRows(s, target(mapped));
    expect(first.plan?.groups).toMatchObject({ needs_fixing: 1, new: 1 });
    await expect(
      s.queries.readRows(s.caller(), {
        importId: file.id,
        planRevision: 1,
        afterRow: 0,
        group: "needs_fixing",
      }),
    ).resolves.toMatchObject({
      rows: [
        {
          row: 2,
          repairs: [{ column: 4, code: "spreadsheet_error", value: "#N/A" }],
        },
      ],
    });

    const fixed = saved(
      await s.commands.editRows(s.caller(), {
        ...target(first),
        planRevision: 1,
        row: 2,
        column: 4,
        action: "fix",
        seen: "#N/A",
        value: "Chen",
      }),
    );

    const again = await checkRows(s, target(fixed));
    expect(again.plan?.groups).toMatchObject({ needs_fixing: 0, new: 2 });
  });

  test("replacement carries fixes and exclusions only to unchanged file rows, including on another check", async () => {
    const world = await open();
    await turnOn(world);
    const s = stage(world, ["imports.prepare"]);
    const ana = "Ana,,a@file,";
    const bea = "Bea,,b@file,";

    const first = await toReview(
      s,
      [HEADER, ana, bea, "Cal,,c@file,"].join("\n"),
      1,
    );

    const fixed = saved(
      await s.commands.editRows(s.caller(), {
        ...target(first),
        planRevision: 1,
        row: 2,
        column: 2,
        action: "fix",
        seen: "",
        value: "Chen",
      }),
    );

    const left = saved(
      await s.commands.editRows(s.caller(), {
        ...target(fixed),
        planRevision: 1,
        row: 3,
        action: "exclude",
      }),
    );

    const changed = saved(
      await s.commands.editRows(s.caller(), {
        ...target(left),
        planRevision: 1,
        row: 4,
        column: 2,
        action: "fix",
        seen: "",
        value: "Lee",
      }),
    );

    const reviewed = await checkRows(s, target(changed));

    const file = saved(
      await upload(
        s,
        reviewed,
        [HEADER, bea, ana, "Cal,,changed@file,"].join("\n"),
      ),
    );

    const named = saved(await confirmHeader(s, file, 1));

    const mapped = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(named),
        columns: MATCHES,
      }),
    );

    const again = await checkRows(s, target(mapped));
    const counts = { needs_fixing: 1, new: 1, left_out: 1 };
    expect(again.plan?.groups).toMatchObject(counts);
    const twice = await checkRows(s, target(again));
    expect(twice.plan?.groups).toMatchObject(counts);

    const chensCell: unknown = expect.arrayContaining([
      expect.objectContaining({ value: "Chen" }),
    ]);

    await expect(
      s.queries.readRows(s.caller(), {
        importId: first.id,
        planRevision: twice.plan?.revision ?? 0,
        afterRow: 0,
        group: "new",
      }),
    ).resolves.toMatchObject({
      rows: [
        {
          row: 3,
          cells: chensCell,
        },
      ],
    });
  });

  test("a correction belongs to one sheet and its own physical row", async () => {
    const world = await open();
    await turnOn(world);
    const s = stage(world, ["imports.prepare"]);

    const file = await uploadWorkbook(s, {
      sheets: ["Ana", "Bea"].map((name) => ({
        name,
        rows: rowsOf(
          [NAMES, [name, "", `${name}@file`], ["Cal", "Reyes", "cal@file"]],
          3,
        ),
      })),
    });

    const review = async (sheet: number) => {
      const read = saved(
        await readSheet(s, await readImport(s, file.id), sheet),
      );

      const named = saved(
        await s.commands.confirmHeader(s.caller(), {
          ...target(read),
          sheet,
          headerRow: 3,
          resetEdits: true,
        }),
      );

      const mapped = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(named),
          columns: THREE_COLUMNS,
        }),
      );

      return await checkRows(s, target(mapped));
    };

    const first = await review(1);
    expect(first.plan).toMatchObject({ needsFixing: 1, new: 1 });

    const fixed = saved(
      await s.commands.editRows(s.caller(), {
        ...target(first),
        planRevision: 1,
        row: 4,
        column: 2,
        action: "fix",
        seen: "",
        value: "Chen",
      }),
    );

    const again = await checkRows(s, target(fixed));
    expect(again.plan).toMatchObject({ needsFixing: 0, new: 2 });
    const second = await review(2);
    expect(second.plan).toMatchObject({ needsFixing: 1, new: 1 });

    const beasCell: unknown = expect.arrayContaining([
      expect.objectContaining({ value: "Bea" }),
    ]);

    await expect(
      s.queries.readRows(s.caller(), {
        importId: file.id,
        planRevision: second.plan?.revision ?? 0,
        afterRow: 0,
        group: "needs_fixing",
      }),
    ).resolves.toMatchObject({
      rows: [
        {
          row: 4,
          cells: beasCell,
          repairs: [{ value: "" }],
        },
      ],
    });
  });

  test("Prepare streams only file cells and reasons, audits once and refuses strangers and View", async () => {
    const world = await open();
    await turnOn(world);
    await turnOn(world, world.B);
    const s = stage(world, ["imports.prepare", "imports.view"]);

    knownPeople(s);

    const values = [
      "=SUM(A1:A2)",
      "-25.00",
      "+1 555 0100",
      "@home",
      "\tstart",
      "2026-03-04",
      "1234567890123456789",
    ];

    const record = await toReview(
      s,
      [
        HEADER,
        "Ana,,a@b@org,=SUM(A1:A2)",
        "Bea,,b@b@org,00001234",
        "Cal,Reyes,c@file,private",
        ...values
          .slice(1)
          .map((value, index) => `Dana${index},,d@b@org,${value}`),
        "Held4x,Reyes,held4x@file.example.org,038",
      ].join("\n"),
      1,
    );

    const left = await s.commands.editRows(s.caller(), {
      ...target(record),
      planRevision: 1,
      action: "exclude",
      row: 3,
    });

    expect(left).toMatchObject({ outcome: "recorded" });
    const audit: SafeFacts[] = [];

    const download = async (importId = record.id, tenant = world.A) =>
      await s.commands.downloadRows(
        s.caller(tenant),
        { importId, planRevision: 1 },
        {
          record: async (entry) => {
            expect(entry).toMatchObject({
              action: "import_rows_downloaded",
              resource: "import",
              resourceId: record.id,
            });
            audit.push(entry.facts);
            await Promise.resolve();
          },
        },
      );

    await expect(download(randomUUID())).resolves.toMatchObject({
      code: "import_not_found",
    });
    await expect(download(record.id, world.B)).resolves.toMatchObject({
      code: "import_not_found",
    });
    expect(audit).toHaveLength(0);
    const before = await world.recorded();
    const result = await download();

    if (result.outcome === "refused") {
      throw new Error(result.code);
    }

    expect(result.stream).toBeInstanceOf(ReadableStream);

    const cells = inspect(
      Buffer.from(await new Response(result.stream).arrayBuffer()),
    ).cells();

    expect(cells.get("D2")).toMatchObject({
      value: "=SUM(A1:A2)",
      type: "inlineStr",
      quotePrefix: true,
    });

    for (const [index, value] of values.entries()) {
      expect(cells.get(`D${index + 2}`)).toMatchObject({
        type: "inlineStr",
        value,
      });
    }

    expect(cells.get("D9")?.value).toBe("00001234");
    expect(cells.get("E2")?.value).toBe(
      "Last Name: A required value is missing. Email: One cell holds more than one email or phone number.",
    );
    expect(cells.get("E9")?.value).toBe("Left out");
    expect(cells.get("E10")?.value).toBe("Held for review");
    expect(cells.get("D10")?.value).toBe("038");
    expect(cells.get("A10")?.value).toBe("Held4x");
    expect(cells.has("A11")).toBe(false);
    await expect(world.recorded()).resolves.toEqual(before);
    expect(audit).toEqual([{ rowCount: 9, heldCount: 1, planRevision: 1 }]);
    s.take("imports.prepare");
    await expect(download()).resolves.toMatchObject({ code: "access_refused" });
    expect(audit).toHaveLength(1);
  });

  test("a corrected replacement keeps the earlier decision but never grafts an edit onto a new row", async () => {
    const world = await open();
    await turnOn(world);
    const s = stage(world);
    knownPeople(s);
    const unchanged = "Mailbox2x,Reyes,a@file,";

    const record = await toReview(
      s,
      [HEADER, unchanged, "Ana,,old@file,"].join("\n"),
      1,
    );

    const decision = saved(
      await s.commands.decideRow(s.caller(), {
        operationId: randomUUID(),
        importId: record.id,
        planRevision: 1,
        row: 2,
        choice: "leave_out",
        seenDecision: null,
      }),
    );

    saved(
      await s.commands.editRows(s.caller(), {
        ...target(decision),
        planRevision: 1,
        action: "fix",
        row: 3,
        column: 2,
        seen: "",
        value: "Chen",
      }),
    );

    const result = await s.commands.downloadRows(
      s.caller(),
      { importId: record.id, planRevision: 1 },
      { record: async () => await Promise.resolve() },
    );

    if (result.outcome === "refused") {
      throw new Error(result.code);
    }

    const cells = inspect(
      Buffer.from(await new Response(result.stream).arrayBuffer()),
    ).cells();

    expect(cells.get("B2")?.value).toBe("Chen");

    const file = saved(
      await upload(
        s,
        await readImport(s, record.id),
        [HEADER, unchanged, "Bea,,new@file,", "Ana,Chen,old@file,"].join("\n"),
      ),
    );

    const columns = saved(await confirmHeader(s, file, 1));

    const mapped = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(columns),
        columns: MATCHES,
      }),
    );

    const again = await checkRows(s, target(mapped));
    expect(again.plan?.groups).toMatchObject({
      left_out: 1,
      needs_fixing: 1,
      new: 1,
      needs_decision: 0,
    });
  });
}
