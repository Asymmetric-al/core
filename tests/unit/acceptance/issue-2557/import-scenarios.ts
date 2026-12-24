import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import { createImportQueries } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { change } from "../issue-2552/harness";
import {
  bodyOf,
  confirmHeader,
  FILE,
  MATCHES,
  PEOPLE_FIELDS,
  saved,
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

type CommandName = keyof Stage["commands"];

const PREPARE: readonly CommandName[] = [
  "start",
  "recordUpload",
  "confirmHeader",
  "confirmColumns",
  "buildPlan",
];

const COMMANDS: readonly CommandName[] = [...PREPARE, "confirm"];

const requestOf = (
  name: CommandName,
  importId: string,
  expectedRevision: number,
) => {
  const operationId = randomUUID();
  const edit = { operationId, importId, expectedRevision };

  const requests = {
    start: { operationId, kind: "people_import" },
    recordUpload: { ...edit, fileName: "a.csv", fileType: "csv", sizeBytes: 8 },
    confirmHeader: { ...edit, headerRow: 2, separator: "," },
    confirmColumns: { ...edit, columns: MATCHES },
    buildPlan: edit,
    confirm: { operationId, importId, planRevision: 1 },
  };

  return requests[name];
};

const run = async (
  { commands, caller }: Stage,
  name: CommandName,
  request: ReturnType<typeof requestOf>,
) =>
  name === "recordUpload"
    ? await commands.recordUpload(caller(), request, bodyOf(FILE))
    : await commands[name](caller(), request);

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

      expect(draft).toMatchObject({ kind: "people_import", status: "draft" });
      expect(draft.name).toMatch(
        /^People import, \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}$/,
      );

      const uploaded = saved(await upload(s, draft));

      expect(uploaded.status).toBe("checking_file");
      await expect(
        queries.readFileStart(caller(), { importId: draft.id }),
      ).resolves.toMatchObject({
        separator: ",",
        rows: [
          { row: 1, cells: ["Export of 1 May"] },
          {
            row: 2,
            cells: ["First name", "Last Name", "Email", "Shoe size", ""],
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
          fileName: "people of may.csv",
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
              { column: 5, header: "", empty: true, proposed: null },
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

      const planned = saved(
        await commands.buildPlan(caller(), target(confirmed)),
      );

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

      const running = saved(
        await commands.confirm(caller(), {
          operationId: randomUUID(),
          importId: draft.id,
          planRevision: 1,
        }),
      );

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

        s.take(name === "confirm" ? "imports.run" : "imports.prepare");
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
        { confirm: undefined, prepared: { fileName: "people of may.csv" } },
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
          s.queries.readFileStart(outsider, { importId }),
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
        s.queries.readFileStart(s.caller(), { importId: uploaded.id }),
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

    it("refuses a file that is too large or of another type before it is stored", async () => {
      const s = stage(world);
      const draft = await start(s);

      for (const [fileType, sizeBytes, code] of [
        ["csv", 3_000_000_000, "file_too_large"],
        ["xlsx", 10, "file_type_not_readable"],
      ] as const) {
        await expect(
          s.commands.recordUpload(
            s.caller(),
            { ...target(draft), fileName: "a", fileType, sizeBytes },
            bodyOf(FILE),
          ),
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
        ).resolves.toEqual(refused("columns_not_confirmed"));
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
        match.column === 1 ? { column: 1, field: null } : match,
      );

      await expect(
        s.commands.confirmColumns(s.caller(), { ...target(mapped), columns }),
      ).resolves.toEqual(refused(code));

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
      ).resolves.toEqual(refused(code));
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
      ).resolves.toEqual(refused("required_columns_missing"));

      const planned = await toReview(s, content, 1, names);

      expect(planned.plan).toMatchObject({ rows: 2, new: 0, needsFixing: 2 });
    });

    it("counts each row once, and keeps Confirm away while a row needs fixing", async () => {
      const s = stage(world);

      const planned = await toReview(
        s,
        `${FILE}\nDee,,dee@example.org,,\n,Moss,,,`,
      );

      expect(planned.plan).toEqual({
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
      await expect(
        s.commands.confirm(s.caller(), {
          operationId: randomUUID(),
          importId: planned.id,
          planRevision: 1,
        }),
      ).resolves.toEqual(refused("rows_need_fixing"));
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

    it.each([
      ["less", FILE.slice(0, 40)],
      ["more", `${FILE}\nDi,Marsh,,40,`],
    ])(
      "records no file that arrived with %s than it holds",
      async (_, sent) => {
        const s = stage(world);
        const draft = await start(s);
        const before = await world.recorded();

        await expect(
          s.commands.recordUpload(
            s.caller(),
            {
              ...target(draft),
              fileName: "a.csv",
              fileType: "csv",
              sizeBytes: Buffer.byteLength(FILE),
            },
            bodyOf(sent),
          ),
        ).resolves.toEqual({ outcome: "refused", code: "file_incomplete" });
        await expect(world.recorded()).resolves.toEqual(before);
      },
    );

    it("records no file that is larger than it was said to be", async () => {
      const s = stage(world);
      const mapped = await toColumns(s);
      const { custody } = s.owners;

      const commands = createImportCommands({
        ...s.ports,
        owners: {
          ...s.owners,
          custody: {
            ...custody,
            store: async (file) => ({
              ...(await custody.store(file)),
              sizeBytes: 3_000_000_000,
            }),
          },
        },
      });

      const before = await world.recorded();

      await expect(upload({ ...s, commands }, mapped)).resolves.toEqual(
        refused("file_too_large"),
      );
      await expect(world.recorded()).resolves.toEqual(before);
    });

    it.each(["stage_data_import_rows", "finish_data_import_plan"])(
      "never lets an older check replace a newer one: a late %s",
      async (late) => {
        const reached = Promise.withResolvers<undefined>();
        const newer = Promise.withResolvers<undefined>();

        const s = stage({
          ...world,
          backend: async (caller, name, args) => {
            if (name === late && args.p_plan_revision === 1) {
              reached.resolve(undefined);
              await newer.promise;
            }

            return await world.backend(caller, name, args);
          },
        });

        const confirmed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(await toColumns(s)),
            columns: MATCHES,
          }),
        );

        const older = s.commands.buildPlan(s.caller(), target(confirmed));
        await reached.promise;

        const planned = saved(
          await s.commands.buildPlan(s.caller(), target(confirmed)),
        );

        expect(planned.plan?.revision).toBe(2);
        const before = await world.recorded();
        newer.resolve(undefined);

        await expect(older).resolves.toEqual(refused("changed_elsewhere"));
        await expect(world.recorded()).resolves.toEqual(before);
      },
    );

    it("returns the same import for a repeated request of each step", async () => {
      const s = stage(world);
      const { commands, caller } = s;
      const first = { operationId: randomUUID(), kind: "people_import" };
      const draft = saved(await commands.start(caller(), first));

      await expect(commands.start(caller(), first)).resolves.toEqual({
        outcome: "existing",
        import: draft,
      });

      const file = {
        ...target(draft),
        fileName: "a.csv",
        fileType: "csv",
        sizeBytes: Buffer.byteLength(FILE),
      };

      const uploaded = saved(
        await commands.recordUpload(caller(), file, bodyOf(FILE)),
      );

      await expect(
        commands.recordUpload(caller(), file, bodyOf(FILE)),
      ).resolves.toEqual({ outcome: "existing", import: uploaded });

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
      const planned = saved(await commands.buildPlan(caller(), build));

      await expect(commands.buildPlan(caller(), build)).resolves.toEqual({
        outcome: "existing",
        import: planned,
      });
    });

    it("confirms a plan once, whoever presses and however often", async () => {
      const s = stage(world);
      const { id } = await toReview(s);

      const press = {
        operationId: randomUUID(),
        importId: id,
        planRevision: 1,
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
      await s.commands.buildPlan(s.caller(), build);

      const running = saved(
        await s.commands.confirm(s.caller(), {
          operationId: randomUUID(),
          importId: uploaded.id,
          planRevision: 1,
        }),
      );

      s.say("refused");
      s.calls.length = 0;
      const before = await world.recorded();
      const again = { outcome: "existing", import: running };

      await expect(
        s.commands.confirmHeader(s.caller(), header),
      ).resolves.toEqual(again);
      await expect(s.commands.buildPlan(s.caller(), build)).resolves.toEqual(
        again,
      );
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
      const mapped = saved(await confirmHeader(s, planned));

      expect(mapped).toMatchObject({
        status: "ready_to_review",
        plan: undefined,
      });
      await expect(
        s.commands.confirm(s.caller(), {
          operationId: randomUUID(),
          importId: planned.id,
          planRevision: 1,
        }),
      ).resolves.toEqual(refused("changed_elsewhere"));

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: MATCHES,
        }),
      );

      expect(
        saved(await s.commands.buildPlan(s.caller(), target(confirmed))).plan
          ?.revision,
      ).toBe(2);

      const replaced = saved(
        await upload(
          s,
          saved(
            await s.commands.buildPlan(
              s.caller(),
              target({ ...confirmed, revision: confirmed.revision + 1 }),
            ),
          ),
        ),
      );

      expect(replaced).toMatchObject({
        plan: undefined,
        mappingVersion: undefined,
      });
    });

    it("asks for a new check when the fields or the rules changed after the plan", async () => {
      const s = stage(world);
      const { id } = await toReview(s);

      const press = () =>
        s.commands.confirm(s.caller(), {
          operationId: randomUUID(),
          importId: id,
          planRevision: 1,
        });

      s.offer(PEOPLE_FIELDS.map((field) => ({ ...field, required: true })));
      await expect(press()).resolves.toEqual(refused("check_out_of_date"));

      s.offer(PEOPLE_FIELDS);
      s.changePolicy();
      await expect(press()).resolves.toEqual(refused("check_out_of_date"));
    });

    it("does not start beside the first importer", async () => {
      const s = stage(world);
      const { id } = await toReview(s);
      const before = await world.recorded();

      const press = {
        operationId: randomUUID(),
        importId: id,
        planRevision: 1,
      };

      await world.startFirstImporter(world.A);
      await expect(s.commands.confirm(s.caller(), press)).resolves.toEqual(
        refused("other_import_running"),
      );
      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("starts while only another ministry uses the first importer", async () => {
      const s = stage(world);
      const { id } = await toReview(s);

      await world.startFirstImporter(world.B);
      await expect(
        s.commands.confirm(s.caller(), {
          operationId: randomUUID(),
          importId: id,
          planRevision: 1,
        }),
      ).resolves.toMatchObject({ outcome: "recorded" });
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
  });
}
