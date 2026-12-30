import { downloadLimit } from "../../../../packages/api/src/admin/imports-migration/row-download";
import { downloadScenarios } from "./download-scenarios";
import { randomUUID } from "node:crypto";

import { describe, expect, it, test } from "vitest";
import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";

import {
  checkRows,
  saved,
  stage,
  target,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { HEADER } from "../issue-2561/people";
import { identifyingCells } from "./identifying-cells";
import { problemRowScenarios } from "./problem-row-scenarios";
import { remappingScenarios } from "./remapping-scenarios";

const setup = async () => {
  const world = memoryWorld();
  await turnOn(world);
  await turnOn(world, world.B);
  const s = stage(world, ["imports.prepare"]);

  const record = await toReview(
    s,
    [
      HEADER,
      "Ana,Reyes,aa@BB@file,",
      "Bea,Reyes,aa@bb@file,",
      "Cal,Reyes,aa@file,",
      "Dee,,aa@file,",
    ].join("\n"),
    1,
  );

  const request = {
    ...target(record),
    planRevision: 1,
    action: "replace",
    column: 3,
    find: "aa@BB",
    replacement: "ana",
    whole: false,
    matchCase: false,
    preview: true,
  };

  return { s, request };
};

describe("#2567 corrections", () => {
  downloadScenarios(async () => await Promise.resolve(memoryWorld()));
  problemRowScenarios(async () => await Promise.resolve(memoryWorld()));

  it("counts changed problem cells in a single column, with literal, whole-cell and case options", async () => {
    const { s, request } = await setup();

    const preview = async (args: Partial<typeof request>) =>
      await s.commands.editRows(s.caller(), { ...request, ...args });

    await expect(preview({})).resolves.toMatchObject({ changed: 2 });
    await expect(preview({ matchCase: true })).resolves.toMatchObject({
      changed: 1,
    });
    await expect(preview({ whole: true })).resolves.toMatchObject({
      changed: 0,
    });
    await expect(
      preview({ whole: true, find: "aa@bb@file" }),
    ).resolves.toMatchObject({ changed: 2 });
    await expect(preview({ find: "aa@" })).resolves.toMatchObject({
      changed: 2,
    });
    await expect(preview({ find: ".*" })).resolves.toMatchObject({
      changed: 0,
    });
    await expect(preview({ column: 1, find: "a" })).resolves.toMatchObject({
      changed: 0,
    });
  });

  it("refuses another ministry, an unknown import, a Switch, and loss of Prepare", async () => {
    const { s, request } = await setup();
    const before = await s.world.recorded();
    const missing = { code: "import_not_found" };
    await expect(
      s.commands.editRows(s.caller(s.world.B), request),
    ).resolves.toMatchObject(missing);
    await expect(
      s.commands.editRows(s.caller(), { ...request, importId: randomUUID() }),
    ).resolves.toMatchObject(missing);
    await expect(
      s.commands.editRows(s.caller(), { ...request, kind: "switch_run" }),
    ).resolves.toMatchObject({ code: "request_refused" });
    s.take("imports.prepare");
    await expect(
      s.commands.editRows(s.caller(), request),
    ).resolves.toMatchObject({ code: "access_refused" });
    await expect(s.world.recorded()).resolves.toEqual(before);
  });

  it("checks the result of a partial replacement for protected numbers before writing", async () => {
    const { s, request } = await setup();

    for (const replacement of ["123-45-6789", "4111 1111 1111 1111"]) {
      await expect(
        s.commands.editRows(s.caller(), { ...request, replacement }),
      ).resolves.toMatchObject({ code: "request_refused" });
    }
  });
});

test("stores a correction, replaces only remaining matching problems and rebuilds from the same file", async () => {
  const { s, request } = await setup();

  const first = {
    operationId: randomUUID(),
    importId: request.importId,
    planRevision: 1,
    expectedRevision: request.expectedRevision,
    action: "fix",
    row: 2,
    column: 3,
    seen: "aa@BB@file",
    value: "ana@example.org",
  };

  const changed = await s.commands.editRows(s.caller(), first);
  expect(changed).toMatchObject({
    outcome: "recorded",
    changed: 1,
    import: { plan: { needsCheck: true } },
  });

  if (changed.outcome === "refused") {
    throw new Error(changed.code);
  }

  const again = await s.commands.editRows(s.caller(), {
    ...request,
    expectedRevision: changed.import.revision,
    preview: false,
  });

  expect(again).toMatchObject({ outcome: "recorded", changed: 1 });

  if (again.outcome === "refused") {
    throw new Error(again.code);
  }

  const plan = await checkRows(s, target(again.import));
  expect(plan.plan).toMatchObject({ revision: 2, new: 3, needsFixing: 1 });
  expect(plan.file?.id).toBe(changed.import.file?.id);
});

test("#2567 keeps the exact blank token seen by the person as the old value", async () => {
  const world = memoryWorld();

  await turnOn(world);

  const s = stage(world);

  const record = await toReview(
    s,
    [HEADER, "Ana,   ,a@file,", "Ben,Reyes,b@file,"].join("\n"),
    1,
  );

  await expect(
    s.queries.readRows(s.caller(), {
      importId: record.id,
      planRevision: 1,
      group: "needs_fixing",
      afterRow: 0,
    }),
  ).resolves.toMatchObject({
    rows: [{ repairs: [{ column: 2, value: "   " }] }],
  });
});

test("Prepare alone can review and fix a known draft but cannot confirm or read results", async () => {
  const { s, request } = await setup();
  const { importId } = request;

  const read = {
    importId,
    group: "needs_fixing",
    planRevision: 1,
    afterRow: 0,
  };

  await expect(
    s.queries.readImport(s.caller(), importId),
  ).resolves.toMatchObject({
    outcome: "found",
    prepared: { hasFile: true },
    confirm: undefined,
  });

  const theRowToRepair: unknown = expect.arrayContaining([
    expect.objectContaining({
      row: 5,
      repairs: [
        { column: 2, label: "Last name", code: "missing_value", value: "" },
      ],
    }),
  ]);

  await expect(s.queries.readRows(s.caller(), read)).resolves.toMatchObject({
    rows: theRowToRepair,
  });

  for (const caller of [s.caller(s.world.B), s.caller()]) {
    const id = caller.subject.tenantId === s.world.B ? importId : randomUUID();
    await expect(s.queries.readImport(caller, id)).resolves.toMatchObject({
      code: "import_not_found",
    });
    await expect(
      s.queries.readRows(caller, { ...read, importId: id }),
    ).resolves.toMatchObject({ code: "import_not_found" });
  }

  const fixed = await s.commands.editRows(s.caller(), {
    operationId: randomUUID(),
    importId,
    expectedRevision: request.expectedRevision,
    planRevision: 1,
    action: "fix",
    row: 5,
    column: 2,
    seen: "",
    value: "Chan",
  });

  if (fixed.outcome === "refused") {
    throw new Error(fixed.code);
  }

  const rest = await s.commands.editRows(s.caller(), {
    ...request,
    ...target(fixed.import),
    preview: false,
  });

  if (rest.outcome === "refused") {
    throw new Error(rest.code);
  }

  const checked = await checkRows(s, target(rest.import));
  expect(checked.plan).toMatchObject({
    new: 0,
    groups: { needs_decision: 4 },
    needsFixing: 0,
  });

  for (const row of [2, 4]) {
    const page = await s.queries.readRows(s.caller(), {
      importId,
      planRevision: 2,
      group: "needs_decision",
    });

    if (page.outcome === "refused") {
      throw new Error(page.code);
    }

    const choice = saved(
      await s.commands.decideHolder(s.caller(), {
        importId,
        planRevision: 2,
        row,
        operationId: randomUUID(),
        keepsAddress: true,
        seenAddress: page.rows.find((r) => r.row === row)?.sharedAddress?.seen,
      }),
    );

    expect(choice.plan).toMatchObject({ new: row, needsFixing: 0 });
  }

  await expect(
    s.queries.readImport(s.caller(), importId),
  ).resolves.toMatchObject({ outcome: "found", confirm: undefined });
  await expect(
    s.commands.confirm(s.caller(), {
      importId,
      operationId: randomUUID(),
      planRevision: 2,
    }),
  ).resolves.toMatchObject({ code: "access_refused" });
  await expect(
    s.queries.readOutcomes(s.caller(), {
      importId,
      outcome: "added",
      afterRow: 0,
    }),
  ).resolves.toMatchObject({ code: "access_refused" });
});

test("View alone has no file cells, repairs or edits", async () => {
  const { s, request } = await setup();
  const viewer = stage(s.world, ["imports.view"]);
  const { importId } = request;
  await expect(
    viewer.queries.readImport(viewer.caller(), importId),
  ).resolves.toMatchObject({ prepared: undefined, confirm: undefined });

  const page = await viewer.queries.readRows(viewer.caller(), {
    importId,
    group: "needs_fixing",
    planRevision: 1,
    afterRow: 0,
  });

  expect(page.outcome).toBe("found");
  expect(JSON.stringify(page)).not.toMatch(/aa@|repairs|Reyes/u);
  await expect(
    viewer.commands.editRows(viewer.caller(), request),
  ).resolves.toMatchObject({ code: "access_refused" });
});

const batch = async (count: number, address = "aa@BB@file") => {
  const { s, request } = await setup();
  const reads: number[] = [];
  let writes = 0;
  let unavailable = false;
  const { openReview, access } = s.ports;

  if (!openReview || !access) {
    throw new Error("missing review");
  }

  const commands = createImportCommands({
    ...s.ports,
    access: {
      ...access,
      readAccess: async (subject) => {
        if (unavailable) {
          throw new Error("offline");
        }

        return await access.readAccess(subject);
      },
    },
    openReview: (person) => {
      const source = openReview(person);

      return {
        ...source,
        readRows: async (args) => {
          const start = args.p_after_row ?? 0;
          reads.push(start);

          const reply = await source.readRows({
            ...args,
            p_after_row: 0,
            p_limit: 1,
          });

          if (reply.error !== null) {
            return reply;
          }

          const rows = Array.from(
            { length: Math.min(1000, count - start) },
            (_, index) => ({
              row: start + index + 1,
              group: "needs_fixing",
              cells: [],
              fixable: [{ column: 3, value: address }],
              problems: [{ code: "merged_cell", column: 3, field: "email" }],
              reason_code: null,
              record_id: null,
              expired: false,
              left_out_in_review: false,
              unsure: false,
              added_record_id: null,
              household_rows: 0,
              address_from_service: false,
              address: null,
              related: null,
              set_records: null,
              matched_by: null,
              match_planned: null,
              changes: null,
              refused_choice: null,
              refused_fields: null,
              left_out_fields: null,
              decision: null,
              decision_id: null,
              decided_by_viewer: null,
              outcome_code: null,
            }),
          );

          afterRead();

          return {
            ...reply,
            data: {
              outcome: "found",
              tenant_id: s.world.A,
              revision: request.expectedRevision,
              confirmed: false,
              rows,
            },
          };
        },
        editRows: async (args) => {
          writes += 1;

          return await source.editRows(args);
        },
      };
    },
  });

  let afterRead = () => {};

  return {
    reads,
    writes: () => writes,
    interrupt: (offline: boolean) => {
      afterRead = () => {
        if (offline) {
          unavailable = true;
        } else {
          s.take("imports.prepare");
        }
      };
    },
    run: async (preview = true, replacement = "ana") =>
      await commands.editRows(s.caller(), { ...request, preview, replacement }),
  };
};

test.each([101, 1001])(
  "counts %i matches beyond the displayed page",
  async (count) => {
    const scan = await batch(count);
    await expect(scan.run()).resolves.toMatchObject({ changed: count });
    expect(scan.reads).toEqual(count === 101 ? [0] : [0, 1000]);
  },
);

test.each([true, false])(
  "refuses further pages, final counts and writes when Prepare stops (outage %s)",
  async (offline) => {
    for (const count of [1001, 101]) {
      for (const preview of [true, false]) {
        const scan = await batch(count);
        scan.interrupt(offline);
        await expect(scan.run(preview)).resolves.toMatchObject({
          code: offline ? "temporarily_unavailable" : "access_refused",
        });
        expect(scan.reads).toEqual([0]);
        expect(scan.writes()).toBe(0);
      }
    }
  },
);

test("reports the full over-budget count and refuses the entire write", async () => {
  const scan = await batch(1001);
  const value = "a".repeat(9000);
  await expect(scan.run(true, value)).resolves.toMatchObject({
    changed: 1001,
    overBudget: true,
  });
  expect(scan.reads).toEqual([0, 1000]);
  await expect(scan.run(false, value)).resolves.toMatchObject({
    code: "file_over_limits",
  });
  expect(scan.writes()).toBe(0);
});

test("rejects a protected number formed only by joining the replacement to the existing cell", async () => {
  const scan = await batch(1, "aa@BB-6789");
  await expect(scan.run(false, "123-45")).resolves.toMatchObject({
    code: "request_refused",
  });
  expect(scan.writes()).toBe(0);
});

test("shortens a reader-sized problem cell, then restores it exactly with Undo", async () => {
  const world = memoryWorld();
  await turnOn(world);
  const s = stage(world);
  const seen = `${"a".repeat(32_764)}@b@c`;

  const record = await toReview(
    s,
    [HEADER, `Ana,Lee,${seen},`, "Ben,Clark,b@file,"].join("\n"),
    1,
  );

  const first = {
    ...target(record),
    planRevision: 1,
    action: "fix",
    row: 2,
    column: 3,
    seen,
    value: "ana@file",
  };

  const changed = await s.commands.editRows(s.caller(), first);
  expect(changed.outcome).toBe("recorded");

  if (changed.outcome === "refused") {
    throw new Error(changed.code);
  }

  const undo = await s.commands.editRows(s.caller(), {
    ...target(changed.import),
    planRevision: 1,
    action: "undo",
    undoOperationId: first.operationId,
  });

  expect(undo.outcome).toBe("recorded");
  await expect(
    s.queries.readRows(s.caller(), {
      importId: record.id,
      planRevision: 1,
      group: "needs_fixing",
      afterRow: 0,
    }),
  ).resolves.toMatchObject({ rows: [{ repairs: [{ value: seen }] }] });
});

identifyingCells(async () => await Promise.resolve(memoryWorld()));

remappingScenarios(async () => await Promise.resolve(memoryWorld()));

test("a lost reply replays only the original correction and cannot undo a later save by the same person", async () => {
  const { s, request } = await setup();

  const first = {
    importId: request.importId,
    operationId: randomUUID(),
    expectedRevision: request.expectedRevision,
    planRevision: 1,
    action: "fix",
    row: 2,
    column: 3,
    seen: "aa@BB@file",
    value: "ana@example.org",
  };

  const a = saved(await s.commands.editRows(s.caller(), first));

  const second = {
    ...first,
    ...target(a),
    row: 3,
    seen: "aa@bb@file",
    value: "bea@example.org",
  };

  const b = saved(await s.commands.editRows(s.caller(), second));
  await expect(s.commands.editRows(s.caller(), first)).resolves.toMatchObject({
    outcome: "existing",
    operationRevision: a.revision,
    changed: 1,
    import: { revision: b.revision },
  });

  for (const other of [
    { ...first, value: "changed@file" },
    { ...first, row: 3 },
    {
      ...target(b),
      action: "undo",
      undoOperationId: first.operationId,
      planRevision: 1,
    },
  ]) {
    await expect(s.commands.editRows(s.caller(), other)).resolves.toMatchObject(
      { code: "changed_elsewhere" },
    );
  }

  await expect(
    s.commands.editRows(s.caller(), {
      ...target(b),
      action: "undo",
      undoOperationId: second.operationId,
      planRevision: 1,
    }),
  ).resolves.toMatchObject({ outcome: "recorded", changed: 1 });
});

test("#2567 accepts one million and refuses the next row before writing", () => {
  expect(downloadLimit(1_000_000)).toBeUndefined();
  expect(downloadLimit(1_000_001)).toMatchObject({
    outcome: "refused",
    code: "download_over_limit",
  });
});
