import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  fixtureIds,
  fixtureSql,
  migration,
  preflight,
} from "./harness";
import {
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

const DROP_LEGACY_COLUMNS = `ALTER TABLE public.profiles DROP COLUMN role, DROP COLUMN tenant_id;
ALTER TABLE public.donors DROP COLUMN profile_id;
ALTER TABLE public.missionaries DROP COLUMN profile_id;`;

const RETIRED_FOR_CONTRACT_DROP = new Set([
  "authz.workspace_assignment",
  "authz.workspace_place_for_write",
  "public.missionary_directory",
  "public.missionary_own_record",
  "public.missionary_own_record_write",
  "public.missionary_workspace_activities",
  "public.missionary_workspace_activity_create",
  "public.missionary_workspace_donor_write",
  "public.missionary_workspace_follower_request_write",
  "public.missionary_workspace_follower_requests",
  "public.missionary_workspace_post_delete",
  "public.missionary_workspace_record",
  "public.missionary_workspace_record_write",
  "public.missionary_workspace_task_write",
  "public.missionary_workspace_tasks",
  "public.atomic_update_missionary_with_audit",
]);

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5-Expand: nothing live reads or writes profiles.role, profiles.tenant_id, donors.profile_id or missionaries.profile_id, so Release 12 drops them without CASCADE (real stack)",
  () => {
    let db: pg.Client;

    beforeAll(async () => {
      db = new pg.Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db?.end();
    });

    async function outcome(sql: string) {
      await db.query("SAVEPOINT wp5_expand_preflight");
      try {
        await db.query(sql);
        await db.query("RELEASE SAVEPOINT wp5_expand_preflight");
        return { code: null as string | null, message: "" };
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT wp5_expand_preflight");
        const { code, message } = error as { code?: string; message: string };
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
      return [rows[0]!.donors, rows[0]!.workers, rows[0]!.shared];
    }

    it("the migration's preflight sits inside its one transaction before the first function it replaces, so a refusal applies nothing (review N2)", () => {
      const text = readFileSync(EXPAND, "utf8");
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
        for (const sql of SET_ASIDE_OTHER_SUITES_ROWS) await db.query(sql);
        const id = fixtureIds();
        await db.query(fixtureSql(id));
        expect(await census()).toEqual([0, 0, 0]);
        expect(await outcome(LEGACY_LOGINS)).toEqual({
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
        expect(await census()).toEqual([1, 1, 0]);

        const refused = await outcome(LEGACY_LOGINS);
        expect(refused.code).toBe("55000");
        expect(refused.message).toMatch(
          /^WP5-Expand legacy login preflight failed: 1 donor rows and 1 worker rows name a login in profile_id with no account link from that login to their Party, and 0 worker rows sit on a Party that more than one login links; nothing was changed; run the census in docs\/security\/identity-person-anchor\.md/,
        );
        expect(refused.message).not.toContain(id.US!);
        expect(refused.message).not.toContain(id.UBS!);

        const text = readFileSync(EXPAND, "utf8");
        const body = text.slice(
          text.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
          text.indexOf("\nCOMMIT;\n"),
        );
        const whole = await outcome(body);
        expect(whole.code).toBe("55000");
        expect(whole.message).toBe(refused.message);
        expect(await census()).toEqual([1, 1, 0]);

        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'profile_backfill')",
          [id.TA, id.US, donorParty],
        );
        expect(await census()).toEqual([0, 1, 0]);
        expect((await outcome(LEGACY_LOGINS)).code).toBe("55000");
        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'profile_backfill')",
          [id.TA, id.UBS, workerParty],
        );
        expect(await census()).toEqual([0, 0, 0]);
        expect(await outcome(LEGACY_LOGINS)).toEqual({
          code: null,
          message: "",
        });
      }));

    it("in one rolled-back transaction: a worker's Party that two logins link makes the preflight refuse with 55000 and its count; with one link it passes, and a donor-only Party that two logins link passes (review N2; other suites' leftover rows are set aside inside the transaction first)", () =>
      inTx(db, async () => {
        for (const sql of SET_ASIDE_OTHER_SUITES_ROWS) await db.query(sql);
        const id = fixtureIds();
        await db.query(fixtureSql(id));
        expect(await outcome(LEGACY_LOGINS)).toEqual({
          code: null,
          message: "",
        });

        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'profile_backfill')",
          [id.TA, id.US, id.pDA],
        );
        expect(await census()).toEqual([0, 0, 0]);
        expect(await outcome(LEGACY_LOGINS)).toEqual({
          code: null,
          message: "",
        });

        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'profile_backfill')",
          [id.TB, id.UBS, id.pMB],
        );
        expect(await census()).toEqual([0, 0, 1]);
        const refused = await outcome(LEGACY_LOGINS);
        expect(refused.code).toBe("55000");
        expect(refused.message).toMatch(
          /^WP5-Expand legacy login preflight failed: 0 donor rows and 0 worker rows name a login in profile_id with no account link from that login to their Party, and 1 worker rows sit on a Party that more than one login links;/,
        );

        await db.query(
          "DELETE FROM public.account_links WHERE tenant_id = $1 AND user_id = $2",
          [id.TB, id.UBS],
        );
        expect(await census()).toEqual([0, 0, 0]);
        expect(await outcome(LEGACY_LOGINS)).toEqual({
          code: null,
          message: "",
        });
      }));

    it("no live function or missionaries trigger outside the 16 retired for the contract drop names a dropped column (red: 31 functions and 3 triggers still do)", async () => {
      const { rows } = await db.query<{ name: string; def: string }>(
        `SELECT n.nspname || '.' || p.proname AS name, pg_catalog.pg_get_functiondef(p.oid) AS def
           FROM pg_catalog.pg_proc AS p
           JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
           JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
          WHERE n.nspname IN ('public', 'private', 'authz', 'tenant_guard')
            AND l.lanname IN ('sql', 'plpgsql')
            AND p.prokind IN ('f', 'p')`,
      );
      const live = rows
        .filter((row) => !RETIRED_FOR_CONTRACT_DROP.has(row.name))
        .filter((row) => scanText("function.sql", row.def).length > 0)
        .map((row) => row.name)
        .sort();
      expect(live).toEqual([]);
      const retired = rows
        .filter((row) => RETIRED_FOR_CONTRACT_DROP.has(row.name))
        .map((row) => row.name);
      expect(retired.sort()).toEqual([...RETIRED_FOR_CONTRACT_DROP].sort());

      const triggers = await db.query<{ tgname: string }>(
        `SELECT t.tgname
           FROM pg_catalog.pg_trigger AS t
          WHERE NOT t.tgisinternal
            AND t.tgrelid IN ('public.missionaries'::regclass, 'public.donors'::regclass, 'public.profiles'::regclass)
            AND pg_catalog.pg_get_triggerdef(t.oid) ~ '\\m(profile_id|role)\\M'`,
      );
      expect(triggers.rows).toEqual([]);
    });

    it("no trigger function on donors, missionaries or profiles reads a dropped column through NEW or OLD; the table is the one pg_trigger binds, since a trigger function's text never names it, and a planted trigger function that does is seen", () =>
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
        expect(await reading()).toEqual([]);

        await db.query(`CREATE FUNCTION private.wp5_planted_row_read() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF NEW.profile_id IS DISTINCT FROM OLD.profile_id THEN RETURN NEW; END IF;
            RETURN NEW;
          END $$`);
        await db.query(
          "CREATE TRIGGER wp5_planted_row_read BEFORE UPDATE ON public.missionaries FOR EACH ROW EXECUTE FUNCTION private.wp5_planted_row_read()",
        );
        expect(await reading()).toEqual([
          "missionaries private.wp5_planted_row_read",
        ]);
      }));

    it("in one rolled-back transaction: no trigger column list names missionaries.profile_id, the four columns drop without CASCADE, and a new login, a restricted worker's post, donor_is_restricted_party, a signed-in gift through tenant_guard.money_apply_payment_event and private.accept_worker_invitation all still work (red: the drop fails on the missionaries triggers)", () =>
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

        await db.query(DROP_LEGACY_COLUMNS);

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
          `INSERT INTO public.posts (tenant_id, missionary_id, ministry_assignment_id, content, visibility, status)
           VALUES ($1, $2, $3, 'wp5 expand restricted', 'public', 'published')
           RETURNING ministry_assignment_id, worker_withheld`,
          [id.TA, id.UM, id.mA],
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
            .then((r) => r.rows[0].r as boolean);
        expect(await restricted()).toBe(false);
        await db.query(
          "UPDATE public.parties SET security_level = 'restricted', security_level_source = 'manual', public_alias = 'Birch' WHERE id = $1",
          [id.pDAB],
        );
        expect(await restricted()).toBe(true);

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
        const workerRow = (
          await db.query(
            "INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id) VALUES ($1, $2, $1) RETURNING id",
            [id.TA, worker],
          )
        ).rows[0].id as string;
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
        expect(written.rows).toEqual([
          { links: ["invitation"], keys: [workerRow] },
        ]);
      }));
  },
);
