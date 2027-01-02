import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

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

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { failureSchema } from "../issue-2547/database-world";
import { dataOf } from "../issue-2547/harness";
import { holding } from "../issue-2555/hold-world";
import {
  countOf,
  editing,
  findingsOf,
  finishedImport,
  logOf,
  sweeping,
  T,
} from "../issue-2555/sweep-world";
import {
  checkRows,
  pressConfirm,
  saved,
  stage,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import { realWorld } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { recordIdOf } from "../issue-2561/people";
import { csv, idOf, knownPeople } from "../issue-2568/known-people";
import { clearStage } from "../issue-2575/clear-stage";
import {
  finishedWithHeld,
  resumeRemaining,
  stoppedWithHeld,
} from "../issue-2579/expiry-scenarios";
import {
  claimImport,
  claimRequest,
  createImported,
  handOut,
  personOf,
  runningImport,
  valueOf,
} from "../issue-620/harness";
import type { Held } from "../issue-620/harness";
import { MIG, migrationBody, stepsAfter } from "../issue-2674/harness";
import {
  added,
  ANA,
  BEN,
  by,
  CLEARED,
  created,
  ENDED,
  FILLED,
  ITEM,
  JOINED,
  kindOf,
  LAST_WRITE,
  LINKED,
  MADE_MAIN,
  matched,
  ON_A_MATCH,
  PARENT,
  PHONE,
  REPLACED,
  restored,
  RESTRICTED,
  rowWith,
  SHARED,
  storedAs,
  TAGGED,
  UNARCHIVED,
  valuesOf,
  was,
} from "./stored-effects";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const MIGRATION = "20270357366972_al2586_import_effects.sql";
const EFFECTS = T("import_effects");
const EARLIER = T("reversal_prior_values");
const OUTCOMES = T("row_outcomes");
const REVIEWS = T("held_reviews");
const IMPORTS = T("imports");
const NAMES = "imports_migration_(import_effects|reversal_prior_values)";

const SERVED = new Set([
  "tenant_guard.confirm_import_reversal",
  "tenant_guard.prepare_import_reversal",
  "tenant_guard.read_import_people_restrictions",
  "tenant_guard.read_reversal_items",
  "tenant_guard.record_reversal_page",
]);

const CLIENTS = ["anon", "authenticated", "service_role"];
const SOURCE = "reversal_prior_values";
const PARTS = ["person", "restriction", "fill_in", "opt_in", "household"];

const ALSO_IN = new Map([
  ["person_created", "household"],
  ["restriction_added", "person"],
  ["list_joined", "person"],
]);

const refusal = (message: string, code = "22023") => ({ code, message });

const LIST = refusal("imports: the effects of a row are not a list");
const KIND = refusal("imports: an effect does not fit its kind");
const PERSON = refusal("imports: an effect names another person");
const CHANGE = refusal("imports: an effect does not fit the planned change");
const VALUE = refusal("imports: an earlier value is not complete");
const OUTCOME = refusal("imports: the effects do not fit the outcome");
const CHANGED = refusal("imports: the effects do not fit what the row changed");
const DRAFT = refusal("imports: the values belong to a draft");
const IMMUTABLE = refusal("posted_fact_immutable", "23514");

const NOT_AS_COUNTED = refusal(
  "imports: the stored effects are not the counted ones",
  "55000",
);

const DONE = refusal("", "00000");
const RECORDED = { data: { outcome: "recorded" } };

interface Import {
  readonly tenant: string;
  readonly id: string;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2586: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2586 what an import changed is stored", () => {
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

  const asGuard = async (tenant: string) => {
    await db.query("select set_config('app.current_tenant_id', '', true)");
    await db.query("set local role tenant_guard");
    await db.query("select tenant_guard.enter($1)", [tenant]);
  };

  const attempt = async (
    sql: string,
    values: readonly unknown[] = [],
    tenant?: string,
  ) => {
    await db.query("savepoint attempt");

    try {
      if (tenant !== undefined) {
        await asGuard(tenant);
      }

      await db.query(sql, [...values]);

      return DONE;
    } catch (error) {
      return failureSchema.parse(error);
    } finally {
      await db.query("rollback to savepoint attempt");
    }
  };

  const anImport = async () => {
    const tenant = randomUUID();
    const id = randomUUID();

    await db.query(
      "insert into public.tenants (id, name, slug, default_timezone) values ($1, 'acc2586', $2, 'UTC')",
      [tenant, `acc2586-${tenant}`],
    );
    await db.query(
      `insert into ${IMPORTS} (tenant_id, environment, id, kind, name, created_by, retention_class)
       values ($1, private.imports_environment(), $2, 'people_import', 'x', $3, 'import_draft')`,
      [tenant, id, randomUUID()],
    );

    return { tenant, id };
  };

  const store = async (
    { tenant, id }: Import,
    rows: readonly JsonObject[],
    { place = "import", writer = randomUUID() } = {},
  ) => {
    await db.query("savepoint store");

    try {
      await asGuard(tenant);

      const count = await valueOf(
        db,
        `select to_jsonb(tenant_guard.store_import_effects(i, $2, $3, $4)) as value
           from ${IMPORTS} i where i.id = $1`,
        [id, JSON.stringify(rows), place, writer],
      );

      await db.query("reset role");
      await db.query("release savepoint store");

      return count;
    } catch (error) {
      await db.query("rollback to savepoint store");

      return failureSchema.parse(error);
    }
  };

  const effectsOf = async (id: string, where = "true") =>
    await valueOf(
      db,
      `select coalesce(jsonb_agg(jsonb_strip_nulls(to_jsonb(e)
                - '{tenant_id,environment,import_id,write_order,recorded_at,retention_class}'::text[])
                order by e.write_order), '[]') as value
         from ${EFFECTS} e where e.import_id = $1 and ${where}`,
      [id],
    );

  const earlierOf = async (id: string) =>
    await valueOf(
      db,
      `select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                'row_number', v.row_number, 'ordinal', v.ordinal, 'state', v.before_state, 'type', v.value_type,
                'value', v.before_value, 'write_id', v.before_write_id)) order by v.row_number, v.ordinal), '[]') as value
         from ${EARLIER} v where v.import_id = $1`,
      [id],
    );

  const storedCount = async (id: string) =>
    (await countOf(db, EFFECTS, "import_id = $1", [id])) +
    (await countOf(db, EARLIER, "import_id = $1", [id]));

  describe("the two records", () => {
    it("are open to the guard alone", async () => {
      const { rows } = await db.query(
        `select c.relname as name, c.relrowsecurity and c.relforcerowsecurity as forced,
                (select jsonb_agg(jsonb_build_array(p.polname, p.polcmd, p.polroles::regrole[]::text,
                                    pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid)))
                   from pg_policy p where p.polrelid = c.oid) as policies,
                (select jsonb_object_agg(g.role, g.rights) from (
                   select case a.grantee when 0 then 'public' else a.grantee::regrole::text end as role,
                          string_agg(a.privilege_type, ', ' order by a.privilege_type) as rights
                     from aclexplode(c.relacl) a where a.grantee <> c.relowner group by 1) g) as grants
           from pg_class c where c.oid = any ($1::regclass[]) order by 1`,
        [[EFFECTS, EARLIER]],
      );

      const own =
        "(tenant_id = ( SELECT tenant_guard.current_tenant_id() AS current_tenant_id))";

      const common = {
        forced: true,
        policies: [["tenant_guard_isolation", "*", "{tenant_guard}", own, own]],
      };

      expect(rows).toEqual([
        {
          ...common,
          name: "imports_migration_import_effects",
          grants: { tenant_guard: "INSERT, SELECT" },
        },
        {
          ...common,
          name: "imports_migration_reversal_prior_values",
          grants: { tenant_guard: "DELETE, INSERT, SELECT" },
        },
      ]);
      await expect(
        valueOf(
          db,
          `select coalesce(jsonb_agg(r.role), '[]') as value from unnest($1::text[]) r (role)
            where has_sequence_privilege(r.role, pg_get_serial_sequence($2, 'write_order'), 'usage, select, update')`,
          [[...CLIENTS, "tenant_guard"], EFFECTS],
        ),
      ).resolves.toEqual([]);

      for (const list of [
        "rls-deny-by-default-exceptions",
        "tenant-policy-exceptions",
        "definer-caller-check-exceptions",
      ]) {
        expect(readFileSync(`docs/security/${list}.json`, "utf-8")).not.toMatch(
          new RegExp(NAMES),
        );
      }
    });

    it("are named by no view, and by no function that a client role can call except those that only the server calls", async () => {
      const { rows } = await db.query(
        `select p.oid::regproc::text as name,
                (select coalesce(jsonb_agg(r.role), '[]') from unnest($1::text[]) r (role)
                  where has_function_privilege(r.role, p.oid, 'execute')) as open_to
           from pg_proc p where p.prosrc ~ $2 order by 1`,
        [CLIENTS, NAMES],
      );

      expect(rows).toEqual(
        [
          "private.analyze_import_effects_once",
          "tenant_guard.confirm_import_reversal",
          "tenant_guard.delete_sweep_piece",
          "tenant_guard.earlier_value",
          "tenant_guard.household_is_emptied",
          "tenant_guard.list_sweep_artifacts",
          "tenant_guard.prepare_import_reversal",
          "tenant_guard.read_import_people_restrictions",
          "tenant_guard.read_reversal_items",
          "tenant_guard.record_reversal_page",
          "tenant_guard.reversal_changes",
          "tenant_guard.reversal_closed",
          "tenant_guard.reversal_evidence_fits",
          "tenant_guard.reversal_keys",
          "tenant_guard.reversal_units",
          "tenant_guard.store_import_effects",
          "tenant_guard.sweep_artifact_size",
          "tenant_guard.sweep_sources",
          "tenant_guard.waiting_households",
        ].map((name) => ({
          name,
          open_to: SERVED.has(name) ? ["service_role"] : [],
        })),
      );
      await expect(
        valueOf(
          db,
          `select to_jsonb(count(*)) as value from pg_depend d
            where d.classid = 'pg_rewrite'::regclass and d.refobjid = any ($1::regclass[])`,
          [[EFFECTS, EARLIER]],
        ),
      ).resolves.toBe(0);
      await expect(
        valueOf(
          db,
          `select jsonb_agg(p.oid::regproc::text order by p.oid::regproc::text) as value
             from pg_proc p where p.prosrc ~ 'store_import_effects'`,
        ),
      ).resolves.toEqual([
        "tenant_guard.record_import_outcomes",
        "tenant_guard.store_held_review",
      ]);
    });

    it("stay closed on every surface, and a value counts as care", async () => {
      const { rows } = await db.query(
        `select c.relname || '.' || a.attname as name, f.sensitivity_category as category,
                count(*)::int as surfaces, bool_or(f.visible or f.editable or f.exportable) as open
           from pg_attribute a
           join pg_class c on c.oid = a.attrelid
           left join public.field_policies f
             on f.tenant_id is null and f.record_type = c.relname and f.field_key = a.attname
          where (c.oid = any ($1::regclass[]) or (c.oid = $2::regclass and a.attname = 'captured_effects'))
            and a.attnum > 0 and not a.attisdropped
          group by 1, 2 having count(*) <> 5 or bool_or(f.visible or f.editable or f.exportable) is not false
              or f.sensitivity_category <> 'internal'`,
        [[EFFECTS, EARLIER], OUTCOMES],
      );

      expect(rows).toEqual([
        {
          name: "imports_migration_reversal_prior_values.before_value",
          category: "care",
          surfaces: 5,
          open: false,
        },
      ]);
    });

    it.each([
      `update ${EFFECTS} set stays = stays`,
      `delete from ${EFFECTS}`,
      `truncate ${EFFECTS}, ${EARLIER}, ${T("reversal_items")}, ${T("reversal_outcomes")}`,
      `update ${EARLIER} set before_state = before_state`,
      `truncate ${EARLIER}`,
    ])("refuse: %s", async (sql) => {
      const own = await anImport();
      await expect(store(own, [matched([REPLACED])])).resolves.toBe(1);

      await expect(attempt(sql)).resolves.toEqual(IMMUTABLE);
      await expect(attempt(sql, [], own.tenant)).resolves.toMatchObject({
        code: "42501",
      });
    });

    const inserting = (table: string, row: JsonObject) => {
      const names = Object.keys(row);

      return [
        `insert into ${table} (${names.join(", ")}) values (${names.map((_name, index) => `$${index + 1}`).join(", ")})`,
        Object.values(row),
      ] as const;
    };

    const insert = async (table: string, row: JsonObject, tenant?: string) =>
      await attempt(...inserting(table, row), tenant);

    const EFFECT = {
      row_number: 2,
      ordinal: 1,
      kind: "field_filled",
      part: "fill_in",
      stays: false,
      record_id: ANA,
      field_key: "employer",
      write_id: LAST_WRITE,
      written_in: "import",
      written_by: BEN,
      retention_class: "run_evidence",
    };

    const TEXT = {
      row_number: 2,
      ordinal: 1,
      before_state: "value",
      value_type: "text",
      before_value: "Coach",
      before_write_id: LAST_WRITE,
      retention_class: "reversal_prior_values",
    };

    const keyIn = async ({ tenant, id }: Import) => ({
      tenant_id: tenant,
      environment: await valueOf(
        db,
        "select to_jsonb(private.imports_environment()) as value",
      ),
      import_id: id,
    });

    it("show nothing to the guard while it works for another organization", async () => {
      const own = await anImport();
      const other = await anImport();
      await expect(store(own, [matched([REPLACED])])).resolves.toBe(1);

      const seenBy = async (tenant: string) => {
        await asGuard(tenant);
        const count = await storedCount(own.id);
        await db.query("reset role");

        return count;
      };

      await expect(seenBy(other.tenant)).resolves.toBe(0);
      await expect(seenBy(own.tenant)).resolves.toBe(2);

      const next = { ...(await keyIn(own)), ...EFFECT, row_number: 3 };
      await expect(insert(EFFECTS, next, own.tenant)).resolves.toEqual(DONE);
      await expect(insert(EFFECTS, next, other.tenant)).resolves.toMatchObject({
        code: "42501",
      });
    });

    const PERSON_ONLY = {
      kind: "person_created",
      part: "person",
      field_key: null,
      write_id: null,
    };

    const RESTORED = {
      ...PERSON_ONLY,
      kind: "person_unarchived",
      write_id: LAST_WRITE,
    };

    const DETAIL = { kind: "contact_added", item_id: ITEM };
    const LISTED = { kind: "list_joined", item_id: ITEM, parent_id: PARENT };

    const STAYING = { kind: "restriction_added", item_id: ITEM, stays: true };

    it.each<readonly [string, JsonObject]>([
      ["a field", {}],
      ["a person without a write", PERSON_ONLY],
      ["a restored person", RESTORED],
      ["a detail", DETAIL],
      ["a list", LISTED],
      ["a restriction", STAYING],
      ["a field of 200 bytes", { field_key: "é".repeat(100) }],
      ["a held row", { written_in: "held_review" }],
    ])("take the effect of %s", async (_label, more) => {
      const key = await keyIn(await anImport());
      await expect(
        insert(EFFECTS, { ...key, ...EFFECT, ...more }),
      ).resolves.toEqual(DONE);
    });

    it.each<readonly [string, JsonObject, string]>([
      ["no class", { retention_class: null }, "23502"],
      ["another class", { retention_class: "run_staging" }, "23514"],
      ["the class of a value", { retention_class: SOURCE }, "23514"],
      ["no organization", { tenant_id: null }, "23502"],
      ["another organization", { tenant_id: randomUUID() }, "23503"],
      ["another import", { import_id: randomUUID() }, "23503"],
      ["another environment", { environment: "production" }, "23503"],
      ["an unknown environment", { environment: "local" }, "23514"],
      ["row 0", { row_number: 0 }, "23514"],
      ["place 0", { ordinal: 0 }, "23514"],
      ["an unknown kind", { kind: "renamed" }, "23514"],
      ["an unknown part", { part: "address" }, "23514"],
      ["a field that stays", { stays: true }, "23514"],
      ["a restriction that goes", { ...STAYING, stays: false }, "23514"],
      ["no person", { record_id: null }, "23502"],
      ["no field", { field_key: null }, "23514"],
      ["a blank field", { field_key: " " }, "23514"],
      ["a field of 201 bytes", { field_key: `${"é".repeat(100)}a` }, "23514"],
      ["a person with a field", { ...PERSON_ONLY, field_key: "a" }, "23514"],
      [
        "a restored person without a write",
        { ...RESTORED, write_id: null },
        "23514",
      ],
      [
        "a restored person with a field",
        { ...RESTORED, field_key: "a" },
        "23514",
      ],
      ["an item on a restored person", { ...RESTORED, item_id: ITEM }, "23514"],
      ["an item on a field", { item_id: ITEM }, "23514"],
      ["a detail without its item", { ...DETAIL, item_id: null }, "23514"],
      ["a parent on a field", { parent_id: PARENT }, "23514"],
      ["a list without its parent", { ...LISTED, parent_id: null }, "23514"],
      ["no write", { write_id: null }, "23514"],
      ["an unknown place", { written_in: "switch_run" }, "23514"],
      ["nobody who wrote it", { written_by: null }, "23502"],
    ])("take no effect with %s", async (_label, wrong, code) => {
      const key = await keyIn(await anImport());
      await expect(
        insert(EFFECTS, { ...key, ...EFFECT, ...wrong }),
      ).resolves.toMatchObject({ code });
    });

    const BLANK = {
      before_state: "null",
      value_type: null,
      before_value: null,
    };

    it.each<readonly [string, JsonObject, string]>([
      ["a value", {}, DONE.code],
      ["null", BLANK, DONE.code],
      ["empty", { ...BLANK, before_state: "empty" }, DONE.code],
      [
        "never set",
        { ...BLANK, before_state: "absent", before_write_id: null },
        DONE.code,
      ],
      ["no class", { retention_class: null }, "23502"],
      ["another class", { retention_class: "run_evidence" }, "23514"],
      ["no effect", { ordinal: 2 }, "23503"],
      ["an unknown state", { ...BLANK, before_state: "blank" }, "23514"],
      ["no state", { ...BLANK, before_state: null }, "23502"],
      ["a value without its type", { value_type: null }, "23514"],
      ["a type without its value", { before_value: null }, "23514"],
      ["a value in another state", { before_state: "null" }, "23514"],
      ["null of unknown origin", { ...BLANK, before_write_id: null }, "23514"],
    ])(
      "answer an earlier value with %s: %j, %s",
      async (_label, given, code) => {
        const key = await keyIn(await anImport());
        const [sql, values] = inserting(EFFECTS, { ...key, ...EFFECT });
        await db.query(sql, [...values]);

        await expect(
          insert(EARLIER, { ...key, ...TEXT, ...given }),
        ).resolves.toMatchObject({ code });
      },
    );
  });

  describe("the effects of a row", () => {
    it("are stored as they were sent, with the earlier value beside them", async () => {
      const own = await anImport();
      const writer = randomUUID();
      const person = [created()];

      await expect(
        store(
          own,
          [added(person), matched([...ON_A_MATCH], { row_number: 3 })],
          { writer },
        ),
      ).resolves.toBe(ON_A_MATCH.length + 1);

      const written = { written_in: "import", written_by: writer };
      await expect(effectsOf(own.id)).resolves.toEqual([
        ...storedAs(2, person, written),
        ...storedAs(3, ON_A_MATCH, written),
      ]);
      await expect(earlierOf(own.id)).resolves.toEqual(valuesOf(3, ON_A_MATCH));
    });

    it.each(
      [created(), UNARCHIVED, ...ON_A_MATCH].map(
        (effect) => [kindOf(effect), effect] as const,
      ),
    )("fit the kind %s exactly", async (kind, effect) => {
      const own = await anImport();
      const row = rowWith(effect);
      await expect(store(own, [row])).resolves.toBe(1);

      const optional: JsonObject = {
        field_key: "employer",
        item_id: ITEM,
        parent_id: PARENT,
        before: { state: "absent" },
      };

      const parts = new Set([effect.part, ALSO_IN.get(kind)]);

      for (const wrong of [
        ...Object.entries(optional).map(([key, value]) => ({
          [key]: key in effect ? null : value,
        })),
        ...PARTS.flatMap((part) => (parts.has(part) ? [] : [{ part }])),
        { part: null },
        { kind: "renamed" },
        { kind: null },
        { write_id: null },
        { write_id: "x" },
        { record_id: null },
        { record_id: "x" },
      ]) {
        await expect(
          store(own, [{ ...row, effects: [{ ...effect, ...wrong }] }]),
          JSON.stringify(wrong),
        ).resolves.toEqual(KIND);
      }
    });

    it.each<readonly [string, JsonObject]>([
      ["an item that is no ID", { item_id: "x" }],
      ["an item that is a number", { item_id: 5 }],
      ["a blank field", { field_key: " " }],
      ["a field of 201 bytes", { field_key: `${"é".repeat(100)}a` }],
      ["a field that is a number", { field_key: 5 }],
      ["an earlier value that is text", { before: "x" }],
      ["an earlier value that is a list", { before: [] }],
      ["a word nobody knows", { note: "Southside" }],
      [
        "an earlier value that says more",
        { before: { ...was("detail", PARENT), note: "Southside" } },
      ],
    ])("are refused with %s", async (_label, wrong) => {
      const own = await anImport();
      await expect(
        store(own, [matched([{ ...MADE_MAIN, ...wrong }])]),
      ).resolves.toEqual(KIND);
    });

    it("are a list of effects", async () => {
      const own = await anImport();

      for (const wrong of [{}, "x", 5, true]) {
        await expect(store(own, [matched(wrong)])).resolves.toEqual(LIST);
      }

      for (const wrong of [null, "person_created", 5, []]) {
        await expect(store(own, [matched([wrong])])).resolves.toEqual(KIND);
      }
    });

    it("read a key with null as a missing key, and skip a row that has none", async () => {
      const own = await anImport();
      const nothing = { item_id: null, parent_id: null, note: null };
      const blank = { state: "absent", type: null, value: null, note: null };

      await expect(
        store(own, [
          added([{ ...created(), ...nothing, field_key: null, before: null }]),
          matched(
            [
              {
                ...FILLED,
                ...nothing,
                before: { ...blank, write_id: null },
              },
            ],
            { row_number: 3 },
          ),
          matched(null, { row_number: 4 }),
        ]),
      ).resolves.toBe(2);
      await expect(earlierOf(own.id)).resolves.toEqual([
        { row_number: 3, ordinal: 1, state: "absent" },
      ]);
    });

    it("name the person of the row, or another member of the household", async () => {
      const own = await anImport();
      const second = by({ kind: "person_created", part: "household" }, BEN);

      await expect(
        store(own, [matched([LINKED, second, by(LINKED, BEN)])]),
      ).resolves.toBe(3);

      for (const effect of ON_A_MATCH.filter((each) => each !== LINKED)) {
        await expect(
          store(own, [matched([by(effect, BEN)])]),
          kindOf(effect),
        ).resolves.toEqual(PERSON);
      }

      await expect(store(own, [added([created(BEN)])])).resolves.toEqual(
        PERSON,
      );
      await expect(
        store(own, [restored([by(UNARCHIVED, BEN)])]),
      ).resolves.toEqual(PERSON);
    });

    it("restore a person once, and only where that was decided", async () => {
      const own = await anImport();

      for (const row of [
        matched([UNARCHIVED]),
        matched([UNARCHIVED, FILLED], { restores: false }),
        restored([UNARCHIVED, by(UNARCHIVED)]),
        added([created(), UNARCHIVED]),
        restored([UNARCHIVED], {
          outcome: "not_filled_in",
          reason_code: "changed_since_check",
        }),
      ]) {
        await expect(store(own, [row])).resolves.toEqual(OUTCOME);
      }

      await expect(
        store(own, [
          restored([UNARCHIVED]),
          restored([UNARCHIVED, FILLED], { row_number: 3 }),
          restored([FILLED], { row_number: 4 }),
          restored([UNARCHIVED], {
            row_number: 5,
            outcome: "not_filled_in",
            reason_code: "row_unfinished",
          }),
        ]),
      ).resolves.toBe(5);
    });

    const planned = (field: string, more: JsonObject = {}): JsonObject[] => [
      { field, kept: false, result: "x", ...more },
    ];

    const REPLACES = { replaces: true };
    const CLEARS = { clears: true };
    const LEFT_BLANK = { state: "null", write_id: LAST_WRITE };
    const LEFT_EMPTY = { state: "empty", write_id: LAST_WRITE };

    it.each<readonly [string, JsonObject, JsonObject[]]>([
      ["a filled field nobody planned", FILLED, planned("job")],
      [
        "a filled field that was kept",
        FILLED,
        [{ field: "employer", kept: true }],
      ],
      ["a filled field to be replaced", FILLED, planned("employer", REPLACES)],
      ["a filled field to be cleared", FILLED, planned("employer", CLEARS)],
      ["a replaced field to be filled", REPLACED, planned("job")],
      ["a replaced field to be cleared", REPLACED, planned("job", CLEARS)],
      ["a cleared field to be filled", CLEARED, planned("region")],
      ["a cleared field to be replaced", CLEARED, planned("region", REPLACES)],
      ["a shared address nobody planned", SHARED, planned("job")],
      [
        "a shared address that was kept",
        SHARED,
        [{ field: "email", kept: true }],
      ],
      [
        "a filled field that had a value",
        { ...FILLED, before: was("text", "South") },
        planned("employer"),
      ],
      [
        "a replaced field that was empty",
        { ...REPLACED, before: LEFT_EMPTY },
        planned("job", REPLACES),
      ],
      [
        "a cleared field that was blank",
        { ...CLEARED, before: LEFT_BLANK },
        planned("region", CLEARS),
      ],
    ])("fit the planned change, unlike %s", async (_label, effect, changes) => {
      const own = await anImport();
      await expect(
        store(own, [matched([effect], { changes })]),
      ).resolves.toEqual(CHANGE);
    });

    it.each<readonly [string, JsonObject, JsonObject[]]>([
      ["fills", FILLED, planned("employer")],
      ["replaces", REPLACED, planned("job", REPLACES)],
      ["clears", CLEARED, planned("region", CLEARS)],
      ["fills with a shared address", SHARED, planned("email")],
      ["replaces with a shared address", SHARED, planned("email", REPLACES)],
    ])("are stored for a change that %s", async (_label, effect, changes) => {
      const own = await anImport();
      await expect(store(own, [matched([effect], { changes })])).resolves.toBe(
        1,
      );
    });

    const TEXT = was("text", "Coach");

    it.each<readonly [string, JsonObject, JsonObject]>([
      ["an unknown state", FILLED, { state: "blank" }],
      ["no state", FILLED, { write_id: LAST_WRITE }],
      ["blank without its write", FILLED, { state: "null" }],
      ["empty without its write", FILLED, { state: "empty" }],
      ["a type where none was set", FILLED, { state: "absent", type: "text" }],
      ["a value where it was blank", FILLED, { ...LEFT_BLANK, value: "x" }],
      ["a value without its type", REPLACED, { ...TEXT, type: null }],
      ["a type without its value", REPLACED, { ...TEXT, value: null }],
      ["a value without its write", REPLACED, { ...TEXT, write_id: null }],
      ["a value that is a number", REPLACED, { ...TEXT, value: 5 }],
      ["a type that is a number", REPLACED, { ...TEXT, type: 5 }],
      ["a write that is no ID", REPLACED, { ...TEXT, write_id: "x" }],
      ["tags of another type", TAGGED, TEXT],
      ["tags left blank", TAGGED, LEFT_BLANK],
      ["a main detail of another type", MADE_MAIN, TEXT],
      ["a main detail left empty", MADE_MAIN, LEFT_EMPTY],
      ["an end date of another type", ENDED, TEXT],
      ["an end date never set", ENDED, { state: "absent" }],
    ])(
      "have a complete earlier value, unlike %s",
      async (_label, effect, before) => {
        const own = await anImport();
        await expect(
          store(own, [matched([{ ...effect, before }])]),
        ).resolves.toEqual(VALUE);
      },
    );

    it.each<readonly [string, JsonObject, JsonObject]>([
      ["a field never set", FILLED, { state: "absent" }],
      ["a field left blank", FILLED, LEFT_BLANK],
      ["a field left empty", FILLED, LEFT_EMPTY],
      ["no tag ever", TAGGED, { state: "absent" }],
      ["no tag left", TAGGED, LEFT_EMPTY],
      ["no main detail ever", MADE_MAIN, { state: "absent" }],
      ["an end date", ENDED, was("date", "2026-01-31")],
    ])("keep what was there: %s", async (_label, effect, before) => {
      const own = await anImport();
      await expect(
        store(own, [matched([{ ...effect, before }])]),
      ).resolves.toBe(1);
      await expect(earlierOf(own.id)).resolves.toEqual([
        { row_number: 2, ordinal: 1, ...before },
      ]);
    });

    const KEPT = { outcome: "kept", changed: false };
    const SAVED = { outcome: "kept", saved_with_kept: true };
    const NO_CHANGE = { outcome: "no_change", changed: false };
    const NOT_ADDED = { outcome: "not_added", reason_code: "owner_refused" };

    const refused = (reason: string, changed = true) => ({
      outcome: "not_filled_in",
      reason_code: reason,
      changed,
    });

    const HIDDEN = { ...RESTRICTED, part: "person" };
    const LISTED = { ...JOINED, part: "person" };

    it.each<readonly [string, JsonObject]>([
      ["a new person twice", added([created(), created()])],
      ["no new person", added([])],
      ["a restriction without its new person", added([HIDDEN])],
      ["a new person with a filled field", added([created(), PHONE])],
      ["a list without its new person", added([LISTED])],
      ["a list of another part", added([created(), JOINED])],
      ["a new person on a match", matched([created(), PHONE])],
      ["a filled-in row that changed nothing", matched([])],
      ["a person who was not added", added([created()], NOT_ADDED)],
      ["a restriction on nobody", added([HIDDEN], NOT_ADDED)],
      ["a change where nothing changed", matched([PHONE], NO_CHANGE)],
      ["a change of a kept row", matched([PHONE], { outcome: "kept" })],
      ["a change of a refused row", matched([PHONE], refused("email_taken"))],
      ["a change of a left-out row", matched([PHONE], { outcome: "left_out" })],
    ])("fit the outcome, unlike %s", async (_label, row) => {
      const own = await anImport();
      await expect(store(own, [row])).resolves.toEqual(OUTCOME);
    });

    it.each<readonly [string, JsonObject, number]>([
      ["a new person", added([created(), HIDDEN, LINKED]), 3],
      ["a new person on a list", added([created(), LISTED]), 2],
      ["a kept row that saved the rest", matched([PHONE], SAVED), 1],
      [
        "a restriction before a refusal",
        matched([RESTRICTED], refused("restriction_partly_saved")),
        1,
      ],
      ["an unfinished row", matched([PHONE], refused("row_unfinished")), 1],
      ["a refused row", matched([], refused("email_taken", false)), 0],
      ["a person who was not added", added([], NOT_ADDED), 0],
      ["a row with nothing to change", matched([], NO_CHANGE), 0],
      ["a kept row", matched([], KEPT), 0],
    ])("are counted for %s", async (_label, row, count) => {
      const own = await anImport();
      await expect(store(own, [row])).resolves.toBe(count);
      await expect(
        countOf(db, EFFECTS, "import_id = $1", [own.id]),
      ).resolves.toBe(count);
    });

    it.each<readonly [string, JsonObject]>([
      ["a kept row that claims a change", matched([], SAVED)],
      [
        "an unfinished row that claims a change",
        matched([], refused("row_unfinished")),
      ],
      [
        "a change the row is silent about",
        matched([PHONE], { ...SAVED, changed: null }),
      ],
      [
        "a change the row denies",
        matched([PHONE], refused("row_unfinished", false)),
      ],
    ])("fit what the row changed, unlike %s", async (_label, row) => {
      const own = await anImport();
      await expect(store(own, [row])).resolves.toEqual(CHANGED);
    });

    it("have no write only for the person that a receipt found", async () => {
      const own = await anImport();
      const found = { ...created(), write_id: null };
      const receipt = { by_receipt: true };

      await expect(store(own, [added([found], receipt)])).resolves.toBe(1);
      await expect(store(own, [added([found])])).resolves.toEqual(KIND);
      await expect(
        store(own, [
          added([created(), { ...HIDDEN, write_id: null }], receipt),
        ]),
      ).resolves.toEqual(KIND);
    });

    it("name the first thing that doesn't fit", async () => {
      const own = await anImport();

      const wrong = {
        ...by(FILLED, BEN),
        kind: "renamed",
        before: { state: "blank" },
      };

      const filled = { ...wrong, kind: "field_filled" };
      const hers = { ...filled, record_id: ANA };
      const right = { ...hers, before: { state: "absent" } };

      const given = (
        effects: Json,
        changes = planned("job"),
        outcome = NO_CHANGE,
      ) => matched(effects, { changes, ...outcome });

      const change = planned("employer");

      for (const [row, expected] of [
        [given({}), LIST],
        [given([wrong]), KIND],
        [given([filled]), PERSON],
        [given([hers]), CHANGE],
        [given([hers], change), VALUE],
        [given([right], change), OUTCOME],
        [
          given([right], change, { ...NO_CHANGE, outcome: "filled_in" }),
          CHANGED,
        ],
        [matched([right], { changes: change }), 1],
      ] as const) {
        await expect(store(own, [row])).resolves.toEqual(expected);
      }
    });

    it("have no limit: 600 on one row, and an earlier value of 400,000 bytes", async () => {
      const own = await anImport();
      const long = "é".repeat(200_000);
      const fields = Array.from({ length: 600 }, (_value, n) => `custom_${n}`);

      await expect(
        store(own, [
          matched(
            fields.map((field) => by({ ...FILLED, field_key: field })),
            { changes: fields.flatMap((field) => planned(field)) },
          ),
        ]),
      ).resolves.toBe(600);
      await expect(
        store(
          own,
          [
            matched([{ ...REPLACED, before: was("text", long) }], {
              row_number: 3,
            }),
          ],
          { place: "held_review" },
        ),
      ).resolves.toBe(1);
      await expect(
        valueOf(
          db,
          `select jsonb_build_array(v.before_value = $2, octet_length(v.before_value), e.written_in) as value
             from ${EARLIER} v join ${EFFECTS} e using (tenant_id, environment, import_id, row_number, ordinal)
            where v.import_id = $1 and v.row_number = 3`,
          [own.id, long],
        ),
      ).resolves.toEqual([true, 400_000, "held_review"]);
    });
  });

  const dropSecondEffect = async () => {
    await db.query(
      `create function public.acc2586_drop() returns trigger language plpgsql as $$
         begin if new.ordinal = 2 then return null; end if; return new; end $$;
       create trigger acc2586_drop before insert on ${EFFECTS}
         for each row execute function public.acc2586_drop()`,
    );
  };

  describe("a chunk of an import", () => {
    const recording =
      (world: RealWorld, { request, token }: Held) =>
      async (...outcomes: JsonObject[]) =>
        await world.work.rpc("record_import_outcomes", {
          p_dispatch_request_id: request,
          p_fencing_token: token,
          p_outcomes: outcomes,
        });

    const running = async (count: number) => {
      const held = await runningImport(db, count);

      return { ...held, record: recording(held.world, held) };
    };

    const adding = (row: number, person = randomUUID()): JsonObject => ({
      row_number: row,
      outcome: "added",
      reason_code: null,
      added_record_id: person,
      effects: [created(person), by({ ...RESTRICTED, part: "person" }, person)],
    });

    const outcomesOf = async (id: string) =>
      await valueOf(
        db,
        `select coalesce(jsonb_agg(jsonb_build_object('row', o.row_number, 'outcome', o.outcome, 'reason', o.reason_code,
                  'effects', o.captured_effects) order by o.row_number), '[]') as value
           from ${OUTCOMES} o where o.import_id = $1`,
        [id],
      );

    const everythingOf = async (id: string) => [
      await outcomesOf(id),
      await effectsOf(id),
      await earlierOf(id),
      await valueOf(
        db,
        `select to_jsonb(i) - 'updated_at' as value from ${IMPORTS} i where i.id = $1`,
        [id],
      ),
    ];

    const writtenBy = async (id: string, column = "confirmed_by") => ({
      written_in: "import",
      written_by: await valueOf(
        db,
        `select to_jsonb(${column}) as value from ${IMPORTS} where id = $1`,
        [id],
      ),
    });

    it.each(["on", "off"])(
      "keeps the order of writing with hash joins %s",
      async (setting) => {
        const { id, record } = await running(6);
        const order = [6, 2, 7, 3, 5, 4];
        await db.query(`set local enable_hashjoin = ${setting}`);
        await expect(
          record(...order.map((row) => adding(row))),
        ).resolves.toMatchObject(RECORDED);
        await expect(
          valueOf(
            db,
            `select jsonb_agg(jsonb_build_array(row_number, ordinal) order by write_order) as value
               from ${EFFECTS} where import_id = $1`,
            [id],
          ),
        ).resolves.toEqual(
          order.flatMap((row) => [
            [row, 1],
            [row, 2],
          ]),
        );
      },
    );

    it("stores each row once, however often the request comes", async () => {
      const { id, record } = await running(4);
      const [first, second, third] = [adding(2), adding(3), adding(4)];
      await expect(record(first, second)).resolves.toMatchObject(RECORDED);
      const once = await everythingOf(id);

      await expect(record(first, second)).resolves.toMatchObject(RECORDED);
      await expect(everythingOf(id)).resolves.toEqual(once);

      await expect(record(adding(2), third, adding(3))).resolves.toMatchObject(
        RECORDED,
      );

      const written = await writtenBy(id);

      const people = [first, second, third].map(({ added_record_id: person }) =>
        z.string().parse(person),
      );

      await expect(effectsOf(id, "ordinal = 1")).resolves.toMatchObject(
        people.map((person, index) => ({
          row_number: index + 2,
          record_id: person,
          ...written,
        })),
      );
      await expect(outcomesOf(id)).resolves.toMatchObject([
        { row: 2, effects: 2 },
        { row: 3, effects: 2 },
        { row: 4, effects: 2 },
      ]);
      await expect(storedCount(id)).resolves.toBe(6);
    });

    it("says how many effects a row has, and nothing when nobody sent them", async () => {
      const { id, record } = await running(5);
      const { effects: _effects, ...silent } = adding(2);

      await expect(
        record(silent, { ...adding(3), effects: null }, adding(4), {
          row_number: 5,
          outcome: "not_added",
          reason_code: "owner_refused",
          effects: [],
        }),
      ).resolves.toMatchObject(RECORDED);
      await expect(outcomesOf(id)).resolves.toMatchObject([
        { row: 2, outcome: "added", effects: null },
        { row: 3, outcome: "added", effects: null },
        { row: 4, outcome: "added", effects: 2 },
        { row: 5, outcome: "not_added", effects: 0 },
      ]);
      await expect(storedCount(id)).resolves.toBe(2);
    });

    it.each<readonly [string, () => JsonObject]>([
      [
        "nobody",
        () => ({
          outcome: "not_added",
          reason_code: "temporarily_unavailable",
          effects: [],
        }),
      ],
      ["somebody else", () => adding(2)],
    ])(
      "stores the person of a receipt without a write when the worker names %s",
      async (_label, said) => {
        const held = await runningImport(db, 2);
        const { id, world } = held;
        const { personId } = personOf(await createImported(db, held));

        await expect(
          recording(world, held)({ ...said(), row_number: 2 }),
        ).resolves.toMatchObject(RECORDED);
        await expect(outcomesOf(id)).resolves.toEqual([
          { row: 2, outcome: "added", reason: "row_unfinished", effects: 1 },
        ]);
        await expect(effectsOf(id)).resolves.toEqual([
          {
            kind: "person_created",
            part: "person",
            record_id: personId,
            row_number: 2,
            ordinal: 1,
            stays: false,
            ...(await writtenBy(id)),
          },
        ]);
      },
    );

    it("leaves nothing when the stored effects are not the counted ones", async () => {
      const { id, record } = await running(3);
      const before = await everythingOf(id);
      await dropSecondEffect();

      await expect(record(adding(2), adding(3))).resolves.toEqual(
        NOT_AS_COUNTED,
      );
      await expect(everythingOf(id)).resolves.toEqual(before);
    });

    const withMatches = async () => {
      const world = await realWorld(db);
      await turnOn(world);
      const s = stage(world);
      const people = knownPeople(s);
      people.know("Fill");
      people.know("Part", { employer: "South" });

      const { file, columns } = csv([
        { first_name: "Fill", employer: "North", phone: "2" },
        { first_name: "Part", employer: "North", phone: "3" },
        { first_name: "New", employer: "North" },
      ]);

      const { id } = await checkRows(
        s,
        target(
          saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(await toColumns(s, file, 1)),
              columns,
            }),
          ),
        ),
      );

      await expect(pressConfirm(s, id)).resolves.toMatchObject({
        outcome: "recorded",
      });

      const held = await claimImport(world, id);
      await handOut(world, held);

      return { id, record: recording(world, held) };
    };

    it("takes the matched person and the planned change from the plan", async () => {
      const { id, record } = await withMatches();
      const [fill, part] = [idOf("Fill"), idOf("Part")];

      const filled = {
        row_number: 2,
        outcome: "filled_in",
        effects: [by(FILLED, fill), by(PHONE, fill)],
      };

      const rest = {
        row_number: 3,
        outcome: "kept",
        saved_with_kept: true,
        changed: true,
        effects: [by(PHONE, part)],
      };

      const before = await everythingOf(id);

      const refused: [JsonObject, ReturnType<typeof refusal>][] = [
        [{ ...rest, effects: {} }, LIST],
        [{ ...rest, effects: [PHONE] }, PERSON],
        [{ ...rest, effects: [by(FILLED, part)] }, CHANGE],
        [{ ...rest, saved_with_kept: false, changed: false }, OUTCOME],
        [{ ...rest, changed: false }, CHANGED],
        [{ ...rest, effects: [] }, CHANGED],
      ];

      for (const [wrong, expected] of refused) {
        await expect(record(filled, wrong)).resolves.toEqual(expected);
      }

      await expect(everythingOf(id)).resolves.toEqual(before);
      await expect(record(filled, rest)).resolves.toMatchObject(RECORDED);

      const written = await writtenBy(id);
      await expect(outcomesOf(id)).resolves.toMatchObject([
        { row: 2, effects: 2 },
        { row: 3, effects: 1 },
      ]);
      await expect(effectsOf(id)).resolves.toEqual([
        ...storedAs(2, filled.effects, written),
        ...storedAs(3, rest.effects, written),
      ]);
      await expect(earlierOf(id)).resolves.toEqual(valuesOf(2, filled.effects));
    });

    it("names who resumed the import as the writer", async () => {
      const world = await realWorld(db);
      await turnOn(world);
      const s = await stoppedWithHeld(world);
      const confirmed = await writtenBy(s.id);
      await s.handToColleague();
      await resumeRemaining(s);
      const resumed = await writtenBy(s.id, "resumed_by");
      expect(resumed).not.toEqual(confirmed);

      const chunks = (await world.work.requests()).flatMap(
        ({ subject_type: type, subject_id: subject, context }) =>
          type === "import" && subject === s.id
            ? [z.int().parse(context.chunk)]
            : [],
      );

      const held = await claimImport(world, s.id, {
        batch: Math.max(...chunks),
      });

      await handOut(world, held);
      await expect(
        recording(world, held)(adding(102), adding(103)),
      ).resolves.toMatchObject(RECORDED);
      await expect(
        effectsOf(s.id, "e.row_number > 101 and e.ordinal = 1"),
      ).resolves.toMatchObject([
        { row_number: 102, ...resumed },
        { row_number: 103, ...resumed },
      ]);
    });

    it("knows a replaced and a cleared field by the plan that was confirmed", async () => {
      const world = await realWorld(db);
      const r = await clearStage(world);
      const person = idOf("Ana");
      r.people.know("Ana", { employer: "Southside", job: "Coach" });

      const { id } = await r.plan([
        { first_name: "Ana", employer: "Northside", job: "Guide" },
      ]);

      await r.choose(id, "job");
      await r.adding(id, "employer");
      await r.confirming(id, "employer", 1);
      await r.start(id);
      const held = await claimImport(world, id);
      await handOut(world, held);

      const row = (...effects: JsonObject[]) => ({
        row_number: 2,
        outcome: "filled_in",
        effects: effects.map((effect) => by(effect, person)),
      });

      const cleared = { ...CLEARED, field_key: "employer" };
      const record = recording(world, held);

      for (const wrong of [
        { ...cleared, field_key: "job" },
        { ...REPLACED, field_key: "employer" },
        { ...FILLED, field_key: "job" },
      ]) {
        await expect(record(row(wrong))).resolves.toEqual(CHANGE);
      }

      const right = row(cleared, REPLACED);
      await expect(record(right)).resolves.toMatchObject(RECORDED);
      await expect(effectsOf(id)).resolves.toEqual(
        storedAs(2, right.effects, await writtenBy(id)),
      );
      await expect(earlierOf(id)).resolves.toEqual(valuesOf(2, right.effects));
    });
  });

  describe("a review of a held row", () => {
    const person = recordIdOf("Held3x");
    const JOB = { field: "job", kept: false, replaces: true, result: "Guide" };
    const CALLED = { field: "phone", kept: false, result: "3" };

    const EMAIL = {
      field: "email",
      kept: false,
      replaces: true,
      result: "a@example.org",
    };

    const reviewing = async (...changes: JsonObject[]) => {
      const world = await realWorld(db);
      await turnOn(world);
      const { id } = await finishedWithHeld(world);
      const reviewer = await world.addColleague(world.A);

      const { request_id: request } = z.object({ request_id: z.guid() }).parse(
        dataOf(
          await world.work.rpc("bring_in_held_import_row", {
            p_membership_id: reviewer.assignmentId,
            p_actor_user_id: reviewer.userId,
            p_operation_id: randomUUID(),
            p_import_id: id,
            p_plan_revision: 1,
            p_probe: false,
            p_items: [
              {
                row_number: 3,
                record_id: person,
                prior_request_id: null,
                changes,
                household_rows: 0,
                may_replace: true,
              },
            ],
          }),
        ),
      );

      const { token } = await claimRequest(world, world.A, request, 1);

      const fence = {
        p_expected_tenant_id: world.A,
        p_dispatch_request_id: request,
        p_fencing_token: token,
      };

      await expect(
        world.work.rpc("read_held_review", { ...fence, p_hand_out: true }),
      ).resolves.toMatchObject({ data: { outcome: "found" } });

      return {
        id,
        written: { written_in: "held_review", written_by: reviewer.userId },
        settle: async (result: JsonObject) =>
          await world.work.rpc("settle_held_review", {
            ...fence,
            p_result: {
              row_number: 3,
              outcome: "filled_in",
              changed: true,
              reason_code: null,
              added_record_id: null,
              ...result,
            },
            p_code: null,
          }),
      };
    };

    const capturedIn = async (id: string) =>
      await valueOf(
        db,
        `select coalesce(jsonb_agg(jsonb_build_array(r.outcome, r.captured_effects)), '[]') as value
           from ${REVIEWS} r where r.import_id = $1`,
        [id],
      );

    const nothingIn = async (id: string) => {
      await expect(capturedIn(id)).resolves.toEqual([]);
      await expect(effectsOf(id, "e.row_number = 3")).resolves.toEqual([]);
      await expect(
        countOf(
          db,
          T("held_rows"),
          "import_id = $1 and row_number = 3 and state = 'held'",
          [id],
        ),
      ).resolves.toBe(1);
    };

    it("stores what it changed under its reviewer, with the earlier value", async () => {
      const { id, settle, written } = await reviewing(JOB, CALLED, EMAIL);

      const effects = [REPLACED, PHONE, SHARED].map((effect) =>
        by(effect, person),
      );

      await expect(settle({ effects })).resolves.toMatchObject(RECORDED);
      await expect(capturedIn(id)).resolves.toEqual([["filled_in", 3]]);
      await expect(effectsOf(id, "e.row_number = 3")).resolves.toEqual(
        storedAs(3, effects, written),
      );
      await expect(earlierOf(id)).resolves.toEqual(valuesOf(3, effects));
    });

    it.each<readonly [string, JsonObject, number]>([
      ["kept", { outcome: "kept", saved_with_kept: true }, 1],
      [
        "not filled in",
        { outcome: "not_filled_in", reason_code: "row_unfinished" },
        1,
      ],
      [
        "refused",
        {
          outcome: "not_filled_in",
          reason_code: "email_taken",
          changed: false,
          effects: [],
        },
        0,
      ],
    ])(
      "counts the effects of a row that was %s",
      async (_label, given, count) => {
        const { id, settle } = await reviewing(CALLED);

        await expect(
          settle({ effects: [by(PHONE, person)], ...given }),
        ).resolves.toMatchObject(RECORDED);
        await expect(capturedIn(id)).resolves.toEqual([[given.outcome, count]]);
        await expect(
          countOf(db, EFFECTS, "import_id = $1 and row_number = 3", [id]),
        ).resolves.toBe(count);
      },
    );

    const UNCHANGED = { outcome: "no_change", changed: false };

    it.each<readonly [string, JsonObject, JsonObject[], number | null]>([
      ["nobody sent any", {}, [CALLED], null],
      ["the key is null", { effects: null }, [CALLED], null],
      ["the plan wrote nothing", UNCHANGED, [], 0],
      [
        "the plan wrote nothing and says so",
        { ...UNCHANGED, effects: [] },
        [],
        0,
      ],
    ])("stores no effect when %s", async (_label, given, changes, count) => {
      const { id, settle } = await reviewing(...changes);
      await expect(settle(given)).resolves.toMatchObject(RECORDED);
      await expect(capturedIn(id)).resolves.toMatchObject([
        [expect.any(String), count],
      ]);
      await expect(effectsOf(id, "e.row_number = 3")).resolves.toEqual([]);
    });

    const phone = [by(PHONE, person)];

    it.each<[string, JsonObject, ReturnType<typeof refusal>, JsonObject[]?]>([
      ["effects that are no list", { effects: {} }, LIST],
      [
        "an effect without its item",
        { effects: [by(REPLACED, person)] },
        CHANGE,
      ],
      ["an effect on somebody else", { effects: [PHONE] }, PERSON],
      [
        "a cleared field, which no review can plan",
        { effects: [by({ ...CLEARED, field_key: "job" }, person)] },
        CHANGE,
        [JOB],
      ],
      ["a new person", { effects: [created(person), ...phone] }, OUTCOME],
      [
        "a change of a row without one",
        { ...UNCHANGED, effects: phone },
        OUTCOME,
        [],
      ],
      ["a filled-in row that changed nothing", { effects: [] }, OUTCOME],
      [
        "a change of a kept row",
        { outcome: "kept", changed: false, effects: phone },
        OUTCOME,
      ],
      [
        "a change of a refused row",
        {
          outcome: "not_filled_in",
          reason_code: "email_taken",
          changed: false,
          effects: phone,
        },
        OUTCOME,
      ],
      [
        "a claimed change without an effect",
        { outcome: "kept", saved_with_kept: true, effects: [] },
        CHANGED,
      ],
      [
        "an effect without a claimed change",
        {
          outcome: "kept",
          saved_with_kept: true,
          changed: false,
          effects: phone,
        },
        CHANGED,
      ],
    ])(
      "is refused with %s, and leaves nothing",
      async (_label, given, expected, changes = [CALLED]) => {
        const { id, settle } = await reviewing(...changes);
        await expect(settle(given)).resolves.toEqual(expected);
        await nothingIn(id);
      },
    );

    it("leaves nothing when the stored effects are not the counted ones", async () => {
      const { id, settle } = await reviewing(JOB, CALLED);
      await dropSecondEffect();

      await expect(
        settle({ effects: [by(REPLACED, person), ...phone] }),
      ).resolves.toEqual(NOT_AS_COUNTED);
      await nothingIn(id);
      await expect(earlierOf(id)).resolves.toEqual([]);
    });
  });

  describe("the sweep of earlier values", () => {
    const OWN_ROW = 5000;

    const keepValues = async (world: RealWorld, id: string, count = 1) => {
      await expect(
        store({ tenant: world.A, id }, [
          matched(
            Array.from({ length: count }, () => TAGGED),
            { row_number: OWN_ROW },
          ),
        ]),
      ).resolves.toBe(count);
    };

    const finished = async (count = 1) => {
      const world = await realWorld(db);
      await turnOn(world);
      const sweeps = sweeping(db, world);
      const { id } = await finishedImport(world);
      await keepValues(world, id, count);

      return { world, sweeps, id };
    };

    const endWindow = async (id: string) => {
      await editing(db, ["imports"], async () => {
        await db.query(
          `update ${IMPORTS} set reversal_deadline = now() - interval '1 minute' where id = $1`,
          [id],
        );
      });
    };

    const listed = async (world: RealWorld, id: string) =>
      await valueOf(
        db,
        `select coalesce(jsonb_agg(jsonb_build_array(a.artifact_class, a.needed_classes, a.kept_because,
                  a.due_at is not distinct from (select i.reversal_deadline from ${IMPORTS} i where i.id = $2))), '[]') as value
           from tenant_guard.list_sweep_artifacts($1, '${SOURCE}', null, 1000, null) a where a.artifact_id = $2`,
        [world.A, id],
      );

    const answers = async (id: string) =>
      (await findingsOf(db, id))
        .filter(({ artifact_class: name }) => name === SOURCE)
        .map(({ answer }) => answer);

    const valuesLeft = async (id: string) =>
      await countOf(db, EARLIER, "import_id = $1", [id]);

    it("finds them due at the stored date, and only reports them at first", async () => {
      const { world, sweeps, id } = await finished();
      await expect(listed(world, id)).resolves.toEqual([
        [SOURCE, [SOURCE], null, true],
      ]);
      await sweeps.sweep();
      await expect(answers(id)).resolves.toEqual([]);

      await endWindow(id);
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(findingsOf(db, id)).resolves.toMatchObject([
        { artifact_class: SOURCE, answer: "would_delete", rule_version: 17 },
      ]);
      await expect(valuesLeft(id)).resolves.toBe(1);
      await expect(logOf(db, id)).resolves.toEqual([]);
    });

    it("lists no import without them", async () => {
      const world = await realWorld(db);
      await turnOn(world);
      const { id } = await finishedImport(world);
      await expect(listed(world, id)).resolves.toEqual([]);
    });

    it("keeps them while the import runs", async () => {
      const { world, id } = await runningImport(db, 2);
      await keepValues(world, id);
      await expect(listed(world, id)).resolves.toEqual([
        [SOURCE, [SOURCE], "in_use", true],
      ]);
    });

    it("keeps them past their date while a resumed import runs", async () => {
      const world = await realWorld(db);
      await turnOn(world);
      const sweeps = sweeping(db, world);
      const s = await stoppedWithHeld(world);
      await keepValues(world, s.id);
      await sweeps.startDeleting(SOURCE);
      await resumeRemaining(s);
      await endWindow(s.id);
      await sweeps.sweep();

      await expect(answers(s.id)).resolves.toEqual(["in_use"]);
      await expect(valuesLeft(s.id)).resolves.toBe(1);
    });

    it.each(["the import", "the ministry"])(
      "keeps them under a Legal hold of %s",
      async (scope) => {
        const { world, sweeps, id } = await finished();
        const holds = holding(db, world, sweeps);
        await endWindow(id);
        await sweeps.startDeleting(SOURCE);
        await expect(
          scope === "the import" ? holds.placeOn(id) : holds.place(),
        ).resolves.not.toHaveProperty("code");
        await sweeps.sweep();

        await expect(answers(id)).resolves.toEqual(["would_delete", "held"]);
        await expect(valuesLeft(id)).resolves.toBe(1);
      },
    );

    it("deletes them in pieces of 1,000 and keeps the effects", async () => {
      const { sweeps, id } = await finished(2500);
      await endWindow(id);
      await sweeps.startDeleting(SOURCE);
      const before = sweeps.calls.length;
      await sweeps.sweep();

      expect(
        sweeps.calls
          .slice(before)
          .filter((name) => name === "delete_import_sweep_artifact"),
      ).toHaveLength(3);
      await expect(valuesLeft(id)).resolves.toBe(0);
      await expect(
        countOf(db, EFFECTS, "import_id = $1 and row_number = $2", [
          id,
          OWN_ROW,
        ]),
      ).resolves.toBe(2500);
      await expect(logOf(db, id)).resolves.toMatchObject([
        {
          artifact_retention_class: SOURCE,
          rule_version: 17,
          verification_result: "confirmed_absent",
        },
      ]);
    });

    it("takes nothing from a draft", async () => {
      const own = await anImport();
      await expect(store(own, [matched([TAGGED])])).resolves.toBe(1);
      await expect(
        attempt("select tenant_guard.delete_sweep_piece($1, $2, $3, 1000)", [
          own.tenant,
          SOURCE,
          own.id,
        ]),
      ).resolves.toEqual(DRAFT);
      await expect(valuesLeft(own.id)).resolves.toBe(1);
    });
  });

  describe("the way back", () => {
    const steps = () => {
      const later = stepsAfter(MIGRATION);

      return {
        back: `${later.back}\n${migrationBody(`${MIG}/rollback_${MIGRATION}`)}`,
        forward: `${migrationBody(`${MIG}/${MIGRATION}`)}\n${later.forward}`,
      };
    };

    const catalog = async () => {
      await db.query("set local search_path = ''");

      return await valueOf(
        db,
        `select jsonb_build_object(
           'schemas', (select jsonb_object_agg(n.nspname, n.nspacl::text) from pg_namespace n
             where n.nspname in ('public', 'private', 'tenant_guard')),
           'functions', (select jsonb_object_agg(p.oid::regprocedure::text, jsonb_build_array(p.proowner::regrole::text,
               p.proacl::text, obj_description(p.oid, 'pg_proc'), md5(pg_get_functiondef(p.oid)))) from pg_proc p
             where p.prokind = 'f' and p.pronamespace::regnamespace::text in ('public', 'private', 'tenant_guard')),
           'tables', (select jsonb_object_agg(c.relname, jsonb_build_array(c.relowner::regrole::text, c.relacl::text,
               c.relrowsecurity, c.relforcerowsecurity, obj_description(c.oid, 'pg_class'))) from pg_class c
             where c.relnamespace = 'public'::regnamespace and c.relname ~ '^imports_migration_'),
           'columns', (select jsonb_object_agg(c.relname || '.' || a.attname, jsonb_build_array(
               format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attidentity, pg_get_expr(d.adbin, d.adrelid),
               col_description(c.oid, a.attnum))) from pg_class c
             join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
             left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
             where c.relnamespace = 'public'::regnamespace and c.relname ~ '^imports_migration_' and c.relkind = 'r'),
           'checks', (select jsonb_object_agg(c.conrelid::regclass::text || '.' || c.conname, pg_get_constraintdef(c.oid))
             from pg_constraint c where c.conrelid::regclass::text ~ '^public.imports_migration_'),
           'triggers', (select jsonb_object_agg(t.tgrelid::regclass::text || '.' || t.tgname, pg_get_triggerdef(t.oid) || t.tgenabled::text)
             from pg_trigger t where not t.tgisinternal and t.tgrelid::regclass::text ~ '^public.imports_migration_'),
           'policies', (select jsonb_object_agg(p.polrelid::regclass::text || '.' || p.polname, pg_get_expr(p.polqual, p.polrelid))
             from pg_policy p where p.polrelid::regclass::text ~ '^public.imports_migration_'),
           'fields', (select jsonb_object_agg(f.record_type || '.' || f.field_key || '.' || f.surface, f.sensitivity_category)
             from public.field_policies f where f.tenant_id is null and f.record_type ~ '^imports_migration_')) as value`,
      );
    };

    it("is closed as soon as one effect is stored", async () => {
      const own = await anImport();
      await expect(store(own, [added([created()])])).resolves.toBe(1);
      await expect(attempt(steps().back)).resolves.toEqual(
        refusal("imports: what an import changed is stored", "55000"),
      );
      await expect(storedCount(own.id)).resolves.toBe(1);
    });

    it("takes everything away, and the way forward gives the same again", async () => {
      const { back, forward } = steps();
      const installed = await catalog();
      expect(JSON.stringify(installed)).toMatch(new RegExp(NAMES));
      await db.query(back);
      const before = JSON.stringify(await catalog());

      for (const gone of [
        new RegExp(NAMES),
        /store_import_effects/,
        /row_outcomes\.captured_effects/,
      ]) {
        expect(before).not.toMatch(gone);
      }

      await db.query(forward);
      await expect(catalog()).resolves.toEqual(installed);
    });
  });
});
