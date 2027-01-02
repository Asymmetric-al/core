import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { launch } from "../issue-2681/wp8a-rest2a-harness";
import { readFileSync } from "node:fs";
import { party as organizationParty, setKind } from "../issue-570/harness";
import { added, commands } from "../issue-607/harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { adding, linkLogin, missionary } from "../issue-1133/people-harness";
import {
  expenseOrg,
  named,
  setupOf,
} from "../issue-1184/expense-program-harness";
import { asRole, afterDonorMoves } from "../issue-2674/harness";
import {
  sweepIds,
  sweepFixtureSql,
  recurringSql,
  correctionSql,
} from "../issue-2678/worker-name-sweep.fixture";
import { ONE_LOGIN_READERS } from "./one-login-readers";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";
import {
  ADMIN_URL,
  blockedBy,
  pidOf,
  IN_MIGRATE_JOB,
  inTx,
} from "./n5-2-signed-in-checkout-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const db = new Client({ connectionString: ADMIN_URL });

async function rows(sql: string, values: unknown[] = []) {
  const answer = await db.query(sql, values);

  return z.array(z.record(z.string(), z.unknown())).parse(answer.rows);
}

async function setup(kind: string) {
  const tenant = randomUUID();
  const login = randomUUID();
  const party = randomUUID();
  const mailbox = `${login}@example.test`;
  await db.query(
    `INSERT INTO private.core_surface_hosts (surface,host,account_zone)
      VALUES ('donor_account','shared.move.test','give.move.test')
      ON CONFLICT (surface) DO UPDATE SET account_zone=excluded.account_zone`,
  );
  await db.query(
    "INSERT INTO public.tenants(id,name,slug,status) VALUES ($1,'Example',$2,'active')",
    [tenant, `org-${tenant}`],
  );
  await db.query(
    "INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())",
    [login, mailbox],
  );
  await db.query(
    "INSERT INTO public.parties(id,tenant_id,display_name) VALUES ($1,$2,'Person')",
    [party, tenant],
  );
  await db.query(
    "INSERT INTO public.donors(tenant_id,party_id,name) VALUES ($1,$2,'Person')",
    [tenant, party],
  );
  await db.query(
    "INSERT INTO public.account_links(tenant_id,party_id,user_id,linked_via) VALUES ($1,$2,$3,'account_claim')",
    [tenant, party, login],
  );
  await db.query(
    "INSERT INTO authz.memberships(tenant_id,user_id,role) VALUES ($1,$2,'donor')",
    [tenant, login],
  );

  if (kind === "other_role") {
    await db.query(
      "INSERT INTO authz.memberships(tenant_id,user_id,role,staff_role) VALUES ($1,$2,'staff','development')",
      [tenant, login],
    );
  }

  if (kind === "several") {
    const other = randomUUID();
    await db.query(
      "INSERT INTO public.tenants(id,name,slug,status) VALUES ($1,'Another',$2,'active')",
      [other, `org-${other}`],
    );
    await db.query(
      "INSERT INTO authz.memberships(tenant_id,user_id,role) VALUES ($1,$2,'donor')",
      [other, login],
    );
  }

  return { tenant, login, mailbox, party };
}

async function reserve(tenant: string, login: string, back = false) {
  const [step] = z
    .tuple([
      z.object({
        target_id: z.string(),
        address: z.string(),
        action: z.string(),
      }),
    ])
    .parse(
      await rows(
        "SELECT * FROM private.prepare_donor_move($1,$2,$3,'Operator','Migration')",
        [tenant, login, back],
      ),
    );

  return step;
}

async function bind(step: { target_id: string; address: string }) {
  await db.query(
    "INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())",
    [step.target_id, step.address],
  );
}

async function transfer(tenant: string, from: string, to: string) {
  await expect(
    rows(
      "SELECT private.move_donor_account($1,$2,$3,'Operator','Migration') AS result",
      [tenant, from, to],
    ),
  ).resolves.toEqual([{ result: "moved" }]);
}

async function isolateFinalCheck() {
  await db.query(
    `CREATE OR REPLACE FUNCTION private.lock_donor_move(p_tenant_id uuid,p_user_id uuid,p_back boolean) RETURNS text LANGUAGE sql SET search_path='' AS $$ SELECT move_kind FROM private.donor_logins WHERE tenant_id=p_tenant_id AND move_source=p_user_id $$`,
  );
}

describe.skipIf(!ADMIN_URL)("moving one organization's donor logins", () => {
  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  it.each(["single", "several", "other_role"])(
    "plans %s without reserving anything",
    (kind) =>
      inTx(db, async () => {
        const { tenant, login } = await setup(kind);
        await expect(
          rows(
            "SELECT source_id,kind,held FROM private.donor_move_plan($1,false)",
            [tenant],
          ),
        ).resolves.toEqual([{ source_id: login, kind, held: null }]);
        await expect(
          rows("SELECT user_id FROM private.donor_logins WHERE tenant_id=$1", [
            tenant,
          ]),
        ).resolves.toEqual([]);
      }),
  );

  it.each(["single", "several", "other_role"])(
    "moves %s twice, back and forward without changing another role",
    (kind) =>
      inTx(db, async () => {
        const { tenant, login, mailbox } = await setup(kind);
        const post = randomUUID();
        await db.query(
          "INSERT INTO public.posts(id,tenant_id,content) VALUES ($1,$2,'Hello')",
          [post, tenant],
        );

        for (const table of ["post_likes", "post_prayers", "post_fires"]) {
          await db.query(
            `INSERT INTO public.${table}(post_id,user_id) VALUES ($1,$2)`,
            [post, login],
          );
        }

        await db.query(
          "INSERT INTO public.donor_avatar_clears(tenant_id,donor_id,user_id) SELECT tenant_id,id,$2 FROM public.donors WHERE tenant_id=$1",
          [tenant, login],
        );
        const asset = randomUUID();
        await db.query(
          "INSERT INTO public.media_assets(tenant_id,id,status,declared_byte_size,declared_mime_type,created_by) VALUES ($1,$2,'failed',64,'image/png',$3)",
          [tenant, asset, login],
        );
        await db.query(
          "INSERT INTO public.donor_avatar_uploads(tenant_id,donor_id,user_id,asset_id) SELECT tenant_id,id,$2,$3 FROM public.donors WHERE tenant_id=$1",
          [tenant, login, asset],
        );

        const back = async (target: string) => {
          await expect(
            rows(
              "SELECT private.move_donor_account_back($1,$2,'Operator','Migration') AS result",
              [tenant, target],
            ),
          ).resolves.toEqual([{ result: "back" }]);
        };

        const check = async (user: string) => {
          await expect(
            rows(
              `SELECT a.user_id, private.login_by_email(a.tenant_id,$2) AS resolved,
       (SELECT array_agg(user_id) FROM authz.memberships WHERE tenant_id=$1 AND role='donor' AND is_active) AS donors,
       (SELECT array_agg(user_id) FROM authz.memberships WHERE tenant_id=$1 AND role='staff' AND is_active) AS staff,
       (SELECT user_id FROM public.donor_avatar_uploads WHERE tenant_id=$1) AS upload,
       (SELECT user_id FROM public.donor_avatar_clears WHERE tenant_id=$1) AS cleared,
       (SELECT user_id FROM public.post_prayers WHERE tenant_id=$1) AS prayer,
       (SELECT user_id FROM public.post_fires WHERE tenant_id=$1) AS fire,
       (SELECT user_id FROM public.post_likes WHERE tenant_id=$1) AS liked
       FROM public.account_links a WHERE a.tenant_id=$1`,
              [tenant, mailbox],
            ),
          ).resolves.toEqual([
            {
              user_id: user,
              resolved: user,
              donors: [user],
              staff: kind === "other_role" ? [login] : null,
              upload: user,
              cleared: user,
              prayer: user,
              fire: user,
              liked: user,
            },
          ]);
        };

        await check(login);

        for (const round of [1, 2]) {
          const [reservation] = z
            .tuple([
              z.object({
                target_id: z.string(),
                address: z.string(),
                action: z.string(),
              }),
            ])
            .parse(
              await rows(
                "SELECT * FROM private.prepare_donor_move($1,$2,false,'Operator','Migration')",
                [tenant, login],
              ),
            );

          const { target_id: target, address, action } = reservation;
          expect(action).toBe(
            kind === "single" ? "change" : ["create", "transfer"][round - 1],
          );

          if (action === "create") {
            await db.query(
              "INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())",
              [target, address],
            );
          }

          if (action === "change") {
            await db.query("UPDATE auth.users SET email=$2 WHERE id=$1", [
              login,
              address,
            ]);
          }

          for (const repeat of [1, 2]) {
            await expect(
              rows(
                "SELECT private.move_donor_account($1,$2,$3,'Operator','Migration') AS result",
                [tenant, login, target],
              ),
              String(repeat),
            ).resolves.toEqual([{ result: "moved" }]);
            await check(target);
          }

          if (round === 1) {
            await rows(
              "SELECT * FROM private.prepare_donor_move($1,$2,true,'Operator','Migration')",
              [tenant, target],
            );

            if (kind === "single") {
              await db.query("UPDATE auth.users SET email=$2 WHERE id=$1", [
                login,
                mailbox,
              ]);
            }

            await back(target);
            await check(login);
          }
        }
      }),
  );

  it.each(["single", "several", "other_role"])(
    "preserves portal history, receipts, follows and monthly gifts for %s",
    (kind) =>
      inTx(db, async () => {
        const ids = sweepIds();
        const o = ids.A;
        const gift = randomUUID();

        await db.query(sweepFixtureSql(ids));
        await db.query(
          "INSERT INTO private.core_surface_hosts(surface,host,account_zone) VALUES ('donor_account','shared.move.test','give.move.test') ON CONFLICT (surface) DO UPDATE SET account_zone=excluded.account_zone",
        );
        await db.query("SELECT tenant_guard.enter($1)", [o.tenant]);

        for (const sql of [
          ...recurringSql({
            ...o,
            stagedDonation: o.workers.standard.legacyGift,
          }),
          ...correctionSql(o, "standard", gift, randomUUID()),
        ]) {
          await db.query(sql);
        }

        await db.query(
          "INSERT INTO public.follows(tenant_id,donor_id,ministry_assignment_id) VALUES ($1,$2,$3)",
          [o.tenant, o.donor, o.workers.standard.worker],
        );

        if (kind !== "single") {
          await db.query(
            "INSERT INTO authz.memberships(tenant_id,user_id,role) VALUES ($1,$2,$3)",
            [
              ids.B.tenant,
              o.donorUser,
              kind === "several" ? "donor" : "missionary",
            ],
          );
        }

        const view = async (user: string) => {
          const [assignment] = z
            .tuple([z.object({ id: z.string() })])
            .parse(
              await rows(
                "SELECT id FROM authz.memberships WHERE tenant_id=$1 AND user_id=$2 AND is_active AND role='donor'",
                [o.tenant, user],
              ),
            );

          const asDonor = asRole(db, { [user]: user });

          const result = await asDonor(
            "authenticated",
            {
              sub: user,
              headers: {
                "x-asym-tenant": o.tenant,
                "x-asym-assignment": assignment.id,
              },
            },
            `SELECT public.donor_own_donations(200,0) AS history,
         public.donor_recurring_commitments('${o.tenant}',50) AS monthly,
         (SELECT jsonb_agg(a) FROM public.donor_annual_activity(2025) a) AS annual,
         (SELECT jsonb_agg(f) FROM public.donor_own_receipt_file_states(ARRAY['${gift}'::uuid]) f) AS receipts`,
          );

          expect(result.code, result.message).toBeNull();

          const page = await rows(
            "SELECT * FROM public.donor_portal_gift_page($1,$2,$3,'',100)",
            [o.tenant, o.donor, user],
          );

          const linked = await rows(
            `SELECT f.id,r.posted_gift_id FROM public.account_links l
       JOIN public.donors d USING (tenant_id,party_id) JOIN public.follows f ON f.tenant_id=d.tenant_id AND f.donor_id=d.id
       JOIN public.gift_receipt_facts r ON r.tenant_id=d.tenant_id AND r.donor_id=d.id
       WHERE l.tenant_id=$1 AND l.user_id=$2`,
            [o.tenant, user],
          );

          expect(page.length).toBeGreaterThan(1);
          expect(linked).toHaveLength(1);
          expect(JSON.stringify(result.rows)).toContain(o.group);

          return {
            page,
            linked,
            portal: JSON.stringify(result.rows)
              .replaceAll(JSON.stringify(user), JSON.stringify("current-user"))
              .replaceAll(assignment.id, "selected-assignment"),
          };
        };

        const before = await view(o.donorUser);

        for (const back of [false, true, false]) {
          const [current] = z
            .tuple([z.object({ user_id: z.string() })])
            .parse(
              await rows(
                "SELECT user_id FROM public.account_links WHERE tenant_id=$1 AND party_id=$2",
                [o.tenant, o.donorParty],
              ),
            );

          const [step] = z
            .tuple([
              z.object({
                target_id: z.string(),
                address: z.string(),
                action: z.string(),
              }),
            ])
            .parse(
              await rows(
                "SELECT * FROM private.prepare_donor_move($1,$2,$3,'Operator','Migration')",
                [o.tenant, current.user_id, back],
              ),
            );

          if (step.action === "create") {
            await db.query(
              "INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())",
              [step.target_id, step.address],
            );
          }

          if (step.action === "change") {
            await db.query("UPDATE auth.users SET email=$2 WHERE id=$1", [
              step.target_id,
              step.address,
            ]);
          }

          await (back
            ? db.query(
                "SELECT private.move_donor_account_back($1,$2,'Operator','Migration')",
                [o.tenant, current.user_id],
              )
            : db.query(
                "SELECT private.move_donor_account($1,$2,$3,'Operator','Migration')",
                [o.tenant, current.user_id, step.target_id],
              ));

          await expect(view(step.target_id)).resolves.toEqual(before);
        }
      }),
  );

  it("holds incomplete moves without granting a new login", () =>
    inTx(db, async () => {
      const { tenant, login } = await setup("single");

      const plan = () =>
        rows("SELECT held FROM private.donor_move_plan($1,false)", [tenant]);

      const held = async (reason: string, sql: string, values: unknown[]) => {
        await db.query("SAVEPOINT hold");
        await db.query(sql, values);
        await expect(plan()).resolves.toEqual([{ held: reason }]);
        await db.query("ROLLBACK TO hold");
      };

      await held(
        "zone_unset",
        "UPDATE private.core_surface_hosts SET account_zone=NULL WHERE surface='donor_account'",
        [],
      );
      await held(
        "no_address",
        "UPDATE private.donor_account_names SET is_current=false WHERE tenant_id=$1",
        [tenant],
      );
      await held(
        "open_gift",
        "INSERT INTO public.donations(tenant_id,donor_id,status,amount) SELECT tenant_id,id,'pending',100 FROM public.donors WHERE tenant_id=$1",
        [tenant],
      );
      await held(
        "open_address_change",
        "UPDATE auth.users SET email_change='pending@example.test' WHERE id=$1",
        [login],
      );
      await held(
        "no_mailbox",
        "UPDATE auth.users SET email_confirmed_at=NULL WHERE id=$1",
        [login],
      );
      await held(
        "unfinished_link",
        "INSERT INTO public.account_claim_requests(tenant_id,email,requested_by) VALUES ($1,$2,$3)",
        [tenant, `${login}@example.test`, login],
      );
      await expect(plan()).resolves.toEqual([{ held: null }]);
    }));

  it.each([true, false])(
    "keeps the publication check for changed mailboxes or people %s",
    (changed) =>
      inTx(db, async () => {
        const { tenant, login } = await setup("several");
        await db.query(`CREATE OR REPLACE FUNCTION private.withdraw_site_releases_for_parties(p_tenant_id uuid,p_party_ids uuid[],p_include_structural boolean)
      RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN RAISE EXCEPTION 'publication check'; END $$`);

        const [step] = z
          .tuple([z.object({ target_id: z.string(), address: z.string() })])
          .parse(
            await rows(
              "SELECT * FROM private.prepare_donor_move($1,$2,false,'Operator','Migration')",
              [tenant, login],
            ),
          );

        await db.query(
          "INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())",
          [step.target_id, step.address],
        );
        await db.query(
          "SELECT private.move_donor_account($1,$2,$3,'Operator','Migration')",
          [tenant, login, step.target_id],
        );
        await db.query(
          "SELECT private.move_donor_account_back($1,$2,'Operator','Migration')",
          [tenant, step.target_id],
        );

        if (changed) {
          await db.query("update auth.users set email=$2 where id=$1", [
            login,
            `${randomUUID()}@example.test`,
          ]);
        }

        const other = randomUUID();

        await db.query(
          "INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())",
          [other, `${other}@example.test`],
        );
        await expect(
          db.query(
            "UPDATE public.account_links SET user_id=$2 WHERE tenant_id=$1",
            [tenant, changed ? step.target_id : other],
          ),
        ).rejects.toThrow("publication check");
      }),
  );

  it("counts a second login with a competing link, including a claim during a move", () =>
    inTx(db, async () => {
      const { tenant, login, party } = await setup("several");

      const [step] = z
        .tuple([z.object({ target_id: z.string(), address: z.string() })])
        .parse(
          await rows(
            "SELECT * FROM private.prepare_donor_move($1,$2,false,'Operator','Migration')",
            [tenant, login],
          ),
        );

      await db.query(
        "INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())",
        [step.target_id, step.address],
      );
      await db.query(
        "INSERT INTO public.account_links(tenant_id,user_id,party_id,linked_via) VALUES ($1,$2,$3,'account_claim')",
        [tenant, step.target_id, party],
      );
      await expect(
        rows(
          "SELECT held FROM private.donor_move_plan($1,false) WHERE source_id=$2",
          [tenant, login],
        ),
      ).resolves.toEqual([{ held: "another_login" }]);
    }));

  it("flags an outstanding worker invitation on a party already held by a separate donor login", () =>
    inTx(db, async () => {
      const { tenant, login, party, mailbox } = await setup("single");

      const [step] = z
        .tuple([z.object({ address: z.string() })])
        .parse(
          await rows(
            "SELECT * FROM private.prepare_donor_move($1,$2,false,'Operator','Migration')",
            [tenant, login],
          ),
        );

      await db.query("UPDATE auth.users SET email=$2 WHERE id=$1", [
        login,
        step.address,
      ]);
      await db.query(
        `INSERT INTO public.membership_invitations(tenant_id,party_id,email,role,purpose,delivery_mode,selector,reason,expires_at,verifier_digest)
     VALUES ($1,$2,$3,'missionary','member_invite','email',replace(gen_random_uuid()::text,'-',''),'Invite',now()+interval '1 day',sha256('invite'::bytea))`,
        [tenant, party, mailbox],
      );
      await expect(
        rows("SELECT held FROM private.donor_move_plan($1,false)", [tenant]),
      ).resolves.toEqual([{ held: "invited" }]);
    }));

  it("leaves a staff invitation to the shared address alone once the donor has a separate login", () =>
    inTx(db, async () => {
      const { tenant, login, mailbox } = await setup("several");
      const step = await reserve(tenant, login);
      await bind(step);
      await transfer(tenant, login, step.target_id);
      await db.query(
        `INSERT INTO public.membership_invitations(tenant_id,email,role,staff_role,purpose,delivery_mode,selector,reason,expires_at,verifier_digest)
     VALUES ($1,$2,'staff','development','member_invite','email',replace(gen_random_uuid()::text,'-',''),'Invite',now()+interval '1 day',sha256('invite'::bytea))`,
        [tenant, mailbox],
      );
      await expect(
        rows("SELECT held FROM private.donor_move_plan($1,false)", [tenant]),
      ).resolves.toEqual([]);
    }));

  it("keeps a moved staff member's CRM assignments open to change until they leave the staff", () =>
    inTx(db, async () => {
      const { tenant, login, party } = await setup("other_role");
      const first = await organizationParty(db, "household", tenant);
      const second = await organizationParty(db, "household", tenant);
      await db.query(setKind, [party, "person"]);
      const { add, change } = commands(db, tenant, login);

      const { relationshipId } = added.parse(
        await add("staff_assignment", party, first, "mobilizer"),
      );

      const step = await reserve(tenant, login);
      await bind(step);
      await transfer(tenant, login, step.target_id);
      await expect(
        change(relationshipId, "donor_rep", true),
      ).resolves.toMatchObject({ outcome: "changed" });
      await expect(
        add("staff_assignment", party, second, "donor_rep"),
      ).resolves.toMatchObject({ outcome: "added" });
      await db.query(
        "UPDATE authz.memberships SET is_active=false,revoked_at=now() WHERE tenant_id=$1 AND user_id=$2 AND role='staff'",
        [tenant, login],
      );
      await expect(
        add("staff_assignment", party, second, "regional_rep"),
      ).resolves.toEqual({ outcome: "not_staff" });
    }));

  it("keeps a protected staff member's name back on the login they still work with", () =>
    inTx(db, async () => {
      const { tenant, login, party } = await setup("other_role");
      await db.query(
        "UPDATE public.parties SET security_level='restricted',public_alias='Alias' WHERE id=$1",
        [party],
      );
      await db.query(
        "UPDATE public.profiles SET display_name='Real name' WHERE id=$1",
        [login],
      );

      const shown = async () =>
        await rows(
          `SELECT (SELECT n.name FROM private.crm_note_author_names($1,ARRAY[$2]::uuid[]) n) AS note,
                  tenant_guard.import_person_name($1,$2) AS import`,
          [tenant, login],
        );

      await expect(shown()).resolves.toEqual([{ note: "Alias", import: null }]);
      const step = await reserve(tenant, login);
      await bind(step);
      await transfer(tenant, login, step.target_id);
      await expect(shown()).resolves.toEqual([{ note: "Alias", import: null }]);
    }));

  it("signs a Support reply with the public name of someone who became a field worker after the move", () =>
    inTx(db, async () => {
      const { tenant, login, party } = await setup("other_role");
      await db.query(
        "INSERT INTO public.support_agents(tenant_id,id,user_id,name,email) VALUES ($1,$2,$3,'Real name','real@example.test')",
        [tenant, `agent_${login}`, login],
      );

      const signed = async () =>
        await rows(
          "SELECT name,email FROM private.support_reply_author($1,$2)",
          [tenant, login],
        );

      await expect(signed()).resolves.toEqual([
        { name: "Real name", email: "real@example.test" },
      ]);
      const step = await reserve(tenant, login);
      await bind(step);
      await transfer(tenant, login, step.target_id);
      await db.query(
        "UPDATE public.parties SET security_level='restricted',public_alias='Alias' WHERE id=$1",
        [party],
      );
      await db.query(
        `WITH entity AS (
           INSERT INTO public.legal_entities(tenant_id,name,country_code,currency,legal_name)
           VALUES ($1,'Fixture','US','usd','Fixture') RETURNING id
         )
         INSERT INTO public.missionaries(tenant_id,legal_entity_id,party_id)
         SELECT $1,id,$2 FROM entity`,
        [tenant, party],
      );
      await expect(signed()).resolves.toEqual([{ name: "Alias", email: null }]);

      await db.query("SELECT set_config('app.current_tenant_id',$1,true)", [
        tenant,
      ]);

      await expect(
        rows(
          `SELECT private.support_person_name($1,$2) AS person, s.name, s.email
             FROM private.support_staff($1,$2) s`,
          [tenant, login],
        ),
      ).resolves.toEqual([{ person: "Alias", name: "Alias", email: null }]);

      await db.query("SET LOCAL session_replication_role=replica");
      await db.query(
        `WITH link AS (DELETE FROM public.account_links WHERE party_id=$1 RETURNING *)
         INSERT INTO public.account_links SELECT * FROM link`,
        [party],
      );
      await db.query("SET LOCAL session_replication_role=origin");

      const locked = async () =>
        await rows(
          "SELECT xmax::text <> '0' AS locked FROM public.account_links WHERE party_id=$1",
          [party],
        );

      await expect(locked()).resolves.toEqual([{ locked: false }]);
      await expect(
        rows("SELECT private.hold_support_reply_author($1,$2) AS problem", [
          tenant,
          login,
        ]),
      ).resolves.toEqual([{ problem: null }]);
      await expect(locked()).resolves.toEqual([{ locked: true }]);
    }));

  it("keeps an expense reviewer protected and out of their own claims after the move", () =>
    inTx(db, async () => {
      const org = await expenseOrg(db);
      const { user, assignment } = org.reviewer;
      const party = await organizationParty(db, "person", org.tenant);
      await named(db, user, "Real name");
      await db.query(
        `INSERT INTO private.core_surface_hosts (surface,host,account_zone)
          VALUES ('donor_account','shared.move.test','give.move.test')
          ON CONFLICT (surface) DO UPDATE SET account_zone=excluded.account_zone`,
      );
      await db.query(
        "UPDATE auth.users SET email=$2,email_confirmed_at=now() WHERE id=$1",
        [user, `${user}@example.test`],
      );
      await db.query(
        "UPDATE public.parties SET security_level='restricted',public_alias='Alias' WHERE id=$1",
        [party],
      );
      await db.query(
        "INSERT INTO public.donors(tenant_id,party_id,name) VALUES ($1,$2,'Person')",
        [org.tenant, party],
      );
      await db.query(
        "INSERT INTO authz.memberships(tenant_id,user_id,role) VALUES ($1,$2,'donor')",
        [org.tenant, user],
      );
      await linkLogin(db, org.tenant, user, party);

      const listed = async () => {
        const { reviewers } = await setupOf(db, org.finance);
        await db.query("RESET ROLE");

        return reviewers.filter(({ reviewerId }) => reviewerId === assignment);
      };

      const reviewer = { reviewerId: assignment, name: "Alias", problem: null };
      await expect(listed()).resolves.toEqual([reviewer]);
      const step = await reserve(org.tenant, user);
      await bind(step);
      await transfer(org.tenant, user, step.target_id);
      await expect(listed()).resolves.toEqual([reviewer]);

      const worker = await missionary(db, org);
      await linkLogin(db, org.tenant, user, worker.party);
      await expect(listed()).resolves.toEqual([reviewer]);
      await db.query("RESET ROLE");
      await db.query("DELETE FROM public.account_links WHERE user_id=$1", [
        user,
      ]);
      await db.query(
        "UPDATE public.account_links SET party_id=$2 WHERE user_id=$1",
        [step.target_id, worker.party],
      );
      await fieldAccountsFor(db, org.finance).service.saveSupportPerson(
        adding(org.x, worker.worker, { giveAccess: false }),
      );
      await expect(listed()).resolves.toMatchObject([
        { reviewerId: assignment, problem: "reviewer_could_claim" },
      ]);
    }));

  it("keeps a giver protected by their record at another organization, whichever of the two moves", () =>
    inTx(db, async () => {
      const { tenant, login, party } = await setup("several");

      const [{ other }] = z
        .tuple([z.object({ other: z.string() })])
        .parse(
          await rows(
            "SELECT tenant_id AS other FROM authz.memberships WHERE user_id=$1 AND tenant_id<>$2",
            [login, tenant],
          ),
        );

      const protectedParty = randomUUID();
      await db.query(
        "INSERT INTO public.parties(id,tenant_id,display_name,security_level,public_alias) VALUES ($1,$2,'Person','restricted','Alias')",
        [protectedParty, other],
      );
      await db.query(
        "INSERT INTO public.donors(tenant_id,party_id,name) VALUES ($1,$2,'Person')",
        [other, protectedParty],
      );
      await db.query(
        "INSERT INTO public.account_links(tenant_id,party_id,user_id,linked_via) VALUES ($1,$2,$3,'account_claim')",
        [other, protectedParty, login],
      );

      const hidden = async () =>
        await rows(
          "SELECT public.donor_is_restricted_party(d) AS hidden FROM public.donors d WHERE d.party_id=$1",
          [party],
        );

      const everyLogin = async (user: string) =>
        z
          .tuple([z.object({ logins: z.array(z.string()) })])
          .parse(
            await rows("SELECT private.person_logins($1) AS logins", [user]),
          )[0]
          .logins.toSorted();

      await expect(hidden()).resolves.toEqual([{ hidden: true }]);
      const logins: string[] = [login];

      for (const organization of [tenant, other]) {
        await db.query("SELECT set_config('app.current_tenant_id','',true)");
        const step = await reserve(organization, login);
        await bind(step);
        await transfer(organization, login, step.target_id);
        await expect(hidden(), organization).resolves.toEqual([
          { hidden: true },
        ]);
        logins.push(step.target_id);

        for (const one of logins) {
          await expect(everyLogin(one)).resolves.toEqual(logins.toSorted());
        }
      }

      const stranger = randomUUID();
      await expect(everyLogin(stranger)).resolves.toEqual([stranger]);
    }));

  it.each(["donor account", "staff login"])(
    "connects a colleague's staff login with the donor account they opened themselves, %s first",
    (first) =>
      inTx(db, async () => {
        const { tenant, login, party, mailbox } = await setup("other_role");
        await db.query("DELETE FROM public.account_links WHERE user_id=$1", [
          login,
        ]);
        await db.query(
          "DELETE FROM authz.memberships WHERE user_id=$1 AND role='donor'",
          [login],
        );
        const own = randomUUID();
        const address = `${randomUUID().replaceAll("-", "")}@donor-login.invalid`;

        if (first === "donor account") {
          await db.query(
            "UPDATE auth.users SET email='earlier@example.test' WHERE id=$1",
            [login],
          );
        }

        await db.query(
          "INSERT INTO private.donor_logins(tenant_id,mailbox,login_address) VALUES ($1,$2,$3)",
          [tenant, mailbox, address],
        );
        await db.query("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [
          own,
          address,
        ]);
        await db.query(
          "INSERT INTO public.account_links(tenant_id,party_id,user_id,linked_via) VALUES ($1,$2,$3,'account_claim')",
          [tenant, party, own],
        );
        await db.query(
          "UPDATE public.parties SET security_level='restricted',public_alias='Alias' WHERE id=$1",
          [party],
        );
        await named(db, login, "Real name");

        if (first === "donor account") {
          await db.query("UPDATE auth.users SET email=$2 WHERE id=$1", [
            login,
            mailbox,
          ]);
        }

        const facts = async () =>
          await rows(
            `SELECT private.person_logins($2) @> ARRAY[$3]::uuid[] AS from_staff,
                    private.person_logins($3) @> ARRAY[$2]::uuid[] AS from_donor,
                    tenant_guard.import_person_name($1,$2) AS name,
                    (SELECT array_agg(n.name) FROM private.crm_note_author_names($1,ARRAY[$2]::uuid[]) n) AS author`,
            [tenant, login, own],
          );

        await expect(facts()).resolves.toMatchObject([
          { from_staff: false, from_donor: false, name: "Real name" },
        ]);
        await db.query(
          "UPDATE auth.users SET email_confirmed_at=now() WHERE id=$1",
          [own],
        );
        await expect(facts()).resolves.toEqual([
          { from_staff: true, from_donor: true, name: null, author: ["Alias"] },
        ]);
        await db.query(
          "UPDATE auth.users SET email_confirmed_at=NULL WHERE id=$1",
          [login],
        );
        await expect(facts()).resolves.toMatchObject([
          { from_staff: false, from_donor: false, name: "Real name" },
        ]);
      }),
  );

  it("keeps a giver protected at another organization when both logins were separate from the start", () =>
    inTx(db, async () => {
      const near = await setup("single");
      const far = await setup("single");
      const mailbox = "one-person@example.test";
      const logins: string[] = [];

      for (const { tenant, login, party } of [near, far]) {
        const own = randomUUID();
        const address = `${randomUUID().replaceAll("-", "")}@donor-login.invalid`;
        await db.query(
          "INSERT INTO private.donor_logins(tenant_id,mailbox,login_address) VALUES ($1,$2,$3)",
          [tenant, mailbox, address],
        );
        await db.query(
          "INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())",
          [own, address],
        );
        await db.query("DELETE FROM public.account_links WHERE user_id=$1", [
          login,
        ]);
        await db.query(
          "INSERT INTO public.account_links(tenant_id,party_id,user_id,linked_via) VALUES ($1,$2,$3,'account_claim')",
          [tenant, party, own],
        );
        logins.push(own);
      }

      const hidden = async () =>
        await rows(
          "SELECT public.donor_is_restricted_party(d) AS hidden FROM public.donors d WHERE d.party_id=$1",
          [near.party],
        );

      await expect(hidden()).resolves.toEqual([{ hidden: false }]);
      await db.query(
        "UPDATE public.parties SET security_level='restricted',public_alias='Alias' WHERE id=$1",
        [far.party],
      );
      await expect(hidden()).resolves.toEqual([{ hidden: true }]);
      await expect(
        rows(
          "SELECT private.person_logins($1) @> $2::uuid[] AS both, cardinality(private.person_logins($1)) AS logins",
          [logins[0], logins],
        ),
      ).resolves.toEqual([{ both: true, logins: 2 }]);
    }));

  it.each([
    [
      "another login than the one it moved from",
      "moved_from=user_id,move_applied=true",
    ],
    [
      "a move that was not applied",
      "moved_from=move_source,move_applied=false",
    ],
    ["a kind that does not exist", "move_kind='other'"],
  ])("refuses to store %s", (_state, change) =>
    inTx(db, async () => {
      const { tenant, login } = await setup("several");
      await bind(await reserve(tenant, login));
      await expect(
        db.query(
          `UPDATE private.donor_logins SET ${change} WHERE tenant_id=$1`,
          [tenant],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    }),
  );

  it.each(["staff", "donor"])(
    "keeps a protected name back after the address of the %s login changes",
    (side) =>
      inTx(db, async () => {
        const { tenant, login, party, mailbox } = await setup("other_role");
        await db.query("DELETE FROM public.account_links WHERE user_id=$1", [
          login,
        ]);
        await db.query(
          "DELETE FROM authz.memberships WHERE user_id=$1 AND role='donor'",
          [login],
        );
        const own = randomUUID();
        const address = `${randomUUID().replaceAll("-", "")}@donor-login.invalid`;
        await db.query(
          "INSERT INTO private.donor_logins(tenant_id,mailbox,login_address) VALUES ($1,$2,$3)",
          [tenant, mailbox, address],
        );
        await bind({ target_id: own, address });
        await db.query(
          "INSERT INTO public.account_links(tenant_id,party_id,user_id,linked_via) VALUES ($1,$2,$3,'account_claim')",
          [tenant, party, own],
        );
        await db.query(
          "UPDATE public.parties SET security_level='restricted',public_alias='Alias' WHERE id=$1",
          [party],
        );
        await named(db, login, "Real name");
        const changed = `changed-${mailbox}`;

        for (const next of [changed, `again-${mailbox}`]) {
          await (side === "staff"
            ? db.query("UPDATE auth.users SET email=$2 WHERE id=$1", [
                login,
                next,
              ])
            : db.query(
                "UPDATE private.donor_logins SET mailbox=$2 WHERE user_id=$1",
                [own, next],
              ));
          await expect(
            rows(
              `SELECT private.person_logins($2) @> ARRAY[$3]::uuid[] AS from_staff,
                      private.person_logins($3) @> ARRAY[$2]::uuid[] AS from_donor,
                      tenant_guard.import_person_name($1,$2) AS name`,
              [tenant, login, own],
            ),
          ).resolves.toEqual([
            { from_staff: true, from_donor: true, name: null },
          ]);
        }

        const next = randomUUID();
        await db.query(
          "INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())",
          [next, changed],
        );
        await expect(
          rows("SELECT private.person_logins($1) AS logins", [next]),
        ).resolves.toEqual([{ logins: [next] }]);
      }),
  );

  async function donorAccount(tenant: string, mailbox: string) {
    const own = randomUUID();
    const address = `${randomUUID().replaceAll("-", "")}@donor-login.invalid`;
    await db.query(
      "INSERT INTO private.donor_logins(tenant_id,mailbox,login_address) VALUES ($1,$2,$3)",
      [tenant, mailbox, address],
    );
    await bind({ target_id: own, address });

    return own;
  }

  async function staffWithDonorAccount() {
    const { tenant, login, party, mailbox } = await setup("other_role");
    await db.query("DELETE FROM public.account_links WHERE user_id=$1", [
      login,
    ]);
    await db.query(
      "DELETE FROM authz.memberships WHERE user_id=$1 AND role='donor'",
      [login],
    );
    const own = await donorAccount(tenant, mailbox);

    return { tenant, login, party, mailbox, own };
  }

  const loginsOf = async (login: string) =>
    z
      .tuple([z.object({ logins: z.array(z.string()) })])
      .parse(
        await rows("SELECT private.person_logins($1) AS logins", [login]),
      )[0]
      .logins.toSorted();

  async function link(tenant: string, party: string, login: string) {
    await db.query(
      "INSERT INTO public.account_links(tenant_id,party_id,user_id,linked_via) VALUES ($1,$2,$3,'account_claim')",
      [tenant, party, login],
    );
  }

  it.each(["staff", "donor"])(
    "takes a live page down when a protected worker's record hangs on the %s login and the name is on the other",
    (side) =>
      inTx(db, async () => {
        const { tenant, login, party, own } = await staffWithDonorAccount();

        const [recorded, other] =
          side === "staff" ? [login, own] : [own, login];

        await link(tenant, party, recorded);
        await db.query(
          "UPDATE public.parties SET security_level='restricted',public_alias='Alias' WHERE id=$1",
          [party],
        );

        const [{ site }] = z
          .tuple([z.object({ site: z.string() })])
          .parse(
            await rows(
              "INSERT INTO public.sites(tenant_id,name) VALUES ($1,'Site') RETURNING id AS site",
              [tenant],
            ),
          );

        await db.query(
          `SET LOCAL session_replication_role=replica;
           INSERT INTO public.missionaries(tenant_id,party_id,legal_entity_id)
           VALUES ('${tenant}','${party}',gen_random_uuid());
           WITH release AS (
             INSERT INTO public.site_releases
               (tenant_id,site_id,intent_id,doc_kind,doc_id,doc_version_id,path,subject_kind,reach,
                content_digest,body,published_by,published_by_assignment_id)
             VALUES ('${tenant}','${site}',gen_random_uuid(),'page',gen_random_uuid(),gen_random_uuid(),
                     '/ruth-protected','standard','listed',repeat('a',64),'{}',gen_random_uuid(),gen_random_uuid())
             RETURNING *
           )
           INSERT INTO public.site_release_heads(tenant_id,site_id,doc_kind,doc_id,locale,status,path,release_id)
           SELECT tenant_id,site_id,doc_kind,doc_id,locale,'live',path,id FROM release;
           SET LOCAL session_replication_role=origin`,
        );

        const status = async () =>
          await rows(
            "SELECT status FROM public.site_release_heads WHERE tenant_id=$1",
            [tenant],
          );

        await named(db, recorded, "Somebody Else");
        await expect(status()).resolves.toEqual([{ status: "live" }]);
        await db.query("SELECT set_config('request.jwt.claims',$1,true)", [
          JSON.stringify({ sub: other, role: "authenticated" }),
        ]);
        await expect(
          rows("SELECT authz.current_user_id() AS actor"),
        ).resolves.toEqual([{ actor: other }]);
        await db.query(
          `INSERT INTO public.profiles(id,user_id,display_name) VALUES ($1,$1,'Ruth Protected')
           ON CONFLICT (id) DO UPDATE SET display_name=excluded.display_name`,
          [other],
        );
        await expect(status()).resolves.toEqual([{ status: "withdrawn" }]);
        await expect(
          rows(
            "SELECT user_id FROM public.audit_logs WHERE tenant_id=$1 AND action='site_release.withdrawn'",
            [tenant],
          ),
        ).resolves.toEqual([{ user_id: null }]);
        await expect(
          rows(
            "SELECT DISTINCT party_id FROM private.worker_known_names($1,ARRAY[$2]::uuid[]) WHERE raw_name='Ruth Protected'",
            [tenant, party],
          ),
        ).resolves.toEqual([{ party_id: party }]);
      }),
  );

  it("screens live pages again when a second login of a protected worker is linked", () =>
    inTx(db, async () => {
      const { tenant, login, party, own } = await staffWithDonorAccount();
      await link(tenant, party, login);
      await db.query(
        `SET LOCAL session_replication_role=replica;
         INSERT INTO public.missionaries(tenant_id,party_id,legal_entity_id)
         VALUES ('${tenant}','${party}',gen_random_uuid());
         SET LOCAL session_replication_role=origin`,
      );
      const donorParty = await organizationParty(db, null, tenant);
      await db.query(
        `CREATE TEMP TABLE screened(party_id uuid) ON COMMIT DROP;
         CREATE OR REPLACE FUNCTION private.withdraw_site_releases_for_parties(
           p_tenant_id uuid,p_party_ids uuid[],p_include_structural boolean) RETURNS void
         LANGUAGE sql SECURITY DEFINER SET search_path='' AS
         $$ INSERT INTO pg_temp.screened SELECT unnest(p_party_ids) $$`,
      );
      await link(tenant, donorParty, own);
      await expect(
        rows("SELECT DISTINCT party_id FROM screened ORDER BY party_id"),
      ).resolves.toEqual(
        [party, donorParty].toSorted().map((party_id) => ({ party_id })),
      );
    }));

  it("keeps the next owner of an address apart from the person whose donor account still uses it", () =>
    inTx(db, async () => {
      const { login, mailbox, own } = await staffWithDonorAccount();

      const elsewhere = await donorAccount(
        (await setup("single")).tenant,
        mailbox,
      );

      const person = [login, own, elsewhere].toSorted();

      const change = async (id: string, email: string) =>
        await db.query("UPDATE auth.users SET email=$2 WHERE id=$1", [
          id,
          email,
        ]);

      await expect(loginsOf(login)).resolves.toEqual(person);
      await change(login, `changed-${mailbox}`);

      const next = randomUUID();
      await db.query(
        "INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())",
        [next, mailbox],
      );

      const nextOwn = await donorAccount(
        (await setup("single")).tenant,
        mailbox,
      );

      const nextPerson = [next, nextOwn].toSorted();

      const apart = async () => {
        for (const id of person) {
          await expect(loginsOf(id)).resolves.toEqual(person);
        }

        for (const id of nextPerson) {
          await expect(loginsOf(id)).resolves.toEqual(nextPerson);
        }
      };

      await apart();
      await db.query(
        "UPDATE private.donor_logins SET mailbox=$2 WHERE user_id=$1",
        [own, `own-${mailbox}`],
      );
      await apart();
      await change(next, `next-${mailbox}`);
      await apart();
      await change(login, `own-${mailbox}`);
      await apart();
    }));

  it("connects a donor account by its new address after an earlier one was passed on", () =>
    inTx(db, async () => {
      const { login, mailbox, own } = await staffWithDonorAccount();
      await db.query("UPDATE auth.users SET email=$2 WHERE id=$1", [
        login,
        `changed-${mailbox}`,
      ]);
      await db.query(
        "UPDATE private.donor_logins SET mailbox=$2 WHERE user_id=$1",
        [own, `own-${mailbox}`],
      );
      const second = randomUUID();
      await db.query(
        "INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())",
        [second, `own-${mailbox}`],
      );
      await expect(loginsOf(second)).resolves.toEqual(
        [login, own, second].toSorted(),
      );
    }));

  it("holds the return of a login that is connected with another one", () =>
    inTx(db, async () => {
      const { tenant, login, mailbox } = await setup("single");
      const step = await reserve(tenant, login);
      await db.query("UPDATE auth.users SET email=$1 WHERE id=$2", [
        step.address,
        login,
      ]);
      await db.query(
        "INSERT INTO auth.users(id,email,email_confirmed_at) VALUES (gen_random_uuid(),$1,now())",
        [mailbox],
      );
      await db.query(
        "UPDATE private.donor_logins SET mailbox=$2 WHERE user_id=$1",
        [login, `changed-${mailbox}`],
      );
      await expect(
        rows("SELECT held FROM private.donor_move_plan($1,true)", [tenant]),
      ).resolves.toEqual([{ held: "another_login" }]);
    }));

  it("finds logins through the address index the auth server has", () =>
    inTx(db, async () => {
      const { login, own, mailbox } = await staffWithDonorAccount();
      await db.query(
        `ALTER TABLE auth.users DROP CONSTRAINT users_email_key;
         CREATE UNIQUE INDEX users_email_partial_key ON auth.users(email) WHERE is_sso_user=false;
         SET LOCAL enable_seqscan=off`,
      );

      const scans = async () => {
        const [counted] = z
          .tuple([z.object({ whole: z.number(), index: z.number() })])
          .parse(
            await rows(
              `SELECT pg_catalog.pg_stat_get_xact_numscans('auth.users'::regclass)::int AS whole,
                      pg_catalog.pg_stat_get_xact_numscans('auth.users_email_partial_key'::regclass)::int AS index`,
            ),
          );

        return counted;
      };

      const before = await scans();
      await expect(loginsOf(own)).resolves.toEqual([login, own].toSorted());
      const between = await scans();
      expect(between.whole).toBe(before.whole);
      expect(between.index).toBeGreaterThan(before.index);
      await expect(
        rows("SELECT private.login_by_email($1) AS login", [mailbox]),
      ).resolves.toEqual([{ login }]);
      const after = await scans();
      expect(after.whole).toBe(between.whole);
      expect(after.index).toBeGreaterThan(between.index);
    }));

  it("connects nobody through an address that was never confirmed", () =>
    inTx(db, async () => {
      const { tenant, login, mailbox } = await setup("other_role");
      const own = randomUUID();
      const address = `${randomUUID().replaceAll("-", "")}@donor-login.invalid`;
      await db.query(
        "INSERT INTO private.donor_logins(tenant_id,mailbox,login_address) VALUES ($1,$2,$3)",
        [tenant, mailbox, address],
      );
      await db.query("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [
        own,
        address,
      ]);
      await db.query("UPDATE auth.users SET email=$2 WHERE id=$1", [
        login,
        `changed-${mailbox}`,
      ]);
      await db.query(
        "UPDATE auth.users SET email_confirmed_at=now() WHERE id=$1",
        [own],
      );
      await expect(
        rows("SELECT private.person_logins($1) AS logins", [login]),
      ).resolves.toEqual([{ logins: [login] }]);
    }));

  it("keeps staff out of the care case about themselves when their record hangs on their donor login", () =>
    inTx(db, async () => {
      const { tenant, login, party } = await setup("other_role");
      const step = await reserve(tenant, login);
      await bind(step);
      await transfer(tenant, login, step.target_id);

      const [{ worker }] = z.tuple([z.object({ worker: z.string() })]).parse(
        await rows(
          `WITH entity AS (
             INSERT INTO public.legal_entities(tenant_id,name,country_code,currency,legal_name)
             VALUES ($1,'Fixture','US','usd','Fixture') RETURNING id
           )
           INSERT INTO public.missionaries(tenant_id,legal_entity_id,party_id)
           SELECT $1,id,$2 FROM entity RETURNING id AS worker`,
          [tenant, party],
        ),
      );

      await db.query("SELECT set_config('app.current_tenant_id',$1,true)", [
        tenant,
      ]);
      await expect(
        rows(
          `SELECT private.care_worker_is_user($1,$2,$3) AS staff,
                  private.care_worker_is_user($1,$2,$4) AS donor,
                  private.care_worker_is_user($1,$2,gen_random_uuid()) AS stranger`,
          [tenant, worker, login, step.target_id],
        ),
      ).resolves.toEqual([{ staff: true, donor: true, stranger: false }]);
    }));

  it("asks for every login of a person wherever a login leads to their record", async () => {
    await expect(
      rows(
        `SELECT p.oid::regprocedure::text AS name FROM pg_catalog.pg_proc p
          WHERE p.prokind='f' AND pg_catalog.pg_get_functiondef(p.oid) ~ 'private\\.person_logins\\('
            AND p.proname<>'person_logins' ORDER BY p.oid::regprocedure::text COLLATE "C"`,
      ),
    ).resolves.toEqual(
      [
        "authz.post_comment_author_names(uuid)",
        "crm_derived_roles(uuid,uuid)",
        "donor_is_restricted_party(donors)",
        "private.care_worker_is_user(uuid,uuid,uuid)",
        "private.crm_note_author_names(uuid,uuid[])",
        "private.crm_relationship_problem(uuid,uuid,uuid,uuid,text,boolean)",
        "private.expense_reviewer_problem(uuid,uuid,uuid)",
        "private.field_account_close_summary(private.field_account_closes)",
        "private.field_records_of_support_access(uuid,uuid)",
        "private.field_records_of_support_notice_choice(uuid,uuid)",
        "private.field_records_staff_name(uuid,uuid)",
        "private.hold_support_reply_author(uuid,uuid)",
        "private.is_logins_gift(uuid,uuid,uuid,uuid)",
        "private.keep_known_logins()",
        "private.outside_journal_handover_state()",
        "private.support_address_signs_in(uuid,text)",
        "private.support_person_name(uuid,uuid)",
        "private.support_reply_author(uuid,uuid)",
        "private.support_staff(uuid,uuid)",
        "private.withdraw_site_releases_for_parties(uuid,uuid[],boolean)",
        "private.withdraw_site_releases_on_account_link()",
        "private.withdraw_site_releases_on_profile_name()",
        "private.worker_known_names(uuid,uuid[])",
        "tenant_guard.decide_expense_claim(uuid,uuid,text,text,uuid,uuid)",
        "tenant_guard.import_person_name(uuid,uuid)",
        "tenant_guard.read_data_imports(uuid,boolean,text,text,uuid,date,date,integer,integer)",
        "tenant_guard.read_expense_program(uuid,uuid)",
        "tenant_guard.read_field_account_openings(uuid)",
        "tenant_guard.read_reimbursement_packages(uuid,uuid,uuid)",
        "tenant_guard.read_reimbursements(uuid,text,uuid,uuid)",
        "tenant_guard.read_submitted_expenses(uuid,uuid)",
        "tenant_guard.record_reimbursement_payment(uuid,text,uuid,jsonb,bigint,date,text,uuid,uuid)",
        "tenant_guard.release_reimbursement_package(uuid,uuid,text,text,date,text,uuid,uuid)",
        "tenant_guard.save_field_support_person(uuid,jsonb,uuid,uuid)",
      ].map((name) => ({ name })),
    );
  });

  it("knows every function that reads the record of one login only", async () => {
    const found = z.array(z.object({ name: z.string() })).parse(
      await rows(
        `SELECT DISTINCT n.nspname || '.' || p.proname AS name
           FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname IN ('public','private','authz','tenant_guard') AND p.prokind='f'
            AND p.prosrc ~* 'account_links' AND p.prosrc !~ 'person_logins'`,
      ),
    );

    expect(
      found.map(({ name }) => name).toSorted(),
      "Read docs/security/identity-person-anchor.md before you add a function to one-login-readers.ts.",
    ).toEqual(ONE_LOGIN_READERS.toSorted());
  });

  it("holds operators and ignores ended or deleted accounts", () =>
    inTx(db, async () => {
      const { tenant, login } = await setup("single");

      const plan = () =>
        rows("SELECT held FROM private.donor_move_plan($1,false)", [tenant]);

      await db.query(
        "INSERT INTO authz.platform_operators(user_id,added_by,reason) VALUES ($1,'owner','operator')",
        [login],
      );
      await expect(plan()).resolves.toEqual([{ held: "operator" }]);
      await db.query(
        "UPDATE authz.memberships SET is_active=false WHERE user_id=$1",
        [login],
      );
      await expect(plan()).resolves.toEqual([]);
      await db.query(
        "UPDATE authz.memberships SET is_active=true WHERE user_id=$1",
        [login],
      );
      await db.query(
        "ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz",
      );
      await db.query("UPDATE auth.users SET deleted_at=now() WHERE id=$1", [
        login,
      ]);
      await expect(plan()).resolves.toEqual([]);
    }));

  it(
    "checks gifts in sets for 2000 accounts and limits the locked check to one",
    () =>
      inTx(db, async () => {
        const { tenant, login } = await setup("single");
        await db.query(`SET LOCAL session_replication_role=replica;
        CREATE TEMP TABLE people ON COMMIT DROP AS SELECT gen_random_uuid() u,gen_random_uuid() d,gen_random_uuid() p FROM generate_series(1,1999);
        INSERT INTO auth.users(id,email,email_confirmed_at) SELECT u,u||'@example.test',now() FROM people;
        INSERT INTO public.parties(id,tenant_id,display_name) SELECT p,'${tenant}','Person' FROM people;
        INSERT INTO public.donors(id,tenant_id,party_id,name) SELECT d,'${tenant}',p,'Person' FROM people;
        INSERT INTO public.account_links(tenant_id,party_id,user_id,linked_via) SELECT '${tenant}',p,u,'account_claim' FROM people;
        INSERT INTO authz.memberships(tenant_id,user_id,role) SELECT '${tenant}',u,'donor' FROM people;
        INSERT INTO public.donations(tenant_id,donor_id,status,amount,intake_format)
        SELECT '${tenant}',d,'completed',100,'legacy_header' FROM people,generate_series(1,10);
        SET LOCAL session_replication_role=origin;
        ANALYZE public.donations; ANALYZE public.donors; ANALYZE authz.memberships; ANALYZE public.account_links;
        DO $test$ DECLARE body text; plan jsonb; scanned bigint;
        BEGIN
          SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid='private.donor_move_plan'::regproc;
          EXECUTE 'EXPLAIN (ANALYZE,FORMAT JSON,TIMING OFF) ' ||
            replace(replace(replace(body,'p_tenant_id',quote_literal('${tenant}')||'::uuid'),'p_back','false'),'p_source','NULL::uuid') INTO plan;
          SELECT sum((node->>'Actual Loops')::bigint*((node->>'Actual Rows')::bigint+coalesce((node->>'Rows Removed by Filter')::bigint,0)))
          INTO scanned FROM jsonb_path_query(plan,'strict $.** ? (@."Relation Name" == "donations")') node;
          IF scanned IS NULL OR scanned>200000 THEN RAISE EXCEPTION 'gift rows read %',scanned; END IF;
        END $test$`);
        await expect(
          rows("SELECT source_id FROM private.donor_move_plan($1,false,$2)", [
            tenant,
            login,
          ]),
        ).resolves.toEqual([{ source_id: login }]);
      }),
    60_000,
  );

  it("moves an unlinked role alone, retires an unused sign-in address", () =>
    inTx(db, async () => {
      const { tenant, login, mailbox } = await setup("several");
      await db.query("DELETE FROM public.account_links WHERE tenant_id=$1", [
        tenant,
      ]);
      const stale = `${randomUUID().replaceAll("-", "")}@donor-login.invalid`;
      await db.query(
        "INSERT INTO private.donor_logins(tenant_id,mailbox,login_address) VALUES ($1,$2,$3)",
        [tenant, mailbox, stale],
      );
      const step = await reserve(tenant, login);
      expect(step.address).not.toBe(stale);
      await bind(step);
      await db.query(
        "SELECT private.move_donor_account($1,$2,$3,'Operator','Migration')",
        [tenant, login, step.target_id],
      );
      await db.query(
        "SELECT private.move_donor_account_back($1,$2,'Operator','Migration')",
        [tenant, step.target_id],
      );
      await expect(
        rows(
          "select user_id from authz.memberships where tenant_id=$1 and is_active",
          [tenant],
        ),
      ).resolves.toEqual([{ user_id: login }]);
      await expect(
        db.query(
          "insert into auth.users(id,email) values (gen_random_uuid(),$1)",
          [stale],
        ),
      ).rejects.toThrow("donor_login_not_reserved");
    }));

  it("updates own and split reservations as roles change without reusing another mailbox", () =>
    inTx(db, async () => {
      const { tenant, login } = await setup("single");
      const first = await reserve(tenant, login);
      await db.query(
        "INSERT INTO authz.memberships(tenant_id,user_id,role,staff_role) VALUES ($1,$2,'staff','development')",
        [tenant, login],
      );
      const second = await reserve(tenant, login);
      expect(second).toMatchObject({
        address: first.address,
        action: "create",
      });
      expect(second.target_id).not.toBe(login);
      await bind(second);
      await db.query(
        "DELETE FROM authz.memberships WHERE user_id=$1 AND role='staff'",
        [login],
      );
      await expect(reserve(tenant, login)).resolves.toEqual({
        ...second,
        action: "transfer",
      });
      await db.query(
        "SELECT private.move_donor_account($1,$2,$3,'Operator','Migration')",
        [tenant, login, second.target_id],
      );
      await db.query(
        "SELECT private.move_donor_account_back($1,$2,'Operator','Migration')",
        [tenant, second.target_id],
      );
      await db.query("UPDATE auth.users SET email=$2 WHERE id=$1", [
        login,
        `${randomUUID()}@example.test`,
      ]);
      await expect(
        rows("select held from private.donor_move_plan($1,false)", [tenant]),
      ).resolves.toEqual([{ held: "unfinished_move" }]);
      await db.query("select private.finish_donor_reservations($1,false)", [
        tenant,
      ]);
      await expect(
        rows(
          "select move_source,user_id from private.donor_logins where tenant_id=$1",
          [tenant],
        ),
      ).resolves.toEqual([{ move_source: null, user_id: second.target_id }]);
      await expect(reserve(tenant, login)).resolves.toMatchObject({
        action: "change",
      });
    }));

  it.each([true, false])(
    "ends an unbound reservation before a late reply, back %s",
    (back) =>
      inTx(db, async () => {
        const { tenant, login } = await setup("several");
        const step = await reserve(tenant, login);

        if (!back) {
          await db.query("UPDATE auth.users SET email=$2 WHERE id=$1", [
            login,
            `${randomUUID()}@example.test`,
          ]);
        }

        await db.query("SELECT private.finish_donor_reservations($1,$2)", [
          tenant,
          back,
        ]);
        await expect(bind(step)).rejects.toThrow("donor_login_not_reserved");
      }),
  );

  it.each([
    ["restricted", "Alias", "Alias"],
    ["withheld", null, null],
    ["ordinary", null, "Donor"],
  ])(
    "keeps %s comment attribution for staff, another donor and the author",
    (mode, alias, name) =>
      inTx(db, async () => {
        const { tenant, login, party } = await setup("other_role");
        const donor = randomUUID();
        const staff = randomUUID();
        const post = randomUUID();

        for (const reader of [donor, staff]) {
          await db.query(
            "insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())",
            [reader, `${reader}@example.test`],
          );
        }

        await db.query(
          "insert into authz.memberships(tenant_id,user_id,role,staff_role) values ($1,$2,'staff','development'),($1,$3,'donor',null)",
          [tenant, staff, donor],
        );
        await db.query(
          "update public.parties set security_level=$2,do_not_publish=$3,public_alias=$4 where id=$1",
          [
            party,
            mode === "restricted" ? "restricted" : "standard",
            mode === "withheld",
            alias,
          ],
        );
        await db.query(
          "update public.profiles set display_name='Donor',avatar_url='https://example.test/a' where id=$1",
          [login],
        );
        await db.query(
          "insert into public.posts(id,tenant_id,content,status,visibility) values ($1,$2,'Hello','published','public')",
          [post, tenant],
        );
        await db.query(
          "update public.posts set review_state='approved' where id=$1",
          [post],
        );
        await db.query(
          "insert into public.post_comments(post_id,user_id,content) values ($1,$2,'Comment')",
          [post, login],
        );

        const read = async (user: string) => {
          const [assignment] = z
            .tuple([z.object({ id: z.string() })])
            .parse(
              await rows(
                "select id from authz.memberships where user_id=$1 and tenant_id=$2 and is_active order by role='donor' desc limit 1",
                [user, tenant],
              ),
            );

          const result = await asRole(db, { user })(
            "authenticated",
            {
              sub: "user",
              headers: {
                "x-asym-tenant": tenant,
                "x-asym-assignment": assignment.id,
              },
            },
            `select * from public.post_comments_for_reader('${post}')`,
          );

          expect(result.code, result.message).toBeNull();
          expect(result.rows).toMatchObject([{ author_name: name }]);

          return result.rows;
        };

        const before = [
          await read(login),
          await read(donor),
          await read(staff),
        ];

        const step = await reserve(tenant, login);
        await bind(step);

        for (const back of [false, true]) {
          await (back
            ? db.query(
                "select private.move_donor_account_back($1,$2,'Operator','Migration')",
                [tenant, step.target_id],
              )
            : db.query(
                "select private.move_donor_account($1,$2,$3,'Operator','Migration')",
                [tenant, login, step.target_id],
              ));

          const current = back ? login : step.target_id;

          for (const [index, reader] of [current, donor, staff].entries()) {
            await expect(read(reader)).resolves.toEqual(before[index]);
          }

          await expect(
            rows("select user_id from public.post_comments where post_id=$1", [
              post,
            ]),
          ).resolves.toEqual([{ user_id: current }]);
        }

        await expect(
          rows("select avatar_url from public.profiles where id=$1", [
            step.target_id,
          ]),
        ).resolves.toEqual([{ avatar_url: "https://example.test/a" }]);
        await db.query(
          "update public.profiles set display_name=null,avatar_url=null,phone='123' where id=$1",
          [step.target_id],
        );
        await db.query(
          "select private.move_donor_account($1,$2,$3,'Operator','Migration')",
          [tenant, login, step.target_id],
        );
        await expect(
          rows("select phone,avatar_url from public.profiles where id=$1", [
            step.target_id,
          ]),
        ).resolves.toEqual([{ phone: "123", avatar_url: null }]);
      }),
  );

  it("merges duplicate reactions and keeps the counts on each post in both directions", () =>
    inTx(db, async () => {
      const { tenant, login } = await setup("several");
      const post = randomUUID();
      const second = randomUUID();
      const other = randomUUID();
      await db.query(
        "insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())",
        [other, `${other}@example.test`],
      );
      await db.query(
        "insert into authz.memberships(tenant_id,user_id,role) values($1,$2,'donor')",
        [tenant, other],
      );
      await db.query(
        `insert into public.posts(id,tenant_id,content,like_count,prayer_count,fires_count,comment_count)
        values ($1,$3,'First',2,2,2,1),($2,$3,'Second',1,1,1,0)`,
        [post, second, tenant],
      );
      await db.query(
        "insert into public.post_comments(post_id,user_id,content) values ($1,$2,'Comment')",
        [post, login],
      );
      const step = await reserve(tenant, login);
      await bind(step);
      const tables = ["post_likes", "post_fires", "post_prayers"];

      for (const table of tables) {
        await db.query(
          `insert into public.${table}(post_id,user_id) values ($1,$2),($1,$3),($4,$2)`,
          [post, login, other, second],
        );
      }

      for (const back of [false, true]) {
        const destination = back ? login : step.target_id;

        for (const table of tables) {
          await db.query(
            `insert into public.${table}(post_id,user_id) values ($1,$2)`,
            [post, destination],
          );
        }

        await db.query(
          "update public.posts set prayer_count=prayer_count+1,like_count=like_count+1,fires_count=fires_count+1 where tenant_id=$1 and id=$2",
          [tenant, post],
        );

        await (back
          ? db.query(
              "select private.move_donor_account_back($1,$2,'Operator','Migration')",
              [tenant, step.target_id],
            )
          : db.query(
              "select private.move_donor_account($1,$2,$3,'Operator','Migration')",
              [tenant, login, step.target_id],
            ));

        for (const table of tables) {
          await expect(
            rows(
              `select post_id,user_id from public.${table} where tenant_id=$1 order by post_id=$2 desc,user_id=$3 desc`,
              [tenant, post, other],
            ),
          ).resolves.toEqual([
            { post_id: post, user_id: other },
            { post_id: post, user_id: destination },
            { post_id: second, user_id: destination },
          ]);
        }

        await expect(
          rows(
            `select id,like_count,prayer_count,fires_count,comment_count from public.posts
                where tenant_id=$1 order by id=$2 desc`,
            [tenant, post],
          ),
        ).resolves.toEqual([
          {
            id: post,
            like_count: 2,
            prayer_count: 2,
            fires_count: 2,
            comment_count: 1,
          },
          {
            id: second,
            like_count: 1,
            prayer_count: 1,
            fires_count: 1,
            comment_count: 0,
          },
        ]);
      }
    }));

  it.each([false, true])(
    "checks independent holds again under the locks, back %s",
    (back) =>
      inTx(db, async () => {
        const { tenant, login, party, mailbox } = await setup("single");

        if (back) {
          const step = await reserve(tenant, login);
          await db.query("update auth.users set email=$1 where id=$2", [
            step.address,
            login,
          ]);
        }

        const plan = () =>
          rows("select held from private.donor_move_plan($1,$2)", [
            tenant,
            back,
          ]);

        const check = async (reason: string | null, sql: string) => {
          await db.query("SAVEPOINT before_hold");
          await db.query(
            `SET LOCAL session_replication_role=replica; ${sql}; SET LOCAL session_replication_role=origin`,
          );
          await expect(plan(), sql).resolves.toEqual([{ held: reason }]);

          let code = null;

          try {
            await reserve(tenant, login, back);
          } catch (error) {
            code = z.object({ code: z.string() }).parse(error).code;
          }

          expect(code).toBe(reason ? "P0002" : null);
          await db.query("ROLLBACK TO before_hold");
        };

        const t = `'${tenant}'`;
        const u = `'${login}'`;
        const d = `(select id from public.donors where tenant_id=${t})`;
        await check(
          "zone_unset",
          "update private.core_surface_hosts set account_zone=null where surface='donor_account'",
        );
        await check(
          "no_address",
          `update private.donor_account_names set is_current=false where tenant_id=${t}`,
        );
        await check(
          "no_mailbox",
          `update auth.users set email_confirmed_at=null where id=${u}`,
        );
        await check(
          "operator",
          `insert into authz.platform_operators(user_id,added_by,reason) values (${u},'owner','test')`,
        );
        await check(
          "worker_party",
          `insert into public.missionaries(tenant_id,party_id,legal_entity_id) values (${t},'${party}',gen_random_uuid())`,
        );
        await check(
          "invited",
          `insert into public.membership_invitations(tenant_id,party_id,email,role,purpose,delivery_mode,selector,reason,expires_at,verifier_digest)
      values (${t},'${party}','${mailbox}','missionary','member_invite','email',replace(gen_random_uuid()::text,'-',''),'Invite',now()+interval '1 day',sha256('invite'::bytea))`,
        );
        await check(
          "open_address_change",
          `insert into private.login_address_changes(tenant_id,user_id,recipient_epoch,current_link_id,new_link_id,status,current_email_normalized,new_email_normalized)
      values (${t},${u},0,gen_random_uuid(),gen_random_uuid(),'pending','${mailbox}','next@example.test')`,
        );
        await check(
          "open_gift",
          `insert into public.recurring_groups(tenant_id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
      values(${t},${d},gen_random_uuid(),gen_random_uuid(),'acct_Test',false,'usd','monthly',false,'card',false,'website',gen_random_uuid()::text,'digest',false,'pending',1)`,
        );
        await check(
          "open_gift",
          `insert into public.recurring_pm_setups(tenant_id,cohort_id,binding_id,provider_account_id,livemode,customer_id,req_user_id,status) values(${t},gen_random_uuid(),gen_random_uuid(),'acct_Test',false,'cus_Test',${u},'created')`,
        );

        for (const [organization, columns, values] of [
          [t, "role,staff_role", "'staff','development'"],
          ["gen_random_uuid()", "role,staff_role", "'staff','development'"],
          ["gen_random_uuid()", "role", "'missionary'"],
        ]) {
          await check(
            back ? null : "invited",
            `insert into public.membership_invitations(tenant_id,email,${columns},purpose,delivery_mode,selector,reason,expires_at,verifier_digest)
      values (${organization},'${mailbox}',${values},'member_invite','email',replace(gen_random_uuid()::text,'-',''),'Invite',now()+interval '1 day',sha256('invite'::bytea))`,
          );
        }

        for (const [reason, status, by] of [
          ["open_gift", "failed", "null"],
          [null, "abandoned", "'sweep'"],
        ] as const) {
          await check(
            reason,
            `insert into public.donations(tenant_id,donor_id,status,abandoned_by,is_anonymous,amount,currency,intake_format,legal_entity_id,payment_account_binding_id,provider_account_ref,livemode)
      values(${t},${d},'${status}',${by},false,100,'usd','line_based',gen_random_uuid(),gen_random_uuid(),'acct_Test',false)`,
          );
        }

        for (const status of ["failed", "completed", "refunded"]) {
          await check(
            status === "failed" ? null : "open_gift",
            `with g as (insert into public.donations(tenant_id,status,amount,intake_format) values(${t},'${status}',100,'legacy_header') returning id)
        insert into public.donation_intake_contacts(tenant_id,donation_id,legal_entity_id,actor_user_id,actor_email_confirmed) select ${t},id,gen_random_uuid(),${u},true from g`,
          );
        }

        await check(
          "unfinished_link",
          `insert into private.recurring_proofs(tenant_id,group_id,donor_id,user_id,mailbox_sha256,expires_at)
      values(${t},gen_random_uuid(),${d},${u},sha256('mail'::bytea),now()+interval '30 minutes')`,
        );
        await check(
          "unfinished_link",
          `insert into public.protected_action_links(tenant_id,kind,surface,host,name_generation,recipient_email_normalized,recipient_epoch,selector,verifier_digest_version,verifier_digest,code_digest,landing_digest,landing_expires_at,status,expires_at)
      values(${t},'sign_in','donor_account','shared.move.test',0,'${mailbox}',0,repeat('a',43),1,sha256('a'::bytea),sha256('b'::bytea),sha256('c'::bytea),now()+interval '5 minutes','redeemed',now()+interval '10 minutes')`,
        );
        await check(
          "open_upload",
          `with asset as (insert into public.media_assets(tenant_id,status,declared_byte_size,declared_mime_type,created_by) values (${t},'uploading',64,'image/png',${u}) returning id)
      insert into public.donor_avatar_uploads(tenant_id,donor_id,user_id,asset_id) select ${t},${d},${u},id from asset`,
        );

        if (back) {
          await check(
            "another_login",
            `insert into auth.users(id,email,email_confirmed_at) values(gen_random_uuid(),'${mailbox}',now())`,
          );
        }
      }),
  );

  it("refuses an unrequested return and clears an interrupted request", () =>
    inTx(db, async () => {
      const { tenant, login, mailbox } = await setup("single");
      const step = await reserve(tenant, login);
      await db.query("update auth.users set email=$1 where id=$2", [
        step.address,
        login,
      ]);
      await reserve(tenant, login, true);
      await db.query("select private.finish_donor_reservations($1,false)", [
        tenant,
      ]);
      await expect(
        db.query("update auth.users set email=$1 where id=$2", [
          mailbox,
          login,
        ]),
      ).rejects.toThrow("donor_login_address_is_fixed");
    }));

  it("checks the original confirmed mailbox before a provider change", () =>
    inTx(db, async () => {
      const { tenant, login } = await setup("single");
      const step = await reserve(tenant, login);
      await db.query("update auth.users set email=$1 where id=$2", [
        `${randomUUID()}@example.test`,
        login,
      ]);
      await isolateFinalCheck();
      await expect(
        db.query("update auth.users set email=$1 where id=$2", [
          step.address,
          login,
        ]),
      ).rejects.toThrow("move_changed");
    }));

  it.each(["address", "role"])(
    "rechecks the %s before transferring a split",
    (change) =>
      inTx(db, async () => {
        const { tenant, login } = await setup("several");
        const step = await reserve(tenant, login);
        await bind(step);

        await (change === "address"
          ? db.query("update auth.users set email=$1 where id=$2", [
              `${randomUUID()}@example.test`,
              login,
            ])
          : db.query(
              "insert into authz.memberships(tenant_id,user_id,role) values($1,$2,'donor')",
              [tenant, step.target_id],
            ));

        await isolateFinalCheck();
        await db.query("savepoint refused");
        await expect(
          db.query(
            "select private.move_donor_account($1,$2,$3,'Operator','Migration')",
            [tenant, login, step.target_id],
          ),
        ).rejects.toThrow("move_changed");
        await db.query("rollback to refused");
        await expect(
          rows(
            "select 1 from public.audit_logs where tenant_id=$1 and action='donor_account_moved'",
            [tenant],
          ),
        ).resolves.toEqual([]);
      }),
  );

  it("refuses a split return when the previous login is in use again", () =>
    inTx(db, async () => {
      const { tenant, login } = await setup("several");
      const step = await reserve(tenant, login);
      await bind(step);
      await db.query(
        "select private.move_donor_account($1,$2,$3,'Operator','Migration')",
        [tenant, login, step.target_id],
      );
      await db.query("update auth.users set email=$1 where id=$2", [
        `${randomUUID()}@example.test`,
        login,
      ]);
      await expect(
        rows("select held from private.donor_move_plan($1,true)", [tenant]),
      ).resolves.toEqual([{ held: "another_login" }]);
    }));

  it("preserves split marks across rollback, drops unbound reservations and refuses a live move", () =>
    inTx(db, async () => {
      const { tenant, login } = await setup("several");
      const step = await reserve(tenant, login);
      await bind(step);

      const apply = (name: string) =>
        db.query(
          readFileSync(
            new URL(
              `../../../../supabase/migrations/${name}.sql`,
              import.meta.url,
            ),
            "utf-8",
          ).replaceAll(/^(?:BEGIN|COMMIT);$/gmu, ""),
        );

      const up = "20270357366801_al2671_donor_account_move";
      const validate = "20270357366802_al2671_validate_donor_moves";

      await db.query(afterDonorMoves.back);

      for (const round of [1, 2]) {
        await db.query("SAVEPOINT cycle");
        await apply(`rollback_${validate}`);
        await apply(`rollback_${up}`);
        await apply(up);
        await apply(validate);
        await expect(reserve(tenant, login), String(round)).resolves.toEqual({
          ...step,
          action: "transfer",
        });
        await db.query(
          "select private.move_donor_account($1,$2,$3,'Operator','Migration')",
          [tenant, login, step.target_id],
        );
        await db.query("SAVEPOINT refusal");
        await expect(apply(`rollback_${up}`)).rejects.toThrow(
          "Return moved donor accounts first",
        );
        await db.query("ROLLBACK TO refusal");
        await db.query(
          "select private.move_donor_account_back($1,$2,'Operator','Migration')",
          [tenant, step.target_id],
        );
      }
    }));

  async function withDonorSession(
    run: (other: Client, tenant: string, login: string) => Promise<void>,
  ) {
    const other = new Client({ connectionString: ADMIN_URL });
    await other.connect();

    const saved = await rows(
      "select account_zone from private.core_surface_hosts where surface='donor_account'",
    );

    const { tenant, login } = await setup("single");

    try {
      await run(other, tenant, login);
    } finally {
      await other.end();
      await db.query("rollback");
      await removeTenantsAndLogins(db, { tenants: [tenant], users: [login] });

      await (saved.length === 0
        ? db.query(
            "delete from private.core_surface_hosts where surface='donor_account'",
          )
        : db.query(
            "update private.core_surface_hosts set account_zone=$1 where surface='donor_account'",
            [saved[0]?.account_zone ?? null],
          ));
    }
  }

  it(
    "lets a donor react while prepare waits for the membership",
    () =>
      withDonorSession(async (other, tenant, login) => {
        const post = randomUUID();
        await db.query(
          "insert into public.posts(id,tenant_id,content) values ($1,$2,'Hello')",
          [post, tenant],
        );
        const operator = await pidOf(db);
        await other.query("begin");
        await other.query("select private.lock_donor_assignment($1,$2)", [
          tenant,
          login,
        ]);

        const preparing = launch(
          db,
          "select action from private.prepare_donor_move($1,$2,false,'Operator','Migration')",
          [tenant, login],
        );

        await expect(blockedBy(other, operator)).resolves.toBe(true);
        await other.query("select pg_sleep(1.5)");

        const reaction = await launch(
          other,
          "insert into public.post_likes(post_id,user_id) values ($1,$2) returning user_id",
          [post, login],
        );

        await other.query("commit");

        expect({ reaction, prepare: await preparing }).toEqual({
          reaction: { ok: true, rows: [{ user_id: login }] },
          prepare: { ok: true, rows: [{ action: "change" }] },
        });
      }),
    30_000,
  );

  it("lets a donor finish while a provider update refuses busy roles and a reserved row", () =>
    withDonorSession(async (other, tenant, login) => {
      const step = await reserve(tenant, login);

      for (const lock of [
        "select private.lock_donor_assignment($1,$2)",
        "select 1 from private.donor_logins where tenant_id=$1 and move_source=$2 for update",
      ]) {
        await other.query("begin");
        await other.query(lock, [tenant, login]);
        await db.query("begin");
        await db.query("set local statement_timeout='1500ms'");
        await expect(
          db.query("update auth.users set email=$1 where id=$2", [
            step.address,
            login,
          ]),
        ).rejects.toMatchObject({ code: "55P03" });
        await db.query("rollback");
        await other.query("commit");
      }

      await db.query("begin");
      await reserve(tenant, login);
      await expect(
        other.query("select 1 from auth.users where id=$1 for update nowait", [
          login,
        ]),
      ).rejects.toMatchObject({ code: "55P03" });
      await expect(
        other.query(
          "select 1 from authz.memberships where user_id=$1 for update nowait",
          [login],
        ),
      ).rejects.toMatchObject({ code: "55P03" });
    }));

  it.each(["single", "several", "other_role"])(
    "audits only committed moves and returns for %s",
    (kind) =>
      inTx(db, async () => {
        const { tenant, login, mailbox } = await setup(kind);

        const [donor] = z
          .tuple([z.object({ id: z.string() })])
          .parse(
            await rows("select id from public.donors where tenant_id=$1", [
              tenant,
            ]),
          );

        const events = () =>
          rows(
            "select user_id,action,resource_type,resource_id,details from public.audit_logs where tenant_id=$1 and action like 'donor_account_moved%' order by action",
            [tenant],
          );

        const step = await reserve(tenant, login);
        const target = step.target_id;
        const single = target === login;

        const forward = () =>
          db.query(
            "select private.move_donor_account($1,$2,$3,'Operator','Migration')",
            [tenant, login, target],
          );

        const back = () =>
          db.query(
            "select private.move_donor_account_back($1,$2,'Reviewer','Return')",
            [tenant, target],
          );

        const move = async () => {
          if (single) {
            await db.query("update auth.users set email=$1 where id=$2", [
              step.address,
              login,
            ]);
          } else {
            await bind(step);
            await forward();
          }
        };

        const record = {
          user_id: null,
          resource_type: "donor",
          resource_id: donor.id,
        };

        const moved = {
          ...record,
          action: "donor_account_moved",
          details: {
            actor: "Operator",
            reason: "Migration",
            case: kind,
            from_login_id: login,
            to_login_id: target,
          },
        };

        const returned = {
          ...record,
          action: "donor_account_moved_back",
          details: {
            actor: "Reviewer",
            reason: "Return",
            case: kind,
            from_login_id: target,
            to_login_id: login,
          },
        };

        await expect(events()).resolves.toEqual([]);
        await db.query("savepoint undo_move");
        await move();
        await expect(events()).resolves.toEqual([moved]);
        await db.query("rollback to undo_move");
        await expect(events()).resolves.toEqual([]);
        await move();
        await forward();
        await expect(events()).resolves.toEqual([moved]);
        await db.query(
          "select private.prepare_donor_move($1,$2,true,'Reviewer','Return')",
          [tenant, target],
        );

        const undo = () =>
          single
            ? db.query("update auth.users set email=$1 where id=$2", [
                mailbox,
                target,
              ])
            : back();

        await db.query("savepoint undo_return");
        await undo();
        await expect(events()).resolves.toEqual([moved, returned]);
        await db.query("rollback to undo_return");
        await expect(events()).resolves.toEqual([moved]);
        await undo();
        await expect(events()).resolves.toEqual([moved, returned]);
        await back();
        await expect(events()).resolves.toEqual([moved, returned]);
      }),
  );

  it("keeps the audit and holds a return after the previous login is deleted", () =>
    inTx(db, async () => {
      const { tenant, login } = await setup("several");
      const step = await reserve(tenant, login);
      await bind(step);
      await db.query(
        "select private.move_donor_account($1,$2,$3,'Operator','Migration')",
        [tenant, login, step.target_id],
      );
      await db.query("delete from authz.memberships where user_id=$1", [login]);
      await db.query("delete from auth.users where id=$1", [login]);
      await expect(
        rows(
          "select move_source,moved_from,user_id from private.donor_logins where tenant_id=$1",
          [tenant],
        ),
      ).resolves.toEqual([
        { move_source: null, moved_from: null, user_id: step.target_id },
      ]);
      await expect(
        rows("select held from private.donor_move_plan($1,true)", [tenant]),
      ).resolves.toEqual([{ held: "previous_login_deleted" }]);
      await expect(
        rows(
          "select details->>'from_login_id' as original from public.audit_logs where tenant_id=$1 and action='donor_account_moved'",
          [tenant],
        ),
      ).resolves.toEqual([{ original: login }]);
      await db.query("savepoint deleted");
      await expect(
        db.query(
          "select private.move_donor_account_back($1,$2,'Reviewer','Return')",
          [tenant, step.target_id],
        ),
      ).rejects.toThrow("move_changed");
      await db.query("rollback to deleted");
      await expect(reserve(tenant, step.target_id, true)).rejects.toMatchObject(
        { code: "P0002" },
      );
    }));

  it("refuses a split without valid attribution and leaves no move record", () =>
    inTx(db, async () => {
      const { tenant, login } = await setup("several");
      const step = await reserve(tenant, login);
      await bind(step);

      for (const invalid of [null, "   ", "hidden\nline", "x".repeat(501)]) {
        await db.query("savepoint refused");
        await expect(
          db.query(
            "select private.move_donor_account($1,$2,$3,$4,'Migration')",
            [tenant, login, step.target_id, invalid],
          ),
        ).rejects.toMatchObject({ code: "22023" });
        await db.query("rollback to refused");
      }

      await expect(
        rows(
          "select 1 from public.audit_logs where tenant_id=$1 and action='donor_account_moved'",
          [tenant],
        ),
      ).resolves.toEqual([]);
      await expect(
        rows("select user_id from public.account_links where tenant_id=$1", [
          tenant,
        ]),
      ).resolves.toEqual([{ user_id: login }]);
    }));
});
