import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  admitHosts,
  beginArgs,
  feeFund,
  inTx,
  role,
  seedTwoTenants,
} from "./wp8a-rest2a-harness";
import { deriveFundType } from "../../../../packages/api/src/admin/contribution-shared/designation-set";
import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import { checkMigrationOrder } from "../../../../scripts/release/migration-heads.mjs";
import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

const SEED_PATH = path.resolve(process.cwd(), "supabase/seed.sql");
const MIG_DIR = path.resolve(process.cwd(), "supabase/migrations");

const M1_PATH = path.resolve(
  MIG_DIR,
  "20261203010000_wp8d_1_org_funds_schema.sql",
);

const M2_PATH = path.resolve(
  MIG_DIR,
  "20261203010100_wp8d_1_org_funds_commands_and_checkout.sql",
);

const ROLLBACK_PATH = path.resolve(
  MIG_DIR,
  "rollback_20261203010100_wp8d_1_org_funds.sql",
);

const CMS_BASELINE_PATH = path.resolve(
  process.cwd(),
  "apps/admin/src/migrations/20261125_120829_clean_baseline.ts",
);

function baseDeriveFundType(fund: {
  missionary_id: string | null;
  start_date: string | null;
  end_date: string | null;
  goal_amount: number | null;
}): "missionary" | "campaign" | "project" | "general" {
  if (fund.missionary_id) {
    return "missionary";
  }

  if (fund.start_date || fund.end_date) {
    return "campaign";
  }

  if ((fund.goal_amount ?? 0) > 0) {
    return "project";
  }

  return "general";
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8d PR 1: organization-level funds schema, classification, field policies, entity starter creator, backfill, and seed parity (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("adds the five organization-fund columns, constraints, and column-level privileges on public.funds", () =>
      inTx(db, async () => {
        await role(db, null);

        const cols = (
          await db.query(
            `SELECT a.attname AS name,
                    pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
                    NOT a.attnotnull AS nullable,
                    pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_expr
               FROM pg_catalog.pg_attribute AS a
               LEFT JOIN pg_catalog.pg_attrdef AS d
                 ON d.adrelid = a.attrelid AND d.adnum = a.attnum
              WHERE a.attrelid = 'public.funds'::regclass
                AND a.attname = ANY($1::text[])
                AND NOT a.attisdropped
              ORDER BY a.attname`,
            [
              [
                "fund_kind",
                "public_note",
                "public_visibility",
                "restriction_class",
                "shortcut_rank",
              ],
            ],
          )
        ).rows;

        expect(cols).toEqual([
          {
            name: "fund_kind",
            type: "text",
            nullable: false,
            default_expr: null,
          },
          {
            name: "public_note",
            type: "text",
            nullable: true,
            default_expr: null,
          },
          {
            name: "public_visibility",
            type: "text",
            nullable: false,
            default_expr: "'hidden'::text",
          },
          {
            name: "restriction_class",
            type: "text",
            nullable: false,
            default_expr: "'unrestricted'::text",
          },
          {
            name: "shortcut_rank",
            type: "smallint",
            nullable: true,
            default_expr: null,
          },
        ]);

        const signedInWrites = `SELECT has_any_column_privilege('authenticated', 'public.funds', 'INSERT') AS auth_insert,
                                       has_any_column_privilege('authenticated', 'public.funds', 'UPDATE') AS auth_update`;

        await db.query("SAVEPOINT column_only_grant");
        await db.query(
          "GRANT INSERT (name), UPDATE (public_note) ON public.funds TO authenticated",
        );
        expect(
          (await db.query(signedInWrites)).rows[0],
          "a column-only grant is a write the signed-in role holds",
        ).toEqual({ auth_insert: true, auth_update: true });
        await db.query("ROLLBACK TO SAVEPOINT column_only_grant");

        const privs = readRow(
          (
            await db.query(
              `SELECT has_table_privilege('authenticated', 'public.funds', 'SELECT') AS auth_select,
                    has_any_column_privilege('authenticated', 'public.funds', 'INSERT') AS auth_insert,
                    has_any_column_privilege('authenticated', 'public.funds', 'UPDATE') AS auth_update,
                    has_table_privilege('authenticated', 'public.funds', 'DELETE') AS auth_delete,
                    has_table_privilege('anon', 'public.funds', 'SELECT') AS anon_select,
                    has_table_privilege('tenant_guard', 'public.funds', 'DELETE') AS tg_delete,
                    has_column_privilege('tenant_guard', 'public.funds', 'legal_entity_id', 'UPDATE') AS tg_upd_entity,
                    has_column_privilege('tenant_guard', 'public.funds', 'system_purpose', 'UPDATE') AS tg_upd_sys,
                    has_column_privilege('tenant_guard', 'public.funds', 'fund_kind', 'UPDATE') AS tg_upd_kind,
                    has_column_privilege('tenant_guard', 'public.funds', 'missionary_id', 'UPDATE') AS tg_upd_worker`,
            )
          ).rows[0],
        );

        expect(privs).toEqual({
          auth_select: true,
          auth_insert: false,
          auth_update: false,
          auth_delete: false,
          anon_select: false,
          tg_delete: false,
          tg_upd_entity: false,
          tg_upd_sys: false,
          tg_upd_kind: false,
          tg_upd_worker: false,
        });
      }));

    it("enforces CHECK and deferrable unique constraints for fund_kind, visibility, restriction_class, and shortcut_rank", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        await role(db, null);
        const workerParty = randomUUID();
        await db.query(
          `INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Worker One')`,
          [workerParty, fx.A.tenant],
        );

        const workerId = readRowId(
          (
            await db.query(
              `INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id) VALUES ($1, $2, $3) RETURNING id`,
              [fx.A.tenant, fx.A.entity, workerParty],
            )
          ).rows[0],
        );

        const invalidStatements: [string, string, unknown[]][] = [
          [
            "organization fund with missionary_id",
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, missionary_id)
             VALUES ($1, $2, 'Bad Org', 'organization', $3)`,
            [fx.A.tenant, fx.A.entity, workerId],
          ],
          [
            "organization fund with system_purpose",
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, system_purpose)
             VALUES ($1, $2, 'Bad Org Fee', 'organization', 'fee_cover')`,
            [fx.A.tenant, fx.A.otherEntity],
          ],
          [
            "shortcut_rank 0",
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, is_active, shortcut_rank)
             VALUES ($1, $2, 'Rank 0', 'organization', true, 0)`,
            [fx.A.tenant, fx.A.entity],
          ],
          [
            "shortcut_rank 7",
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, is_active, shortcut_rank)
             VALUES ($1, $2, 'Rank 7', 'organization', true, 7)`,
            [fx.A.tenant, fx.A.entity],
          ],
          [
            "shortcut_rank on inactive org fund",
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, is_active, shortcut_rank)
             VALUES ($1, $2, 'Closed Pin', 'organization', false, 1)`,
            [fx.A.tenant, fx.A.entity],
          ],
          [
            "shortcut_rank on NULL is_active org fund",
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, is_active, shortcut_rank)
             VALUES ($1, $2, 'Null Active Pin', 'organization', NULL, 1)`,
            [fx.A.tenant, fx.A.entity],
          ],
          [
            "shortcut_rank on non-organization fund",
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, is_active, shortcut_rank)
             VALUES ($1, $2, 'Project Pin', 'project', true, 1)`,
            [fx.A.tenant, fx.A.entity],
          ],
          [
            "listed fee_cover fund",
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, system_purpose, public_visibility)
             VALUES ($1, $2, 'Fee cover', 'system', 'fee_cover', 'listed')`,
            [fx.A.tenant, fx.A.otherEntity],
          ],
          [
            "R4: project fund with missionary_id",
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, missionary_id)
             VALUES ($1, $2, 'Contradictory Missionary', 'project', $3)`,
            [fx.A.tenant, fx.A.entity, workerId],
          ],
          [
            "R4: missionary fund without missionary_id",
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, missionary_id)
             VALUES ($1, $2, 'Orphan Missionary Kind', 'missionary', NULL)`,
            [fx.A.tenant, fx.A.entity],
          ],
          [
            "R4: project fund with system_purpose fee_cover",
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, system_purpose)
             VALUES ($1, $2, 'Contradictory System', 'project', 'fee_cover')`,
            [fx.A.tenant, fx.A.otherEntity],
          ],
          [
            "R4: system fund without system_purpose",
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, system_purpose)
             VALUES ($1, $2, 'Orphan System Kind', 'system', NULL)`,
            [fx.A.tenant, fx.A.entity],
          ],
        ];

        for (const [label, sql, params] of invalidStatements) {
          await db.query("SAVEPOINT invalid_check");
          let code = "";

          try {
            await db.query(sql, params);
          } catch (error) {
            code = readText((isRecord(error) ? error.code : undefined) ?? "");
          } finally {
            await db.query("ROLLBACK TO SAVEPOINT invalid_check");
          }

          expect(code, label).toBe("23514");
        }

        const derivedWorkerFund = readRow(
          (
            await db.query(
              `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id)
             VALUES ($1, $2, 'Derived Worker Fund', $3) RETURNING id, fund_kind`,
              [fx.A.tenant, fx.A.entity, workerId],
            )
          ).rows[0],
        );

        expect(derivedWorkerFund.fund_kind).toBe("missionary");

        const derivedFeeFund = readRow(
          (
            await db.query(
              `INSERT INTO public.funds (tenant_id, legal_entity_id, name, system_purpose)
             VALUES ($1, $2, 'Fee cover', 'fee_cover') RETURNING id, fund_kind`,
              [fx.A.tenant, fx.A.otherEntity],
            )
          ).rows[0],
        );

        expect(derivedFeeFund.fund_kind).toBe("system");

        const derivedZeroGoalFund = readRow(
          (
            await db.query(
              `INSERT INTO public.funds (tenant_id, legal_entity_id, name)
             VALUES ($1, $2, 'Derived Zero Goal') RETURNING id, fund_kind`,
              [fx.A.tenant, fx.A.entity],
            )
          ).rows[0],
        );

        expect(derivedZeroGoalFund.fund_kind).toBe("other");

        const derivedGoalFund = readRow(
          (
            await db.query(
              `INSERT INTO public.funds (tenant_id, legal_entity_id, name, goal_amount)
             VALUES ($1, $2, 'Derived Project', 50000) RETURNING id, fund_kind`,
              [fx.A.tenant, fx.A.entity],
            )
          ).rows[0],
        );

        expect(derivedGoalFund.fund_kind).toBe("project");

        const derivedDatedFund = readRow(
          (
            await db.query(
              `INSERT INTO public.funds (tenant_id, legal_entity_id, name, start_date)
             VALUES ($1, $2, 'Derived Campaign', '2026-06-01') RETURNING id, fund_kind`,
              [fx.A.tenant, fx.A.entity],
            )
          ).rows[0],
        );

        expect(derivedDatedFund.fund_kind).toBe("campaign");

        await db.query("SAVEPOINT deferrable_dup");
        let dupCode = "";

        try {
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, is_active, shortcut_rank)
             VALUES ($1, $2, 'Pin A', 'organization', true, 1),
                    ($1, $2, 'Pin B', 'organization', true, 1)`,
            [fx.A.tenant, fx.A.entity],
          );

          try {
            await db.query(
              "SET CONSTRAINTS public.funds_tenant_shortcut_rank_key IMMEDIATE",
            );
          } catch (error) {
            dupCode = readText(
              (isRecord(error) ? error.code : undefined) ?? "",
            );
          }
        } finally {
          await db.query("ROLLBACK TO SAVEPOINT deferrable_dup");
        }

        expect(dupCode).toBe("23505");
      }));

    it("creates Legal Entity, Fee cover, and hidden unrestricted starter org fund atomically via the single creator and platform.provision_tenant, and rolls back if starter insert fails", () =>
      inTx(db, async () => {
        await role(db, null);

        for (const r of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ]) {
          const can = readRow(
            (
              await db.query(
                `SELECT has_function_privilege($1, 'private.create_legal_entity_with_starter_funds(uuid,text,text,text,text)', 'EXECUTE') AS ok`,
                [r],
              )
            ).rows[0],
          ).ok;

          expect(can, r).toBe(false);
        }

        const fx = await seedTwoTenants(db);

        const created = readRow(
          (
            await db.query(
              `SELECT * FROM private.create_legal_entity_with_starter_funds($1, 'Second Branch', 'US', 'usd', 'Second Branch Legal Inc.')`,
              [fx.A.tenant],
            )
          ).rows[0],
        );

        expect(created.legal_entity_id).toBeTruthy();
        expect(created.fee_cover_fund_id).toBeTruthy();
        expect(created.starter_fund_id).toBeTruthy();
        expect(created.starter_fund_id).not.toBe(created.fee_cover_fund_id);

        const entityFunds = (
          await db.query(
            `SELECT id, name, currency, system_purpose, fund_kind, public_visibility, restriction_class, is_active, shortcut_rank
               FROM public.funds
              WHERE tenant_id = $1 AND legal_entity_id = $2
              ORDER BY fund_kind`,
            [fx.A.tenant, created.legal_entity_id],
          )
        ).rows;

        expect(entityFunds).toEqual([
          {
            id: created.starter_fund_id,
            name: "General Fund",
            currency: "usd",
            system_purpose: null,
            fund_kind: "organization",
            public_visibility: "hidden",
            restriction_class: "unrestricted",
            is_active: true,
            shortcut_rank: null,
          },
          {
            id: created.fee_cover_fund_id,
            name: "Fee cover",
            currency: "usd",
            system_purpose: "fee_cover",
            fund_kind: "system",
            public_visibility: "hidden",
            restriction_class: "unrestricted",
            is_active: true,
            shortcut_rank: null,
          },
        ]);

        const opUser = randomUUID();
        await db.query("INSERT INTO auth.users (id) VALUES ($1)", [opUser]);
        await db.query(
          `INSERT INTO authz.platform_operators (user_id, added_by, reason)
           VALUES ($1, 'wp8d-test', 'WP8d provisioning check')`,
          [opUser],
        );
        await db.query("SAVEPOINT prov_call");
        const slug = `wp8d-prov-${randomUUID().slice(0, 8)}`;
        const key = `wp8d-key-${randomUUID()}`;
        await db.query(
          `SELECT pg_catalog.set_config('request.jwt.claims', $1, true)`,
          [JSON.stringify({ sub: opUser, aal: "aal2" })],
        );
        await db.query("SET LOCAL ROLE authenticated");

        const prov = readCommand(
          (
            await db.query(
              "SELECT public.provision_tenant($1, $2, $3, $4, 'development', 'WP8d starter fund check') AS r",
              [key, "Provisioned Ministry", slug, `admin-${slug}@example.test`],
            )
          ).rows[0],
        );

        await role(db, null);
        expect(prov.created).toBe(true);
        expect(prov.starter_fund_id).toBeTruthy();
        expect(prov.starter_fund_id).not.toBe(prov.fund_id);

        const auditDetails = readRow(
          readRow(
            (
              await db.query(
                `SELECT details FROM public.audit_logs
              WHERE tenant_id = $1 AND action = 'tenant_provisioned'`,
                [prov.tenant_id],
              )
            ).rows[0],
          ).details,
        );

        expect(auditDetails.starter_fund_id).toBe(prov.starter_fund_id);
        expect(auditDetails.fund_id).toBe(prov.fund_id);

        const provStarter = readRow(
          (
            await db.query(
              `SELECT id, name, fund_kind, public_visibility, restriction_class, is_active, shortcut_rank
               FROM public.funds
              WHERE tenant_id = $1 AND id = $2`,
              [prov.tenant_id, prov.starter_fund_id],
            )
          ).rows[0],
        );

        expect(provStarter).toEqual({
          id: prov.starter_fund_id,
          name: "General Fund",
          fund_kind: "organization",
          public_visibility: "hidden",
          restriction_class: "unrestricted",
          is_active: true,
          shortcut_rank: null,
        });

        await db.query(
          `CREATE FUNCTION pg_temp.fail_starter_org_fund() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN
             IF NEW.fund_kind = 'organization' THEN
               RAISE EXCEPTION 'planted_starter_failure' USING ERRCODE = 'P0001';
             END IF;
             RETURN NEW;
           END;
           $$;
           CREATE TRIGGER wp8d_planted_fail_starter
             BEFORE INSERT ON public.funds
             FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_starter_org_fund();`,
        );

        const entitiesBefore = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.legal_entities WHERE tenant_id = $1",
                [fx.A.tenant],
              )
            ).rows[0],
          ).n,
        );

        await db.query("SAVEPOINT atomic_fail");
        let failedMessage = "";

        try {
          await db.query(
            `SELECT * FROM private.create_legal_entity_with_starter_funds($1, 'Should Rollback', 'US', 'usd', 'Should Rollback Inc.')`,
            [fx.A.tenant],
          );
        } catch (error) {
          failedMessage = readText(readRow(error).message);
        } finally {
          await db.query("ROLLBACK TO SAVEPOINT atomic_fail");
        }

        expect(failedMessage).toContain("planted_starter_failure");

        const entitiesAfter = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.legal_entities WHERE tenant_id = $1",
                [fx.A.tenant],
              )
            ).rows[0],
          ).n,
        );

        expect(entitiesAfter).toBe(entitiesBefore);
      }));

    it("keeps field_policies consistent: funds.name contact donor/public v--, funds.description care MC-only, public_note public donor/public v--", () =>
      inTx(db, async () => {
        await role(db, null);

        const rows = (
          await db.query<{
            field_key: string;
            surface: string;
            visible: boolean;
            editable: boolean;
            exportable: boolean;
            category: string;
          }>(
            `SELECT field_key, surface, visible, editable, exportable, sensitivity_category::text AS category
               FROM public.field_policies
              WHERE record_type = 'funds'
                AND tenant_id IS NULL
                AND field_key = ANY($1::text[])
              ORDER BY field_key, surface`,
            [
              [
                "description",
                "fund_kind",
                "name",
                "public_note",
                "public_visibility",
                "restriction_class",
                "shortcut_rank",
              ],
            ],
          )
        ).rows;

        const byKey = (key: string) =>
          Object.fromEntries(
            rows
              .filter((r) => r.field_key === key)
              .map((r) => [
                r.surface,
                `${r.category}:${r.visible ? "v" : "-"}${r.editable ? "e" : "-"}${r.exportable ? "x" : "-"}`,
              ]),
          );

        expect(byKey("name")).toEqual({
          donor: "contact:v--",
          export: "contact:---",
          mission_control: "contact:ve-",
          missionary: "contact:---",
          public: "contact:v--",
        });
        expect(byKey("description")).toEqual({
          donor: "care:---",
          export: "care:---",
          mission_control: "care:ve-",
          missionary: "care:---",
          public: "care:---",
        });
        expect(byKey("public_note")).toEqual({
          donor: "public:v--",
          export: "public:---",
          mission_control: "public:ve-",
          missionary: "public:---",
          public: "public:v--",
        });
        expect(byKey("fund_kind")).toEqual({
          donor: "internal:---",
          export: "internal:---",
          mission_control: "internal:v--",
          missionary: "internal:---",
          public: "internal:---",
        });
        expect(byKey("public_visibility")).toEqual({
          donor: "internal:---",
          export: "internal:---",
          mission_control: "internal:ve-",
          missionary: "internal:---",
          public: "internal:---",
        });
        expect(byKey("restriction_class")).toEqual({
          donor: "financial:---",
          export: "financial:---",
          mission_control: "financial:ve-",
          missionary: "financial:---",
          public: "financial:---",
        });
        expect(byKey("shortcut_rank")).toEqual({
          donor: "internal:---",
          export: "internal:---",
          mission_control: "internal:ve-",
          missionary: "internal:---",
          public: "internal:---",
        });
      }));

    it("backfill is idempotent and seeded stack matches backfilled stack row for row, with zero existing rows turned into organization-level funds", () =>
      inTx(db, async () => {
        await role(db, null);
        const seedSql = readFileSync(SEED_PATH, "utf-8");
        const m1Sql = readFileSync(M1_PATH, "utf-8");
        expect(seedSql).toContain(":starter_org_fund");
        expect(m1Sql).toContain(":starter_org_fund");

        const seededRows = readRows(
          (
            await db.query(
              `SELECT id, tenant_id, legal_entity_id, name, currency, system_purpose,
                    missionary_id, is_active, fund_kind, public_visibility,
                    restriction_class, public_note, shortcut_rank
               FROM public.funds
              WHERE tenant_id IN (
                '00000000-0000-0000-0000-000000000001'::uuid,
                '00000000-0000-0000-0000-000000000002'::uuid
              )
              ORDER BY tenant_id, fund_kind, id`,
            )
          ).rows,
        );

        const fx = await seedTwoTenants(db);

        const existingProject = readRowId(
          (
            await db.query(
              `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, public_visibility, restriction_class, is_active)
             VALUES ($1, $2, 'Legacy Project', 'project', 'direct_link_only', 'unrestricted', true)
             RETURNING id`,
              [fx.A.tenant, fx.A.entity],
            )
          ).rows[0],
        );

        const runBackfill = () =>
          db.query(
            `INSERT INTO public.funds (
               id, tenant_id, legal_entity_id, name, currency,
               fund_kind, public_visibility, restriction_class, is_active
             )
             SELECT pg_catalog.md5(le.id::TEXT || ':starter_org_fund')::UUID,
                    le.tenant_id, le.id, 'General Fund', le.currency,
                    'organization', 'hidden', 'unrestricted', true
               FROM public.legal_entities AS le
              WHERE le.tenant_id = $1
                AND NOT EXISTS (
                  SELECT 1 FROM public.funds AS f
                   WHERE f.tenant_id = le.tenant_id
                     AND f.legal_entity_id = le.id
                     AND f.fund_kind = 'organization'
                )
             ON CONFLICT (id) DO NOTHING`,
            [fx.A.tenant],
          );

        await runBackfill();

        const afterFirst = (
          await db.query(
            `SELECT id, legal_entity_id, name, fund_kind, public_visibility, restriction_class, is_active
               FROM public.funds
              WHERE tenant_id = $1 AND fund_kind = 'organization'
              ORDER BY legal_entity_id`,
            [fx.A.tenant],
          )
        ).rows;

        expect(afterFirst).toHaveLength(2);

        for (const row of afterFirst) {
          expect(row).toMatchObject({
            name: "General Fund",
            fund_kind: "organization",
            public_visibility: "hidden",
            restriction_class: "unrestricted",
            is_active: true,
          });
        }

        await runBackfill();

        const afterSecond = readInteger(
          readRow(
            (
              await db.query(
                `SELECT count(*)::int AS n FROM public.funds
              WHERE tenant_id = $1 AND fund_kind = 'organization'`,
                [fx.A.tenant],
              )
            ).rows[0],
          ).n,
        );

        expect(afterSecond).toBe(2);

        const legacyAfter = readRow(
          (
            await db.query(
              "SELECT fund_kind, public_visibility, restriction_class FROM public.funds WHERE id = $1",
              [existingProject],
            )
          ).rows[0],
        );

        expect(legacyAfter).toEqual({
          fund_kind: "project",
          public_visibility: "direct_link_only",
          restriction_class: "unrestricted",
        });

        if (seededRows.length === 0) {
          return;
        }

        const seededStarters = seededRows.filter(
          (r) => r.fund_kind === "organization",
        );

        const seededMissionary = seededRows.filter(
          (r) => r.missionary_id !== null,
        );

        const seededFee = seededRows.filter(
          (r) => r.system_purpose === "fee_cover",
        );

        expect(seededStarters).toHaveLength(2);
        expect(seededMissionary).toHaveLength(8);
        expect(seededFee).toHaveLength(2);

        for (const s of seededStarters) {
          expect(s).toMatchObject({
            name: "General Fund",
            fund_kind: "organization",
            public_visibility: "hidden",
            restriction_class: "unrestricted",
            is_active: true,
            shortcut_rank: null,
            public_note: null,
          });
        }

        for (const m of seededMissionary) {
          expect(m).toMatchObject({
            fund_kind: "missionary",
            public_visibility: "direct_link_only",
            restriction_class: "unrestricted",
          });
        }

        for (const f of seededFee) {
          expect(f).toMatchObject({
            fund_kind: "system",
            public_visibility: "hidden",
            restriction_class: "unrestricted",
          });
        }
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8d PR 1: upgrade on copied seeded rows preserves checkout acceptance and matches freshly seeded stack row for row (real stack)",
  () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const upgradeDbName = `wp8d_upg_${suffix}`;
    const seededDbName = `wp8d_seed_${suffix}`;
    const admin = new Client({ connectionString: ADMIN_URL });
    const migDir = path.resolve(process.cwd(), "supabase/migrations");

    const bootstrapFile = path.resolve(
      process.cwd(),
      "scripts/sql/supabase-compat-bootstrap.sql",
    );

    const psqlBin = process.env.PSQL_BIN?.trim() || "psql";

    const dbUrlFor = (name: string) => {
      const parsed = new URL(ADMIN_URL);
      parsed.pathname = `/${name}`;

      return parsed.href;
    };

    const runBatch = (
      targetUrl: string,
      files: string[],
      singleTransaction = false,
    ) => {
      if (files.length === 0) {
        return;
      }

      const { connection, env } = psqlConnection(targetUrl);

      const args = [
        connection,
        "-X",
        "-q",
        "-v",
        "ON_ERROR_STOP=1",
        ...(singleTransaction ? ["--single-transaction"] : []),
      ];

      for (const filePath of files) {
        args.push("-f", filePath);
      }

      const res = spawnSync(psqlBin, args, {
        encoding: "utf-8",
        env,
        timeout: 180_000,
      });

      if (res.status !== 0) {
        throw new Error(
          `psql batch failed (${files.length} files, first=${path.basename(must(files[0]))}): ${res.stderr || res.stdout}`,
        );
      }
    };

    const runMigrations = (targetUrl: string, files: string[]) => {
      const foundationIdx = files.findIndex((f) =>
        f.endsWith("/20260214090000_foundation_1_schema.sql"),
      );

      if (foundationIdx === -1) {
        runBatch(targetUrl, files);

        return;
      }

      runBatch(targetUrl, files.slice(0, foundationIdx));
      const foundation = files[foundationIdx];
      assert.isDefined(foundation);
      runBatch(targetUrl, [foundation], true);
      runBatch(targetUrl, files.slice(foundationIdx + 1));
    };

    beforeAll(() => admin.connect());

    afterAll(async () => {
      const cleanupErrors: Error[] = [];

      try {
        for (const name of [upgradeDbName, seededDbName]) {
          try {
            await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
          } catch (error) {
            cleanupErrors.push(
              error instanceof Error ? error : new Error(String(error)),
            );
          }
        }
      } finally {
        await admin.end();
      }

      if (cleanupErrors.length > 0) {
        throw new Error(
          `Cleanup failed: ${cleanupErrors.map((e) => e.message).join("; ")}`,
        );
      }
    });

    it("upgrades pre-WP8d seeded rows with zero errors, keeps every pre-migration checkout-eligible fund accepted, turns zero existing rows into organization funds, and matches a freshly seeded stack row for row", async () => {
      const allMigrations = readdirSync(migDir)
        .filter((f) => /^\d{14}_.+\.sql$/.test(f))
        .sort();

      const wp8dIndex = allMigrations.findIndex((f) =>
        f.startsWith("20261203010000_"),
      );

      const wp8dEndIndex = allMigrations.findIndex((f) =>
        f.startsWith("20261203010100_"),
      );

      expect(wp8dIndex).toBeGreaterThan(0);
      expect(wp8dEndIndex).toBe(wp8dIndex + 1);
      const beforeWp8d = allMigrations.slice(0, wp8dIndex);
      const fromWp8d = allMigrations.slice(wp8dIndex, wp8dEndIndex + 1);
      const migrationsThroughWp8d = allMigrations.slice(0, wp8dEndIndex + 1);

      await admin.query(`CREATE DATABASE ${upgradeDbName}`);
      await admin.query(`CREATE DATABASE ${seededDbName}`);
      const upgUrl = dbUrlFor(upgradeDbName);
      const seedUrl = dbUrlFor(seededDbName);

      runMigrations(upgUrl, [
        bootstrapFile,
        ...beforeWp8d.map((f) => path.join(migDir, f)),
      ]);

      const upgClient = new Client({ connectionString: upgUrl });
      await upgClient.connect();

      try {
        const demoTenant = "00000000-0000-0000-0000-000000000001";
        const secondTenant = "00000000-0000-0000-0000-000000000002";
        await upgClient.query(
          `INSERT INTO public.tenants (id, name, slug) VALUES
             ($1, 'Demo Org', 'demo-org-upg'),
             ($2, 'Second Org', 'second-org-upg')
           ON CONFLICT (id) DO NOTHING`,
          [demoTenant, secondTenant],
        );
        await upgClient.query("DELETE FROM public.funds");
        await upgClient.query("DELETE FROM public.legal_entities");
        await upgClient.query(
          `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
           SELECT md5(id::text || ':legal')::uuid, id, name, 'US', 'usd', name FROM public.tenants`,
        );
        await upgClient.query(
          `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, system_purpose)
           SELECT md5(tenant_id::text || ':fee')::uuid, tenant_id, id, 'Fee cover', 'fee_cover'
             FROM public.legal_entities`,
        );
        await upgClient.query(
          `INSERT INTO public.parties (id, tenant_id, display_name)
           SELECT ('22000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid, $1, format('Field Team %s', gs)
             FROM generate_series(1, 6) AS gs`,
          [demoTenant],
        );

        const demoLegal = readRowId(
          (
            await upgClient.query(
              "SELECT md5($1::text || ':legal')::uuid AS id",
              [demoTenant],
            )
          ).rows[0],
        );

        await upgClient.query(
          `INSERT INTO public.missionaries (id, tenant_id, legal_entity_id, party_id)
           SELECT ('20000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
                  $1::uuid,
                  $2::uuid,
                  ('22000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid
             FROM generate_series(1, 6) AS gs`,
          [demoTenant, demoLegal],
        );
        await upgClient.query(
          `WITH names AS (
             SELECT gs,
                    ('40000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid AS id,
                    (ARRAY['Nairobi Water Wells','Literacy Kits','Mobile Health Clinics','Refugee Winter Relief','Church Leadership Residency','Youth Mentorship Labs','Family Food Security','Future Innovation Lab'])[gs] AS name
               FROM generate_series(1, 8) AS gs
           )
           INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, currency, missionary_id, is_active, start_date, end_date)
           SELECT id, $1::uuid, $2::uuid, name, 'usd',
                  ('20000000-0000-0000-0000-' || lpad((((gs - 1) % 6) + 1)::text, 12, '0'))::uuid,
                  (gs <> 2),
                  (date '2025-11-01' + ((gs - 1) * interval '7 days'))::date,
                  CASE WHEN gs IN (2, 8) THEN NULL ELSE (date '2026-07-01' + ((gs - 1) * interval '10 days'))::date END
             FROM names`,
          [demoTenant, demoLegal],
        );
        const legacyProjectId = "40000000-0000-0000-0000-000000000099";
        const legacyZeroGoalId = "40000000-0000-0000-0000-000000000098";
        const legacyCampaignId = "40000000-0000-0000-0000-000000000097";
        await upgClient.query(
          `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, currency, goal_amount, is_active)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'Legacy Clinic Build', 'usd', 50000, true)`,
          [legacyProjectId, demoTenant, demoLegal],
        );
        await upgClient.query(
          `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, currency, goal_amount, is_active)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'Legacy Zero Goal Fund', 'usd', 0, true)`,
          [legacyZeroGoalId, demoTenant, demoLegal],
        );
        await upgClient.query(
          `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, currency, start_date, is_active)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'Legacy Spring Appeal', 'usd', '2026-03-01', true)`,
          [legacyCampaignId, demoTenant, demoLegal],
        );

        const baseRows = (
          await upgClient.query<{
            id: string;
            name: string;
            missionary_id: string | null;
            goal_amount: number | null;
            start_date: string | null;
            end_date: string | null;
            system_purpose: string | null;
          }>(
            `SELECT id, name, missionary_id, goal_amount::int AS goal_amount,
                    start_date::text AS start_date, end_date::text AS end_date,
                    system_purpose
               FROM public.funds
              ORDER BY id`,
          )
        ).rows;

        const baseLabels = Object.fromEntries(
          baseRows.map((row) => [row.id, baseDeriveFundType(row)]),
        );

        const siteId = readRowId(
          (
            await upgClient.query(
              `INSERT INTO public.sites (tenant_id, name, is_default, status)
             VALUES ($1::uuid, 'Demo Upgrade Site', false, 'active') RETURNING id`,
              [demoTenant],
            )
          ).rows[0],
        );

        await upgClient.query(
          `INSERT INTO public.site_domains (host, tenant_id, site_id, surfaces, expected_project,
             control_proved_at, attached_at, routing_proved_at, https_proved_at, sign_in_ready_at, activation_proved_at)
           VALUES ('upg-check.give.example.test', $1::uuid, $2::uuid, ARRAY['website'], 'donor', now(), now(), now(), now(), now(), now())`,
          [demoTenant, siteId],
        );
        const intentId = randomUUID();
        await upgClient.query(
          `INSERT INTO public.payment_onboarding_intents
             (id, tenant_id, legal_entity_id, livemode, version, status, reason, created_by, assignment_id,
              provider_account_id, confirmed_at, confirmed_by_event)
           VALUES ($1::uuid, $2::uuid, $3::uuid, false, 1, 'confirmed', 'upg test',
                   gen_random_uuid(), gen_random_uuid(), 'acct_upg1', now(), 'evt_upg1')`,
          [intentId, demoTenant, demoLegal],
        );
        await upgClient.query(
          `INSERT INTO public.payment_provider_accounts
             (tenant_id, legal_entity_id, provider_account_id, livemode, onboarding_intent_id, confirmed_at)
           VALUES ($1::uuid, $2::uuid, 'acct_upg1', false, $3::uuid, now())`,
          [demoTenant, demoLegal, intentId],
        );
        await upgClient.query(
          `INSERT INTO public.payment_account_bindings
             (tenant_id, legal_entity_id, version, status, provider_account_ref, livemode,
              onboarding_intent_id, activated_at)
           VALUES ($1::uuid, $2::uuid, 1, 'active', 'acct_upg1', false, $3::uuid, now())`,
          [demoTenant, demoLegal, intentId],
        );

        const preIds = (
          await upgClient.query(
            `SELECT id FROM public.funds WHERE tenant_id = $1 ORDER BY id`,
            [demoTenant],
          )
        ).rows.map((r: { id: string }) => r.id);

        const acceptedBefore: string[] = [];

        for (const fundId of preIds) {
          const rows = (
            await upgClient.query(
              `SELECT connected_account_id FROM public.checkout_giving_config(
                 'upg-check.give.example.test',
                 jsonb_build_array(jsonb_build_object('fund_id', $1::text)),
                 'website',
                 NULL
               )`,
              [fundId],
            )
          ).rows;

          if (rows.length === 1) {
            acceptedBefore.push(fundId);
          }
        }

        expect(acceptedBefore).toHaveLength(10);

        runMigrations(upgUrl, [M1_PATH]);

        const betweenM1AndM2 = (
          await upgClient.query<{ org_funds: number; hidden_non_fee: number }>(
            `SELECT count(*) FILTER (WHERE fund_kind = 'organization')::int AS org_funds,
                    count(*) FILTER (WHERE public_visibility = 'hidden' AND system_purpose IS DISTINCT FROM 'fee_cover')::int AS hidden_non_fee
               FROM public.funds`,
          )
        ).rows[0];

        expect(
          betweenM1AndM2,
          "A2: after M1 alone, zero starter org funds and zero hidden non-fee funds exist",
        ).toEqual({ org_funds: 0, hidden_non_fee: 0 });

        const provDefAfterM1 = readText(
          readRow(
            (
              await upgClient.query(
                "SELECT pg_get_functiondef('platform.provision_tenant(text,text,text,text,text,text)'::regprocedure) AS def",
              )
            ).rows[0],
          ).def,
        );

        expect(
          provDefAfterM1,
          "A2: platform.provision_tenant does not create starter org funds until M2 installs visibility checks",
        ).not.toContain("create_legal_entity_with_starter_funds");

        runMigrations(
          upgUrl,
          fromWp8d
            .filter((f) => f !== "20261203010000_wp8d_1_org_funds_schema.sql")
            .map((f) => path.join(migDir, f)),
        );

        const acceptedAfter: string[] = [];

        for (const fundId of preIds) {
          const rows = (
            await upgClient.query(
              `SELECT connected_account_id FROM public.checkout_giving_config(
                 'upg-check.give.example.test',
                 jsonb_build_array(jsonb_build_object('fund_id', $1::text)),
                 'website',
                 NULL
               )`,
              [fundId],
            )
          ).rows;

          if (rows.length === 1) {
            acceptedAfter.push(fundId);
          }
        }

        expect(acceptedAfter).toEqual(acceptedBefore);

        const afterRows = (
          await upgClient.query<{
            id: string;
            name: string;
            missionary_id: string | null;
            goal_amount: number | null;
            start_date: string | null;
            end_date: string | null;
            system_purpose: string | null;
            fund_kind: string;
            public_visibility: string;
            restriction_class: string;
          }>(
            `SELECT id, name, missionary_id, goal_amount::int AS goal_amount,
                    start_date::text AS start_date, end_date::text AS end_date,
                    system_purpose, fund_kind, public_visibility, restriction_class
               FROM public.funds
              WHERE id = ANY($1::uuid[])
              ORDER BY id`,
            [baseRows.map((r) => r.id)],
          )
        ).rows;

        for (const row of afterRows) {
          expect(row.fund_kind, row.name).not.toBe("organization");
          expect(deriveFundType(row), row.name).toBe(baseLabels[row.id]);
        }

        const legacyZeroGoalRow = afterRows.find(
          (r) => r.id === legacyZeroGoalId,
        );

        expect(legacyZeroGoalRow).toMatchObject({
          fund_kind: "other",
          public_visibility: "direct_link_only",
          restriction_class: "unrestricted",
        });
        assert.isDefined(legacyZeroGoalRow);
        expect(deriveFundType(legacyZeroGoalRow)).toBe("general");

        const legacyProjectRow = afterRows.find(
          (r) => r.id === legacyProjectId,
        );

        expect(legacyProjectRow).toMatchObject({
          fund_kind: "project",
          public_visibility: "direct_link_only",
          restriction_class: "unrestricted",
        });
        assert.isDefined(legacyProjectRow);
        expect(deriveFundType(legacyProjectRow)).toBe("project");

        const legacyCampaignRow = afterRows.find(
          (r) => r.id === legacyCampaignId,
        );

        expect(legacyCampaignRow).toMatchObject({
          fund_kind: "campaign",
          public_visibility: "direct_link_only",
          restriction_class: "unrestricted",
        });
        assert.isDefined(legacyCampaignRow);
        expect(deriveFundType(legacyCampaignRow)).toBe("campaign");

        await upgClient.query(
          "DELETE FROM public.funds WHERE id = ANY($1::uuid[])",
          [[legacyProjectId, legacyZeroGoalId, legacyCampaignId]],
        );

        const backfilledRows = (
          await upgClient.query(
            `SELECT id, tenant_id, legal_entity_id, name, currency, system_purpose,
                    missionary_id, is_active, fund_kind, public_visibility,
                    restriction_class, public_note, shortcut_rank
               FROM public.funds
              ORDER BY tenant_id, id`,
          )
        ).rows;

        runMigrations(seedUrl, [
          bootstrapFile,
          ...migrationsThroughWp8d.map((f) => path.join(migDir, f)),
          SEED_PATH,
        ]);

        const seedClient = new Client({ connectionString: seedUrl });
        await seedClient.connect();

        try {
          const freshlySeededRows = (
            await seedClient.query(
              `SELECT id, tenant_id, legal_entity_id, name, currency, system_purpose,
                      missionary_id, is_active, fund_kind, public_visibility,
                      restriction_class, public_note, shortcut_rank
                 FROM public.funds
                ORDER BY tenant_id, id`,
            )
          ).rows;

          expect(freshlySeededRows).toEqual(backfilledRows);
          expect(freshlySeededRows).toHaveLength(12);
        } finally {
          await seedClient.end();
        }
      } finally {
        await upgClient.end();
      }
    }, 180_000);
  },
);

describe("AL-2681 WP8d PR 1 (A7 + A5 + D1 + D2 + D3): standalone rollback script and migrations have NOWAIT locks, ON_ERROR_STOP, ledger deletion, and valid CMS residue query columns", () => {
  it("ships rollback_20261203010100_wp8d_1_org_funds.sql with ON_ERROR_STOP, NOWAIT locks, no \\lines placeholder, single BEGIN/COMMIT, and Web Studio query columns matching the pinned CMS baseline migration", () => {
    expect(existsSync(ROLLBACK_PATH)).toBe(true);
    const rollbackSql = readFileSync(ROLLBACK_PATH, "utf-8");
    expect(rollbackSql).toMatch(/^\\set\s+ON_ERROR_STOP\s+on\b/m);
    expect(rollbackSql).not.toMatch(/\\lines\b/);
    expect(rollbackSql.match(/^\s*BEGIN;\s*$/gim) ?? []).toHaveLength(1);
    expect(rollbackSql.match(/^\s*COMMIT;\s*$/gim) ?? []).toHaveLength(1);
    expect(rollbackSql).toMatch(
      /LOCK\s+TABLE\s+public\.funds\s+IN\s+ACCESS\s+EXCLUSIVE\s+MODE\s+NOWAIT/i,
    );
    expect(rollbackSql).toContain("cms.pages");
    expect(rollbackSql).toContain("cms._pages_v");
    expect(rollbackSql).toContain("schema_migrations");

    const cmsSql = readFileSync(CMS_BASELINE_PATH, "utf-8");

    const extractCmsTableCols = (table: string) => {
      const m = new RegExp(
        `CREATE TABLE "cms"\\."${table}" \\(([\\s\\S]*?)\\);`,
      ).exec(cmsSql);

      expect(m, `cms.${table} DDL found`).toBeTruthy();

      return new Set(
        [...must(must(m)[1]).matchAll(/^\s+"([a-z0-9_]+)"\s+/gm)].map((c) =>
          must(c[1]),
        ),
      );
    };

    const cmsPagesCols = extractCmsTableCols("pages");
    const cmsPagesVCols = extractCmsTableCols("_pages_v");

    const checkCmsQueryColumns = (label: string, text: string) => {
      const pCols = [...text.matchAll(/\bp\.([a-z0-9_]+)\b/g)].map((m) =>
        must(m[1]),
      );

      const vCols = [...text.matchAll(/\bv\.([a-z0-9_]+)\b/g)].map((m) =>
        must(m[1]),
      );

      expect(
        pCols.length,
        `${label} references cms.pages columns`,
      ).toBeGreaterThan(0);
      expect(
        vCols.length,
        `${label} references cms._pages_v columns`,
      ).toBeGreaterThan(0);

      for (const col of pCols) {
        expect(
          cmsPagesCols.has(col),
          `${label}: cms.pages.${col} exists in clean baseline`,
        ).toBe(true);
      }

      for (const col of vCols) {
        expect(
          cmsPagesVCols.has(col),
          `${label}: cms._pages_v.${col} exists in clean baseline`,
        ).toBe(true);
      }
    };

    const m1Sql = readFileSync(M1_PATH, "utf-8");
    const m2Sql = readFileSync(M2_PATH, "utf-8");

    const cmsSectionOf = (src: string) => {
      const idx = src.indexOf("SELECT 'cms.pages'");
      expect(idx).toBeGreaterThan(-1);

      return src.slice(idx, src.indexOf(";", idx));
    };

    checkCmsQueryColumns("M1", cmsSectionOf(m1Sql));
    checkCmsQueryColumns("rollback", cmsSectionOf(rollbackSql));

    for (const [name, text] of [
      ["M1", m1Sql],
      ["M2", m2Sql],
    ] as const) {
      expect(text, name).not.toMatch(/\\lines\b/);
      expect(text, name).toContain(
        "rollback_20261203010100_wp8d_1_org_funds.sql",
      );
      expect(text, `${name} takes NOWAIT locks`).toMatch(/\bNOWAIT\b/);
      expect(text, `${name} handles lock_not_available`).toContain(
        "lock_not_available",
      );
      expect(text, `${name} reports 55P03 when busy`).toContain("55P03");
      expect(text, `${name} emits retry notice`).toContain("wp8d_1_lock_retry");
    }

    expect(rollbackSql).toContain("lock_not_available");
    expect(rollbackSql).toContain("55P03");
    expect(rollbackSql).toContain("wp8d_1_lock_retry");

    expect(m1Sql, "H4(a): M1 locks field_policies EXCLUSIVE NOWAIT").toMatch(
      /LOCK\s+TABLE\s+public\.field_policies\s+IN\s+EXCLUSIVE\s+MODE\s+NOWAIT/i,
    );
    expect(m2Sql, "H4(b): M2 locks currency_metadata EXCLUSIVE NOWAIT").toMatch(
      /LOCK\s+TABLE\s+public\.currency_metadata\s+IN\s+EXCLUSIVE\s+MODE\s+NOWAIT/i,
    );
    expect(m2Sql, "H4(c): M2 locks missionaries ROW SHARE NOWAIT").toMatch(
      /LOCK\s+TABLE\s+public\.missionaries\s+IN\s+ROW\s+SHARE\s+MODE\s+NOWAIT/i,
    );

    for (const tbl of [
      "public.site_domains",
      "public.sites",
      "public.donor_portal_hosts",
      "public.payment_account_bindings",
    ]) {
      const re = new RegExp(
        `LOCK\\s+TABLE\\s+${tbl.replace(".", "\\.")}\\s+IN\\s+ACCESS\\s+SHARE\\s+MODE\\s+NOWAIT`,
        "i",
      );

      expect(m2Sql, `H4(c): M2 locks ${tbl} ACCESS SHARE NOWAIT`).toMatch(re);
      expect(
        rollbackSql,
        `H4(c): Down locks ${tbl} ACCESS SHARE NOWAIT`,
      ).toMatch(re);
    }

    expect(
      rollbackSql,
      "H4(c): Down locks missionaries ACCESS SHARE NOWAIT",
    ).toMatch(
      /LOCK\s+TABLE\s+public\.missionaries\s+IN\s+ACCESS\s+SHARE\s+MODE\s+NOWAIT/i,
    );
    expect(
      m2Sql,
      "T10: M2 locks contribution_adjustments SHARE ROW EXCLUSIVE NOWAIT before creating its trigger",
    ).toMatch(
      /LOCK\s+TABLE\s+public\.contribution_adjustments\s+IN\s+SHARE\s+ROW\s+EXCLUSIVE\s+MODE\s+NOWAIT/i,
    );
    expect(
      rollbackSql,
      "T9 + T10: Down locks contribution_adjustments ACCESS EXCLUSIVE NOWAIT before its guard and the trigger's drop",
    ).toMatch(
      /LOCK\s+TABLE\s+public\.contribution_adjustments\s+IN\s+ACCESS\s+EXCLUSIVE\s+MODE\s+NOWAIT/i,
    );

    const downLockBlock = rollbackSql.slice(
      rollbackSql.indexOf("DO $locks$"),
      rollbackSql.indexOf("$locks$;"),
    );

    for (const tbl of ["public.publish_intents", "public.site_releases"]) {
      expect(
        downLockBlock,
        `P1: Down locks ${tbl} SHARE NOWAIT in its one acquisition block, so no Publish row is written between its check and COMMIT`,
      ).toMatch(
        new RegExp(
          `LOCK\\s+TABLE\\s+${tbl.replace(".", "\\.")}\\s+IN\\s+SHARE\\s+MODE\\s+NOWAIT`,
          "i",
        ),
      );
    }
  });
});

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8d PR 1 (A7): standalone rollback refuses once used, restores all six replaced functions and privileges identically to pre-Up in one transaction, and lets Up re-apply cleanly (real stack)",
  () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const downDbName = `wp8d_down_${suffix}`;
    const admin = new Client({ connectionString: ADMIN_URL });

    const bootstrapFile = path.resolve(
      process.cwd(),
      "scripts/sql/supabase-compat-bootstrap.sql",
    );

    const psqlBin = process.env.PSQL_BIN?.trim() || "psql";

    const dbUrlFor = (name: string) => {
      const parsed = new URL(ADMIN_URL);
      parsed.pathname = `/${name}`;

      return parsed.href;
    };

    const runBatch = (
      targetUrl: string,
      files: string[],
      singleTransaction = false,
    ) => {
      if (files.length === 0) {
        return;
      }

      const { connection, env } = psqlConnection(targetUrl);

      const args = [
        connection,
        "-X",
        "-q",
        "-v",
        "ON_ERROR_STOP=1",
        ...(singleTransaction ? ["--single-transaction"] : []),
      ];

      for (const filePath of files) {
        args.push("-f", filePath);
      }

      const res = spawnSync(psqlBin, args, {
        encoding: "utf-8",
        env,
        timeout: 180_000,
      });

      if (res.status !== 0) {
        throw new Error(
          `psql batch failed (${files.length} files, first=${path.basename(must(files[0]))}): ${res.stderr || res.stdout}`,
        );
      }
    };

    const runMigrations = (targetUrl: string, files: string[]) => {
      const foundationIdx = files.findIndex((f) =>
        f.endsWith("/20260214090000_foundation_1_schema.sql"),
      );

      if (foundationIdx === -1) {
        runBatch(targetUrl, files);

        return;
      }

      runBatch(targetUrl, files.slice(0, foundationIdx));
      const foundation = files[foundationIdx];
      assert.isDefined(foundation);
      runBatch(targetUrl, [foundation], true);
      runBatch(targetUrl, files.slice(foundationIdx + 1));
    };

    beforeAll(() => admin.connect());

    afterAll(async () => {
      let cleanupError: Error | null = null;

      try {
        await admin.query(`DROP DATABASE IF EXISTS ${downDbName} WITH (FORCE)`);
      } catch (error) {
        cleanupError =
          error instanceof Error ? error : new Error(String(error));
      } finally {
        await admin.end();
      }

      if (cleanupError) {
        throw cleanupError;
      }
    });

    it("refuses rollback on money ref, org-fund audit, hidden non-starter, modified org fund, and later migration; restores every replaced function identically to pre-Up on unused DB and re-applies Up", async () => {
      const allMigrations = readdirSync(MIG_DIR)
        .filter((f) => /^\d{14}_.+\.sql$/.test(f))
        .sort();

      const wp8dIdx = allMigrations.findIndex((f) =>
        f.startsWith("20261203010000_"),
      );

      const wp8dEndIdx = allMigrations.findIndex((f) =>
        f.startsWith("20261203010100_"),
      );

      expect(wp8dIdx).toBeGreaterThan(0);
      expect(wp8dEndIdx).toBe(wp8dIdx + 1);
      const beforeWp8d = allMigrations.slice(0, wp8dIdx);
      const wp8dPair = allMigrations.slice(wp8dIdx, wp8dEndIdx + 1);
      const migrationsThroughWp8d = allMigrations.slice(0, wp8dEndIdx + 1);

      await admin.query(`CREATE DATABASE ${downDbName}`);
      const downUrl = dbUrlFor(downDbName);
      runMigrations(downUrl, [
        bootstrapFile,
        ...beforeWp8d.map((f) => path.join(MIG_DIR, f)),
      ]);

      const replacedSigs = [
        "platform.provision_tenant(text,text,text,text,text,text)",
        "public.checkout_giving_config(text,jsonb,text,uuid)",
        "tenant_guard.begin_line_gift(uuid,text,text,text,jsonb,bigint,text,boolean,text,jsonb,jsonb,uuid)",
        "tenant_guard.review_staged_gift_allocations(uuid,uuid,jsonb,timestamptz,text)",
        "tenant_guard.approve_and_post_staged_gift(uuid,uuid,timestamptz,uuid,text)",
        "tenant_guard.check_signed_in_repeat_gift(uuid,text,text,jsonb,bigint,uuid,jsonb)",
      ];

      const client = new Client({ connectionString: downUrl });
      await client.connect();

      try {
        const snapshotFunctions = async () => {
          const out: Record<
            string,
            { definition: string; owner: string; acl: string[] }
          > = {};

          for (const sig of replacedSigs) {
            const row = must(
              (
                await client.query<{
                  definition: string;
                  owner: string;
                  acl: string[];
                }>(
                  `SELECT pg_catalog.pg_get_functiondef(p.oid) AS definition,
                        pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                        ARRAY(
                          SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END
                                 || ':' || x.privilege_type || ':' || x.is_grantable || ':' || x.grantor::regrole::text
                            FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS x
                           ORDER BY 1
                        ) AS acl
                   FROM pg_catalog.pg_proc AS p
                  WHERE p.oid = pg_catalog.to_regprocedure($1)`,
                  [sig],
                )
              ).rows[0],
            );

            expect(row, `function exists: ${sig}`).toBeTruthy();
            out[sig] = row;
          }

          return out;
        };

        const snapshotFundsAcl = async () => {
          const tableAcl = must(
            (
              await client.query<{ acl: string[] }>(
                `SELECT ARRAY(
                        SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END
                               || ':' || x.privilege_type || ':' || x.is_grantable || ':' || x.grantor::regrole::text
                          FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) AS x
                         ORDER BY 1
                      ) AS acl
                 FROM pg_catalog.pg_class AS c
                WHERE c.oid = 'public.funds'::regclass`,
              )
            ).rows[0],
          ).acl;

          const colAcls = (
            await client.query<{ attname: string; acl: string[] }>(
              `SELECT a.attname,
                      ARRAY(
                        SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END
                               || ':' || x.privilege_type || ':' || x.is_grantable || ':' || x.grantor::regrole::text
                          FROM pg_catalog.aclexplode(a.attacl) AS x
                         ORDER BY 1
                      ) AS acl
                 FROM pg_catalog.pg_attribute AS a
                WHERE a.attrelid = 'public.funds'::regclass
                  AND a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
                ORDER BY a.attname`,
            )
          ).rows;

          return { tableAcl, colAcls };
        };

        const beforeFns = await snapshotFunctions();
        const beforeFundsAcl = await snapshotFundsAcl();

        runMigrations(
          downUrl,
          wp8dPair.map((f) => path.join(MIG_DIR, f)),
        );

        const versionsThroughWp8d = migrationsThroughWp8d.map((f) =>
          f.slice(0, 14),
        );

        for (const v of versionsThroughWp8d) {
          await client.query(
            "INSERT INTO supabase_migrations.schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING",
            [v],
          );
        }

        const fx = await seedTwoTenants(client);
        const hosts = await admitHosts(client, fx.A);
        await feeFund(client, fx.A);

        const starterId = readRowId(
          (
            await client.query(
              `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, currency, fund_kind, public_visibility, restriction_class, is_active)
             VALUES (md5($2::text || ':starter_org_fund')::uuid, $1::uuid, $2::uuid, 'General Fund', 'usd', 'organization', 'hidden', 'unrestricted', true)
             RETURNING id`,
              [fx.A.tenant, fx.A.entity],
            )
          ).rows[0],
        );

        await client.query(
          `INSERT INTO public.audit_logs (tenant_id, action, resource_type, resource_id, details)
           VALUES ($1::uuid, 'tenant_provisioned', 'tenant', $1::text, '{"fund_id":"00000000-0000-4000-8000-000000000000"}'::jsonb)`,
          [fx.A.tenant],
        );

        const expectRollbackRefused = async (
          label: string,
          setupSql: () => Promise<void>,
          cleanupSql: () => Promise<void>,
          pattern: RegExp,
          afterRefusal?: () => Promise<void>,
        ) => {
          await setupSql();

          try {
            const { connection, env } = psqlConnection(downUrl);

            const res = spawnSync(
              psqlBin,
              [
                connection,
                "-X",
                "-q",
                "-v",
                "ON_ERROR_STOP=1",
                "-v",
                "VERBOSITY=verbose",
                "-f",
                ROLLBACK_PATH,
              ],
              { encoding: "utf-8", env, timeout: 120_000 },
            );

            const output = res.stderr || res.stdout;
            expect(res.status, label).not.toBe(0);
            expect(output, `${label} SQLSTATE 55000`).toMatch(
              /ERROR:\s+55000:/,
            );
            expect(output, label).toMatch(pattern);

            const stillPresent = readRow(
              (
                await client.query(
                  "SELECT to_regclass('private.wp8d_1_org_funds_down') AS t",
                )
              ).rows[0],
            ).t;

            expect(stillPresent, `${label} left DB untouched`).not.toBeNull();
            await afterRefusal?.();
          } finally {
            await cleanupSql();
          }
        };

        let probeDonationId = "";
        let probeDonorId = "";
        let probePartyId = "";
        await expectRollbackRefused(
          "money row naming organization fund",
          async () => {
            probePartyId = readText(
              readRow(
                (
                  await client.query(
                    "SELECT public.donor_party_for_insert($1, NULL, 'Down Donor', NULL) AS p",
                    [fx.A.tenant],
                  )
                ).rows[0],
              ).p,
            );
            probeDonorId = readRowId(
              (
                await client.query(
                  "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'Down Donor') RETURNING id",
                  [fx.A.tenant, probePartyId],
                )
              ).rows[0],
            );
            probeDonationId = readRowId(
              (
                await client.query(
                  "INSERT INTO public.donations (tenant_id, donor_id, fund_id, amount, currency, status) VALUES ($1, $2, $3, 1000, 'usd', 'completed') RETURNING id",
                  [fx.A.tenant, probeDonorId, starterId],
                )
              ).rows[0],
            );
          },
          async () => {
            await client.query("DELETE FROM public.donations WHERE id = $1", [
              probeDonationId,
            ]);
            await client.query(
              "DELETE FROM public.giving_target_entity_locks WHERE tenant_id = $1 AND fund_id = $2",
              [fx.A.tenant, starterId],
            );
            await client.query("DELETE FROM public.donors WHERE id = $1", [
              probeDonorId,
            ]);
            await client.query("DELETE FROM public.parties WHERE id = $1", [
              probePartyId,
            ]);
          },
          /money row\(s\) reference an organization-level fund/i,
        );

        let correctedDonationId = "";
        let correctedDonorId = "";
        let correctedPartyId = "";
        await expectRollbackRefused(
          "applied correction whose only destination is the starter fund",
          async () => {
            correctedPartyId = readText(
              readRow(
                (
                  await client.query(
                    "SELECT public.donor_party_for_insert($1, NULL, 'Corrected Donor', NULL) AS p",
                    [fx.A.tenant],
                  )
                ).rows[0],
              ).p,
            );
            correctedDonorId = readRowId(
              (
                await client.query(
                  "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'Corrected Donor') RETURNING id",
                  [fx.A.tenant, correctedPartyId],
                )
              ).rows[0],
            );
            correctedDonationId = readRowId(
              (
                await client.query(
                  "INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status) VALUES ($1, $2, 1000, 'usd', 'completed') RETURNING id",
                  [fx.A.tenant, correctedDonorId],
                )
              ).rows[0],
            );
            await client.query(
              `INSERT INTO public.contribution_adjustments
                 (tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface)
               VALUES ($1, $2, 'fund_correction', 'applied',
                       pg_catalog.jsonb_build_object('fundId', $3::TEXT),
                       'Donor asked to move the gift', 'contribution_hub')`,
              [fx.A.tenant, correctedDonationId, starterId],
            );
          },
          async () => {
            await client.query(
              "DELETE FROM public.contribution_adjustments WHERE donation_id = $1",
              [correctedDonationId],
            );
            await client.query("DELETE FROM public.donations WHERE id = $1", [
              correctedDonationId,
            ]);
            await client.query("DELETE FROM public.donors WHERE id = $1", [
              correctedDonorId,
            ]);
            await client.query("DELETE FROM public.parties WHERE id = $1", [
              correctedPartyId,
            ]);
          },
          /money row\(s\) reference an organization-level fund/i,
        );
        expect(
          readInteger(
            readRow(
              (
                await client.query(
                  "SELECT count(*)::int AS n FROM public.funds WHERE id = $1",
                  [starterId],
                )
              ).rows[0],
            ).n,
          ),
          "the refused Down kept the starter fund",
        ).toBe(1);

        const pageIntentSql = (
          subjectKind: "standard" | "project",
          fundColumns: string,
          fundValues: string,
        ) =>
          `INSERT INTO public.publish_intents
             (tenant_id, site_id, requested_by, assignment_id, resolved_reach,
              page_doc_id, page_version_id, page_path, subject_kind, expected_page_head_revision,
              expires_at${fundColumns})
           VALUES ($1, $2, gen_random_uuid(), gen_random_uuid(), 'listed',
                   gen_random_uuid(), gen_random_uuid(), '/about', '${subjectKind}', 0,
                   now() + interval '1 hour'${fundValues})
           RETURNING id`;

        const navigationIntentSql = (fundColumns: string, fundValues: string) =>
          `INSERT INTO public.publish_intents
             (tenant_id, site_id, requested_by, assignment_id, resolved_reach,
              navigation_doc_id, navigation_updated_at, expected_nav_head_revision,
              expires_at${fundColumns})
           VALUES ($1, $2, gen_random_uuid(), gen_random_uuid(), 'listed',
                   gen_random_uuid(), now(), 0,
                   now() + interval '1 hour'${fundValues})
           RETURNING id`;

        const navigationReleaseSql = (
          fundColumns: string,
          fundValues: string,
        ) =>
          `INSERT INTO public.site_releases
             (tenant_id, site_id, intent_id, doc_kind, doc_id, doc_updated_at, reach,
              content_digest, published_by, published_by_assignment_id, body${fundColumns})
           VALUES ($1, $2, $3, 'navigation', gen_random_uuid(), now(), 'listed',
                   repeat('a', 64), gen_random_uuid(), gen_random_uuid(), ${fundValues})
           RETURNING id`;

        const publishProbes: {
          label: string;
          intentSql: string;
          intentNamesStarter: boolean;
          releaseSql?: string;
        }[] = [
          {
            label:
              "publish intent naming the untouched starter fund only in its page references",
            intentSql: pageIntentSql(
              "standard",
              ", referenced_fund_ids",
              ", ARRAY[$3::uuid]",
            ),
            intentNamesStarter: true,
          },
          {
            label:
              "publish intent naming the untouched starter fund only in its navigation references",
            intentSql: navigationIntentSql(
              ", navigation_referenced_fund_ids",
              ", ARRAY[$3::uuid]",
            ),
            intentNamesStarter: true,
          },
          {
            label:
              "site release naming the untouched starter fund only in its references",
            intentSql: navigationIntentSql("", ""),
            intentNamesStarter: false,
            releaseSql: navigationReleaseSql(
              ", referenced_fund_ids",
              "'{}'::jsonb, ARRAY[$4::uuid]",
            ),
          },
          {
            label:
              "site release naming the untouched starter fund only in its stored body",
            intentSql: navigationIntentSql("", ""),
            intentNamesStarter: false,
            releaseSql: navigationReleaseSql(
              "",
              "jsonb_build_object('items', jsonb_build_array(jsonb_build_object('href', '/funds/' || $4::text)))",
            ),
          },
          {
            label:
              "publish intent naming the untouched starter fund as its project fund_id",
            intentSql: pageIntentSql("project", ", fund_id", ", $3::uuid"),
            intentNamesStarter: true,
          },
        ];

        for (const probe of publishProbes) {
          let probeIntentId = "";
          let probeReleaseId = "";
          await expectRollbackRefused(
            probe.label,
            async () => {
              probeIntentId = readRowId(
                (
                  await client.query(
                    probe.intentSql,
                    probe.intentNamesStarter
                      ? [fx.A.tenant, hosts.siteId, starterId]
                      : [fx.A.tenant, hosts.siteId],
                  )
                ).rows[0],
              );

              if (probe.releaseSql) {
                probeReleaseId = readRowId(
                  (
                    await client.query(probe.releaseSql, [
                      fx.A.tenant,
                      hosts.siteId,
                      probeIntentId,
                      starterId,
                    ])
                  ).rows[0],
                );
              }
            },
            async () => {
              if (probeReleaseId) {
                await client.query(
                  "DELETE FROM public.site_releases WHERE id = $1",
                  [probeReleaseId],
                );
              }

              if (probeIntentId) {
                await client.query(
                  "DELETE FROM public.publish_intents WHERE id = $1",
                  [probeIntentId],
                );
              }
            },
            /publish intent or site release row\(s\) name an organization-level fund/i,
            async () => {
              const kept = readRow(
                (
                  await client.query(
                    `SELECT (SELECT count(*)::int FROM public.funds WHERE id = $1) AS funds,
                          (SELECT count(*)::int FROM public.publish_intents WHERE id = $2) AS intents,
                          (SELECT count(*)::int FROM public.site_releases WHERE id = $3) AS releases`,
                    [starterId, probeIntentId, probeReleaseId || null],
                  )
                ).rows[0],
              );

              expect(kept, `${probe.label}: fund and Publish row kept`).toEqual(
                {
                  funds: 1,
                  intents: 1,
                  releases: probe.releaseSql ? 1 : 0,
                },
              );
            },
          );
        }

        let probeAuditId = "";
        await expectRollbackRefused(
          "audit row of an org-fund command",
          async () => {
            probeAuditId = readRowId(
              (
                await client.query(
                  `INSERT INTO public.audit_logs (tenant_id, action, resource_type, resource_id, details)
                 VALUES ($1, 'organization_fund_created', 'fund', $2, '{}'::jsonb) RETURNING id`,
                  [fx.A.tenant, starterId],
                )
              ).rows[0],
            );
          },
          async () => {
            await client.query("DELETE FROM public.audit_logs WHERE id = $1", [
              probeAuditId,
            ]);
          },
          /organization-fund audit row\(s\) exist/i,
        );

        await expectRollbackRefused(
          "non-starter fund set to hidden",
          async () => {
            await client.query(
              "UPDATE public.funds SET public_visibility = 'hidden' WHERE id = $1",
              [fx.A.fund],
            );
          },
          async () => {
            await client.query(
              "UPDATE public.funds SET public_visibility = 'direct_link_only' WHERE id = $1",
              [fx.A.fund],
            );
          },
          /hidden beyond migration-created fee-cover and untouched starter/i,
        );

        let probeOrgFundId = "";
        await expectRollbackRefused(
          "non-starter organization fund exists",
          async () => {
            probeOrgFundId = readRowId(
              (
                await client.query(
                  `INSERT INTO public.funds (tenant_id, legal_entity_id, name, currency, fund_kind, public_visibility, restriction_class, is_active)
                 VALUES ($1, $2, 'Custom Org Fund', 'usd', 'organization', 'listed', 'unrestricted', true) RETURNING id`,
                  [fx.A.tenant, fx.A.entity],
                )
              ).rows[0],
            );
          },
          async () => {
            await client.query("DELETE FROM public.funds WHERE id = $1", [
              probeOrgFundId,
            ]);
          },
          /non-starter or modified organization-level fund\(s\) exist/i,
        );

        await expectRollbackRefused(
          "later migration applied",
          async () => {
            await client.query(
              "INSERT INTO supabase_migrations.schema_migrations (version) VALUES ('20261204000000')",
            );
          },
          async () => {
            await client.query(
              "DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261204000000'",
            );
          },
          /later migration/i,
        );

        let probeProvisionedAuditId = "";
        await expectRollbackRefused(
          "B2: tenant_provisioned audit row referencing starter fund",
          async () => {
            probeProvisionedAuditId = readRowId(
              (
                await client.query(
                  `INSERT INTO public.audit_logs (tenant_id, action, resource_type, resource_id, details)
                 VALUES ($1::uuid, 'tenant_provisioned', 'tenant', $1::text, jsonb_build_object('starter_fund_id', $2::text))
                 RETURNING id`,
                  [fx.A.tenant, starterId],
                )
              ).rows[0],
            );
          },
          async () => {
            await client.query("DELETE FROM public.audit_logs WHERE id = $1", [
              probeProvisionedAuditId,
            ]);
          },
          /tenant_provisioned audit row\(s\) reference a starter organization-level fund/i,
        );

        runBatch(downUrl, [ROLLBACK_PATH]);

        const appliedAfterDown = (
          await client.query(
            "SELECT version FROM supabase_migrations.schema_migrations ORDER BY version",
          )
        ).rows.map((r: { version: string }) => r.version);

        const orderAfterDown = checkMigrationOrder({
          ledger: "supabase",
          source: versionsThroughWp8d,
          applied: appliedAfterDown,
        });

        expect(orderAfterDown.ok).toBe(true);
        expect(orderAfterDown.pending).toEqual([
          "20261203010000",
          "20261203010100",
        ]);

        const downTableGone = readRow(
          (
            await client.query(
              "SELECT to_regclass('private.wp8d_1_org_funds_down') AS t",
            )
          ).rows[0],
        ).t;

        expect(downTableGone).toBeNull();

        const remainingCols = (
          await client.query(
            `SELECT attname FROM pg_catalog.pg_attribute
              WHERE attrelid = 'public.funds'::regclass
                AND attname = ANY($1::text[])
                AND NOT attisdropped`,
            [
              [
                "fund_kind",
                "public_visibility",
                "restriction_class",
                "public_note",
                "shortcut_rank",
              ],
            ],
          )
        ).rows;

        expect(remainingCols).toEqual([]);

        const afterFns = await snapshotFunctions();

        for (const sig of replacedSigs) {
          expect(afterFns[sig], `restored identically: ${sig}`).toEqual(
            beforeFns[sig],
          );
        }

        await expect(snapshotFundsAcl()).resolves.toEqual(beforeFundsAcl);

        const correctionFundLock = async () =>
          readRow(
            (
              await client.query(
                `SELECT pg_catalog.to_regprocedure('private.lock_contribution_adjustment_funds()') IS NOT NULL AS fn,
                      EXISTS (
                        SELECT 1
                          FROM pg_catalog.pg_trigger AS t
                         WHERE t.tgrelid = 'public.contribution_adjustments'::regclass
                           AND t.tgname = 'contribution_adjustments_lock_destination_funds'
                      ) AS trg`,
              )
            ).rows[0],
          );

        await expect(
          correctionFundLock(),
          "the Down drops the correction's fund lock trigger and its function",
        ).resolves.toEqual({
          fn: false,
          trg: false,
        });

        const actorId = randomUUID();
        const clientKey = randomUUID();
        await client.query("BEGIN");

        try {
          await client.query("SET LOCAL ROLE service_role");

          const repeat = readRow(
            (
              await client.query(
                "SELECT public.check_signed_in_repeat_gift($1, 'donor_account', $2, $3::jsonb, 0, $4::uuid, NULL) AS r",
                [
                  hosts.home,
                  clientKey,
                  JSON.stringify([{ fund_id: fx.A.fund, amount: 2500 }]),
                  actorId,
                ],
              )
            ).rows[0],
          ).r;

          expect(repeat).toEqual({ state: "clear" });

          const begun = readRow(
            (
              await client.query(
                "SELECT public.begin_checked_line_gift($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::uuid, 'clear') AS r",
                beginArgs({
                  host: hosts.home,
                  surface: "donor_account",
                  key: clientKey,
                  lines: [{ fund: fx.A.fund, amount: 2500 }],
                  actor: {
                    user_id: actorId,
                    email: "down-check@example.test",
                    email_confirmed: true,
                  },
                }),
              )
            ).rows[0],
          ).r;

          expect(begun).toMatchObject({ outcome: "created" });
        } finally {
          await client.query("ROLLBACK");
        }

        runMigrations(
          downUrl,
          wp8dPair.map((f) => path.join(MIG_DIR, f)),
        );

        const reappliedStarter = readInteger(
          readRow(
            (
              await client.query(
                `SELECT count(*)::int AS n FROM public.funds
              WHERE tenant_id = $1 AND fund_kind = 'organization'`,
                [fx.A.tenant],
              )
            ).rows[0],
          ).n,
        );

        expect(reappliedStarter).toBe(2);
        await expect(
          correctionFundLock(),
          "Up re-applied installs the correction's fund lock again",
        ).resolves.toEqual({
          fn: true,
          trg: true,
        });
      } finally {
        await client.end();
      }
    }, 180_000);
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8d PR 1 (D1): neither M2 nor rollback ever waits for a lock while holding one a live writer needs (real stack, two sessions)",
  () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const d1DbName = `wp8d_d1_${suffix}`;
    const admin = new Client({ connectionString: ADMIN_URL });

    const bootstrapFile = path.resolve(
      process.cwd(),
      "scripts/sql/supabase-compat-bootstrap.sql",
    );

    const psqlBin = process.env.PSQL_BIN?.trim() || "psql";

    const dbUrlFor = (name: string) => {
      const parsed = new URL(ADMIN_URL);
      parsed.pathname = `/${name}`;

      return parsed.href;
    };

    const runBatch = (
      targetUrl: string,
      files: string[],
      singleTransaction = false,
    ) => {
      if (files.length === 0) {
        return;
      }

      const { connection, env } = psqlConnection(targetUrl);

      const args = [
        connection,
        "-X",
        "-q",
        "-v",
        "ON_ERROR_STOP=1",
        ...(singleTransaction ? ["--single-transaction"] : []),
      ];

      for (const filePath of files) {
        args.push("-f", filePath);
      }

      const res = spawnSync(psqlBin, args, {
        encoding: "utf-8",
        env,
        timeout: 180_000,
      });

      if (res.status !== 0) {
        throw new Error(
          `psql batch failed (${files.length} files, first=${path.basename(must(files[0]))}): ${res.stderr || res.stdout}`,
        );
      }
    };

    const runMigrations = (targetUrl: string, files: string[]) => {
      const foundationIdx = files.findIndex((f) =>
        f.endsWith("/20260214090000_foundation_1_schema.sql"),
      );

      if (foundationIdx === -1) {
        runBatch(targetUrl, files);

        return;
      }

      runBatch(targetUrl, files.slice(0, foundationIdx));
      const foundation = files[foundationIdx];
      assert.isDefined(foundation);
      runBatch(targetUrl, [foundation], true);
      runBatch(targetUrl, files.slice(foundationIdx + 1));
    };

    const spawnPsqlFile = (
      targetUrl: string,
      filePath: string,
      appName: string,
      timeoutMs = 30_000,
      bin = psqlBin,
    ) => {
      const { connection, env } = psqlConnection(targetUrl);

      const child = spawn(
        bin,
        [
          connection,
          "-X",
          "-q",
          "-v",
          "ON_ERROR_STOP=1",
          "-v",
          "VERBOSITY=verbose",
          "-f",
          filePath,
        ],
        {
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...env, PGAPPNAME: appName },
        },
      );

      let stdout = "";
      let stderr = "";
      let closed = false;
      let startError: Error | null = null;

      const killByPid = () => {
        if (closed) {
          return;
        }

        const pid = child.pid;

        if (pid !== undefined && pid !== 0 && !Number.isNaN(pid)) {
          try {
            process.kill(pid, "SIGKILL");
          } catch (error) {
            if ((isRecord(error) ? error.code : undefined) !== "ESRCH") {
              throw error;
            }
          }
        }
      };

      child.stdout.on("data", (d: Buffer) => {
        stdout += d.toString("utf-8");
      });
      child.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf-8");
      });

      const done = new Promise<{
        code: number | null;
        stdout: string;
        stderr: string;
      }>((resolve, reject) => {
        const timer = setTimeout(() => {
          killByPid();
          reject(
            new Error(
              `psql child pid=${child.pid ?? "unknown"} (${appName}, ${path.basename(filePath)}) timed out after ${timeoutMs}ms; stderr=${stderr}`,
            ),
          );
        }, timeoutMs);

        child.on("error", (err) => {
          closed = true;
          startError = err;
          clearTimeout(timer);
          reject(err);
        });
        child.on("close", (code) => {
          closed = true;
          clearTimeout(timer);
          resolve({ code, stdout, stderr });
        });
      });

      done.catch(() => {});

      return {
        child,
        done,
        getStderr: () => stderr,
        getStartError: () => startError,
        isClosed: () => closed,
        terminate: async () => {
          if (closed) {
            return;
          }

          killByPid();
          await done.catch(() => {});
        },
      };
    };

    const waitForContention = async (
      observer: Client,
      dbName: string,
      appName: string,
      proc: ReturnType<typeof spawnPsqlFile>,
      label: string,
      deadlineMs = 15_000,
    ) => {
      const start = Date.now();

      while (Date.now() - start < deadlineMs) {
        if (proc.isClosed()) {
          const startError = proc.getStartError();

          if (startError) {
            throw startError;
          }

          throw new Error(
            `${label}: psql child (${appName}) exited before contention was observed; stderr=${proc.getStderr()}`,
          );
        }

        const activeRows = (
          await observer.query<{
            pid: number;
            state: string | null;
            wait_event_type: string | null;
          }>(
            `SELECT pid, state, wait_event_type
               FROM pg_stat_activity
              WHERE datname = $1 AND application_name = $2`,
            [dbName, appName],
          )
        ).rows;

        if (
          activeRows.length > 0 &&
          proc.getStderr().includes("wp8d_1_lock_retry")
        ) {
          return;
        }

        await new Promise<void>((resolve) => {
          setTimeout(resolve, 25);
        });
      }

      throw new Error(
        `${label}: timed out after ${deadlineMs}ms waiting for ${appName} contention (retry notice + pg_stat_activity); stderr=${proc.getStderr()}`,
      );
    };

    beforeAll(() => admin.connect());

    afterAll(async () => {
      let cleanupError: Error | null = null;

      try {
        await admin.query(`DROP DATABASE IF EXISTS ${d1DbName} WITH (FORCE)`);
      } catch (error) {
        cleanupError =
          error instanceof Error ? error : new Error(String(error));
      } finally {
        await admin.end();
      }

      if (cleanupError) {
        throw cleanupError;
      }
    });

    it("T8: a psql child that fails to start reaches the contention wait as its own start error, never as an unhandled rejection", async () => {
      const app = `wp8d_t8_${suffix}`;

      const proc = spawnPsqlFile(
        dbUrlFor(d1DbName),
        M2_PATH,
        app,
        30_000,
        `wp8d-no-such-psql-${suffix}`,
      );

      try {
        await expect(
          waitForContention(admin, d1DbName, app, proc, "T8 psql", 5000),
        ).rejects.toThrow(/ENOENT/);
        await expect(proc.done).rejects.toThrow(/ENOENT/);
      } finally {
        await proc.terminate();
      }
    });

    it("D1(b) M2 vs staff tax-ID edit and D1(a) Down vs guest checkout: live writer always completes without deadlock, and migration/Down finishes cleanly after it", async () => {
      const allMigrations = readdirSync(MIG_DIR)
        .filter((f) => /^\d{14}_.+\.sql$/.test(f))
        .sort();

      const wp8dIdx = allMigrations.findIndex((f) =>
        f.startsWith("20261203010000_"),
      );

      const beforeWp8d = allMigrations.slice(0, wp8dIdx);

      await admin.query(`CREATE DATABASE ${d1DbName}`);
      const d1Url = dbUrlFor(d1DbName);
      runMigrations(d1Url, [
        bootstrapFile,
        ...beforeWp8d.map((f) => path.join(MIG_DIR, f)),
        M1_PATH,
      ]);

      const live = new Client({ connectionString: d1Url });
      await live.connect();
      const activeProcs: ReturnType<typeof spawnPsqlFile>[] = [];

      try {
        const tenantId = randomUUID();
        const entityId = randomUUID();
        await live.query(
          "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'D1 Org', $2)",
          [tenantId, `d1-org-${suffix}`],
        );
        await live.query(
          `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
           VALUES ($1::uuid, $2::uuid, 'D1 Entity', 'US', 'usd', 'D1 Entity Inc.')`,
          [entityId, tenantId],
        );

        await live.query("BEGIN");
        await live.query(
          "SELECT id FROM public.legal_entities WHERE id = $1::uuid FOR UPDATE",
          [entityId],
        );
        const m2App = `wp8d_d1_m2_${suffix}`;
        const m2Proc = spawnPsqlFile(d1Url, M2_PATH, m2App);
        activeProcs.push(m2Proc);
        await waitForContention(admin, d1DbName, m2App, m2Proc, "D1(b) M2");
        await live.query(
          "UPDATE public.legal_entities SET tax_id = '12-3456789' WHERE id = $1::uuid",
          [entityId],
        );
        await live.query("COMMIT");

        const m2Res = await m2Proc.done;
        expect(
          m2Res.stderr,
          "D1(b) M2 never deadlocks with staff tax-ID edit",
        ).not.toMatch(/40P01|deadlock/i);
        expect(m2Res.code, `D1(b) M2 stderr=${m2Res.stderr}`).toBe(0);

        const entityAfterM2 = (
          await live.query<{ tax_id: string | null; starters: number }>(
            `SELECT le.tax_id,
                    (SELECT count(*)::int FROM public.funds AS f
                      WHERE f.tenant_id = le.tenant_id AND f.legal_entity_id = le.id AND f.fund_kind = 'organization') AS starters
               FROM public.legal_entities AS le WHERE le.id = $1::uuid`,
            [entityId],
          )
        ).rows[0];

        expect(entityAfterM2).toEqual({ tax_id: "12-3456789", starters: 1 });

        await live.query("BEGIN");
        await live.query("LOCK TABLE public.donations IN ROW EXCLUSIVE MODE");
        const downApp = `wp8d_d1_down_${suffix}`;
        const downProc = spawnPsqlFile(d1Url, ROLLBACK_PATH, downApp);
        activeProcs.push(downProc);
        await waitForContention(
          admin,
          d1DbName,
          downApp,
          downProc,
          "D1(a) Down",
        );
        await live.query(
          "LOCK TABLE public.donation_saga_outbox IN ROW EXCLUSIVE MODE",
        );
        await live.query("COMMIT");

        const downRes = await downProc.done;
        expect(
          downRes.stderr,
          "D1(a) Down never deadlocks with guest checkout",
        ).not.toMatch(/40P01|deadlock/i);
        expect(downRes.code, `D1(a) Down stderr=${downRes.stderr}`).toBe(0);

        const downTableGone = readRow(
          (
            await live.query(
              "SELECT to_regclass('private.wp8d_1_org_funds_down') AS t",
            )
          ).rows[0],
        ).t;

        expect(downTableGone).toBeNull();
      } finally {
        for (const proc of activeProcs) {
          await proc.terminate();
        }

        await live.query("ROLLBACK").catch(() => {});
        await live.end();
      }
    }, 180_000);
  },
);
