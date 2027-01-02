import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import { createImportQueries } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { change } from "../issue-2552/harness";
import {
  checkRows,
  confirmHeader,
  FILE,
  MATCHES,
  PEOPLE_FIELDS,
  pressConfirm,
  previewOf,
  readImport,
  readSentFile,
  saved,
  sendFile,
  stage,
  start,
  target,
  toColumns,
  toReview,
  turnOn,
  upload,
} from "./harness";
import type { Stage, World } from "./harness";

const refused = (code: OutcomeCode) => ({ outcome: "refused", code });

export type CommandName = Exclude<keyof Stage["commands"], "downloadResults">;

const PREPARE: readonly CommandName[] = [
  "start",
  "discard",
  "startUpload",
  "nextPart",
  "cancelUpload",
  "readAgain",
  "confirmLetters",
  "saveFileChoice",
  "confirmHeader",
  "saveColumns",
  "confirmColumns",
  "chooseMode",
  "clearColumn",
  "buildPlan",
  "downloadRows",
  "editRows",
  "decideRow",
  "decideHolder",
  "decideReason",
];

const COMMANDS: readonly CommandName[] = [...PREPARE, "confirm", "resume"];

export const requestsOf = (importId: string, expectedRevision: number) => {
  const operationId = randomUUID();
  const edit = { operationId, importId, expectedRevision };
  const file = { importId, uploadId: randomUUID() };

  return {
    start: { operationId, kind: "people_import" },
    startUpload: { ...edit, fileName: "a.csv", fileType: "csv", sizeBytes: 8 },
    nextPart: file,
    cancelUpload: file,
    readAgain: { ...edit, readRevision: 1, uploadId: file.uploadId },
    confirmLetters: file,
    saveFileChoice: { ...edit, headerRow: 3 },
    confirmHeader: { ...edit, headerRow: 2, separator: "," },
    saveColumns: { ...edit, columns: [{ column: 3, field: "last_name" }] },
    confirmColumns: { ...edit, columns: MATCHES },
    chooseMode: { ...edit, planRevision: 1, column: 1, mode: "fill_empty" },
    clearColumn: {
      ...edit,
      planRevision: 1,
      column: 1,
      action: "take_back" as const,
    },
    buildPlan: edit,
    downloadRows: { importId, planRevision: 1 },
    editRows: { ...edit, planRevision: 1, action: "exclude", row: 3 },
    decideHolder: {
      operationId,
      importId,
      planRevision: 1,
      row: 3,
      keepsAddress: true,
      seenAddress: 1,
    },
    decideRow: {
      operationId,
      importId,
      planRevision: 1,
      row: 3,
      choice: "leave_out",
      seenDecision: null,
    },
    decideReason: {
      operationId,
      importId,
      planRevision: 1,
      reason: "shared_mailbox",
      choice: "leave_out",
      seenRevision: 1,
    },
    confirm: { ...edit, planRevision: 1 },
    chooseValue: { ...edit, row: 2, column: 2, optionId: "freq_m" },
    discard: edit,
    resume: edit,
    end: { operationId, importId, wish: "cancel" as const },
    rename: {
      operationId,
      importId,
      expectedVersion: 0,
      name: "Spring letter",
    },
  };
};

const requestOf = (
  name: CommandName,
  importId: string,
  expectedRevision: number,
) => requestsOf(importId, expectedRevision)[name];

const run = async (
  { commands, caller }: Stage,
  name: CommandName,
  request: ReturnType<typeof requestOf>,
) => await commands[name](caller(), request);

export function describeImports(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
    });

    it("walks from the chosen kind to a running import", async () => {
      const s = stage(world);
      const { queries, commands, caller } = s;

      await expect(queries.offeredKinds(caller())).resolves.toEqual([
        { kind: "people_import", label: "People import" },
      ]);

      const draft = await start(s);

      const runner = stage(world, ["imports.view", "imports.run"]);
      await expect(
        runner.queries.readImport(caller(), draft.id),
      ).resolves.toMatchObject({ followOnly: false, confirm: undefined });
      expect(draft).toMatchObject({ kind: "people_import", status: "draft" });
      expect(draft.name).toMatch(
        /^People import, \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}$/,
      );

      const uploaded = saved(await upload(s, draft));

      expect(uploaded.status).toBe("checking_file");
      await expect(
        queries.readFileStart(caller(), previewOf(uploaded)),
      ).resolves.toMatchObject({
        separator: ",",
        rows: [
          { row: 1, cells: ["Export of 1 May"] },
          {
            row: 2,
            cells: ["First name", "Last Name", "Email", "Shoe size"],
          },
          { row: 3 },
          { row: 4 },
          { row: 6 },
        ],
      });

      const mapped = saved(await confirmHeader(s, uploaded));

      await expect(
        queries.readImport(caller(), draft.id),
      ).resolves.toMatchObject({
        status: { code: "checking_file", label: "Checking file" },
        prepared: {
          hasFile: true,
          fileName: null,
          mapping: {
            confirmed: false,
            headerRow: 2,
            columns: [
              {
                column: 1,
                header: "First name",
                proposed: "first_name",
                field: null,
              },
              {
                column: 2,
                header: "Last Name",
                proposed: "last_name",
                field: null,
              },
              { column: 3, header: "Email", proposed: "email", field: null },
              { column: 4, header: "Shoe size", proposed: null, field: null },
            ],
          },
        },
      });

      const confirmed = saved(
        await commands.confirmColumns(caller(), {
          ...target(mapped),
          columns: MATCHES,
        }),
      );

      expect(confirmed.status).toBe("checking_file");

      const planned = await checkRows(s, target(confirmed));

      expect(planned).toMatchObject({
        status: "ready_to_review",
        plan: { revision: 1, rows: 3, new: 3, needsFixing: 0 },
      });
      await expect(
        queries.readImport(caller(), draft.id),
      ).resolves.toMatchObject({
        status: { label: "Ready to review" },
        confirm: "Add 3 people",
        notice: undefined,
      });

      const running = saved(await pressConfirm(s, draft.id));

      expect(running.status).toBe("importing");
      await expect(
        queries.readImport(caller(), draft.id),
      ).resolves.toMatchObject({
        status: { label: "Importing" },
        confirm: undefined,
        notice: "You can leave this page.",
      });
    });

    it.each(COMMANDS)(
      "%s writes nothing while People import is switched off",
      async (name) => {
        const s = stage(world);
        const ready = await toReview(s);

        await change(world, world.A, "people_import", false);
        const before = await world.recorded();
        s.calls.length = 0;

        await expect(
          run(s, name, requestOf(name, ready.id, ready.revision)),
        ).resolves.toEqual(refused("not_switched_on"));
        await expect(world.recorded()).resolves.toEqual(before);
        expect(s.calls).toEqual([]);
        await expect(s.queries.offeredKinds(s.caller())).resolves.toEqual([]);
      },
    );

    it.each(COMMANDS)(
      "%s writes nothing without its own permission",
      async (name) => {
        const s = stage(world);
        const ready = await toReview(s);

        s.take(
          name === "confirm" || name === "resume"
            ? "imports.run"
            : "imports.prepare",
        );
        const before = await world.recorded();
        s.calls.length = 0;

        await expect(
          run(s, name, requestOf(name, ready.id, ready.revision)),
        ).resolves.toEqual(refused("access_refused"));
        await expect(world.recorded()).resolves.toEqual(before);
        expect(s.calls).toEqual([]);
      },
    );

    it("does not offer Confirm or show file details without their permissions", async () => {
      const s = stage(world);
      const { id } = await toReview(s);

      s.take("imports.run");
      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        { confirm: undefined, prepared: { hasFile: true, fileName: null } },
      );

      s.take("imports.prepare");
      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        { prepared: undefined },
      );
      await expect(s.queries.offeredKinds(s.caller())).resolves.toEqual([]);
      await expect(
        s.queries.readProblems(s.caller(), { importId: id }),
      ).resolves.toEqual(refused("access_refused"));

      s.take("imports.view");
      await expect(s.queries.readImport(s.caller(), id)).resolves.toEqual(
        refused("access_refused"),
      );
    });

    it.each(COMMANDS.filter((name) => name !== "start"))(
      "%s answers another ministry's import as one that never existed",
      async (name) => {
        const s = stage(world);
        const { id, revision } = await toReview(s);
        const before = await world.recorded();
        s.calls.length = 0;

        const other: Stage = { ...s, caller: () => s.caller(world.B) };

        for (const importId of [id, randomUUID()]) {
          await expect(
            run(other, name, requestOf(name, importId, revision)),
          ).resolves.toEqual(refused("import_not_found"));
        }

        await expect(world.recorded()).resolves.toEqual(before);
        expect(s.calls).toEqual([]);
      },
    );

    it("answers a read of another ministry's import as one that never existed", async () => {
      const s = stage(world);
      const { id } = await toReview(s);
      const outsider = s.caller(world.B);

      for (const importId of [id, randomUUID()]) {
        await expect(s.queries.readImport(outsider, importId)).resolves.toEqual(
          refused("import_not_found"),
        );
        await expect(
          s.queries.readProblems(outsider, { importId }),
        ).resolves.toEqual(refused("import_not_found"));
        await expect(
          s.queries.readFileStart(outsider, {
            importId,
            fileId: randomUUID(),
            expectedRevision: 1,
          }),
        ).resolves.toEqual(refused("import_not_found"));
      }
    });

    it.each(COMMANDS)(
      "%s takes no tenant, actor or confirmer from the request",
      async (name) => {
        const s = stage(world);
        const { id, revision } = await toReview(s);
        const before = await world.recorded();

        for (const extra of [
          { tenantId: world.B },
          { actorId: randomUUID() },
          { confirmedBy: randomUUID() },
        ]) {
          await expect(
            run(s, name, { ...requestOf(name, id, revision), ...extra }),
          ).resolves.toEqual(refused("request_refused"));
        }

        await expect(world.recorded()).resolves.toEqual(before);
      },
    );

    it.each([
      ["checking", "file_being_checked"],
      ["refused", "file_not_safe"],
    ] as const)("reads no byte while the file is %s", async (verdict, code) => {
      const s = stage(world);
      const uploaded = saved(await upload(s, await start(s)));

      s.say(verdict);
      await expect(confirmHeader(s, uploaded)).resolves.toEqual(refused(code));
      await expect(
        s.queries.readFileStart(s.caller(), previewOf(uploaded)),
      ).resolves.toEqual(refused(code));

      s.say("clean");
      const mapped = saved(await confirmHeader(s, uploaded));

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: MATCHES,
        }),
      );

      s.say(verdict);
      s.calls.length = 0;
      await expect(
        s.commands.buildPlan(s.caller(), target(confirmed)),
      ).resolves.toEqual(refused(code));
      expect(s.calls).not.toContain("read");
    });

    it("refuses an oversized or unsupported file before it is stored", async () => {
      const s = stage(world);
      const draft = await start(s);

      for (const [fileType, sizeBytes, code] of [
        ["csv", 3_000_000_000, "file_too_large"],
        ["xlsx", 50_000_001, "excel_file_too_large"],
        ["pdf", 10, "request_refused"],
      ] as const) {
        await expect(
          s.commands.startUpload(s.caller(), {
            ...target(draft),
            fileName: "a",
            fileType,
            sizeBytes,
          }),
        ).resolves.toEqual(refused(code));
      }

      expect(s.calls).toEqual([]);
    });

    it("refuses a header row that names no column, and a file that is not text", async () => {
      const s = stage(world);
      const uploaded = saved(await upload(s, await start(s)));

      await expect(confirmHeader(s, uploaded, 5)).resolves.toEqual(
        refused("header_row_not_usable"),
      );
      await expect(confirmHeader(s, uploaded, 90)).resolves.toEqual(
        refused("header_row_not_usable"),
      );

      const broken = saved(
        await upload(s, uploaded, "First name,Last name\nA\u0000,B"),
      );

      await expect(confirmHeader(s, broken, 1)).resolves.toEqual(
        refused("file_not_readable"),
      );
    });

    it("continues only when every column is confirmed or left out", async () => {
      const s = stage(world);
      const mapped = await toColumns(s);

      for (const columns of [
        MATCHES.slice(0, 3),
        [...MATCHES, { column: 1, field: null }],
        [...MATCHES, { column: 9, field: null }],
        MATCHES.map((match) =>
          match.column === 4 ? { column: 4, field: "email" } : match,
        ),
      ]) {
        await expect(
          s.commands.confirmColumns(s.caller(), { ...target(mapped), columns }),
        ).resolves.toMatchObject(refused("columns_not_confirmed"));
      }

      await expect(
        s.commands.buildPlan(s.caller(), target(mapped)),
      ).resolves.toEqual(refused("columns_not_confirmed"));
    });

    it("says so when no column is matched to a required field", async () => {
      const s = stage(world);
      const code = "required_columns_missing";
      const mapped = await toColumns(s);

      const columns = MATCHES.map((match) =>
        match.column === 1
          ? { column: 1, field: null, reason: "not_needed" }
          : match,
      );

      await expect(
        s.commands.confirmColumns(s.caller(), { ...target(mapped), columns }),
      ).resolves.toMatchObject(refused(code));

      const absent = await toColumns(
        s,
        "First name,Email\nAna,a@example.org",
        1,
      );

      await expect(
        s.commands.confirmColumns(s.caller(), {
          ...target(absent),
          columns: [
            { column: 1, field: "first_name" },
            { column: 2, field: "email" },
          ],
        }),
      ).resolves.toMatchObject(refused(code));
    });

    it("matches a column without values, and shows its rows under Needs fixing", async () => {
      const s = stage(world);
      const content = "First name,Last name,Email\nAna,,\nBen,,";
      const names = MATCHES.slice(0, 2);
      const undecided = await toColumns(s, content, 1);

      await expect(
        s.commands.confirmColumns(s.caller(), {
          ...target(undecided),
          columns: names.slice(0, 1),
        }),
      ).resolves.toMatchObject(refused("required_columns_missing"));

      const planned = await toReview(s, content, 1, names);

      expect(planned.plan).toMatchObject({ rows: 2, new: 0, needsFixing: 2 });
    });

    it("counts each row once, and keeps Confirm away while a row needs fixing", async () => {
      const s = stage(world);

      const planned = await toReview(
        s,
        `${FILE}\nDee,,dee@example.org,,\n,Moss,,,`,
      );

      expect(planned.plan).toMatchObject({
        revision: 1,
        rows: 5,
        new: 3,
        needsFixing: 2,
      });
      await expect(
        s.queries.readImport(s.caller(), planned.id),
      ).resolves.toMatchObject({ confirm: undefined });
      await expect(
        s.queries.readProblems(s.caller(), { importId: planned.id }),
      ).resolves.toEqual({
        outcome: "found",
        label: "Needs fixing",
        rows: [
          {
            row: 7,
            problems: [
              {
                column: 2,
                field: "last_name",
                happened: "A required value is missing.",
                nextStep: "Add the value to your file.",
              },
            ],
          },
          {
            row: 8,
            problems: [
              expect.objectContaining({ column: 1, field: "first_name" }),
            ],
          },
        ],
        nextAfterRow: undefined,
      });
      await expect(pressConfirm(s, planned.id)).resolves.toEqual(
        refused("rows_need_fixing"),
      );
    });

    it("goes no further with a file that has no rows", async () => {
      const s = stage(world);

      const uploaded = saved(
        await upload(s, await start(s), "First name,Last name\n,\n"),
      );

      const before = await world.recorded();

      await expect(confirmHeader(s, uploaded, 1)).resolves.toEqual(
        refused("nothing_to_add"),
      );
      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("returns the same import for a repeated request of each step", async () => {
      const s = stage(world);
      const { commands, caller } = s;
      const first = { operationId: randomUUID(), kind: "people_import" };
      const draft = saved(await commands.start(caller(), first));

      await expect(commands.start(caller(), first)).resolves.toEqual({
        outcome: "existing",
        import: draft,
      });

      const file = target(draft);
      const sent = await sendFile(s, file, FILE);
      const uploaded = saved(sent);

      await expect(sendFile(s, file, FILE)).resolves.toEqual({
        ...sent,
        outcome: "existing",
      });
      await readSentFile(s, sent);
      await expect(sendFile(s, file, FILE)).resolves.toMatchObject({
        outcome: "existing",
        import: uploaded,
        job: undefined,
      });

      const header = { ...target(uploaded), headerRow: 2, separator: "," };
      const mapped = saved(await commands.confirmHeader(caller(), header));

      await expect(commands.confirmHeader(caller(), header)).resolves.toEqual({
        outcome: "existing",
        import: mapped,
      });

      const columns = { ...target(mapped), columns: MATCHES };
      const confirmed = saved(await commands.confirmColumns(caller(), columns));

      await expect(commands.confirmColumns(caller(), columns)).resolves.toEqual(
        { outcome: "existing", import: confirmed },
      );

      const build = target(confirmed);
      const planned = await checkRows(s, build);

      await expect(commands.buildPlan(caller(), build)).resolves.toEqual({
        outcome: "existing",
        import: planned,
        job: undefined,
      });
    });

    it("confirms a plan once, whoever presses and however often", async () => {
      const s = stage(world);
      const { id, revision } = await toReview(s);

      const press = {
        operationId: randomUUID(),
        importId: id,
        planRevision: 1,
        expectedRevision: revision,
      };

      const confirmed = await s.commands.confirm(s.caller(), press);
      const running = saved(confirmed);

      s.changePolicy();

      for (const again of [press, { ...press, operationId: randomUUID() }]) {
        await expect(s.commands.confirm(s.caller(), again)).resolves.toEqual({
          ...confirmed,
          outcome: "existing",
        });
      }

      await expect(
        s.commands.confirm(s.caller(), { ...press, planRevision: 2 }),
      ).resolves.toEqual(refused("changed_elsewhere"));
      await expect(
        s.commands.buildPlan(s.caller(), target(running)),
      ).resolves.toEqual(refused("changed_elsewhere"));
      await expect(upload(s, running)).resolves.toEqual(
        refused("changed_elsewhere"),
      );
    });

    it("reads no file for a step on a confirmed import, and knows a repeated one", async () => {
      const s = stage(world);
      const uploaded = saved(await upload(s, await start(s)));
      const header = { ...target(uploaded), headerRow: 2, separator: "," };

      const mapped = saved(await s.commands.confirmHeader(s.caller(), header));

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: MATCHES,
        }),
      );

      const build = target(confirmed);
      await checkRows(s, build);

      const running = saved(await pressConfirm(s, uploaded.id));

      s.say("refused");
      s.calls.length = 0;
      const before = await world.recorded();
      const again = { outcome: "existing", import: running };

      await expect(
        s.commands.confirmHeader(s.caller(), header),
      ).resolves.toEqual(again);
      await expect(s.commands.buildPlan(s.caller(), build)).resolves.toEqual({
        ...again,
        job: undefined,
      });
      await expect(confirmHeader(s, running)).resolves.toEqual(
        refused("changed_elsewhere"),
      );
      await expect(
        s.commands.buildPlan(s.caller(), target(running)),
      ).resolves.toEqual(refused("changed_elsewhere"));
      await expect(world.recorded()).resolves.toEqual(before);
      expect(s.calls).toEqual([]);
    });

    it("refuses a step made from an older version of the page", async () => {
      const s = stage(world);
      const draft = await start(s);

      saved(await upload(s, draft));
      await expect(upload(s, draft)).resolves.toEqual(
        refused("changed_elsewhere"),
      );
    });

    it("drops the plan when the file or the header row changes, and builds a new one", async () => {
      const s = stage(world);
      const planned = await toReview(s);
      const mapped = saved(await confirmHeader(s, planned, 3));

      expect(mapped).toMatchObject({
        status: "ready_to_review",
        plan: undefined,
      });
      await expect(pressConfirm(s, planned.id)).resolves.toEqual(
        refused("changed_elsewhere"),
      );

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: MATCHES,
        }),
      );

      const second = await checkRows(s, target(confirmed));

      expect(second.plan?.revision).toBe(2);

      const replaced = saved(
        await upload(s, await checkRows(s, target(second))),
      );

      expect(replaced).toMatchObject({
        plan: undefined,
        mappingVersion: undefined,
      });
    });

    it("asks for a new check when the fields or the rules changed after the plan", async () => {
      const s = stage(world);
      const { id } = await toReview(s);

      s.take("imports.prepare");
      s.offer(PEOPLE_FIELDS.map((field) => ({ ...field, required: true })));
      await expect(pressConfirm(s, id)).resolves.toEqual(
        refused("check_out_of_date"),
      );

      s.offer(PEOPLE_FIELDS);
      s.changePolicy();
      await expect(pressConfirm(s, id)).resolves.toEqual(
        refused("check_out_of_date"),
      );
    });

    it("does not start beside the first importer", async () => {
      const s = stage(world);
      const { id } = await toReview(s);

      await world.startFirstImporter(world.A);
      await expect(pressConfirm(s, id)).resolves.toMatchObject({
        outcome: "recorded",
        import: { status: "waiting_to_start" },
        job: undefined,
      });
      await expect(world.outcomes(id)).resolves.toEqual([]);
      expect(s.asked).toEqual([]);
    });

    it("starts while only another ministry uses the first importer", async () => {
      const s = stage(world);
      const { id } = await toReview(s);

      await world.startFirstImporter(world.B);
      await expect(pressConfirm(s, id)).resolves.toMatchObject({
        outcome: "recorded",
      });
    });

    it("writes nothing and says so while the owners have no adapter", async () => {
      const s = stage(world);
      const { access, registry } = s.ports;
      const live = { ...(access && { access }), ...(registry && { registry }) };
      const commands = createImportCommands(live);
      const before = await world.recorded();

      for (const name of COMMANDS) {
        await expect(
          run({ ...s, commands }, name, requestOf(name, randomUUID(), 1)),
        ).resolves.toEqual(refused("people_import_not_ready"));
      }

      await expect(world.recorded()).resolves.toEqual(before);
      await expect(
        createImportQueries(live).offeredKinds(s.caller()),
      ).resolves.toEqual([]);
    });

    it("follows a colleague's import without file values or preparation actions", async () => {
      const s = stage(world);
      const { id } = await toReview(s);
      await world.endAssignment(world.A);
      await s.handToColleague();

      const read = async () => await s.queries.readImport(s.caller(), id);

      const viewer = await stage(world, ["imports.view"]).queries.readImport(
        s.caller(),
        id,
      );

      expect(
        viewer.outcome === "found" ? viewer.startedBy : undefined,
      ).toBeTypeOf("string");
      expect(viewer).toMatchObject({
        followOnly: true,
        prepared: undefined,
        status: { code: "ready_to_review" },
        plan: { rows: 3 },
        confirm: undefined,
        overrides: [],
        leftOut: [],
      });
      expect(JSON.stringify(viewer)).not.toMatch(
        /people of may|Shoe size|Reyes|ana@example/,
      );
      await expect(read()).resolves.toMatchObject({
        followOnly: false,
        prepared: { fileName: null },
      });

      for (const level of ["manage", "admin"] as const) {
        const grant = s.permissions.grantLevel(world.personOf(world.A), level, {
          tenantId: world.A,
        });

        await expect(read()).resolves.toMatchObject({
          followOnly: false,
          prepared: { fileName: "people of may.csv" },
        });
        grant.revoke();
      }

      s.take("imports.run");
      s.take("imports.view");
      await expect(read()).resolves.toMatchObject({
        followOnly: false,
        prepared: { fileName: null },
      });
    });

    it("keeps the import open when the assignment in use can't prepare, and starts it", async () => {
      const s = stage(world);
      const { id, plan } = await toReview(s);

      const rows = async (search?: string) =>
        await s.queries.readRows(s.caller(), {
          importId: id,
          planRevision: plan?.revision ?? 0,
          group: "new",
          afterRow: 0,
          ...(search !== undefined && { search }),
        });

      const before = await rows();
      expect(JSON.stringify(before)).toContain("Reyes");

      await world.limitAssignment(world.A, ["imports.view", "imports.run"]);

      const shown = await s.queries.readImport(s.caller(), id);

      expect(shown).toMatchObject({
        outcome: "found",
        prepared: undefined,
        status: { code: "ready_to_review" },
        plan: { rows: 3 },
      });
      expect(JSON.stringify(shown)).not.toMatch(
        /people of may|Shoe size|Reyes/u,
      );

      const after = await rows();

      expect(after).toMatchObject({ outcome: "found", seesCells: false });
      expect(after.outcome === "found" ? after.rows.length : 0).toBe(
        before.outcome === "found" ? before.rows.length : 1,
      );
      expect(JSON.stringify(after)).not.toContain("Reyes");
      await expect(rows("Reyes")).resolves.toMatchObject(
        refused("access_refused"),
      );

      const { revision } = await readImport(s, id);

      await expect(
        run(s, "confirmHeader", requestOf("confirmHeader", id, revision)),
      ).resolves.toMatchObject(refused("access_refused"));
      await expect(pressConfirm(s, id)).resolves.toMatchObject({
        outcome: "recorded",
        started: true,
      });
    });
  });
}
