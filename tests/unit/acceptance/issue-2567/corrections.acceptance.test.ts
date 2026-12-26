import { randomUUID } from "node:crypto";

import { describe, expect, it, test } from "vitest";

import {
  checkRows,
  stage,
  target,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { HEADER } from "../issue-2561/people";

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
