import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { Json, JsonObject } from "@asym/database/types";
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

import { CRM_PEOPLE_FIELDS } from "../../../../packages/api/src/admin/crm/import-people";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  pressConfirm,
  readImport,
  stage,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import {
  callAs,
  codeOf,
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import {
  boundSources,
  COLUMNS,
  FIELDS,
  fileOf,
  SOURCE_FIELD,
} from "../issue-2569/people";
import {
  checked,
  columnsStage,
  DATE_FILE,
  OMIT_DATE,
  confirmWith,
  named,
  OTHER_COLUMNS,
  OTHER_FILE,
} from "./harness";
import { describeRights } from "./rights-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const LEFT_OUT = "public.imports_migration_left_out_fields";
const MAPPINGS = "public.imports_migration_mapping_versions";
const PLANS = "public.imports_migration_plan_revisions";
const IMMUTABLE = "23514";
const STILL_USED = "23503";

const FILE = fileOf("Ana,Reyes,ana@example.org,D-1", "Ben,Okoro,,D-2");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2560: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2560 rights on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  const counted: Record<string, number>[] = [];

  const makeWorld = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);

    return world;
  };

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    counted.push(await committedRows(db));
  });

  afterEach(async () => {
    for (const world of worlds.splice(0)) {
      await removeWorld(db, world);
    }

    const left = await committedRows(db);

    if (!isDeepStrictEqual(left, counted.at(-1))) {
      throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
    }
  });

  afterAll(async () => {
    await db.end();
  });

  describeRights("the shared scenarios", makeWorld);

  const refusedWith = async (act: () => Promise<pg.QueryResult>) => {
    await db.query("begin");

    try {
      await act();

      return "accepted";
    } catch (error) {
      return codeOf(error);
    } finally {
      await db.query("rollback");
    }
  };

  const asked = async (...given: Parameters<typeof callAs>) => {
    await db.query("begin");

    try {
      return await callAs(...given);
    } finally {
      await db.query("rollback");
    }
  };

  const storedFor = async (id: string) => {
    const { rows } = await db.query(
      `select field_key, reason_code, first_row, retention_class::text as retention
         from ${LEFT_OUT} where import_id = $1 order by recorded_at, field_key`,
      [id],
    );

    return z.array(z.json()).parse(rows);
  };

  const started = async (locked: readonly string[] = []) => {
    const world = await makeWorld();
    await turnOn(world);
    const bindings = boundSources();
    const s = stage(world, undefined, bindings);
    s.offer(FIELDS);
    const { id } = await toReview(s, FILE, 1, COLUMNS, { name: "SiteStacker" });
    s.answers.mayEdit = (field) => !locked.includes(field);
    const answers = new Map<string, Json[]>();

    const confirm = async () => {
      const confirmed = await pressConfirm(s, id, {
        planRevision: 1,
        notWritten: [...locked],
      });

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("The import did not start");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);
    };

    const run = async (
      before: (name: string, args: JsonObject) => Promise<void> = async () =>
        await Promise.resolve(),
    ) => {
      await drain(
        {
          ...world.work,
          rpc: async (name, args) => {
            await before(name, args);
            const answer = await world.work.rpc(name, args);

            answers.set(name, [
              ...(answers.get(name) ?? []),
              z.json().parse(answer),
            ]);

            return answer;
          },
        },
        createPeopleImportJob({
          owners: s.owners,
          sources: bindings.sources,
          access: s.ports.access,
          registry: REGISTRY,
        }),
        s.planBox,
      );
    };

    return { world, s, bindings, id, confirm, run, answers };
  };

  it("gives the job neither the values of a field that is left out nor the cells of the file", async () => {
    const { confirm, run, answers, s } = await started(["email", SOURCE_FIELD]);
    await confirm();
    await run();

    const given = JSON.stringify([
      answers.get("read_import_chunk"),
      answers.get("read_import_chunk_sources"),
    ]);

    expect(given).toContain("Reyes");
    expect(given).not.toMatch(/ana@example\.org|D-1|D-2|"cells"/u);
    expect(s.asked).toHaveLength(2);
  });

  it("gives and binds the source ID when its field is not left out", async () => {
    const { confirm, run, answers, bindings } = await started();
    await confirm();
    await run();

    expect(JSON.stringify(answers.get("read_import_chunk_sources"))).toContain(
      "D-1",
    );
    expect(bindings.saved()).toHaveLength(2);
  });

  it("binds no source ID when its field is left out", async () => {
    const { confirm, run, bindings } = await started([SOURCE_FIELD]);
    await confirm();
    await run();

    expect(bindings.saved()).toEqual([]);
  });

  it("stores the fields when it confirms, for good, and changes neither the plan nor the mapping", async () => {
    const { confirm, id, world } = await started(["email"]);

    const { rows: before } = await db.query(
      `select content, content_sha256 from ${PLANS} where import_id = $1`,
      [id],
    );

    await confirm();

    await expect(storedFor(id)).resolves.toEqual([
      {
        field_key: "email",
        reason_code: "confirmer_cannot_edit",
        first_row: null,
        retention: "run_evidence",
      },
    ]);

    const { rows: after } = await db.query(
      `select content, content_sha256 from ${PLANS} where import_id = $1`,
      [id],
    );

    expect(after).toEqual(before);

    const { rows: imports } = await db.query(
      "select mapped_fields from public.imports_migration_imports where id = $1",
      [id],
    );

    expect(imports).toEqual([{ mapped_fields: COLUMNS }]);

    for (const statement of [
      `update ${LEFT_OUT} set field_key = 'last_name' where import_id = '${id}'`,
      `update ${LEFT_OUT} set reason_code = 'right_ended', first_row = 2 where import_id = '${id}'`,
      `delete from ${LEFT_OUT} where import_id = '${id}'`,
      `truncate ${LEFT_OUT}`,
    ]) {
      await expect(
        refusedWith(async () => await db.query(statement)),
        statement,
      ).resolves.toBe(IMMUTABLE);
    }

    for (const role of ["anon", "authenticated", "service_role"]) {
      await expect(
        refusedWith(async () => {
          await db.query(`set local role ${role}`);

          return await db.query(`select from ${LEFT_OUT}`);
        }),
        role,
      ).resolves.toBe("42501");
    }

    await expect(
      asked(db, world.staffOf(world.B), "read_data_import", {
        p_tenant_id: world.B,
        p_import_id: id,
      }),
    ).resolves.toEqual({ data: { outcome: "not_found" } });
  });

  it.each([
    ["a decomposed accent", "José", "Jose\u0301", "a@example.org"],
    ["full-width letters", "Anne", "Ａｎｎｅ", "a@example.org"],
    ["a no-break space", "Jean Luc", "Jean\u00A0Luc", "a@example.org"],
    ["a full-width email letter", "Anne", "Anne", "ａ@example.org"],
  ] as const)(
    "counts one addition when CRM recognizes %s",
    async (_, first, second, email) => {
      const world = await makeWorld();
      await turnOn(world);
      const s = stage(world);
      s.offer(CRM_PEOPLE_FIELDS);

      const { id } = await toReview(
        s,
        `first_name,last_name,email\n${first},Smith,a@example.org\n${second},Smith,${email}`,
        1,
        [
          { column: 1, field: "first_name" },
          { column: 2, field: "last_name" },
          { column: 3, field: "email" },
        ],
      );

      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          plan: { new: 2 },
          confirm: "Add 1 person",
        },
      );
    },
  );

  it("counts every storable ASCII character and hard Unicode pairs as People does", async () => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    s.offer(CRM_PEOPLE_FIELDS);

    const { id } = await toReview(
      s,
      "first_name,last_name,email\nAna,Smith,ana@example.org",
      1,
      [
        { column: 1, field: "first_name" },
        { column: 2, field: "last_name" },
        { column: 3, field: "email" },
      ],
    );

    const hard = [
      "A",
      "a",
      "Anna Marie",
      "  Anna Morris",
      "Anna  Marie",
      "Anna  ",
      "Jean\u00A0Luc",
      "Jean\u2007Luc",
      "Jean\u202FLuc",
      " Jean  \tLuc\n",
      "İ",
      "ı",
      "Å",
      "Å",
      "José",
      "José",
      "Ａｎｎｅ",
      "ﬁ",
      "ﬀ",
      "Ⅲ",
      "⑤",
      "K",
      "Å",
      "가",
      "가",
      "Σ",
      "ß",
      "a\u200Bb",
      "a\u200Cb",
      "a\u200Db",
      "a\uFEFFb",
      "a\u202Eb",
      "a\u2060b",
      "a\u00ADb",
      "a\u034Fb",
      "a\uFE0Fb",
      "a\u2800b",
      "a\u3000b",
      "a\u000Bb",
    ];

    const pairs = 127 + hard.length;

    await db.query(
      `with samples as (
         select 'X' || chr(code) || 'Y' as raw from generate_series(1,127) code
         union all select unnest($2::text[])
       ), numbered as (
         select row_number() over ()::integer as n, raw from samples
       ), people as (
         select n, raw as first_name, n || raw || '@example.org' as email from numbered
       ), both_forms as (
         select n * 2 as pos, first_name, email from people
         union all
         select n * 2 + 1, private.crm_folded_text(first_name),
                public.normalize_email(private.normalize_safety_text(email)) from people
       )
       insert into public.imports_migration_staged_rows
         (tenant_id, environment, import_id, plan_revision, row_number, position, planned, content, retention_class)
       select tenant_id, environment, import_id, plan_revision, pos + 1, pos, planned,
              jsonb_set(jsonb_set(jsonb_set(content, '{ordinal}', to_jsonb(pos + 1)),
                '{effects,0,value}', to_jsonb(first_name)), '{effects,2,value}', to_jsonb(email)),
              retention_class
         from public.imports_migration_staged_rows cross join both_forms
        where import_id = $1 and position = 1`,
      [id, hard],
    );

    await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject({
      confirm: `Add ${pairs + 1} people`,
    });

    for (const field of ["last_name", "email"]) {
      await expect(
        asked(db, world.staffOf(world.A), "count_data_import_people", {
          p_tenant_id: world.A,
          p_import_id: id,
          p_left_out_fields: [field],
        }),
      ).resolves.toMatchObject({
        data: {
          people: {
            new: (field === "email" ? 2 * pairs : pairs) + 1,
            updates: 0,
            not_writable: 0,
          },
        },
      });
    }
  });

  it("counts two different names at one address and treats an exact repeat separately only without Email", async () => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    s.offer(CRM_PEOPLE_FIELDS);

    const { id, plan } = await toReview(
      s,
      [
        "first_name,last_name,email",
        "สมชาย,Smith,",
        "สมชาย,Smith,",
        "สมชาย,Smith,sam@example.org",
        "สมชาย,Smith,SAM@example.org",
        "สมศรี,Smith,sam@example.org",
        "สมชาย,Smith,another@example.org",
      ].join("\n"),
      1,
      [
        { column: 1, field: "first_name" },
        { column: 2, field: "last_name" },
        { column: 3, field: "email" },
      ],
    );

    expect(plan?.new).toBe(4);
    expect(plan?.groups.needs_decision).toBe(2);

    const count = async (leftOut: string[]) =>
      await asked(db, world.staffOf(world.A), "count_data_import_people", {
        p_tenant_id: world.A,
        p_import_id: id,
        p_left_out_fields: leftOut,
      });

    await expect(count([])).resolves.toMatchObject({
      data: { people: { new: 4, updates: 0, not_writable: 0 } },
    });

    const request = { importId: id, planRevision: 1 };

    const page = await s.queries.readRows(s.caller(), {
      ...request,
      group: "needs_decision",
    });

    if (page.outcome === "refused") {
      throw new Error(page.code);
    }

    expect(page.rows.map(({ row }) => row)).toEqual([4, 6]);
    await expect(
      s.commands.decideHolder(s.caller(), {
        ...request,
        operationId: randomUUID(),
        row: 4,
        seenAddress: page.rows[0]?.sharedAddress?.seen ?? 0,
        keepsAddress: true,
      }),
    ).resolves.toMatchObject({ outcome: "recorded" });
    await expect(count([])).resolves.toMatchObject({
      data: { people: { new: 5, updates: 0, not_writable: 0 } },
    });
    await expect(count(["email"])).resolves.toMatchObject({
      data: { people: { new: 6, updates: 0, not_writable: 0 } },
    });
  });

  it("finds an import that has no plan yet, with nobody to write", async () => {
    const world = await makeWorld();
    const s = await columnsStage(world);
    const { id } = await named(s);

    const given = { p_import_id: id, p_left_out_fields: [] };

    await expect(
      asked(db, world.staffOf(world.A), "count_data_import_people", {
        p_tenant_id: world.A,
        ...given,
      }),
    ).resolves.toMatchObject({
      data: {
        outcome: "found",
        people: { new: 0, updates: 0, not_writable: 0 },
      },
    });
    await expect(
      asked(db, world.staffOf(world.B), "count_data_import_people", {
        p_tenant_id: world.B,
        ...given,
      }),
    ).resolves.toEqual({ data: { outcome: "not_found" } });
  });

  it("counts no new person without a field everybody needs, and no row that names a restriction when the check stored no yes or no", async () => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);

    s.offer([
      {
        key: "first_name",
        label: "First name",
        kind: "text",
        required: true,
        cardinality: "single",
      },
      {
        key: "no_mail",
        label: "No mail",
        kind: "restriction",
        required: false,
        cardinality: "single",
      },
    ]);

    const { id } = await toReview(s, "First name,No mail\nAna,yes\nBen,no", 1, [
      { column: 1, field: "first_name" },
      { column: 2, field: "no_mail" },
    ]);

    const count = async (field = "no_mail") =>
      await callAs(db, world.staffOf(world.A), "count_data_import_people", {
        p_tenant_id: world.A,
        p_import_id: id,
        p_left_out_fields: [field],
      });

    await db.query("begin");

    try {
      await expect(count()).resolves.toMatchObject({
        data: { people: { new: 1, updates: 0, not_writable: 1 } },
      });
      await expect(count("first_name")).resolves.toMatchObject({
        data: { people: { new: 0, updates: 0, not_writable: 2 } },
      });
      await db.query("reset role");
      await db.query(
        "alter table public.imports_migration_staged_rows disable trigger user",
      );
      await db.query(
        `update public.imports_migration_staged_rows
            set content = content - 'restrictions' where import_id = $1`,
        [id],
      );
      await expect(count()).resolves.toMatchObject({
        data: { people: { new: 0, updates: 0, not_writable: 2 } },
      });
    } finally {
      await db.query("rollback");
    }
  });

  it("confirms nothing with a list that doesn't fit the plan", async () => {
    const { world, s, id } = await started();
    const { revision } = await readImport(s, id);

    for (const given of [
      ["not_in_the_plan"],
      ["email", "email"],
      ["email", null],
      "email",
      null,
    ]) {
      await expect(
        asked(db, world.staffOf(world.A), "confirm_data_import", {
          p_tenant_id: world.A,
          p_operation_id: randomUUID(),
          p_import_id: id,
          p_plan_revision: 1,
          p_expected_revision: revision,
          p_may_wait: true,
          p_left_out_fields:
            given === null || Array.isArray(given)
              ? given
              : JSON.stringify(given),
        }),
        JSON.stringify(given),
      ).resolves.toMatchObject({ code: "22023" });
    }

    await expect(readImport(s, id)).resolves.toMatchObject({
      confirmed: false,
      revision,
    });
    await expect(storedFor(id)).resolves.toEqual([]);
  });

  it("stores a lost right only for the holder of the piece, only for a field with a value, once", async () => {
    const { world, confirm, run, id } = await started();
    await confirm();
    const answers: unknown[] = [];

    await run(async (name, args) => {
      if (name !== "read_import_chunk") {
        return;
      }

      const lose = async (more: JsonObject) =>
        await world.work.rpc("record_import_lost_fields", {
          p_dispatch_request_id: args.p_dispatch_request_id ?? null,
          p_fencing_token: args.p_fencing_token ?? null,
          p_outcomes: [],
          ...more,
        });

      answers.push(
        await lose({ p_fields: ["email"], p_fencing_token: 999 }),
        await lose({
          p_fields: "email",
          p_outcomes: [
            {
              row_number: 2,
              outcome: "not_added",
              reason_code: "changed_since_check",
              added_record_id: null,
            },
          ],
        }),
        await lose({ p_fields: ["not_in_the_plan"] }),
        await lose({ p_fields: ["email", "email"] }),
        await lose({ p_fields: ["email"] }),
        await lose({
          p_fields: ["email"],
          p_dispatch_request_id: randomUUID(),
        }),
      );
    });

    expect(answers).toMatchObject([
      { code: "55000" },
      { code: "22023" },
      { data: { outcome: "recorded" } },
      { data: { outcome: "recorded" } },
      { data: { outcome: "recorded" } },
      { data: { outcome: "unknown_anchor" } },
    ]);
    await expect(storedFor(id)).resolves.toEqual([
      {
        field_key: "email",
        reason_code: "right_ended",
        first_row: 2,
        retention: "run_evidence",
      },
    ]);
  });

  describe("the version of the columns that a plan names", () => {
    const versionsOf = async (id: string) => {
      const { rows } = await db.query(
        `select version, columns, confirmed from ${MAPPINGS} where import_id = $1 order by version`,
        [id],
      );

      return z
        .array(
          z.object({
            version: z.number(),
            columns: z.array(z.looseObject({ column: z.number() })),
            confirmed: z.boolean(),
          }),
        )
        .parse(rows);
    };

    const planOf = async (id: string) => {
      const { rows } = await db.query(
        `select revision, mapping_version, content from ${PLANS} where import_id = $1 order by revision`,
        [id],
      );

      return z.array(z.json()).parse(rows);
    };

    it("removes nested date samples only from the new mapping", async () => {
      const s = await columnsStage(await makeWorld());
      const record = await named(s, DATE_FILE);
      const earlier = await versionsOf(record.id);
      expect(JSON.stringify(earlier)).toContain("03/04/2019");
      await expect(confirmWith(s, record, OMIT_DATE)).resolves.toMatchObject({
        outcome: "recorded",
      });
      const versions = await versionsOf(record.id);
      expect(versions.slice(0, -1)).toEqual(earlier);
      const stored = versions.at(-1)?.columns[2];
      expect(stored).toMatchObject({
        found: { dates: { readable: 1, differs: true, differing: null } },
      });
      expect(JSON.stringify(stored)).not.toContain("03/04/2019");
    });

    it("never changes, and keeps what the person chose and why a column was left out", async () => {
      const s = await columnsStage(await makeWorld());
      const { id } = await checked(s);

      const chosen = (await versionsOf(id)).at(-1);
      expect(chosen?.confirmed).toBe(true);
      expect(chosen?.columns).toMatchObject([
        { field: "first_name", proposedAs: "same_name" },
        { field: "last_name", proposedAs: "suggested" },
        { field: "email", proposedAs: "suggested" },
        { field: "cf_blood_type", proposedAs: "suggested" },
        { field: null, reason: "not_needed" },
        { field: null, reason: "not_needed" },
      ]);

      const plans = await planOf(id);
      expect(plans).toMatchObject([
        { revision: 1, mapping_version: chosen?.version },
      ]);

      for (const [statement, code] of [
        [
          `update ${MAPPINGS} set columns = '[]' where import_id = '${id}'`,
          IMMUTABLE,
        ],
        [`delete from ${MAPPINGS} where import_id = '${id}'`, STILL_USED],
        [
          `update ${PLANS} set mapping_version = mapping_version - 1 where import_id = '${id}'`,
          IMMUTABLE,
        ],
        [`delete from ${PLANS} where import_id = '${id}'`, STILL_USED],
      ] as const) {
        await expect(
          refusedWith(async () => await db.query(statement)),
          statement,
        ).resolves.toBe(code);
      }
    });

    it.each([
      [
        "another reason",
        OTHER_COLUMNS.with(4, { column: 5, field: null, reason: "not_sure" }),
      ],
      [
        "the same field picked by hand",
        OTHER_COLUMNS.with(1, { column: 2, field: "last_name", chosen: true }),
      ],
    ])(
      "is a new one after %s, and the older plan can't be confirmed",
      async (_, columns) => {
        const s = await columnsStage(await makeWorld());
        const { id } = await checked(s);
        const earlier = await versionsOf(id);
        const plans = await planOf(id);

        const again = await confirmWith(s, await readAgain(s, id), columns);
        expect(again.outcome).toBe("recorded");

        const later = await versionsOf(id);
        expect(later.slice(0, earlier.length)).toEqual(earlier);
        expect(later.length).toBeGreaterThan(earlier.length);
        await expect(planOf(id)).resolves.toEqual(plans);
        await expect(
          pressConfirm(s, id, { planRevision: 1 }),
        ).resolves.toMatchObject({ outcome: "refused" });
      },
    );
  });

  const readAgain = async (
    s: Awaited<ReturnType<typeof columnsStage>>,
    id: string,
  ): Promise<Awaited<ReturnType<typeof named>>> => {
    const { revision } = await readImport(s, id);

    return Object.assign(await named(s, OTHER_FILE), { id, revision });
  };
});
