import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
  keepAs,
  migration,
  preflight,
  readPgFailure,
} from "./harness";
import {
  callArities,
  dynamicSqlSites,
  scanText,
  triggerRowFindings,
} from "../../../../scripts/verify/wp5-column-references.mjs";
import {
  giftIntake,
  inTx,
  pay,
  person,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest1-harness";
import {
  readColumn,
  readRequiredRow,
  readRowId,
  readText,
  readBoolean,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const EXPAND = migration("_wp5_expand_repoint_legacy_columns");
const LEGACY_LOGINS = preflight(EXPAND, "wp5-expand legacy logins");

const SET_ASIDE_OTHER_SUITES_ROWS = [
  `UPDATE public.donors AS d SET profile_id = NULL
    WHERE d.profile_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.account_links AS al
                       WHERE al.tenant_id = d.tenant_id AND al.user_id = d.profile_id AND al.party_id = d.party_id)`,
  `UPDATE public.missionaries AS m SET profile_id = NULL
    WHERE m.profile_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.account_links AS al
                       WHERE al.tenant_id = m.tenant_id AND al.user_id = m.profile_id AND al.party_id = m.party_id)`,
  `DELETE FROM public.account_links AS al
    WHERE EXISTS (SELECT 1 FROM public.missionaries AS m WHERE m.tenant_id = al.tenant_id AND m.party_id = al.party_id)
      AND (SELECT count(*) FROM public.account_links AS o
            WHERE o.tenant_id = al.tenant_id AND o.party_id = al.party_id) > 1`,
];

const DROP_LEGACY_COLUMNS = `ALTER TABLE public.profiles DROP COLUMN role RESTRICT, DROP COLUMN tenant_id RESTRICT;
ALTER TABLE public.donors DROP COLUMN profile_id RESTRICT;
ALTER TABLE public.missionaries DROP COLUMN profile_id RESTRICT;`;

const RETIRED_FOR_CONTRACT_DROP = new Set([
  "authz.workspace_assignment(uuid, uuid)",
  "authz.workspace_place_for_write(uuid, uuid)",
  "public.atomic_update_missionary_with_audit(uuid, uuid, uuid, jsonb, text, text)",
  "public.missionary_directory(uuid, uuid, uuid)",
  "public.missionary_own_record(uuid, uuid, uuid)",
  "public.missionary_own_record_write(uuid, uuid, uuid, jsonb)",
  "public.missionary_workspace_activities(uuid, uuid, uuid[])",
  "public.missionary_workspace_activity_create(uuid, uuid, uuid, text, text, text, timestamp with time zone)",
  "public.missionary_workspace_donor_write(uuid, uuid, uuid, jsonb)",
  "public.missionary_workspace_follower_request_write(uuid, uuid, text, uuid, text, text)",
  "public.missionary_workspace_follower_requests(uuid, uuid)",
  "public.missionary_workspace_post_delete(uuid, uuid, uuid, text, text)",
  "public.missionary_workspace_record(uuid, uuid)",
  "public.missionary_workspace_record_write(uuid, uuid, jsonb)",
  "public.missionary_workspace_task_write(uuid, uuid, text, uuid, jsonb)",
  "public.missionary_workspace_tasks(uuid, uuid)",
]);

const WORKER_KEY_RELEASE_12_ROUTINES = new Set([
  "public.atomic_create_post_with_audit(uuid, uuid, text, jsonb, uuid, text, text, text, text, text, text)",
  "public.crm_donors_list(uuid)",
  "public.missionary_activities(uuid, uuid, uuid, uuid[])",
  "public.missionary_activity_create(uuid, uuid, uuid, uuid, text, text, text, timestamp with time zone)",
  "public.missionary_follower_request_write(uuid, uuid, uuid, text, uuid, text, text)",
  "public.missionary_follower_requests(uuid, uuid, uuid)",
  "public.missionary_owned_tasks(uuid, uuid, uuid)",
  "public.missionary_task_write(uuid, uuid, uuid, text, uuid, jsonb)",
  "public.search_crm_donors(uuid, text)",
  "tenant_guard.add_partner(uuid, uuid, text, text, text, text, text, uuid)",
  "tenant_guard.save_ministry_update(uuid, uuid, text, text, jsonb, text, text, boolean, timestamp with time zone, boolean)",
  "tenant_guard.submit_ministry_update(uuid, uuid, text, text, jsonb, text, text, boolean, timestamp with time zone, boolean)",
  "tenant_guard.write_missionary_task(uuid, text, uuid, jsonb)",
]);

const WORKER_KEY_TABLES = new Set([
  "donors",
  "follower_requests",
  "follows",
  "missionary_tasks",
  "posts",
]);

const DYNAMIC_SQL_ROUTINES = new Map<
  string,
  { digest: string; reason: string }
>([
  [
    "document_cutover.table_census(text)",
    {
      digest: "d12768532a9ac5854b9773e1a41a6562",
      reason:
        "It counts one table's rows and tenants with format('SELECT count(*), count(DISTINCT t.tenant_id) FROM public.%I AS t', p_table), and it refuses any p_table outside nine named document tables, none of them donors, missionaries or profiles, so no value it runs reads a dropped column.",
    },
  ],
  [
    "private.frozen_mail_state(uuid, text, uuid, uuid)",
    {
      digest: "b59d2b0ea5b2d4fb8f58dea880e5009b",
      reason:
        "After locking and checking the organization, it accepts seven fixed purposes and quotes the name of the corresponding private.mail_source_<purpose> function. It binds the organization, source and recipient IDs as values. The query reads only that function’s result fields. This test checks each source function separately (AL-2113, AL-897, AL-1806).",
    },
  ],
  [
    "private.offboarding_rows_page(text, uuid, jsonb)",
    {
      digest: "e7ac23b3677e6e8f0d8eb0cbbe55a16b",
      reason:
        "It pages one table that private.offboarding_sources() finds in the catalog and refuses any other name. Its EXECUTE format() template takes each whole row with to_jsonb(t), orders by key columns it reads from the table's own unique index at run time, and keeps one organization with the predicate that function builds. It names none of the four dropped columns: role and profile_id only leave the JSON, and profiles is filtered by tenant_id only while the catalog shows that column, so after the drop the table leaves the list and no statement fails (AL-2683).",
    },
  ],
  [
    "public.crm_donor_giving_keys(uuid, text, boolean, integer, text, uuid)",
    {
      digest: "a66aa19311343b7e67475eee41c27f5a",
      reason:
        "It reads only private.crm_donor_giving; its template takes one of two figure columns and one of two audience prefixes, all four written in the body, and a direction built as ASC or DESC. It refuses any other sort, and the organization, cursor and limit are bound parameters, so no value it runs names a dropped column (AL-2671).",
    },
  ],
  [
    "public.crm_donor_text_page(uuid, text, boolean, integer)",
    {
      digest: "aedcbe75f0f3094122056e92dbcc8d1d",
      reason:
        "Its constant $page$ template, which the scan reads as part of the body, orders the donor page by %1$I and %2$s and gives the Stripe customer id as null; it refuses a column outside name, type and status and builds the direction as ASC or DESC, so no value it runs names a dropped column.",
    },
  ],
]);

const PIN_DIGEST = `md5(concat_ws(E'\\n', p.prosrc, pg_catalog.oidvectortypes(p.proargtypes),
  coalesce(array_to_string(p.proargnames, ','), ''), coalesce(array_to_string(p.proargmodes, ','), ''),
  p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), '')))`;

const ROUTINES = `FROM pg_catalog.pg_proc AS p
           JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
           JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND n.nspname !~ '^pg_(toast|temp)'
            AND l.lanname IN ('sql', 'plpgsql')
            AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS d
                             WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')`;

const SIGNATURE = `n.nspname || '.' || p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')'`;

const TENANT_REFUSAL = {
  code: "42501",
  said: "tenant_guard: tenant mismatch",
} as const;

const PLANNER_SETTINGS = [
  "enable_hashjoin",
  "enable_mergejoin",
  "enable_nestloop",
  "enable_seqscan",
  "enable_sort",
] as const;

const PLANS_TO_ASK_UNDER = [
  "the plan of the session",
  "every setting on",
  ...PLANNER_SETTINGS,
  "enable_hashjoin enable_mergejoin",
] as const;

const CALL_EVERY_ROUTINE = (pass: string) => `DO $calls$
  DECLARE
    r record;
    v_code text;
    v_said text;
    v_plan text;
    v_setting text;
    v_refused boolean;
    v_refused_once boolean;
  BEGIN
    PERFORM pg_catalog.set_config('app.current_tenant_id', '', true);
    FOR r IN
      SELECT ${SIGNATURE} AS sig,
             pg_catalog.format('SELECT %I.%I(%s)', n.nspname, p.proname,
               coalesce((SELECT pg_catalog.string_agg('NULL::' || pg_catalog.format_type(a.type, NULL), ', ' ORDER BY a.position)
                           FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY AS a(type, position)), '')) AS call,
             EXISTS (SELECT 1 FROM pg_temp.wp5_called AS b
                      WHERE b.pass <> '${pass}' AND b.sig = ${SIGNATURE}
                        AND b.code = '${TENANT_REFUSAL.code}' AND b.said = '${TENANT_REFUSAL.said}') AS was_refused
        ${ROUTINES}
         AND p.prokind = 'f'
         AND p.prorettype NOT IN ('pg_catalog.trigger'::regtype, 'pg_catalog.event_trigger'::regtype)
         AND p.provariadic = 0
         AND NOT EXISTS (SELECT 1 FROM unnest(p.proargtypes::oid[]) AS a(type)
                           JOIN pg_catalog.pg_type AS ty ON ty.oid = a.type WHERE ty.typtype = 'p')
       ORDER BY 1
    LOOP
      v_refused_once := false;
      FOREACH v_plan IN ARRAY ARRAY['${PLANS_TO_ASK_UNDER.join("', '")}'] LOOP
        BEGIN
          IF v_plan <> '${PLANS_TO_ASK_UNDER[0]}' THEN
            PERFORM pg_catalog.set_config('plan_cache_mode', 'force_custom_plan', true);
            FOREACH v_setting IN ARRAY ARRAY['${PLANNER_SETTINGS.join("', '")}'] LOOP
              PERFORM pg_catalog.set_config(v_setting, CASE WHEN v_setting = ANY (string_to_array(v_plan, ' ')) THEN 'off' ELSE 'on' END, true);
            END LOOP;
          END IF;
          EXECUTE r.call;
          RAISE EXCEPTION USING ERRCODE = 'WP500';
        EXCEPTION WHEN OTHERS THEN
          v_code := NULLIF(SQLSTATE, 'WP500');
          v_said := CASE WHEN v_code IS NOT NULL THEN SQLERRM END;
        END;
        v_refused := (v_code = '${TENANT_REFUSAL.code}' AND v_said = '${TENANT_REFUSAL.said}') IS TRUE;
        v_refused_once := v_refused_once OR v_refused;
        EXIT WHEN NOT v_refused AND (v_code IS NOT NULL OR NOT r.was_refused);
      END LOOP;
      IF r.was_refused AND v_refused_once AND v_code IS NULL THEN
        v_code := '${TENANT_REFUSAL.code}';
        v_said := '${TENANT_REFUSAL.said}';
      END IF;
      INSERT INTO pg_temp.wp5_called VALUES ('${pass}', r.sig, v_code, v_said);
    END LOOP;
  END $calls$`;

type Answer = { code: string | null; said: string | null };

const isTenantRefusal = ({ code, said }: Answer) =>
  code === TENANT_REFUSAL.code && said === TENANT_REFUSAL.said;

const nameOfAnswer = (answer: Answer) =>
  isTenantRefusal(answer) ? "refused under every plan" : (answer.code ?? "ok");

const REFUSE = `RAISE EXCEPTION '${TENANT_REFUSAL.said}' USING ERRCODE = '${TENANT_REFUSAL.code}';`;

const READ =
  "EXECUTE 'SELECT ' || quote_ident(field_name) || ' FROM public.donors LIMIT 1';";

const PLANTED_REFUSALS = {
  refused_then_reads: `IF kept THEN ${REFUSE} END IF; ${READ}`,
  reads_behind_a_plan: `IF current_setting('enable_hashjoin') = 'on' THEN ${REFUSE} END IF; ${READ}`,
  reads_behind_a_later_plan: `IF kept THEN RETURN; END IF;
    IF current_setting('enable_seqscan') = 'on' THEN ${REFUSE} END IF; ${READ}`,
  refused_from_then_on: `IF NOT kept THEN ${REFUSE} END IF;`,
  refused_with_other_words: `IF NOT kept THEN RAISE EXCEPTION 'another reason' USING ERRCODE = '${TENANT_REFUSAL.code}'; END IF;`,
  refused_with_other_words_then_answers: `IF kept THEN RAISE EXCEPTION 'another reason' USING ERRCODE = '${TENANT_REFUSAL.code}'; END IF;`,
  reads_behind_nested_loops: `IF current_setting('enable_hashjoin') = 'on' OR current_setting('enable_mergejoin') = 'on' THEN ${REFUSE} END IF; ${READ}`,
  refused_then_reads_behind_a_plan: `IF kept THEN ${REFUSE} END IF;
    IF current_setting('enable_seqscan') = 'off' THEN ${READ} END IF;`,
  loses_its_rows: `IF EXISTS (SELECT 1 FROM public.donors AS d
                WHERE to_jsonb(d) ->> field_name IS NOT NULL AND d.tenant_id IS DISTINCT FROM p_id) THEN ${REFUSE} END IF;`,
  catches_the_lost_column: `BEGIN ${READ} EXCEPTION WHEN undefined_column THEN RETURN; END; ${REFUSE}`,
  refused_then_answers: `IF kept OR current_setting('enable_hashjoin') = 'on' THEN ${REFUSE} END IF;`,
  answers_then_refused: `IF kept OR current_setting('enable_hashjoin') = 'off' THEN ${REFUSE} END IF;`,
};

const PLANT_REFUSALS = Object.entries(PLANTED_REFUSALS)
  .map(
    ([
      name,
      body,
    ]) => `CREATE FUNCTION private.wp5_planted_${name}(p_id uuid) RETURNS void
      LANGUAGE plpgsql SET search_path TO '' AS $function$
      DECLARE
        field_name text := 'profile_id';
        kept boolean := EXISTS (
          SELECT 1 FROM pg_catalog.pg_attribute AS a
           WHERE a.attrelid = 'public.donors'::regclass AND a.attname = field_name AND NOT a.attisdropped);
      BEGIN
        ${body}
      END $function$;`,
  )
  .join("\n");

const LOGIN_EVERY_ACCOUNT = (pass: string) => `DO $accounts$
  DECLARE
    r record;
    v_party uuid;
    v_code text;
  BEGIN
    FOR r IN
      SELECT DISTINCT s.tenant_id, s.user_id, f.fn,
             EXISTS (SELECT 1 FROM public.account_links AS al
                      WHERE al.tenant_id = s.tenant_id AND al.user_id = s.user_id AND al.linked_via = 'profile_backfill') AS backfilled
        FROM (SELECT al.tenant_id, al.user_id FROM public.account_links AS al
              UNION SELECT m.tenant_id, m.user_id FROM authz.memberships AS m) AS s
       CROSS JOIN (VALUES ('private.login_party'), ('private.wp5_planted_login_party')) AS f(fn)
    LOOP
      PERFORM pg_catalog.set_config('app.current_tenant_id', r.tenant_id::text, true);
      BEGIN
        EXECUTE pg_catalog.format('SELECT %s($1, $2)', r.fn) INTO v_party USING r.tenant_id, r.user_id;
        v_code := NULL;
      EXCEPTION WHEN OTHERS THEN
        v_party := NULL;
        v_code := SQLSTATE;
      END;
      INSERT INTO pg_temp.wp5_logins VALUES ('${pass}', r.fn, r.tenant_id, r.user_id, r.backfilled, v_party, v_code);
    END LOOP;
    PERFORM pg_catalog.set_config('app.current_tenant_id', '', true);
  END $accounts$`;

const LEGACY_COLUMN_KEYS = `(('public.profiles'::regclass::oid, 'role'::name), ('public.profiles'::regclass::oid, 'tenant_id'::name),
                            ('public.donors'::regclass::oid, 'profile_id'::name), ('public.missionaries'::regclass::oid, 'profile_id'::name))`;

const COLUMN_DEPENDENTS = [
  "donors.profile_id: constraint donors_profile_id_fkey on table donors",
  "donors.profile_id: constraint donors_tenant_id_profile_id_key on table donors",
  "donors.profile_id: index donors_profile_party_idx",
  "missionaries.profile_id: constraint missionaries_profile_id_fkey on table missionaries",
  "missionaries.profile_id: index missionaries_profile_party_idx",
  "profiles.role: constraint profiles_role_check on table profiles",
  "profiles.role: default value for column role of table profiles",
  "profiles.tenant_id: constraint profiles_tenant_id_fkey on table profiles",
];

const PROFILE_KEYED_MISSIONARY_IDS = new Set([
  "public.donors.missionary_id donors_missionary_id_fkey",
  "public.follower_requests.missionary_id follower_requests_missionary_id_fkey",
  "public.follows.missionary_id follows_missionary_id_fkey",
  "public.missionary_tasks.missionary_id missionary_tasks_missionary_id_fkey",
  "public.posts.missionary_id posts_missionary_id_fkey",
]);

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5-Expand: nothing live reads or writes profiles.role, profiles.tenant_id, donors.profile_id or missionaries.profile_id, so Release 12 drops them without CASCADE (real stack)",
  () => {
    let db: Client;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db?.end();
    });

    async function undone(sql: string, params: unknown[]) {
      await db.query("SAVEPOINT wp5_expand_undone");

      try {
        const result = await db.query(sql, params);

        return result.rowCount === 1 ? null : `${result.rowCount ?? 0} rows`;
      } catch (error) {
        return readPgFailure(error).code ?? "unknown";
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT wp5_expand_undone");
        await db.query("RELEASE SAVEPOINT wp5_expand_undone");
      }
    }

    async function outcome(sql: string) {
      await db.query("SAVEPOINT wp5_expand_preflight");

      try {
        await db.query(sql);
        await db.query("RELEASE SAVEPOINT wp5_expand_preflight");

        return { code: null, message: "" };
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT wp5_expand_preflight");
        const { code, message } = readPgFailure(error);

        return { code: code ?? null, message };
      }
    }

    async function census() {
      const { rows } = await db.query<{
        donors: number;
        workers: number;
        shared: number;
      }>(
        `SELECT (SELECT count(*)::int FROM public.donors AS d WHERE d.profile_id IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM public.account_links AS al
                                    WHERE al.tenant_id = d.tenant_id AND al.user_id = d.profile_id AND al.party_id = d.party_id)) AS donors,
                (SELECT count(*)::int FROM public.missionaries AS m WHERE m.profile_id IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM public.account_links AS al
                                    WHERE al.tenant_id = m.tenant_id AND al.user_id = m.profile_id AND al.party_id = m.party_id)) AS workers,
                (SELECT count(*)::int FROM public.missionaries AS m
                  WHERE (SELECT count(*) FROM public.account_links AS al
                          WHERE al.tenant_id = m.tenant_id AND al.party_id = m.party_id) > 1) AS shared`,
      );

      const row = readRequiredRow(rows[0]);

      return [row.donors, row.workers, row.shared];
    }

    it("the migration's preflight sits inside its one transaction before the first function it replaces, so a refusal applies nothing (review N2)", () => {
      const text = readFileSync(EXPAND, "utf-8");
      expect(text.match(/^BEGIN;$/gm)).toHaveLength(1);
      expect(text.match(/^COMMIT;$/gm)).toHaveLength(1);
      const begin = text.indexOf("\nBEGIN;\n");
      const block = text.indexOf(LEGACY_LOGINS);
      const firstReplace = text.indexOf("\nCREATE OR REPLACE ");
      const commit = text.indexOf("\nCOMMIT;\n");
      expect(begin).toBeGreaterThan(0);
      expect(block).toBeGreaterThan(begin);
      expect(firstReplace).toBeGreaterThan(block);
      expect(commit).toBeGreaterThan(firstReplace);
      expect(LEGACY_LOGINS).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|GRANT|REVOKE)\b/,
      );
    });

    it("in one rolled-back transaction: a donor row and a worker row that name a login in profile_id with no account link to their Party make the preflight, and the migration's own transaction body, refuse with 55000 and both counts, changing nothing; once each login is linked to that Party it passes (review N2; other suites' leftover rows are set aside inside the transaction first)", () =>
      inTx(db, async () => {
        for (const sql of SET_ASIDE_OTHER_SUITES_ROWS) {
          await db.query(sql);
        }

        const id = fixtureIds();
        await db.query(fixtureSql(id));
        await expect(census()).resolves.toEqual([0, 0, 0]);
        await expect(outcome(LEGACY_LOGINS)).resolves.toEqual({
          code: null,
          message: "",
        });

        const donorParty = randomUUID();
        const workerParty = randomUUID();
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $3, 'Legacy donor'), ($2, $3, 'Legacy worker')",
          [donorParty, workerParty, id.TA],
        );
        await db.query(
          "INSERT INTO public.donors (tenant_id, party_id, profile_id, name) VALUES ($1, $2, $3, 'Legacy donor')",
          [id.TA, donorParty, id.US],
        );
        await db.query(
          "INSERT INTO public.missionaries (tenant_id, party_id, profile_id, legal_entity_id) VALUES ($1, $2, $3, $1)",
          [id.TA, workerParty, id.UBS],
        );
        await expect(census()).resolves.toEqual([1, 1, 0]);

        const refused = await outcome(LEGACY_LOGINS);
        expect(refused.code).toBe("55000");
        expect(refused.message).toMatch(
          /^WP5-Expand legacy login preflight failed: 1 donor rows and 1 worker rows name a login in profile_id with no account link from that login to their Party, and 0 worker rows sit on a Party that more than one login links; nothing was changed; run the census in docs\/security\/identity-person-anchor\.md/,
        );
        expect(refused.message).not.toContain(id.US);
        expect(refused.message).not.toContain(id.UBS);

        const text = readFileSync(EXPAND, "utf-8");

        const body = text.slice(
          text.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
          text.indexOf("\nCOMMIT;\n"),
        );

        const whole = await outcome(body);
        expect(whole.code).toBe("55000");
        expect(whole.message).toBe(refused.message);
        await expect(census()).resolves.toEqual([1, 1, 0]);

        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'profile_backfill')",
          [id.TA, id.US, donorParty],
        );
        await expect(census()).resolves.toEqual([0, 1, 0]);
        expect((await outcome(LEGACY_LOGINS)).code).toBe("55000");
        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'profile_backfill')",
          [id.TA, id.UBS, workerParty],
        );
        await expect(census()).resolves.toEqual([0, 0, 0]);
        await expect(outcome(LEGACY_LOGINS)).resolves.toEqual({
          code: null,
          message: "",
        });
      }));

    it("in one rolled-back transaction: a worker's Party that two logins link makes the preflight refuse with 55000 and its count; with one link it passes, and a donor-only Party that two logins link passes (review N2; other suites' leftover rows are set aside inside the transaction first)", () =>
      inTx(db, async () => {
        for (const sql of SET_ASIDE_OTHER_SUITES_ROWS) {
          await db.query(sql);
        }

        const id = fixtureIds();
        await db.query(fixtureSql(id));
        await expect(outcome(LEGACY_LOGINS)).resolves.toEqual({
          code: null,
          message: "",
        });

        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'profile_backfill')",
          [id.TA, id.US, id.pDA],
        );
        await expect(census()).resolves.toEqual([0, 0, 0]);
        await expect(outcome(LEGACY_LOGINS)).resolves.toEqual({
          code: null,
          message: "",
        });

        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'profile_backfill')",
          [id.TB, id.UBS, id.pMB],
        );
        await expect(census()).resolves.toEqual([0, 0, 1]);
        const refused = await outcome(LEGACY_LOGINS);
        expect(refused.code).toBe("55000");
        expect(refused.message).toMatch(
          /^WP5-Expand legacy login preflight failed: 0 donor rows and 0 worker rows name a login in profile_id with no account link from that login to their Party, and 1 worker rows sit on a Party that more than one login links;/,
        );

        await db.query(
          "DELETE FROM public.account_links WHERE tenant_id = $1 AND user_id = $2",
          [id.TB, id.UBS],
        );
        await expect(census()).resolves.toEqual([0, 0, 0]);
        await expect(outcome(LEGACY_LOGINS)).resolves.toEqual({
          code: null,
          message: "",
        });
      }));

    async function routineDefinitions() {
      const { rows } = await db.query<{ name: string; def: string }>(
        `SELECT ${SIGNATURE} AS name, pg_catalog.pg_get_functiondef(p.oid) AS def
           ${ROUTINES}
            AND p.prokind IN ('f', 'p')`,
      );

      return rows;
    }

    async function builtDynamicSql() {
      return (await routineDefinitions())
        .filter((row) => !RETIRED_FOR_CONTRACT_DROP.has(row.name))
        .filter((row) =>
          dynamicSqlSites(row.def).some(
            (site: { constant: boolean }) => !site.constant,
          ),
        )
        .map((row) => row.name)
        .sort();
    }

    async function pinProblems() {
      const built = await builtDynamicSql();

      const { rows } = await db.query<{ name: string; digest: string }>(
        `SELECT ${SIGNATURE} AS name, ${PIN_DIGEST} AS digest
           ${ROUTINES}
            AND (${SIGNATURE}) = ANY ($1::text[])`,
        [[...DYNAMIC_SQL_ROUTINES.keys()]],
      );

      const changed = new Set<string>();

      for (const row of rows) {
        if (DYNAMIC_SQL_ROUTINES.get(row.name)?.digest !== row.digest) {
          changed.add(row.name);
        }
      }

      return [...new Set([...built, ...DYNAMIC_SQL_ROUTINES.keys()])]
        .filter(
          (name) =>
            !built.includes(name) ||
            !DYNAMIC_SQL_ROUTINES.has(name) ||
            changed.has(name),
        )
        .sort();
    }

    async function liveReaders() {
      const catalog = await db.query<{ table_name: string; columns: string[] }>(
        `SELECT n.nspname || '.' || c.relname AS table_name, array_agg(DISTINCT a.attname::text) AS columns
           FROM pg_catalog.pg_class AS c
           JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
           JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
          WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
          GROUP BY n.nspname, c.relname`,
      );

      const columns = Object.fromEntries(
        catalog.rows.map((row) => [row.table_name, row.columns]),
      );

      const rows = await routineDefinitions();
      const schemas = new Set(rows.map((row) => row.name.split(".")[0]));

      const findingsByRoutine = rows.map((row) => ({
        name: row.name,
        findings: scanText("function.sql", row.def, { columns }),
      }));

      const onlyWorkerKeyFindings = (
        findings: {
          table: string;
          text?: string;
          uses?: readonly string[];
        }[],
      ) =>
        findings.length > 0 &&
        findings.every(
          (finding) =>
            WORKER_KEY_TABLES.has(finding.table) &&
            !(
              finding.table === "donors" &&
              (finding.uses?.some((use) => use.includes("profile_id")) ||
                /\bprofile_id\b/.test(finding.text ?? ""))
            ),
        );

      return {
        schemas,
        retired: rows
          .filter((row) => RETIRED_FOR_CONTRACT_DROP.has(row.name))
          .map((row) => row.name)
          .sort(),
        workerKey: findingsByRoutine
          .filter(
            (row) =>
              WORKER_KEY_RELEASE_12_ROUTINES.has(row.name) &&
              onlyWorkerKeyFindings(row.findings),
          )
          .map((row) => row.name)
          .sort(),
        live: findingsByRoutine
          .filter((row) => !RETIRED_FOR_CONTRACT_DROP.has(row.name))
          .filter(
            (row) =>
              row.findings.length > 0 &&
              !(
                WORKER_KEY_RELEASE_12_ROUTINES.has(row.name) &&
                onlyWorkerKeyFindings(row.findings)
              ),
          )
          .map((row) => row.name)
          .sort(),
      };
    }

    it("no live function or missionaries trigger outside the 16 signatures retired for the contract drop and the 13 worker-key overlap/retired signatures names a dropped column, in any schema, and each pinned signature exists exactly (red: 31 functions and 3 triggers still do)", async () => {
      const { live, retired, schemas, workerKey } = await liveReaders();

      for (const schema of [
        "authz",
        "document_cutover",
        "platform",
        "private",
        "public",
        "tenant_guard",
      ]) {
        expect(schemas, schema).toContain(schema);
      }

      expect(live).toEqual([]);
      expect(retired).toEqual([...RETIRED_FOR_CONTRACT_DROP].sort());
      expect(workerKey).toEqual([...WORKER_KEY_RELEASE_12_ROUTINES].sort());

      const triggers = await db.query<{ tgname: string }>(
        `SELECT t.tgname
           FROM pg_catalog.pg_trigger AS t
          WHERE NOT t.tgisinternal
            AND t.tgrelid IN ('public.missionaries'::regclass, 'public.donors'::regclass, 'public.profiles'::regclass)
            AND pg_catalog.pg_get_triggerdef(t.oid) ~ '\\m(profile_id|role)\\M'`,
      );

      expect(triggers.rows).toEqual([]);
    });

    it("the scan sees a planted hidden reader in each form the drop would break silently: probe s10's bare column in a two-table statement, a %ROWTYPE read in platform, an EXECUTE format() read in document_cutover, a quoted column and a composite field read on a branch no call takes (review of T-A4, probes 1 and 2), an escaped name in an EXECUTE format() argument (thread 4881722519) and a read a derived table's column list hides (thread 4881722552), and not a CTE named donors that projects account_links.user_id AS profile_id (the shadow CTE)", () =>
      inTx(db, async () => {
        await db.query(`CREATE FUNCTION private.wp5_planted_s10(p_user_id uuid) RETURNS void
          LANGUAGE plpgsql SET search_path TO '' AS $function$
          BEGIN
            PERFORM 1 FROM public.donors d JOIN public.parties pt ON pt.id = d.party_id WHERE profile_id = p_user_id;
          END $function$`);
        await db.query(`CREATE FUNCTION platform.wp5_planted_rowtype(p_id uuid) RETURNS uuid
          LANGUAGE plpgsql SET search_path TO '' AS $function$
          DECLARE
            v_worker public.missionaries%ROWTYPE;
          BEGIN
            SELECT * INTO v_worker FROM public.missionaries WHERE id = p_id;
            RETURN v_worker.profile_id;
          END $function$`);
        await db.query(`CREATE FUNCTION document_cutover.wp5_planted_execute(p_id uuid) RETURNS text
          LANGUAGE plpgsql SET search_path TO '' AS $function$
          DECLARE
            v_role text;
          BEGIN
            EXECUTE format('SELECT %I FROM public.profiles WHERE id = $1', 'role') INTO v_role USING p_id;
            RETURN v_role;
          END $function$`);
        await db.query(`CREATE FUNCTION private.wp5_planted_quoted(p_tenant_id uuid, p_user_id uuid) RETURNS void
          LANGUAGE plpgsql SET search_path TO '' AS $function$
          BEGIN
            IF EXISTS (SELECT 1 FROM public.account_links al WHERE al.user_id = p_user_id AND al.tenant_id = p_tenant_id AND al.linked_via = 'profile_backfill') THEN
              PERFORM d."profile_id" FROM public.donors AS d LIMIT 1;
            END IF;
          END $function$`);
        await db.query(`CREATE FUNCTION private.wp5_planted_composite(p_tenant_id uuid, p_user_id uuid) RETURNS void
          LANGUAGE plpgsql SET search_path TO '' AS $function$
          BEGIN
            IF EXISTS (SELECT 1 FROM public.account_links al WHERE al.user_id = p_user_id AND al.tenant_id = p_tenant_id AND al.linked_via = 'profile_backfill') THEN
              PERFORM (x.donor).profile_id FROM (SELECT d AS donor FROM public.donors AS d LIMIT 1) AS x;
            END IF;
          END $function$`);
        await db.query(`CREATE FUNCTION private.wp5_planted_escaped_execute(p uuid) RETURNS void
          LANGUAGE plpgsql SET search_path TO '' AS $function$
          BEGIN
            IF p IS NOT NULL THEN
              EXECUTE format('SELECT %I FROM %I', E'profile\\137id', 'donors');
            END IF;
          END $function$`);
        await db.query(`CREATE FUNCTION private.wp5_planted_derived_alias(p uuid) RETURNS void
          LANGUAGE plpgsql SET search_path TO '' AS $function$
          BEGIN
            IF p IS NOT NULL THEN
              PERFORM 1 FROM public.donors d WHERE EXISTS (SELECT profile_id FROM (SELECT 1 AS profile_id) x(kept_id));
            END IF;
          END $function$`);
        await db.query(`CREATE FUNCTION private.wp5_shadow_cte(p_tenant_id uuid, p_user_id uuid) RETURNS void
          LANGUAGE plpgsql SET search_path TO '' AS $function$
          BEGIN
            IF EXISTS (SELECT 1 FROM public.account_links al WHERE al.user_id = p_user_id AND al.tenant_id = p_tenant_id AND al.linked_via = 'profile_backfill') THEN
              PERFORM 1 FROM (WITH donors AS (SELECT user_id AS profile_id FROM public.account_links) SELECT d.profile_id FROM donors AS d) AS actual_links;
            END IF;
          END $function$`);
        expect((await liveReaders()).live).toEqual([
          "document_cutover.wp5_planted_execute(uuid)",
          "platform.wp5_planted_rowtype(uuid)",
          "private.wp5_planted_composite(uuid, uuid)",
          "private.wp5_planted_derived_alias(uuid)",
          "private.wp5_planted_escaped_execute(uuid)",
          "private.wp5_planted_quoted(uuid, uuid)",
          "private.wp5_planted_s10(uuid)",
        ]);
      }));

    it("every surviving routine that runs SQL built from values at run time, which no scan can read, is on the pinned list with its reason and the digest of what was read, so a pinned routine that changes, such as crm_donor_text_page with its guard widened to profile_id, fails until a person reads it again (thread 4879256197), and a planted one is seen (review of T-A4, probe 3)", () =>
      inTx(db, async () => {
        await expect(builtDynamicSql()).resolves.toEqual(
          [...DYNAMIC_SQL_ROUTINES.keys()].sort(),
        );
        await expect(
          pinProblems(),
          "A pinned dynamic-SQL routine changed, or one builds SQL from values without a pin: read each named routine again, then update its digest and reason in DYNAMIC_SQL_ROUTINES",
        ).resolves.toEqual([]);

        for (const { digest, reason } of DYNAMIC_SQL_ROUTINES.values()) {
          expect(digest).toMatch(/^[0-9a-f]{32}$/);
          expect(reason.length).toBeGreaterThan(80);
        }

        const crm = "public.crm_donor_text_page(uuid, text, boolean, integer)";
        const guard = "p_column NOT IN ('name', 'type', 'status')";
        await db.query("SAVEPOINT wp5_widened_guard");

        const current = await db.query<{ def: string }>(
          `SELECT pg_catalog.pg_get_functiondef('${crm}'::regprocedure) AS def`,
        );

        expect(readRequiredRow(current.rows[0]).def).toContain(guard);
        await db.query(
          readRequiredRow(current.rows[0]).def.replace(
            guard,
            "p_column NOT IN ('name', 'type', 'status', 'profile_id')",
          ),
        );
        await expect(pinProblems()).resolves.toEqual([crm]);
        await db.query("ROLLBACK TO SAVEPOINT wp5_widened_guard");
        await db.query(`CREATE FUNCTION private.wp5_planted_built(p_tenant_id uuid, p_user_id uuid) RETURNS void
          LANGUAGE plpgsql SET search_path TO '' AS $function$
          BEGIN
            IF EXISTS (SELECT 1 FROM public.account_links al WHERE al.user_id = p_user_id AND al.tenant_id = p_tenant_id AND al.linked_via = 'profile_backfill') THEN
              DECLARE field_name text := 'profile_id'; BEGIN EXECUTE 'SELECT ' || quote_ident(field_name) || ' FROM public.donors LIMIT 1'; END;
            END IF;
          END $function$`);
        await expect(builtDynamicSql()).resolves.toEqual(
          [
            ...DYNAMIC_SQL_ROUTINES.keys(),
            "private.wp5_planted_built(uuid, uuid)",
          ].sort(),
        );
      }));

    it("lists every object that depends on the four columns: only their own keys, constraints, indexes and default, which drop with them; no view, policy, trigger, routine or other table's foreign key (PLAN:1013, :1015)", async () => {
      const { rows } = await db.query<{ dependent: string; kind: string }>(
        `SELECT DISTINCT c.relname || '.' || a.attname || ': ' || pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid) AS dependent,
                d.classid::regclass::text AS kind
           FROM pg_catalog.pg_depend AS d
           JOIN pg_catalog.pg_class AS c ON c.oid = d.refobjid
           JOIN pg_catalog.pg_attribute AS a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
          WHERE d.refclassid = 'pg_catalog.pg_class'::regclass
            AND (d.refobjid, a.attname) IN ${LEGACY_COLUMN_KEYS}
          ORDER BY 1`,
      );

      expect(rows.map((row) => row.dependent)).toEqual(COLUMN_DEPENDENTS);
      expect([...new Set(rows.map((row) => row.kind))].sort()).toEqual([
        "pg_attrdef",
        "pg_class",
        "pg_constraint",
      ]);

      const keys = await db.query<{ key: string }>(
        `SELECT cn.nspname || '.' || cl.relname || ' ' || c.conname || ' ' || pg_catalog.pg_get_constraintdef(c.oid) AS key
           FROM pg_catalog.pg_constraint AS c
           JOIN pg_catalog.pg_class AS cl ON cl.oid = c.conrelid
           JOIN pg_catalog.pg_namespace AS cn ON cn.oid = cl.relnamespace
          WHERE c.contype = 'f'
            AND (EXISTS (SELECT 1 FROM pg_catalog.pg_attribute AS a
                          WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
                            AND (a.attrelid, a.attname) IN ${LEGACY_COLUMN_KEYS})
              OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute AS a
                          WHERE a.attrelid = c.confrelid AND a.attnum = ANY (c.confkey)
                            AND (a.attrelid, a.attname) IN ${LEGACY_COLUMN_KEYS}))
          ORDER BY 1`,
      );

      expect(keys.rows.map((row) => row.key)).toEqual([
        "public.donors donors_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES profiles(id)",
        "public.missionaries missionaries_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE",
        "public.profiles profiles_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT",
      ]);
    });

    it("PLAN:1013's foreign-key half: no column named missionary_id points at profiles outside the five profile-keyed ones moved in Release 13 (B11); one of them may go early, also before this case runs (review of T-A4, the removed key), and a new one is seen", () =>
      inTx(db, async () => {
        const unpinned = async () => {
          const { rows } = await db.query<{ key: string }>(
            `SELECT n.nspname || '.' || cl.relname || '.' || a.attname || ' ' || c.conname AS key
           FROM pg_catalog.pg_constraint AS c
           JOIN pg_catalog.pg_class AS cl ON cl.oid = c.conrelid
           JOIN pg_catalog.pg_namespace AS n ON n.oid = cl.relnamespace
           JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
          WHERE c.contype = 'f'
            AND c.confrelid = 'public.profiles'::regclass
            AND a.attname = 'missionary_id'
          ORDER BY 1`,
          );

          return rows
            .map((row) => row.key)
            .filter((key) => !PROFILE_KEYED_MISSIONARY_IDS.has(key));
        };

        for (const removedBefore of [false, true]) {
          await db.query("SAVEPOINT wp5_removed_key");

          if (removedBefore) {
            await db.query(
              "ALTER TABLE public.posts DROP CONSTRAINT IF EXISTS posts_missionary_id_fkey",
            );
          }

          await expect(unpinned()).resolves.toEqual([]);
          await db.query(
            "ALTER TABLE public.posts DROP CONSTRAINT IF EXISTS posts_missionary_id_fkey",
          );
          await expect(unpinned()).resolves.toEqual([]);
          await db.query(
            "CREATE TABLE private.wp5_planted_keyed (id uuid PRIMARY KEY, missionary_id uuid REFERENCES public.profiles (id))",
          );
          await expect(unpinned()).resolves.toEqual([
            "private.wp5_planted_keyed.missionary_id wp5_planted_keyed_missionary_id_fkey",
          ]);
          await db.query("ROLLBACK TO SAVEPOINT wp5_removed_key");
        }
      }));

    it("nothing outside the retired signatures depends on or calls one of them: no policy, view, default or routine records a dependency, and no surviving routine body calls one with a retired signature's argument count, so a caller of a safe overload of a retired name is left alone, also when the catalog already holds that overload and the review's caller (review of T-A4, the safe overload), and planted callers are seen, also by a quoted schema or name, in upper case or with a comment and a line break before the bracket, while a quoted call of the safe overload is left alone (review of T-A4, thread 4879256206); an ARRAY, a nested call or a string among the arguments adds none (thread 4879256173), nor a dollar-quoted one holding a comma (thread 4881722546), and a call spelled with an escape in EXECUTE text or as a U&\"\" name is seen in every surviving body, since no name filter runs first", () =>
      inTx(db, async () => {
        for (const heldBefore of [false, true]) {
          await db.query("SAVEPOINT wp5_safe_overload");

          if (heldBefore) {
            await db.query(
              "DO $probe$ BEGIN IF to_regprocedure('public.missionary_directory(boolean)') IS NULL THEN CREATE FUNCTION public.missionary_directory(boolean) RETURNS boolean LANGUAGE sql AS 'SELECT $1'; END IF; IF to_regprocedure('private.review_safe_call()') IS NULL THEN CREATE FUNCTION private.review_safe_call() RETURNS boolean LANGUAGE sql AS ' SELECT public.missionary_directory(true) '; END IF; END $probe$",
            );
          }

          await db.query(
            "DO $plant$ BEGIN IF to_regprocedure('public.missionary_directory(boolean)') IS NULL THEN CREATE FUNCTION public.missionary_directory(boolean) RETURNS boolean LANGUAGE sql AS 'SELECT $1'; END IF; END $plant$",
          );
          await db.query(
            "CREATE FUNCTION private.wp5_planted_safe_call() RETURNS void LANGUAGE plpgsql AS $$BEGIN PERFORM public.missionary_directory(true); END$$",
          );
          await db.query(
            "CREATE FUNCTION private.wp5_planted_retired_caller(p uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN PERFORM public.missionary_directory(p, p, p); END$$",
          );
          await db.query(
            `CREATE FUNCTION private.wp5_planted_quoted_caller(p uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN PERFORM public."missionary_directory"(p, p, p); END$$`,
          );
          await db.query(
            `CREATE FUNCTION private.wp5_planted_quoted_schema_caller(p uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN PERFORM "public"."missionary_directory"(p, p, p); END$$`,
          );
          await db.query(
            `CREATE FUNCTION private.wp5_planted_schema_quoted_caller(p uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN PERFORM "public".missionary_directory(p, p, p); END$$`,
          );
          await db.query(
            `CREATE FUNCTION private.wp5_planted_upper_caller(p uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN PERFORM PUBLIC.MISSIONARY_DIRECTORY(p, p, p); END$$`,
          );
          await db.query(
            `CREATE FUNCTION private.wp5_planted_spaced_caller(p uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN PERFORM public.missionary_directory /* x */\n            (p, p, p); END$$`,
          );
          await db.query(
            "CREATE FUNCTION private.wp5_planted_array_caller(p uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN PERFORM public.missionary_workspace_activities(p, p, ARRAY[p, p, p]); END$$",
          );
          await db.query(
            "CREATE FUNCTION private.wp5_planted_nested_caller(p uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN PERFORM public.missionary_workspace_activities(p, coalesce(p, p), '{a,b}'::uuid[]); END$$",
          );
          await db.query(
            "CREATE FUNCTION private.wp5_planted_dollar_caller(p uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN IF p IS NOT NULL THEN PERFORM public.missionary_workspace_activity_create(p,p,p,$txt$a,b$txt$,'b','c',now()); END IF; END$$",
          );
          await db.query(
            "CREATE FUNCTION private.wp5_planted_escaped_caller(p uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN IF p IS NOT NULL THEN EXECUTE E'SELECT public.missionary\\137directory($1, $2, $3)' USING p, p, p; END IF; END$$",
          );
          await db.query(
            `CREATE FUNCTION private.wp5_planted_unicode_caller(p uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN IF p IS NOT NULL THEN PERFORM public.U&"missionary\\005fdirectory"(p, p, p); END IF; END$$`,
          );
          await db.query(
            `CREATE FUNCTION private.wp5_planted_quoted_safe_call() RETURNS void LANGUAGE plpgsql AS $$BEGIN PERFORM public."missionary_directory"(true); END$$`,
          );

          const { rows } = await db.query<{
            sig: string;
            oid: number;
            schema: string;
            name: string;
            nargs: number;
            defaults: number;
          }>(
            `SELECT ${SIGNATURE} AS sig, p.oid::int AS oid, n.nspname AS schema, p.proname AS name,
                  p.pronargs::int AS nargs, p.pronargdefaults::int AS defaults
           FROM pg_catalog.pg_proc AS p
           JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
          WHERE n.nspname IN ('public', 'authz')`,
          );

          const retired = rows.filter((row) =>
            RETIRED_FOR_CONTRACT_DROP.has(row.sig),
          );

          expect(retired.map((row) => row.sig).sort()).toEqual(
            [...RETIRED_FOR_CONTRACT_DROP].sort(),
          );

          const dependents = await db.query<{ dependent: string }>(
            `SELECT pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid) AS dependent
           FROM pg_catalog.pg_depend AS d
          WHERE d.refclassid = 'pg_catalog.pg_proc'::regclass
            AND d.refobjid = ANY ($1::oid[])
            AND d.deptype = 'n'`,
            [retired.map((row) => row.oid)],
          );

          expect(dependents.rows).toEqual([]);

          const callers = await db.query<{
            sig: string;
            body: string;
            conforming: boolean;
          }>(
            `SELECT ${SIGNATURE} AS sig, p.prosrc AS body,
              coalesce((SELECT split_part(setting, '=', 2)::boolean FROM unnest(p.proconfig) setting
                         WHERE setting LIKE 'standard\\_conforming\\_strings=%'), current_setting('standard_conforming_strings')::boolean) AS conforming
           FROM pg_catalog.pg_proc AS p
           JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND n.nspname !~ '^pg_(toast|temp)'`,
          );

          expect(
            callers.rows
              .filter((row) => !RETIRED_FOR_CONTRACT_DROP.has(row.sig))
              .filter((row) =>
                retired.some((target) =>
                  callArities(
                    row.body,
                    target.schema,
                    target.name,
                    row.conforming,
                  ).some(
                    (arity: number | null) =>
                      arity === null ||
                      (arity >= target.nargs - target.defaults &&
                        arity <= target.nargs),
                  ),
                ),
              )
              .map((row) => row.sig)
              .sort(),
          ).toEqual([
            "private.wp5_planted_array_caller(uuid)",
            "private.wp5_planted_dollar_caller(uuid)",
            "private.wp5_planted_escaped_caller(uuid)",
            "private.wp5_planted_nested_caller(uuid)",
            "private.wp5_planted_quoted_caller(uuid)",
            "private.wp5_planted_quoted_schema_caller(uuid)",
            "private.wp5_planted_retired_caller(uuid)",
            "private.wp5_planted_schema_quoted_caller(uuid)",
            "private.wp5_planted_spaced_caller(uuid)",
            "private.wp5_planted_unicode_caller(uuid)",
            "private.wp5_planted_upper_caller(uuid)",
          ]);
          await db.query("ROLLBACK TO SAVEPOINT wp5_safe_overload");
        }
      }));

    it("no trigger function on donors, missionaries or profiles reads a dropped column through NEW or OLD, quoted or not; the table is the one pg_trigger binds, since a trigger function's text never names it, and planted trigger functions that do are seen (review of T-A4, probe 4)", () =>
      inTx(db, async () => {
        const reading = async () =>
          (
            await db.query<{ table_name: string; name: string; def: string }>(
              `SELECT DISTINCT c.relname AS table_name, n.nspname || '.' || p.proname AS name,
                      pg_catalog.pg_get_functiondef(p.oid) AS def
                 FROM pg_catalog.pg_trigger AS t
                 JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
                 JOIN pg_catalog.pg_proc AS p ON p.oid = t.tgfoid
                 JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
                WHERE NOT t.tgisinternal
                  AND t.tgrelid IN ('public.missionaries'::regclass, 'public.donors'::regclass, 'public.profiles'::regclass)`,
            )
          ).rows
            .filter(
              (row) => triggerRowFindings(row.def, row.table_name).length > 0,
            )
            .map((row) => `${row.table_name} ${row.name}`)
            .sort();

        await expect(reading()).resolves.toEqual([]);

        const workerKeyTriggers = (
          await db.query<{ table_name: string; name: string; def: string }>(
            `SELECT DISTINCT c.relname AS table_name, n.nspname || '.' || p.proname AS name,
                    pg_catalog.pg_get_functiondef(p.oid) AS def
               FROM pg_catalog.pg_trigger AS t
               JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
               JOIN pg_catalog.pg_proc AS p ON p.oid = t.tgfoid
               JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
              WHERE NOT t.tgisinternal
                AND t.tgrelid IN (
                  'public.donors'::regclass,
                  'public.posts'::regclass,
                  'public.follows'::regclass,
                  'public.follower_requests'::regclass,
                  'public.missionary_tasks'::regclass
                )`,
          )
        ).rows
          .filter(
            (row) => triggerRowFindings(row.def, row.table_name).length > 0,
          )
          .map((row) => `${row.table_name} ${row.name}`)
          .sort();

        expect(workerKeyTriggers).toEqual([
          "posts private.posts_review_on_write",
        ]);

        await db.query(`CREATE FUNCTION private.wp5_planted_row_read() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF NEW.profile_id IS DISTINCT FROM OLD.profile_id THEN RETURN NEW; END IF;
            RETURN NEW;
          END $$`);
        await db.query(
          "CREATE TRIGGER wp5_planted_row_read BEFORE UPDATE ON public.missionaries FOR EACH ROW EXECUTE FUNCTION private.wp5_planted_row_read()",
        );
        await db.query(
          `CREATE FUNCTION private.wp5_planted_quoted_delete() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN PERFORM OLD."profile_id"; RETURN OLD; END$$`,
        );
        await db.query(
          "CREATE TRIGGER wp5_planted_quoted_delete BEFORE DELETE ON public.donors FOR EACH ROW EXECUTE FUNCTION private.wp5_planted_quoted_delete()",
        );
        await db.query(
          `CREATE FUNCTION private.wp5_planted_paren_new() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN PERFORM (NEW).role; RETURN NEW; END$$`,
        );
        await db.query(
          "CREATE TRIGGER wp5_planted_paren_new BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.wp5_planted_paren_new()",
        );
        await expect(reading()).resolves.toEqual([
          "donors private.wp5_planted_quoted_delete",
          "missionaries private.wp5_planted_row_read",
          "profiles private.wp5_planted_paren_new",
        ]);
      }));

    it("in one rolled-back transaction: no trigger column list names missionaries.profile_id, the 16 retired signatures and then the four columns drop without CASCADE, every SQL routine but a planted hidden reader still compiles, every surviving routine called with NULL arguments, private.login_party for every linked or member account (its profile_backfill branch included) and a DELETE of a fixture row and a fresh row on each of the three tables, each success removing exactly one row while a DELETE that matches none is no success (thread 4879256189), answer as they did before the drop but for planted readers (review of T-A4), and a new login, a restricted worker's post, donor_is_restricted_party, a signed-in gift through tenant_guard.money_apply_payment_event, private.accept_worker_invitation (D-18, AL-2678 worker-keys expand: derivation ended so accepting a worker link leaves unkeyed posts null while keyed posts remain constrained by posts_assignment_fkey) and a claim redemption all still work (red: the drop fails on the missionaries triggers)", () =>
      inTx(db, async () => {
        const tgattr = await db.query(
          `SELECT t.tgname
             FROM pg_catalog.pg_trigger AS t
             JOIN pg_catalog.pg_attribute AS a
               ON a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr::int2[])
            WHERE t.tgrelid = 'public.missionaries'::regclass
              AND a.attname = 'profile_id'`,
        );

        expect(tgattr.rows).toEqual([]);

        const id = fixtureIds();
        await db.query(fixtureSql(id));
        const payments = await seedTwoTenants(db);

        await db.query(`CREATE FUNCTION private.wp5_planted_sql_reader(p_user_id uuid) RETURNS boolean
          LANGUAGE sql STABLE SET search_path TO '' AS $function$
            SELECT EXISTS (SELECT 1 FROM public.donors d JOIN public.parties pt ON pt.id = d.party_id WHERE profile_id = p_user_id)
          $function$`);
        await db.query(`CREATE FUNCTION private.wp5_planted_null_path(p_id uuid) RETURNS void
          LANGUAGE plpgsql SET search_path TO '' AS $function$
          DECLARE
            field_name text := 'profile_id';
          BEGIN
            IF p_id IS NULL THEN
              EXECUTE 'SELECT ' || quote_ident(field_name) || ' FROM public.donors LIMIT 1';
            END IF;
          END $function$`);
        await db.query(PLANT_REFUSALS);
        await db.query(`CREATE FUNCTION private.wp5_planted_login_party(p_tenant_id uuid, p_user_id uuid) RETURNS uuid
          LANGUAGE plpgsql STABLE SET search_path TO '' AS $function$
          DECLARE
            field_name text := 'profile_id';
          BEGIN
            IF EXISTS (SELECT 1 FROM public.account_links al WHERE al.user_id = p_user_id AND al.tenant_id = p_tenant_id AND al.linked_via = 'profile_backfill') THEN
              EXECUTE 'SELECT ' || quote_ident(field_name) || ' FROM public.donors LIMIT 1';
            END IF;
            RETURN private.login_party(p_tenant_id, p_user_id);
          END $function$`);

        const fresh = {
          donorParty: randomUUID(),
          donor: randomUUID(),
          workerParty: randomUUID(),
          worker: randomUUID(),
          login: randomUUID(),
          plantedParty: randomUUID(),
          planted: randomUUID(),
        };

        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $4, 'Fresh donor'), ($2, $4, 'Fresh worker'), ($3, $4, 'Planted donor')",
          [fresh.donorParty, fresh.workerParty, fresh.plantedParty, id.TA],
        );
        await db.query(
          "INSERT INTO public.donors (id, tenant_id, party_id, name) VALUES ($1, $3, $2, 'Fresh donor'), ($4, $3, $5, 'Planted donor')",
          [
            fresh.donor,
            fresh.donorParty,
            id.TA,
            fresh.planted,
            fresh.plantedParty,
          ],
        );
        await db.query(
          "INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id) VALUES ($1, $2, $3, $2)",
          [fresh.worker, id.TA, fresh.workerParty],
        );
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [fresh.login, `wp5-expand-fresh-${fresh.login}@example.test`],
        );
        await db.query(
          `CREATE FUNCTION private.wp5_planted_delete_row() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN PERFORM OLD."profile_id"; RETURN OLD; END$$`,
        );
        await db.query(
          `CREATE TRIGGER wp5_planted_delete_row BEFORE DELETE ON public.donors FOR EACH ROW WHEN (OLD.id = '${fresh.planted}'::uuid) EXECUTE FUNCTION private.wp5_planted_delete_row()`,
        );

        const deletions = [
          ["donors", "fixture", id.dA],
          ["donors", "fresh", fresh.donor],
          ["donors", "planted", fresh.planted],
          ["donors", "missing", randomUUID()],
          ["missionaries", "fixture", id.mA],
          ["missionaries", "fresh", fresh.worker],
          ["profiles", "fixture", id.US],
          ["profiles", "fresh", fresh.login],
        ] as const;

        const deleteEach = async () => {
          const codes: string[] = [];

          for (const [table, kind, row] of deletions) {
            const code = await undone(
              `DELETE FROM public.${table} WHERE id = $1`,
              [row],
            );

            codes.push(`${table} ${kind} ${code ?? "ok"}`);
          }

          return codes;
        };

        await db.query(
          "CREATE TEMP TABLE wp5_called (pass text, sig text, code text, said text) ON COMMIT DROP",
        );
        await db.query(
          "CREATE TEMP TABLE wp5_logins (pass text, fn text, tenant_id uuid, user_id uuid, backfilled boolean, party uuid, code text) ON COMMIT DROP",
        );
        await db.query(CALL_EVERY_ROUTINE("before"));
        await db.query(LOGIN_EVERY_ACCOUNT("before"));
        const deletedBefore = await deleteEach();

        await db.query(
          `DROP FUNCTION ${[...RETIRED_FOR_CONTRACT_DROP].join(", ")} RESTRICT`,
        );
        await db.query(DROP_LEGACY_COLUMNS);
        expect((await liveReaders()).retired).toEqual([]);

        await db.query(CALL_EVERY_ROUTINE("after"));

        const called = await db.query<{
          sig: string;
          before: Answer;
          after: Answer;
        }>(
          `SELECT a.sig, jsonb_build_object('code', b.code, 'said', b.said) AS before,
                  jsonb_build_object('code', a.code, 'said', a.said) AS after
             FROM pg_temp.wp5_called AS a
             JOIN pg_temp.wp5_called AS b ON b.pass = 'before' AND b.sig = a.sig
            WHERE a.pass = 'after'
            ORDER BY a.sig COLLATE "C"`,
        );

        expect(called.rows.length).toBeGreaterThan(900);
        expect(
          called.rows
            .filter((row) => row.before.code !== row.after.code)
            .map(
              (row) =>
                `${row.sig} ${nameOfAnswer(row.before)} -> ${nameOfAnswer(row.after)}`,
            ),
        ).toEqual([
          "private.wp5_planted_catches_the_lost_column(uuid) refused under every plan -> ok",
          "private.wp5_planted_loses_its_rows(uuid) refused under every plan -> ok",
          "private.wp5_planted_null_path(uuid) ok -> 42703",
          "private.wp5_planted_reads_behind_a_later_plan(uuid) ok -> 42703",
          "private.wp5_planted_reads_behind_a_plan(uuid) ok -> 42703",
          "private.wp5_planted_reads_behind_nested_loops(uuid) ok -> 42703",
          "private.wp5_planted_refused_from_then_on(uuid) ok -> refused under every plan",
          "private.wp5_planted_refused_then_reads(uuid) refused under every plan -> 42703",
          "private.wp5_planted_refused_then_reads_behind_a_plan(uuid) refused under every plan -> 42703",
          "private.wp5_planted_refused_with_other_words(uuid) ok -> 42501",
          "private.wp5_planted_refused_with_other_words_then_answers(uuid) 42501 -> ok",
          "private.wp5_planted_sql_reader(uuid) ok -> 42703",
        ]);

        await db.query(LOGIN_EVERY_ACCOUNT("after"));

        const logins = await db.query<{
          fn: string;
          account: string;
          backfilled: boolean;
          before: string;
          after: string;
        }>(
          `SELECT a.fn, a.tenant_id || ' ' || a.user_id AS account, a.backfilled,
                  coalesce(b.party::text, b.code, 'null') AS before,
                  coalesce(a.party::text, a.code, 'null') AS after
             FROM pg_temp.wp5_logins AS a
             JOIN pg_temp.wp5_logins AS b
               ON b.pass = 'before' AND b.fn = a.fn AND b.tenant_id = a.tenant_id AND b.user_id = a.user_id
            WHERE a.pass = 'after'
            ORDER BY 1, 2`,
        );

        const real = logins.rows.filter(
          (row) => row.fn === "private.login_party",
        );

        expect(real.filter((row) => row.backfilled).length).toBeGreaterThan(5);
        expect(
          real.find((row) => row.account === `${id.TA} ${id.UDA}`)?.before,
        ).toBe(id.pDA);
        expect(real.filter((row) => row.before !== row.after)).toEqual([]);

        const planted = logins.rows.filter(
          (row) => row.fn === "private.wp5_planted_login_party",
        );

        expect(planted).toHaveLength(real.length);
        expect(
          planted
            .filter((row) => row.before !== row.after)
            .map((row) => `${row.account} ${row.after}`),
        ).toEqual(
          planted
            .filter((row) => row.backfilled)
            .map((row) => `${row.account} 42703`),
        );

        await expect(deleteEach()).resolves.toEqual(
          deletedBefore.map((line) =>
            line === "donors planted ok" ? "donors planted 42703" : line,
          ),
        );
        expect(deletedBefore).toContain("donors planted ok");
        expect(deletedBefore).toEqual([
          "donors fixture 23503",
          "donors fresh ok",
          "donors planted ok",
          "donors missing 0 rows",
          "missionaries fixture 23503",
          "missionaries fresh ok",
          "profiles fixture ok",
          "profiles fresh ok",
        ]);

        await db.query("SET LOCAL check_function_bodies = on");
        await db.query(
          "CREATE TEMP TABLE wp5_recompiled (sig text, code text) ON COMMIT DROP",
        );
        await db.query(`DO $recompile$
          DECLARE
            r record;
          BEGIN
            FOR r IN
              SELECT p.oid, ${SIGNATURE} AS sig
                FROM pg_catalog.pg_proc AS p
                JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
                JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
               WHERE l.lanname = 'sql'
                 AND p.prokind IN ('f', 'p')
                 AND n.nspname NOT IN ('pg_catalog', 'information_schema')
                 AND n.nspname !~ '^pg_(toast|temp)'
                 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS d
                                  WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
            LOOP
              BEGIN
                EXECUTE pg_catalog.pg_get_functiondef(r.oid);
                INSERT INTO pg_temp.wp5_recompiled VALUES (r.sig, NULL);
              EXCEPTION WHEN OTHERS THEN
                INSERT INTO pg_temp.wp5_recompiled VALUES (r.sig, SQLSTATE);
              END;
            END LOOP;
          END $recompile$`);

        const recompiled = await db.query<{ sig: string; code: string | null }>(
          "SELECT sig, code FROM pg_temp.wp5_recompiled ORDER BY sig",
        );

        expect(recompiled.rows.length).toBeGreaterThan(300);
        expect(
          recompiled.rows
            .filter((row) => row.code !== null)
            .map((row) => `${row.sig} ${row.code}`),
        ).toEqual(["private.wp5_planted_sql_reader(uuid) 42703"]);

        const login = randomUUID();
        await db.query(
          `INSERT INTO auth.users (id, email, raw_user_meta_data, raw_app_meta_data)
           VALUES ($1, $2, $3, $4)`,
          [
            login,
            `wp5-expand-${login}@example.test`,
            {
              first_name: "Wren",
              last_name: "Hale",
              avatar_url: "https://images.example.test/chosen.png",
            },
            { tenant_id: id.TA },
          ],
        );

        const profile = await db.query(
          "SELECT id, user_id, email, first_name, last_name, full_name, avatar_url FROM public.profiles WHERE id = $1",
          [login],
        );

        expect(profile.rows).toEqual([
          {
            id: login,
            user_id: login,
            email: `wp5-expand-${login}@example.test`,
            first_name: "Wren",
            last_name: "Hale",
            full_name: "Wren Hale",
            avatar_url: null,
          },
        ]);

        await db.query(
          "UPDATE public.parties SET security_level = 'restricted', security_level_source = 'manual', public_alias = 'Alder' WHERE id = $1",
          [id.pMA],
        );

        const post = await db.query(
          `INSERT INTO public.posts (tenant_id, ministry_assignment_id, content, visibility, status)
           VALUES ($1, $2, 'wp5 expand restricted', 'public', 'published')
           RETURNING ministry_assignment_id, worker_withheld`,
          [id.TA, id.mA],
        );

        expect(post.rows).toEqual([
          { ministry_assignment_id: id.mA, worker_withheld: true },
        ]);

        const restricted = () =>
          db
            .query(
              "SELECT public.donor_is_restricted_party(d) AS r FROM public.donors AS d WHERE d.id = $1",
              [id.dA],
            )
            .then((r) => readBoolean(readColumn(r.rows[0], "r")));

        await expect(restricted()).resolves.toBe(false);
        await db.query(
          "UPDATE public.parties SET security_level = 'restricted', security_level_source = 'manual', public_alias = 'Birch' WHERE id = $1",
          [id.pDAB],
        );
        await expect(restricted()).resolves.toBe(true);

        const giver = await person(db, payments.A, {
          link: true,
          partyName: "Linked Giver",
        });

        const intake = await giftIntake(db, payments.A, {
          actor: { user: giver.user, email: giver.email, confirmed: true },
        });

        await pay(db, intake);

        const gift = await db.query(
          `SELECT d.party_id, (SELECT count(*)::int FROM public.donors AS o
                                 WHERE o.tenant_id = d.tenant_id AND o.party_id = d.party_id) AS donors
             FROM public.donations AS g
             JOIN public.donors AS d ON d.tenant_id = g.tenant_id AND d.id = g.donor_id
            WHERE g.id = $1`,
          [intake.donationId],
        );

        expect(gift.rows).toEqual([{ party_id: giver.party, donors: 1 }]);

        const worker = randomUUID();
        const invited = randomUUID();
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [invited, `wp5-expand-worker-${invited}@example.test`],
        );
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Invited worker')",
          [worker, id.TA],
        );

        const workerRow = readRowId(
          (
            await db.query(
              "INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id) VALUES ($1, $2, $1) RETURNING id",
              [id.TA, worker],
            )
          ).rows[0],
        );

        await db.query(
          "INSERT INTO public.posts (tenant_id, missionary_id, content, visibility, status) VALUES ($1, $2, 'written before', 'public', 'published')",
          [id.TA, invited],
        );
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          id.TA,
        ]);

        const accepted = await db.query(
          "SELECT private.accept_worker_invitation($1, $2, $3) AS r",
          [id.TA, worker, invited],
        );

        expect(accepted.rows).toEqual([{ r: workerRow }]);

        const written = await db.query(
          `SELECT (SELECT array_agg(linked_via) FROM public.account_links WHERE tenant_id = $1 AND user_id = $2) AS links,
                  (SELECT array_agg(ministry_assignment_id) FROM public.posts WHERE tenant_id = $1 AND missionary_id = $2) AS keys`,
          [id.TA, invited],
        );

        expect(written.rows).toEqual([{ links: ["invitation"], keys: [null] }]);

        const keyedPost = await db.query(
          "INSERT INTO public.posts (tenant_id, ministry_assignment_id, content, visibility, status) VALUES ($1, $2, 'written after', 'public', 'published') RETURNING ministry_assignment_id",
          [id.TA, workerRow],
        );

        expect(keyedPost.rows).toEqual([{ ministry_assignment_id: workerRow }]);

        const claimant = randomUUID();
        const claimEmail = `wp5-expand-claim-${claimant}@example.test`;
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [claimant, claimEmail],
        );
        await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [
          claimant,
        ]);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          id.TA,
        ]);

        const claimedParty = readText(
          readColumn(
            (
              await db.query(
                "SELECT public.donor_party_for_insert($1, null, 'Claimed giver', $2) AS p",
                [id.TA, claimEmail],
              )
            ).rows[0],
            "p",
          ),
        );

        await db.query(
          "SELECT private.insert_giver_donor($1, $2, 'Claimed giver', $3, null)",
          [id.TA, claimedParty, claimEmail],
        );
        await db.query("SELECT set_config('app.current_tenant_id', '', true)");
        const as = keepAs(db, { claimant, TA: id.TA });

        const inTenant = {
          sub: "claimant",
          headers: { "x-asym-tenant": id.TA },
        };

        await expect(
          as(
            "authenticated",
            inTenant,
            `SELECT public.start_account_claim('${id.TA}') AS r`,
          ),
        ).resolves.toEqual({
          rows: [{ r: { status: "received" } }],
          code: null,
          message: "",
        });

        const pending = await db.query(
          "SELECT id FROM public.account_claim_requests WHERE tenant_id = $1 AND requested_by = $2 AND status = 'pending'",
          [id.TA, claimant],
        );

        expect(pending.rows).toHaveLength(1);
        const token = randomBytes(32).toString("base64url");

        const issued = await db.query(
          "SELECT public.issue_account_claim_token($1, $2) AS r",
          [
            readRowId(pending.rows[0]),
            createHash("sha256").update(token, "utf-8").digest(),
          ],
        );

        expect(readColumn(issued.rows[0], "r")).toMatchObject({ issued: true });
        await db.query("SELECT set_config('app.current_tenant_id', '', true)");
        await expect(
          as(
            "authenticated",
            inTenant,
            `SELECT public.redeem_account_claim('${id.TA}', '${token}') AS r`,
          ),
        ).resolves.toEqual({
          rows: [{ r: { status: "linked" } }],
          code: null,
          message: "",
        });

        const claimed = await db.query(
          "SELECT party_id FROM public.account_links WHERE tenant_id = $1 AND user_id = $2",
          [id.TA, claimant],
        );

        expect(claimed.rows).toEqual([{ party_id: claimedParty }]);
      }));
  },
);
