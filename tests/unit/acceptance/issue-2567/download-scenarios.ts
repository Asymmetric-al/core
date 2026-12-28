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
          cells: expect.arrayContaining([
            expect.objectContaining({ value: "Bea" }),
          ]),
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
    expect(cells.get("E2")?.value).toBe("Needs fixing");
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
