import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";

import { POST as clearColumn } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/clear/route";
import { POST as chooseMode } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/mode/route";
import { GET as readImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import {
  editRefusalAnswer,
  importAnswer,
  savedAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import {
  CLEAR_NOTES,
  CLEAR_WORDS,
  startClearing,
  startReplacing,
  valuesToChange,
  valuesWillBeCleared,
  valuesWillChange,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { refusalBody } from "../issue-2545/harness";
import { answerRpc } from "../issue-2552/harness";
import {
  checkRows,
  readImport as readAgain,
  saved,
  stage,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { csv, knownPeople } from "../issue-2568/known-people";
import { CLEAR } from "./clear-stage";
import { REPLACE } from "./replace-stage";

const PROFILE = "00000000-0000-4000-8000-000000000011";
const A_CHANGE: unknown = expect.any(Number);
const base = "http://localhost/api/admin/data-tools/imports";

describe("#2575 the route of a column's mode", () => {
  let id: string;
  let hidden: boolean;
  let s: ReturnType<typeof stage>;
  let world: ReturnType<typeof memoryWorld>;
  let people: ReturnType<typeof knownPeople>;

  beforeEach(async () => {
    world = memoryWorld(tenantId, PROFILE, { assignmentId, userId });
    hidden = false;
    s = stage(world);
    await turnOn(world);
    people = knownPeople(s);

    const { file, columns } = csv([{ first_name: "Ana", employer: "North" }]);

    ({ id } = await checkRows(
      s,
      target(
        saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(await toColumns(s, file, 1)),
            columns,
          }),
        ),
      ),
    ));

    offlineCaller(
      async (_url, request) =>
        await answerRpc(world.backend, { staffOf: tenantId }, request),
    );
  });

  const ask = async (
    route: (request: NextRequest) => Promise<Response>,
    request: NextRequest,
  ) =>
    await runWithImportPorts(
      {
        ...s.ports,
        hidesValues: async () => await Promise.resolve(hidden),
        later: () => {},
      },
      async () => await route(request),
    );

  const view = async () =>
    importAnswer.parse(
      await (
        await ask(
          readImport,
          new NextRequest(`${base}/${id}`, { headers: callerHeaders() }),
        )
      ).json(),
    );

  const send = async (body: JsonObject, importId = id) =>
    await ask(
      chooseMode,
      new NextRequest(`${base}/${importId}/mode`, {
        method: "POST",
        headers: { ...callerHeaders(), "content-type": "application/json" },
        body: JSON.stringify({
          operationId: randomUUID(),
          expectedRevision: (await view()).revision,
          planRevision: 1,
          column: 2,
          mode: "ignore",
          ...body,
        }),
      }),
    );

  const sendClear = async (body: JsonObject, importId = id) =>
    await ask(
      clearColumn,
      new NextRequest(`${base}/${importId}/clear`, {
        method: "POST",
        headers: { ...callerHeaders(), "content-type": "application/json" },
        body: JSON.stringify({
          operationId: randomUUID(),
          expectedRevision: (await view()).revision,
          planRevision: (await view()).plan?.revision ?? 1,
          column: 2,
          ...body,
        }),
      }),
    );

  it("saves the choice, answers with the new revision and shows it with the import", async () => {
    const before = await view();
    expect(before.columnModes).toMatchObject([
      { column: 1, mode: "fill_empty", mayChoose: false },
      { column: 2, mode: "fill_empty", mayChoose: true, note: null },
    ]);

    const response = await send({});
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(savedAnswer.parse(await response.json())).toEqual({
      importId: id,
      revision: before.revision + 1,
    });

    const after = await view();
    expect(after.columnModes?.[1]).toMatchObject({ mode: "ignore" });
    expect(after.plan?.needsCheck).toBeTruthy();
    expect(after.confirm).toBeNull();
  });

  it("leaves out the column's name in the file while values are hidden", async () => {
    hidden = true;
    const { columnModes } = await view();
    expect(columnModes?.map(({ header }) => header)).toEqual([null, null]);
  });

  it("takes Replace only from a person who holds it, and keeps its number while values are hidden", async () => {
    const refused = await send({ mode: "replace" });
    const { reason, nextStep } = OUTCOMES.replace_not_held;

    expect(refused.status).toBe(403);
    expect(refusalBody.parse(await refused.json())).toMatchObject({
      code: "replace_not_held",
      error: reason,
      nextStep,
    });

    s.permissions.grant(world.personOf(world.A), REPLACE, {
      tenantId: world.A,
    });
    expect((await send({ mode: "replace" })).status).toBe(200);
    expect((await view()).confirmWarns).toBe(false);

    await checkRows(s, target(await readAgain(s, id)));
    const shown = await view();
    const replaced = { mode: "replace", changes: valuesWillChange(0) };

    expect(shown.columnModes?.[1]).toMatchObject({
      ...replaced,
      modes: ["fill_empty", "replace", "ignore"],
      mayChoose: true,
    });
    expect(shown).toMatchObject({
      confirm: startReplacing("Add 1 person", 0, false),
      confirmWarns: true,
    });

    hidden = true;
    expect((await view()).columnModes?.[1]).toMatchObject({
      ...replaced,
      header: null,
      modes: [],
      mayChoose: false,
    });
    expect(Object.keys(shown)).not.toContain("valuesChanged");

    people.know("Ana", { employer: "South" });
    await checkRows(s, target(await readAgain(s, id)));
    expect((await view()).valuesChanged).toEqual([
      { column: 2, label: valuesToChange("Employer"), before: 0, now: 1 },
    ]);
  });

  it("refuses a request it can't read, an unknown import and an old revision", async () => {
    const codeOf = async (response: Response) => {
      const payload: unknown = await response.json();

      const refusal = refusalBody
        .extend({ present: editRefusalAnswer.shape.present })
        .parse(payload);

      expect(Boolean(refusal.present?.changedAt)).toBe(
        refusal.code === "changed_elsewhere",
      );

      return refusal.code;
    };

    for (const [body, importId, code] of [
      [{ mode: "clear" }, id, "request_refused"],
      [{ column: 0 }, id, "request_refused"],
      [{ expectedRevision: 1 }, id, "changed_elsewhere"],
      [{}, randomUUID(), "import_not_found"],
      [{}, "1", "import_not_found"],
    ] as const) {
      await expect(codeOf(await send(body, importId)), code).resolves.toBe(
        code,
      );
    }
  });

  it("adds, confirms and takes back a Clear, and refuses it without the right", async () => {
    const refused = await sendClear({ action: "add" });
    const { reason, nextStep } = OUTCOMES.clear_not_held;

    expect(refused.status).toBe(403);
    expect(refusalBody.parse(await refused.json())).toMatchObject({
      code: "clear_not_held",
      error: reason,
      nextStep,
    });
    expect((await view()).columnModes?.[1]?.clear).toBeNull();

    s.permissions.grant(world.personOf(world.A), CLEAR, { tenantId: world.A });
    people.know("Ana", { employer: "South" });

    const nothing = {
      isOn: false,
      isConfirmed: false,
      values: null,
      since: null,
      words: null,
      note: null,
      may: ["add"],
    };

    expect((await view()).columnModes?.map(({ clear }) => clear)).toEqual([
      null,
      nothing,
    ]);

    const added = await sendClear({ action: "add" });
    expect(added.headers.get("cache-control")).toBe("no-store");
    expect(savedAnswer.parse(await added.json())).toMatchObject({
      importId: id,
    });
    expect((await view()).columnModes?.[1]).toMatchObject({
      modes: [],
      clear: { isOn: true, words: CLEAR_WORDS.nextCheck, may: ["take_back"] },
    });

    await checkRows(s, target(await readAgain(s, id)));

    const counted = {
      isOn: true,
      isConfirmed: false,
      values: 1,
      since: A_CHANGE,
      words: `${valuesWillBeCleared(1)}.`,
      note: null,
      may: ["confirm", "take_back"],
    };

    await expect(view()).resolves.toMatchObject({
      confirm: null,
      cannotConfirm: { happened: CLEAR_WORDS.notConfirmed },
    });
    expect((await view()).columnModes?.[1]?.clear).toEqual(counted);
    expect((await sendClear({ action: "confirm", values: 2 })).status).toBe(
      409,
    );

    hidden = true;
    expect((await view()).columnModes?.[1]).toMatchObject({
      header: null,
      clear: { ...counted, may: [] },
    });
    hidden = false;

    expect((await sendClear({ action: "confirm", values: 1 })).status).toBe(
      200,
    );
    const shown = await view();
    expect(shown.columnModes?.[1]?.clear).toEqual({
      ...counted,
      isConfirmed: true,
      note: CLEAR_NOTES.confirmed,
      may: ["take_back"],
    });
    expect(shown).toMatchObject({
      confirm: startClearing("Update 1 person", 1, false, false),
      confirmWarns: false,
    });
    expect(JSON.stringify(shown)).not.toMatch(/clears|South/u);

    expect((await sendClear({ action: "take_back" })).status).toBe(200);
    expect((await view()).columnModes?.[1]?.clear).toEqual(nothing);
  });

  it("refuses a Clear it can't read, of an unknown import and with an old revision", async () => {
    s.permissions.grant(world.personOf(world.A), CLEAR, { tenantId: world.A });

    for (const [body, importId, code] of [
      [{}, id, "request_refused"],
      [{ action: "clear" }, id, "request_refused"],
      [{ action: "confirm" }, id, "request_refused"],
      [{ action: "confirm", values: 0 }, id, "request_refused"],
      [{ action: "add", values: 1 }, id, "request_refused"],
      [{ action: "add", column: 1 }, id, "column_cannot_clear"],
      [{ action: "add", expectedRevision: 1 }, id, "changed_elsewhere"],
      [{ action: "add" }, randomUUID(), "import_not_found"],
      [{ action: "add" }, "1", "import_not_found"],
    ] as const) {
      const refused = await sendClear(body, importId);

      expect(
        refusalBody
          .extend({ present: editRefusalAnswer.shape.present })
          .parse(await refused.json()).code,
        JSON.stringify(body),
      ).toBe(code);
    }
  });
});
