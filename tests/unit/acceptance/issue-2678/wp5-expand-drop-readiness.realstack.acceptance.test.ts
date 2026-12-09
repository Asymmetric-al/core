import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { scanText } from "../../../../scripts/verify/wp5-column-references.mjs";
import {
  giftIntake,
  inTx,
  pay,
  person,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest1-harness";
import { ADMIN_URL, fixtureIds, fixtureSql } from "./harness";

// Release 12 drops these four columns (AL-2678 WP5-Expand brief).
const DROP_LEGACY_COLUMNS = `ALTER TABLE public.profiles DROP COLUMN role, DROP COLUMN tenant_id;
ALTER TABLE public.donors DROP COLUMN profile_id;
ALTER TABLE public.missionaries DROP COLUMN profile_id;`;

// Wave 2A's 15 service_role-only functions (20270138010000) and the
// GraphQL-only writer that Lane C1 retires; the contract drops them with the
// columns, so they are the only live definitions allowed to name them.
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
          `INSERT INTO public.posts (tenant_id, missionary_id, content, visibility, status)
           VALUES ($1, $2, 'wp5 expand restricted', 'public', 'published')
           RETURNING ministry_assignment_id, worker_withheld`,
          [id.TA, id.UM],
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
