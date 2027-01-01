import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { Json } from "@asym/database/types";
import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";

import { createImportsList } from "../../../../packages/api/src/admin/imports-migration/import-list";
import { wantedIn } from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { giveImportRights } from "../issue-2543/import-rights";
import { holding, holdOf } from "../issue-2555/hold-world";
import { age, countOf, sweeping, T } from "../issue-2555/sweep-world";
import {
  readImport,
  saved,
  stage,
  start,
  target,
  toColumns,
  toReview,
  turnOn,
  upload,
} from "../issue-2557/harness";
import {
  addMember,
  callAs,
  committedRows,
  inOrder,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { Member, RealWorld, Step } from "../issue-2557/real-world";
import {
  describeDrafts,
  LETTERS_FILE,
  shown,
  workedOn,
} from "./drafts-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const IMPORTS = "public.imports_migration_imports";
const STEPS = "public.imports_migration_import_steps";
const MAPPINGS = "public.imports_migration_mapping_versions";

const WON = { data: { outcome: "recorded" } };
const LOST = { data: { outcome: "changed_elsewhere" } };

const historySchema = z.object({
  data: z.looseObject({
    outcome: z.literal("found"),
    history: z.array(
      z.strictObject({
        kind: z.string(),
        name: z.string().nullable(),
        yours: z.boolean(),
        first_at: z.string(),
        last_at: z.string(),
        revision: z.number(),
      }),
    ),
  }),
});

const mappingSchema = z.object({
  header_row: z.number(),
  separator: z.string(),
  text_encoding: z.string().nullable(),
  columns: z.array(z.record(z.string(), z.json())),
});

type Mapping = z.output<typeof mappingSchema>;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2566: the migrate job supplies the admin database URL for two people on one draft",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2566 one draft in one transaction", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    await db.query("begin");
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(async () => {
    await db.end();
  });

  describeDrafts("the shared scenarios", async () => await realWorld(db));

  const historyFor = async (member: Member, id: string) =>
    historySchema.parse(
      await callAs(db, member, "read_data_import", {
        p_tenant_id: member.tenant,
        p_import_id: id,
      }),
    ).data.history;

  it("closes the earlier plan even when its staging is still retained", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const { id, revision } = await toReview(stage(world));
    const member = world.staffOf(world.A);
    const named = { p_tenant_id: world.A, p_import_id: id };

    const read = async () =>
      await callAs(db, member, "read_data_import_plan", {
        ...named,
        p_plan_revision: 1,
      });

    await expect(read()).resolves.toMatchObject({ data: { outcome: "found" } });
    await expect(
      callAs(db, member, "discard_data_import", {
        ...named,
        p_operation_id: randomUUID(),
        p_expected_revision: revision,
      }),
    ).resolves.toMatchObject(WON);
    await expect(read()).resolves.toMatchObject({
      data: { outcome: "not_found" },
    });
  });

  it("tells the same history after the rows of the draft are deleted", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = stage(world);
    const nobody = () => undefined;
    const id = await workedOn(s, { maria: nobody, tom: nobody });
    const member = world.staffOf(world.A);

    const { revision } = await readImport(s, id);
    saved(
      await s.commands.discard(s.caller(), {
        operationId: randomUUID(),
        importId: id,
        expectedRevision: revision,
      }),
    );

    const before = await historyFor(member, id);
    const kinds = before.map(({ kind }) => kind);
    expect(kinds).toEqual(
      expect.arrayContaining([
        "file_read_again",
        "rows_corrected",
        "check_asked",
        "draft_discarded",
      ]),
    );

    const left = async () =>
      await countOf(db, T("plan_edits"), "import_id = $1", [id]);

    await expect(left()).resolves.toBe(1);

    const sweeps = sweeping(db, world);
    await sweeps.startDeleting("import_draft", "run_staging");
    await sweeps.sweep();
    await expect(left()).resolves.toBe(0);
    await expect(historyFor(member, id)).resolves.toEqual(before);
  });

  it("preserves pre-upgrade history across upgrade and after the draft is discarded and swept", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = stage(world);
    const nobody = () => undefined;
    const id = await workedOn(s, { maria: nobody, tom: nobody });
    const member = world.staffOf(world.A);

    await db.query(
      `alter table ${STEPS} disable trigger imports_migration_import_steps_no_mutate`,
    );

    try {
      await db.query(
        `update ${STEPS} set history_kind = null where import_id = $1`,
        [id],
      );
    } finally {
      await db.query(
        `alter table ${STEPS} enable always trigger imports_migration_import_steps_no_mutate`,
      );
    }

    const beforeDiscard = await historyFor(member, id);
    expect(beforeDiscard.map(({ kind }) => kind)).toEqual(
      expect.arrayContaining([
        "file_read_again",
        "rows_corrected",
        "check_asked",
      ]),
    );

    const { revision } = await readImport(s, id);
    saved(
      await s.commands.discard(s.caller(), {
        operationId: randomUUID(),
        importId: id,
        expectedRevision: revision,
      }),
    );

    const afterDiscard = await historyFor(member, id);
    expect(afterDiscard.map(({ kind }) => kind)).toEqual(
      expect.arrayContaining([
        "file_read_again",
        "rows_corrected",
        "check_asked",
        "draft_discarded",
      ]),
    );

    const sweeps = sweeping(db, world);
    await sweeps.startDeleting("import_draft", "run_staging");
    await sweeps.sweep();
    await expect(
      countOf(db, T("plan_edits"), "import_id = $1", [id]),
    ).resolves.toBe(0);
    await expect(historyFor(member, id)).resolves.toEqual(afterDiscard);
  });

  it("keeps who had asked for a check when the daily report ends the draft", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = stage(world);
    const nobody = () => undefined;
    const id = await workedOn(s, { maria: nobody, tom: nobody });
    const member = world.staffOf(world.A);

    await db.query(
      `update public.workflow_dispatch_requests
          set status = 'dead_letter', dead_letter_at = now(), lease_expires_at = null
        where subject_type = 'import_plan' and subject_id = $1`,
      [id],
    );
    await age(db, id, 40);
    const before = await historyFor(member, id);
    expect(before.at(-1)).toMatchObject({ kind: "check_asked", yours: true });

    await sweeping(db, world).sweep();
    const after = await historyFor(member, id);
    expect(after.at(-1)).toMatchObject({ kind: "draft_expired", yours: false });
    expect(after.slice(0, -1)).toEqual(before);
  });

  it("discards no draft that a Legal hold covers, and gives no date for it", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = stage(world);
    s.permissions.moveClockTo(new Date());
    const draft = await toReview(s);
    const holds = holding(db, world, sweeping(db, world));

    const datesOf = async () => {
      const { discard } = await shown(s, draft.id);

      const list = await createImportsList(s.ports).read(
        s.caller(),
        wantedIn(new URLSearchParams()),
      );

      return [
        discard,
        "outcome" in list ? list.code : list.imports[0]?.discard,
      ];
    };

    const discard = async () =>
      await s.commands.discard(
        s.caller(),
        target(await readImport(s, draft.id)),
      );

    const stored = async () => {
      const { rows } = await db.query(
        `select i.status, i.file_name, u.header_reads is not null as reads
           from ${IMPORTS} i join ${T("uploads")} u on u.id = i.file_id where i.id = $1`,
        [draft.id],
      );

      return z
        .array(z.object({ status: z.string(), reads: z.boolean() }).loose())
        .parse(rows);
    };

    await age(db, draft.id, 40);
    const before = await stored();
    const due = await datesOf();
    expect(due).toMatchObject([{ state: "due" }, { state: "due" }]);

    const hold = holdOf(await holds.placeOn(draft.id));
    await expect(datesOf()).resolves.toEqual([null, null]);
    await expect(discard()).resolves.toEqual({
      outcome: "refused",
      code: "draft_must_be_kept",
    });
    await expect(stored()).resolves.toEqual(before);

    await holds.release(hold.id);
    await expect(datesOf()).resolves.toEqual(due);
    await expect(discard()).resolves.toMatchObject({ outcome: "recorded" });
  });

  it("requires Prepare on every discard attempt and attributes the one change", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const { id, revision } = await start(stage(world));
    const member = world.staffOf(world.A);
    const colleague = await addMember(db, world.A);

    const request = {
      p_tenant_id: world.A,
      p_import_id: id,
      p_expected_revision: revision,
      p_operation_id: randomUUID(),
    };

    const discard = async (who: Member) =>
      await callAs(db, who, "discard_data_import", request);

    await giveImportRights(db, colleague.user, world.A, [
      "imports.view",
      "imports.run",
    ]);
    await expect(discard(colleague)).resolves.toMatchObject({ code: "42501" });
    await giveImportRights(db, colleague.user, world.A, ["imports.prepare"]);
    await expect(discard(colleague)).resolves.toMatchObject({
      data: {
        outcome: "recorded",
        import: { status: "discarded", revision: revision + 1 },
      },
    });
    await expect(discard(colleague)).resolves.toMatchObject({
      data: { outcome: "existing" },
    });
    await expect(discard(member)).resolves.toMatchObject({ code: "22023" });
    await giveImportRights(db, colleague.user, world.A, ["imports.view"]);
    await expect(discard(colleague)).resolves.toMatchObject({ code: "42501" });

    await expect(historyFor(member, id)).resolves.toMatchObject([
      { kind: "draft_started", yours: true },
      { kind: "draft_discarded", yours: false },
    ]);
  });

  it("answers the history only to somebody who may prepare or confirm in this organization", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const { id } = await toReview(stage(world));
    const member = world.staffOf(world.A);

    await expect(historyFor(member, id)).resolves.toMatchObject([
      { kind: "draft_started", yours: true, revision: 1 },
      { kind: "file_recorded", yours: true },
      { kind: "header_confirmed", yours: true },
      { kind: "columns_confirmed", yours: true },
      { kind: "plan_built", yours: true },
    ]);

    for (const [rights, count] of [
      [["imports.view", "imports.run"], 5],
      [["imports.view"], 0],
    ] as const) {
      const colleague = await addMember(db, world.A);
      await giveImportRights(db, colleague.user, world.A, rights);
      const history = await historyFor(colleague, id);

      expect(history, rights.join(", ")).toHaveLength(count);
      expect(history.every(({ yours }) => !yours)).toBe(true);
    }

    const stranger = world.staffOf(world.B);

    await expect(
      callAs(db, stranger, "read_data_import", {
        p_tenant_id: stranger.tenant,
        p_import_id: id,
      }),
    ).resolves.toEqual({ data: { outcome: "not_found" } });
  });

  it.each([
    ["the history", `import_history(${IMPORTS}, uuid)`],
    ["the changed reading", `import_reading_changed(${IMPORTS})`],
  ])("lets nobody call the reader of %s past the guard", async (_, reader) => {
    const { rows } = await db.query(
      `select r.role, has_function_privilege(r.role, 'tenant_guard.${reader}', 'EXECUTE') as may
         from unnest(array['anon', 'authenticated', 'service_role', 'tenant_guard']) as r (role)`,
    );

    expect(rows).toEqual([
      { role: "anon", may: false },
      { role: "authenticated", may: false },
      { role: "service_role", may: false },
      { role: "tenant_guard", may: true },
    ]);
  });
});

describe.skipIf(!ADMIN_URL)("#2566 two connections on one draft", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const first = new pg.Client({ connectionString: ADMIN_URL });
  const second = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  let before: Record<string, number> = {};

  beforeAll(async () => {
    await Promise.all([db.connect(), first.connect(), second.connect()]);
  });

  beforeEach(async () => {
    before = await committedRows(db);
  });

  afterEach(async () => {
    await Promise.all(
      [db, first, second].map(async (client) => await client.query("rollback")),
    );

    for (const world of worlds.splice(0)) {
      await removeWorld(db, world);
    }

    const left = await committedRows(db);

    if (!isDeepStrictEqual(left, before)) {
      throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
    }
  });

  afterAll(async () => {
    await Promise.all([db.end(), first.end(), second.end()]);
  });

  const opened = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);
    await turnOn(world);
    const tom = world.staffOf(world.A);
    await world.replaceStaff(world.A);

    return { s: stage(world), maria: world.staffOf(world.A), tom };
  };

  const stateOf = async (id: string) => {
    const { rows } = await db.query(
      `select i.revision, i.mapping_version, i.file_choice,
              (select count(*)::integer from ${MAPPINGS} m where m.import_id = i.id) as mappings,
              (select jsonb_agg(jsonb_build_array(s.revision, s.step, s.actor_id) order by s.revision)
                 from ${STEPS} s where s.import_id = i.id) as steps
         from ${IMPORTS} i where i.id = $1`,
      [id],
    );

    return z
      .object({
        revision: z.number(),
        mapping_version: z.number().nullable(),
        file_choice: z.json(),
        mappings: z.number(),
        steps: z.array(z.tuple([z.number(), z.string(), z.string()])),
      })
      .parse(rows[0]);
  };

  const mappingOf = async (id: string) => {
    const { rows } = await db.query(
      `select m.header_row, m.separator, m.text_encoding, m.columns
         from ${MAPPINGS} m join ${IMPORTS} i on i.id = m.import_id and i.mapping_version = m.version
        where i.id = $1`,
      [id],
    );

    return mappingSchema.parse(rows[0]);
  };

  const sends = (
    id: string,
    revision: number,
    mapping: Mapping,
    { columns, confirmed = false }: { columns: Json; confirmed?: boolean },
  ) => {
    const operationId = randomUUID();

    return (member: Member): Step =>
      async (client) =>
        await callAs(client, member, "record_data_import_columns", {
          p_tenant_id: member.tenant,
          p_operation_id: operationId,
          p_import_id: id,
          p_expected_revision: revision,
          p_header_row: mapping.header_row,
          p_separator: mapping.separator,
          p_text_encoding: mapping.text_encoding,
          p_columns: Array.isArray(columns) ? columns : JSON.stringify(columns),
          p_confirmed: confirmed,
          p_source_namespace_id: null,
        });
  };

  const changes = (id: string, revision: number, mapping: Mapping) => {
    const having = (column: number, change: Json) =>
      mapping.columns.map((each) =>
        each.column === column
          ? { ...each, ...z.record(z.string(), z.json()).parse(change) }
          : each,
      );

    const matches = ["first_name", "last_name"];

    const confirmed = mapping.columns.map((each, index) => ({
      ...each,
      field: matches[index] ?? null,
      chosen: true,
    }));

    return {
      first_name: {
        step: "columns_saved",
        send: sends(id, revision, mapping, {
          columns: {
            choices: true,
            columns: having(1, { field: "first_name" }),
          },
        }),
      },
      last_name: {
        step: "columns_saved",
        send: sends(id, revision, mapping, {
          columns: {
            choices: true,
            columns: having(2, { field: "last_name" }),
          },
        }),
      },
      confirm: {
        step: "columns_confirmed",
        send: sends(id, revision, mapping, {
          columns: confirmed,
          confirmed: true,
        }),
      },
      header: {
        step: "header_confirmed",
        send: sends(
          id,
          revision,
          { ...mapping, header_row: 3 },
          { columns: having(1, { header: "Ana" }) },
        ),
      },
      row_3: {
        step: "file_choice_saved",
        send: sends(
          id,
          revision,
          { ...mapping, header_row: 3 },
          { columns: { fileChoice: true } },
        ),
      },
      row_1: {
        step: "file_choice_saved",
        send: sends(
          id,
          revision,
          { ...mapping, header_row: 1 },
          { columns: { fileChoice: true } },
        ),
      },
    };
  };

  it.each(["first_name", "confirm", "row_3"] as const)(
    "keeps the file name and worker state out of a preparer's %s save and retry",
    async (choice) => {
      const { s, maria } = await opened();
      const { id, revision } = await toColumns(s);
      const mapping = await mappingOf(id);
      const save = changes(id, revision, mapping)[choice].send(maria);
      await giveImportRights(db, maria.user, maria.tenant, ["imports.prepare"]);

      for (const outcome of ["recorded", "existing"]) {
        await db.query("begin");
        const reply = await save(db);
        await db.query("commit");

        expect(reply).toMatchObject({
          data: { outcome, import: { file_name: null } },
        });
        expect(reply).not.toHaveProperty("data.import.writing_token");
        expect(reply).not.toHaveProperty("data.import.failed_start_token");
        expect(reply).not.toHaveProperty("data.import.filing_given_up");
      }
    },
  );

  it.each([
    ["first_name", "last_name"],
    ["last_name", "first_name"],
    ["first_name", "confirm"],
    ["confirm", "first_name"],
    ["header", "first_name"],
    ["first_name", "header"],
    ["row_3", "row_1"],
    ["row_1", "row_3"],
    ["row_3", "first_name"],
    ["first_name", "row_3"],
  ] as const)(
    "lets %s win over %s, which writes nothing",
    async (winner, loser) => {
      const { s, maria, tom } = await opened();
      const { id, revision } = await toColumns(s);
      const mapping = await mappingOf(id);
      const base = await stateOf(id);
      const change = changes(id, revision, mapping);

      const [early, late] = await inOrder(
        { first, second, watcher: db },
        change[winner].send(maria),
        change[loser].send(tom),
      );

      expect(early).toMatchObject(WON);
      expect(late).toEqual(LOST);

      const after = await stateOf(id);
      const isPick = change[winner].step === "file_choice_saved";

      expect(after).toMatchObject({
        revision: revision + 1,
        mappings: base.mappings + (isPick ? 0 : 1),
        steps: [...base.steps, [revision + 1, change[winner].step, maria.user]],
      });

      await db.query("begin");
      const again = await change[winner].send(maria)(db);
      await db.query("commit");

      expect(again).toMatchObject({ data: { outcome: "existing" } });
      await expect(stateOf(id)).resolves.toEqual(after);
    },
  );

  it("registers one source when two people name the same new one together", async () => {
    const { s, maria, tom } = await opened();
    const drafts = [await toColumns(s), await toColumns(s)] as const;

    const naming = async ({ id, revision }: (typeof drafts)[number]) => {
      const mapping = await mappingOf(id);

      return sends(id, revision, mapping, {
        columns: {
          choices: true,
          newSource: "old_donors",
          columns: mapping.columns,
        },
      });
    };

    const [marias, toms] = await Promise.all(drafts.map(naming));

    if (marias === undefined || toms === undefined) {
      throw new Error("Two drafts need two choices");
    }

    await expect(
      inOrder({ first, second, watcher: db }, marias(maria), toms(tom)),
    ).resolves.toMatchObject([WON, WON]);

    const { rows } = await db.query(
      `select n.source_system, n.registered_by, count(i.id)::integer as imports
         from public.imports_migration_source_namespaces n
         left join ${IMPORTS} i on i.source_namespace_id = n.id
        where n.tenant_id = $1 group by n.source_system, n.registered_by`,
      [maria.tenant],
    );

    expect(rows).toEqual([
      { source_system: "old_donors", registered_by: maria.user, imports: 2 },
    ]);
  });

  it("remembers simultaneous layouts under one new source without using it for people", async () => {
    const { s, maria, tom } = await opened();
    const firstDraft = await toColumns(s);
    const secondDraft = await toColumns(s);

    const remember = async ({ id, revision }: typeof firstDraft) => {
      const mapping = await mappingOf(id);

      return sends(id, revision, mapping, {
        confirmed: true,
        columns: {
          mappingOnly: true,
          newSource: "new_sheet",
          columns: mapping.columns.map((column, index) => ({
            ...column,
            field: ["first_name", "last_name"][index] ?? null,
            chosen: true,
          })),
        },
      });
    };

    const a = await remember(firstDraft);
    const b = await remember(secondDraft);
    await expect(
      inOrder({ first, second, watcher: db }, a(maria), b(tom)),
    ).resolves.toMatchObject([WON, WON]);

    const { rows } = await db.query(
      `select n.source_system, v.version, i.source_namespace_id
         from public.imports_migration_source_namespaces n
         join public.imports_migration_remembered_mappings r
           on r.tenant_id = n.tenant_id and r.environment = n.environment and r.source_namespace_id = n.id
         join public.imports_migration_remembered_versions v
           on v.tenant_id = r.tenant_id and v.environment = r.environment and v.mapping_id = r.id
         join ${IMPORTS} i on i.tenant_id = v.tenant_id and i.environment = v.environment and i.id = v.import_id
        where n.tenant_id = $1 order by v.version`,
      [maria.tenant],
    );

    expect(rows).toEqual([
      { source_system: "new_sheet", version: 1, source_namespace_id: null },
      { source_system: "new_sheet", version: 2, source_namespace_id: null },
    ]);
  });

  it("leaves no source behind when the saved choice is refused, and takes no unusable name", async () => {
    const { s, maria } = await opened();
    const { id, revision } = await toColumns(s);
    const mapping = await mappingOf(id);

    const sources = async () =>
      (
        await db.query<{ source_system: string }>(
          "select source_system from public.imports_migration_source_namespaces where tenant_id = $1",
          [maria.tenant],
        )
      ).rows;

    await db.query("begin");
    await expect(
      sends(id, revision, mapping, {
        confirmed: true,
        columns: {
          mappingOnly: true,
          newSource: "unknown_sheet",
          remembered: { id: randomUUID(), version: 1 },
          columns: mapping.columns.map((column, index) => ({
            ...column,
            field: ["first_name", "last_name"][index] ?? null,
            chosen: true,
          })),
        },
      })(maria)(db),
    ).resolves.toMatchObject(LOST);
    await db.query("commit");
    await expect(sources()).resolves.toEqual([]);

    for (const [newSource, given, answer] of [
      ["old_donors", revision - 1, LOST],
      ["Old donors!", revision, { code: "22023" }],
      [7, revision, { code: "22023" }],
    ] as const) {
      await db.query("begin");
      await expect(
        sends(id, given, mapping, {
          columns: { choices: true, newSource, columns: mapping.columns },
        })(maria)(db),
      ).resolves.toMatchObject(answer);
      await db.query("commit");
      await expect(sources()).resolves.toEqual([]);
    }
  });

  it.each(["discard", "confirm"] as const)(
    "lets %s win the race between discarding and confirming",
    async (winner) => {
      const { s, maria, tom } = await opened();
      const { id, revision } = await toReview(s);

      const args = {
        p_tenant_id: maria.tenant,
        p_import_id: id,
        p_expected_revision: revision,
      };

      const discard: Step = async (client) =>
        await callAs(client, maria, "discard_data_import", {
          ...args,
          p_operation_id: randomUUID(),
        });

      const confirm: Step = async (client) =>
        await callAs(client, tom, "confirm_data_import", {
          ...args,
          p_operation_id: randomUUID(),
          p_plan_revision: 1,
          p_may_wait: true,
          p_left_out_fields: [],
          p_omitted_rows: [],
        });

      const [early, late] = await inOrder(
        { first, second, watcher: db },
        winner === "discard" ? discard : confirm,
        winner === "discard" ? confirm : discard,
      );

      expect(early).toMatchObject(WON);
      expect(late).toMatchObject(LOST);

      const result = await stateOf(id);
      expect(result.steps.at(-1)).toEqual(
        winner === "discard"
          ? [revision + 1, "draft_discarded", maria.user]
          : [revision + 1, "import_confirmed", tom.user],
      );
      expect(result.revision).toBe(revision + 1);
    },
  );

  it("records the letters once when two people confirm them together", async () => {
    const { s, maria, tom } = await opened();
    const sent = saved(await upload(s, await start(s), LETTERS_FILE));

    const confirm =
      (member: Member): Step =>
      async (client) =>
        await callAs(client, member, "confirm_data_import_file_encoding", {
          p_tenant_id: member.tenant,
          p_import_id: sent.id,
          p_upload_id: sent.file?.id ?? "",
        });

    const base = await stateOf(sent.id);

    await expect(
      inOrder({ first, second, watcher: db }, confirm(maria), confirm(tom)),
    ).resolves.toMatchObject([WON, { data: { outcome: "existing" } }]);
    await expect(stateOf(sent.id)).resolves.toMatchObject({
      steps: [
        ...base.steps,
        [sent.revision + 1, "letters_confirmed", maria.user],
      ],
    });
  });
});
