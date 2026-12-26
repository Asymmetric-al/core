import { createHash, randomBytes, randomUUID } from "node:crypto";
import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readColumn, readRowId, readRows } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  inTx,
  person,
  removeTwoTenants,
  role,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest1-harness";

import type { Fixture, Side } from "../issue-2681/wp8a-p2r1a-harness";

const CORE_DONOR = "donor.monthly-proof.example.test";
const REFUSED = { status: "refused" };
const PROVEN = { status: "proven" };

type Login = { user: string; tenant: string; assignment: string };

type Scene = {
  fx: Fixture;
  A: Side;
  group: string;
  donor: string;
  party: string;
  login: Login;
  mailbox: string;
};

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf-8").digest();

const secret = () => randomBytes(32).toString("base64url");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3339 ISM-29: a monthly gift attributed by an email match is proven only by a one-time link to its attribution mailbox",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function donorLogin(side: Side, user: string): Promise<Login> {
      await role(db, null);

      const { rows } = await db.query(
        "insert into authz.memberships(tenant_id,user_id,role,is_active) values ($1,$2,'donor',true) returning id",
        [side.tenant, user],
      );

      return { user, tenant: side.tenant, assignment: readRowId(rows[0]) };
    }

    async function awaitingProof(
      options: {
        intakeEmail?: (mailbox: string) => string;
        actor?: "none" | "self" | "other";
        actorEmail?: (mailbox: string) => string;
        actorConfirmed?: boolean;
      } = {},
    ): Promise<Scene> {
      const fx = await seedTwoTenants(db);
      const { A } = fx;
      const owner = await person(db, A, { link: true, donor: true });
      const mailbox = owner.email.toLowerCase();
      const party = owner.party ?? "";
      const donor = owner.donor ?? "";
      await db.query("update public.donors set email=$1 where id=$2", [
        owner.email,
        donor,
      ]);
      const login = await donorLogin(A, owner.user);
      const group = randomUUID();
      await db.query(
        `insert into public.recurring_groups
          (tenant_id,id,party_id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
         values ($1,$2,$3,$4,$5,$6,$7,false,'usd','monthly',false,'card',false,'website',$2::uuid::text,'digest',true,'active',1)`,
        [A.tenant, group, party, donor, A.entity, A.binding, A.account],
      );

      const stranger =
        options.actor === "other"
          ? (await person(db, A, { link: false })).user
          : null;

      const actor = options.actor === "self" ? owner.user : stranger;
      const actorEmail = options.actorEmail?.(owner.email) ?? owner.email;
      await db.query(
        `insert into public.recurring_intake_contacts
          (group_id,tenant_id,email,first_name,last_name,actor_user_id,actor_email,email_confirmed)
         values ($1,$2,$3,'Entered','Giver',$4,$5,$6)`,
        [
          group,
          A.tenant,
          options.intakeEmail?.(owner.email) ?? owner.email.toUpperCase(),
          actor,
          actor ? actorEmail : null,
          actor !== null && options.actorConfirmed !== false,
        ],
      );

      return { fx, A, group, donor, party, login, mailbox };
    }

    async function anotherGift(s: Scene) {
      const sibling = randomUUID();
      await db.query(
        `insert into public.recurring_groups
            (tenant_id,id,party_id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
           values ($1,$2,$3,$4,$5,$6,$7,false,'usd','monthly',false,'card',false,'website',$2::uuid::text,'digest',true,'active',1)`,
        [
          s.A.tenant,
          sibling,
          s.party,
          s.donor,
          s.A.entity,
          s.A.binding,
          s.A.account,
        ],
      );
      await db.query(
        `insert into public.recurring_intake_contacts
            (group_id,tenant_id,email,first_name,last_name,email_confirmed)
           values ($1,$2,$3,'Entered','Giver',false)`,
        [sibling, s.A.tenant, s.mailbox],
      );

      return sibling;
    }

    async function coreDonorName() {
      await role(db, null);
      await db.query(
        "insert into private.core_surface_hosts (surface, host) values ('donor_account', $1) on conflict (surface) do update set host = excluded.host",
        [CORE_DONOR],
      );
    }

    const request = (
      who: Login,
      group: string,
      tenant = who.tenant,
      client = db,
    ) =>
      asCaller(
        client,
        who,
        "select public.request_recurring_proof($1,$2) as r",
        [tenant, group],
      );

    async function issue(
      user: string,
      s: Scene,
      as = "service_role",
      client = db,
    ) {
      const token = secret();
      const selector = secret();
      const verifier = randomBytes(32);
      const landing = randomBytes(32);
      await role(client, as);

      const out = await attempt(
        client,
        "select public.issue_recurring_proof_link($1,$2,$3,$4,$5,$6,$7) as r",
        [
          s.group,
          user,
          selector,
          verifier,
          randomBytes(64),
          sha256(token),
          s.A.tenant,
        ],
      );

      await role(client, null);

      return {
        token,
        selector,
        verifier,
        landing,
        out,
        answer: out.rows[0]?.r,
      };
    }

    type Link = Awaited<ReturnType<typeof issue>>;

    async function press(link: Link) {
      await role(db, "service_role");

      const pressed = await attempt(
        db,
        "select public.press_protected_link($1,'donor_account',$2,0,null,$3,$4) as r",
        [link.selector, link.verifier, link.landing, randomBytes(64)],
      );

      await role(db, null);
      expect(pressed, pressed.code).toMatchObject({
        ok: true,
        rows: [{ r: { status: "redeemed", kind: "monthly_gift_proof" } }],
      });

      return link;
    }

    const redeem = (who: Login, link: Link, client = db) =>
      asCaller(
        client,
        who,
        "select public.redeem_recurring_proof($1,$2,$3,$4) as r",
        [who.tenant, link.token, link.selector, link.landing],
      );

    const answerOf = (a: Awaited<ReturnType<typeof attempt>>) =>
      a.ok ? readColumn(a.rows[0], "r") : a.code;

    async function needsProof(s: Scene) {
      await role(db, null);

      return readColumn(
        (
          await db.query(
            "select needs_proof from public.recurring_groups where tenant_id=$1 and id=$2",
            [s.A.tenant, s.group],
          )
        ).rows[0],
        "needs_proof",
      );
    }

    async function proofs(s: Scene) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            "select status, token_sha256 is not null as tokened from private.recurring_proofs where tenant_id=$1 and group_id=$2 order by created_at, id",
            [s.A.tenant, s.group],
          )
        ).rows,
      );
    }

    async function linkStatus(link: Link) {
      await role(db, null);

      return readColumn(
        (
          await db.query(
            "select status from public.protected_action_links where selector=$1",
            [link.selector],
          )
        ).rows[0],
        "status",
      );
    }

    async function moveAndMoveBack(s: Scene) {
      await role(db, null);
      await db.query(
        "update public.donors set email='moved-' || email where id=$1",
        [s.donor],
      );
      await db.query("update public.donors set email=$2 where id=$1", [
        s.donor,
        s.mailbox,
      ]);
    }

    async function issued(s: Scene) {
      await coreDonorName();
      expect((await request(s.login, s.group)).rows).toEqual([
        { r: { requested: true } },
      ]);

      const link = await issue(s.login.user, s);
      expect(link.out.ok, link.out.code).toBe(true);

      return link;
    }

    it("runs the request and the redemption through guard-owned commands for signed-in callers and the issue for the service role only, and keeps the proofs guard-only", async () => {
      const result = await db.query<{ name: string; grantee: string }>(
        `select p.proname as name,
                case when has_function_privilege('authenticated', p.oid, 'execute') then 'authenticated' else '' end
                || case when has_function_privilege('service_role', p.oid, 'execute') then 'service_role' else '' end
                || case when has_function_privilege('anon', p.oid, 'execute') then 'anon' else '' end as grantee
           from pg_catalog.pg_proc p
           join pg_catalog.pg_proc g on g.proname = p.proname
          where p.pronamespace = 'public'::regnamespace
            and g.pronamespace = 'tenant_guard'::regnamespace
            and p.proname in ('request_recurring_proof','issue_recurring_proof_link','redeem_recurring_proof')
            and not p.prosecdef and g.prosecdef and g.proowner = 'tenant_guard'::regrole
          order by p.proname`,
      );

      expect(result.rows).toEqual([
        { name: "issue_recurring_proof_link", grantee: "service_role" },
        { name: "redeem_recurring_proof", grantee: "authenticated" },
        { name: "request_recurring_proof", grantee: "authenticated" },
      ]);

      const table = await db.query<{ reader: boolean }>(
        `select bool_or(has_table_privilege(r, 'private.recurring_proofs', 'select')) as reader
           from unnest(array['anon','authenticated','service_role']) as r`,
      );

      expect(table.rows).toEqual([{ reader: false }]);
    });

    it("sends the link only to the attribution mailbox, and redeeming it once clears only that gift's proof flag, attaching no customer and resolving nothing else", () =>
      inTx(db, async () => {
        const s = await awaitingProof();
        const sibling = await anotherGift(s);
        const link = await issued(s);

        expect(link.answer).toMatchObject({
          issued: true,
          host: CORE_DONOR,
          email: s.mailbox,
        });

        const stored = await db.query(
          `select kind, surface, recipient_user_id, recipient_email_normalized as email, status,
                  expires_at - created_at = interval '30 minutes' as short
             from public.protected_action_links where tenant_id=$1 and selector=$2`,
          [s.A.tenant, link.selector],
        );

        expect(stored.rows).toEqual([
          {
            kind: "monthly_gift_proof",
            surface: "donor_account",
            recipient_user_id: s.login.user,
            email: s.mailbox,
            status: "issued",
            short: true,
          },
        ]);

        await press(link);
        expect((await redeem(s.login, link)).rows).toEqual([{ r: PROVEN }]);
        await expect(needsProof(s)).resolves.toBe(false);
        await expect(proofs(s)).resolves.toEqual([
          { status: "proven", tokened: false },
        ]);
        expect((await redeem(s.login, link)).rows).toEqual([{ r: REFUSED }]);

        const untouched = await db.query(
          `select (select needs_proof from public.recurring_groups where id=$2) as sibling,
                  (select count(*)::int from public.donor_provider_customers where tenant_id=$1) as customers,
                  (select count(*)::int from public.audit_logs where tenant_id=$1 and action='recurring_gift_proven' and resource_id=$3) as audited`,
          [s.A.tenant, sibling, s.group],
        );

        expect(untouched.rows).toEqual([
          { sibling: true, customers: 0, audited: 1 },
        ]);
      }));

    const ENTERED_ELSEWHERE = () => `entered-${randomUUID()}@example.test`;

    it.each([
      [
        "an intake address that is not the donor's",
        { intakeEmail: () => `other-${randomUUID()}@example.test` },
      ],
      ["an intake actor who is another login", { actor: "other" as const }],
      [
        "an unconfirmed intake actor who entered another address",
        {
          actor: "self" as const,
          actorConfirmed: false,
          intakeEmail: ENTERED_ELSEWHERE,
        },
      ],
    ])(
      "fails closed at the request for %s, naming no address or reason",
      (_case, options) =>
        inTx(db, async () => {
          const s = await awaitingProof(options);
          expect((await request(s.login, s.group)).rows).toEqual([
            { r: { requested: false } },
          ]);
          await expect(proofs(s)).resolves.toEqual([]);
        }),
    );

    it.each([
      [
        "the giver's own confirmed sign-in address over the one they entered",
        { actor: "self" as const, intakeEmail: ENTERED_ELSEWHERE },
      ],
      [
        "the address the giver entered over their own unconfirmed sign-in address",
        {
          actor: "self" as const,
          actorConfirmed: false,
          actorEmail: ENTERED_ELSEWHERE,
        },
      ],
    ])("takes as the attribution mailbox %s", (_case, options) =>
      inTx(db, async () => {
        const s = await awaitingProof(options);
        const link = await issued(s);
        expect(link.answer).toMatchObject({ issued: true, email: s.mailbox });
        await press(link);
        expect((await redeem(s.login, link)).rows).toEqual([{ r: PROVEN }]);
      }),
    );

    const NOT_REQUESTED = { requested: false };

    const REVOKE_ASSIGNMENT =
      "update authz.memberships set is_active=false, revoked_at=now() where user_id=(select user_id from public.account_links al join public.donors d on d.party_id=al.party_id where d.id=$1)";

    const MAKE_OPERATOR =
      "insert into authz.platform_operators (user_id,added_by,reason) select al.user_id,'Monthly proof suite','Refusal test' from public.account_links al join public.donors d on d.party_id=al.party_id where d.id=$1";

    const SUSPEND_ORGANIZATION =
      "update public.tenants set status='suspended' where id=(select tenant_id from public.donors where id=$1)";

    const REMOVE_ACCOUNT_LINK =
      "delete from public.account_links where party_id=(select party_id from public.donors where id=$1)";

    it.each([
      [
        "the donor is archived",
        "update public.donors set status='archived' where id=$1",
        NOT_REQUESTED,
        REFUSED,
      ],
      [
        "the donor's address moved",
        "update public.donors set email='moved-' || email where id=$1",
        NOT_REQUESTED,
        REFUSED,
      ],
      [
        "the login's address moved",
        "update auth.users set email='moved-' || email where id=(select user_id from public.account_links al join public.donors d on d.party_id=al.party_id where d.id=$1)",
        NOT_REQUESTED,
        REFUSED,
      ],
      [
        "the login lost its account link",
        REMOVE_ACCOUNT_LINK,
        "P0002",
        REFUSED,
      ],
      ["the donor assignment was revoked", REVOKE_ASSIGNMENT, "42501", "42501"],
      [
        "the login's address is no longer confirmed",
        "update auth.users set email_confirmed_at=null where id=(select user_id from public.account_links al join public.donors d on d.party_id=al.party_id where d.id=$1)",
        NOT_REQUESTED,
        REFUSED,
      ],
      [
        "the login became a platform operator",
        MAKE_OPERATOR,
        NOT_REQUESTED,
        REFUSED,
      ],
      ["the organization is suspended", SUSPEND_ORGANIZATION, "42501", "42501"],
    ])(
      "refuses the request and the redemption when %s",
      (_case, change, asked, redeemed) =>
        inTx(db, async () => {
          const s = await awaitingProof();
          const link = await press(await issued(s));
          await role(db, null);
          await db.query(change, [s.donor]);
          await expect(
            request(s.login, s.group).then(answerOf),
          ).resolves.toEqual(asked);
          await expect(redeem(s.login, link).then(answerOf)).resolves.toEqual(
            redeemed,
          );
          await expect(needsProof(s)).resolves.toBe(true);
        }),
    );

    it.each([
      [
        "the request is over ten minutes old",
        "update private.recurring_proofs set created_at=clock_timestamp()-interval '10 minutes 1 second' where donor_id=$1",
        "pending",
      ],
      ["the donor assignment was revoked", REVOKE_ASSIGNMENT, "ended"],
      ["the login lost its account link", REMOVE_ACCOUNT_LINK, "ended"],
      ["the login became a platform operator", MAKE_OPERATOR, "ended"],
      ["the organization is suspended", SUSPEND_ORGANIZATION, "pending"],
    ])("issues no link when, after the request, %s", (_case, change, status) =>
      inTx(db, async () => {
        const s = await awaitingProof();
        await coreDonorName();
        await expect(request(s.login, s.group).then(answerOf)).resolves.toEqual(
          { requested: true },
        );
        await db.query(change, [s.donor]);
        expect((await issue(s.login.user, s)).answer).toMatchObject({
          issued: false,
        });
        await expect(proofs(s)).resolves.toEqual([{ status, tokened: false }]);
      }),
    );

    it("issues no link when, after the request, the donor's address moved and moved back", () =>
      inTx(db, async () => {
        const s = await awaitingProof();
        await coreDonorName();
        await expect(request(s.login, s.group).then(answerOf)).resolves.toEqual(
          { requested: true },
        );
        await moveAndMoveBack(s);
        expect((await issue(s.login.user, s)).answer).toMatchObject({
          issued: false,
        });
        await expect(proofs(s)).resolves.toEqual([
          { status: "ended", tokened: false },
        ]);
      }));

    it("still issues the link for a request nine minutes old", () =>
      inTx(db, async () => {
        const s = await awaitingProof();
        await coreDonorName();
        await expect(request(s.login, s.group).then(answerOf)).resolves.toEqual(
          { requested: true },
        );
        await db.query(
          "update private.recurring_proofs set created_at=clock_timestamp()-interval '9 minutes' where group_id=$1",
          [s.group],
        );
        expect((await issue(s.login.user, s)).answer).toMatchObject({
          issued: true,
        });
      }));

    it("issues no link when the service names another organization than the gift's, and keeps the request", () =>
      inTx(db, async () => {
        const s = await awaitingProof();
        await coreDonorName();
        await expect(request(s.login, s.group).then(answerOf)).resolves.toEqual(
          { requested: true },
        );
        expect((await issue(s.login.user, { ...s, A: s.fx.B })).answer).toEqual(
          { issued: false },
        );
        await expect(proofs(s)).resolves.toEqual([
          { status: "pending", tokened: false },
        ]);
        expect((await issue(s.login.user, s)).answer).toMatchObject({
          issued: true,
        });
      }));

    it("keeps a link usable by its own login after another login tried it", () =>
      inTx(db, async () => {
        const s = await awaitingProof();
        const other = await person(db, s.A, { link: true, donor: true });
        const otherLogin = await donorLogin(s.A, other.user);
        const link = await press(await issued(s));
        await expect(redeem(otherLogin, link).then(answerOf)).resolves.toEqual(
          REFUSED,
        );
        await expect(proofs(s)).resolves.toEqual([
          { status: "issued", tokened: true },
        ]);
        await expect(linkStatus(link)).resolves.toBe("redeemed");
        await expect(needsProof(s)).resolves.toBe(true);
        await expect(redeem(s.login, link).then(answerOf)).resolves.toEqual(
          PROVEN,
        );
        await expect(needsProof(s)).resolves.toBe(false);
      }));

    it("refuses an address that moved and moved back, because its revision changed", () =>
      inTx(db, async () => {
        const s = await awaitingProof();
        const link = await press(await issued(s));
        await moveAndMoveBack(s);
        expect((await redeem(s.login, link)).rows).toEqual([{ r: REFUSED }]);
        await expect(proofs(s)).resolves.toEqual([
          { status: "ended", tokened: false },
        ]);
      }));

    it("refuses another donor, another organization, an expired link, a replaced link and a direct issue by a signed-in caller", () =>
      inTx(db, async () => {
        const s = await awaitingProof();
        const other = await person(db, s.A, { link: true, donor: true });
        const otherLogin = await donorLogin(s.A, other.user);
        const link = await press(await issued(s));

        await expect(request(otherLogin, s.group)).resolves.toMatchObject({
          code: "P0002",
        });
        expect((await redeem(otherLogin, link)).rows).toEqual([{ r: REFUSED }]);
        await expect(
          request(s.login, s.group, s.fx.B.tenant),
        ).resolves.toMatchObject({
          code: "42501",
        });
        await expect(
          asCaller(
            db,
            s.login,
            "select public.redeem_recurring_proof($1,$2,$3,$4) as r",
            [s.fx.B.tenant, link.token, link.selector, link.landing],
            { "x-asym-tenant": s.A.tenant },
          ),
        ).resolves.toMatchObject({ code: "42501" });

        const direct = await asCaller(
          db,
          s.login,
          "select public.issue_recurring_proof_link($1,$2,$3,$4,$5,$6,$7) as r",
          [
            s.group,
            s.login.user,
            secret(),
            randomBytes(32),
            randomBytes(64),
            sha256(secret()),
            s.A.tenant,
          ],
        );

        expect(direct).toMatchObject({ code: "42501" });

        expect((await request(s.login, s.group)).rows).toEqual([
          { r: { requested: true } },
        ]);
        const newer = await press(await issue(s.login.user, s));
        expect(newer.answer).toMatchObject({ issued: true });
        expect((await redeem(s.login, link)).rows).toEqual([{ r: REFUSED }]);

        await db.query(
          "update private.recurring_proofs set expires_at=created_at + interval '1 microsecond' where group_id=$1 and status='issued'",
          [s.group],
        );
        expect((await redeem(s.login, newer)).rows).toEqual([{ r: REFUSED }]);
        await expect(needsProof(s)).resolves.toBe(true);
      }));

    it("issues nothing without a fresh pending request or for a gift no longer awaiting proof", () =>
      inTx(db, async () => {
        const s = await awaitingProof();
        await coreDonorName();
        expect((await issue(s.login.user, s)).answer).toMatchObject({
          issued: false,
        });
        expect((await request(s.login, s.group)).rows).toEqual([
          { r: { requested: true } },
        ]);
        await db.query(
          "update public.recurring_groups set needs_proof=false where id=$1",
          [s.group],
        );
        expect((await issue(s.login.user, s)).answer).toMatchObject({
          issued: false,
        });
        expect((await request(s.login, s.group)).rows).toEqual([
          { r: { requested: false } },
        ]);
      }));

    it("accepts only the selected live donor assignment for a donor who is also a missionary", () =>
      inTx(db, async () => {
        const s = await awaitingProof();

        const other = await db.query(
          "insert into authz.memberships(tenant_id,user_id,role,is_active) values ($1,$2,'missionary',true) returning id",
          [s.A.tenant, s.login.user],
        );

        const missionary = { ...s.login, assignment: readRowId(other.rows[0]) };
        await expect(request(missionary, s.group)).resolves.toMatchObject({
          code: "42501",
        });
        const link = await press(await issued(s));
        await expect(
          asCaller(
            db,
            s.login,
            "select public.redeem_recurring_proof($1,$2,$3,$4) as r",
            [s.A.tenant, link.token, link.selector, link.landing],
            { "x-asym-tenant": s.A.tenant },
          ),
        ).resolves.toMatchObject({ code: "42501" });
        await expect(redeem(missionary, link)).resolves.toMatchObject({
          code: "42501",
        });
        await expect(
          redeem({ ...s.login, assignment: randomUUID() }, link),
        ).resolves.toMatchObject({ code: "42501" });
        await expect(needsProof(s)).resolves.toBe(true);
        await expect(redeem(s.login, link).then(answerOf)).resolves.toEqual(
          PROVEN,
        );
        await expect(needsProof(s)).resolves.toBe(false);
      }));

    it("needs the matching redeemed landing as well as the token and spends both together", () =>
      inTx(db, async () => {
        const s = await awaitingProof();
        const link = await issued(s);

        const epoch = async () =>
          (
            await db.query<{ epoch: number }>(
              "select private.login_link_epoch($1)::int as epoch",
              [s.login.user],
            )
          ).rows;

        await expect(epoch()).resolves.toEqual([{ epoch: 0 }]);
        await expect(redeem(s.login, link).then(answerOf)).resolves.toEqual(
          REFUSED,
        );
        await press(link);
        await expect(
          redeem(s.login, { ...link, landing: randomBytes(32) }).then(answerOf),
        ).resolves.toEqual(REFUSED);
        await expect(
          redeem(s.login, { ...link, selector: secret() }).then(answerOf),
        ).resolves.toEqual(REFUSED);
        await expect(
          redeem(s.login, { ...link, token: secret() }).then(answerOf),
        ).resolves.toEqual(REFUSED);
        await expect(epoch()).resolves.toEqual([{ epoch: 0 }]);
        await expect(needsProof(s)).resolves.toBe(true);
        await expect(redeem(s.login, link).then(answerOf)).resolves.toEqual(
          PROVEN,
        );
        await expect(redeem(s.login, link).then(answerOf)).resolves.toEqual(
          REFUSED,
        );
        await expect(epoch()).resolves.toEqual([{ epoch: 1 }]);

        const spent = await db.query(
          "select status, sealed_credential is null as cleared from public.protected_action_links where selector=$1",
          [link.selector],
        );

        expect(spent.rows).toEqual([{ status: "landed", cleared: true }]);
      }));

    it.each([
      [
        "expired landing",
        "landing_expires_at=clock_timestamp()-interval '1 second'",
      ],
      ["expired link", "expires_at=created_at+interval '1 microsecond'"],
      ["retired host", "host='other.example.test'"],
      ["different surface", "surface='missionary'"],
      ["different generation", "name_generation=1"],
      ["different recipient", "recipient_user_id=null"],
      ["different mailbox", "recipient_email_normalized='else@example.test'"],
      ["already used landing", "status='landed'"],
    ])(
      "refuses a previously opened link after a change to its authority (%s)",
      (_case, change) =>
        inTx(db, async () => {
          const s = await awaitingProof();
          const link = await press(await issued(s));
          await db.query(
            `update public.protected_action_links set ${change} where selector=$1`,
            [link.selector],
          );
          await expect(redeem(s.login, link).then(answerOf)).resolves.toEqual(
            REFUSED,
          );
          await expect(needsProof(s)).resolves.toBe(true);
        }),
    );

    it("limits requests to three a gift an hour", () =>
      inTx(db, async () => {
        const s = await awaitingProof();
        const answers = [];

        for (let i = 0; i < 4; i += 1) {
          answers.push((await request(s.login, s.group)).rows);
        }

        expect(answers).toEqual([
          [{ r: { requested: true } }],
          [{ r: { requested: true } }],
          [{ r: { requested: true } }],
          [{ r: { requested: false } }],
        ]);
      }));

    it.each([false, true])(
      "replaces a different gift's link at this mailbox, including a still-issued expired link (expired=%s)",
      (expired) =>
        inTx(db, async () => {
          const s = await awaitingProof();
          const sibling = { ...s, group: await anotherGift(s) };
          const first = await issued(s);

          if (expired) {
            await db.query(
              "update public.protected_action_links set expires_at=created_at + interval '1 microsecond' where selector=$1",
              [first.selector],
            );
          }

          const second = await issued(sibling);
          expect(second.answer).toMatchObject({ issued: true });
          await expect(proofs(s)).resolves.toEqual([
            { status: "ended", tokened: false },
          ]);

          const previous = await db.query(
            "select status, sealed_credential is null as cleared from public.protected_action_links where selector=$1",
            [first.selector],
          );

          expect(previous.rows).toEqual([
            { status: "replaced", cleared: true },
          ]);
          await expect(redeem(s.login, first).then(answerOf)).resolves.toEqual(
            REFUSED,
          );
          await press(second);
          await expect(redeem(s.login, second).then(answerOf)).resolves.toEqual(
            PROVEN,
          );
          await expect(needsProof(s)).resolves.toBe(true);
          await expect(needsProof(sibling)).resolves.toBe(false);
        }),
    );

    it("opens the service-role delivery through the public mail gateway only for the matching organization, recipient and issued proof", () =>
      inTx(db, async () => {
        const s = await awaitingProof();
        const link = await issued(s);
        await role(db, "service_role");

        const id = readRowId(
          (
            await db.query(
              "select public.mail_link_source_id('monthly_gift_proof', $1) as id",
              [link.selector],
            )
          ).rows[0],
        );

        const openDelivery = (tenant: string, recipient: string) =>
          attempt(
            db,
            "select public.mail_delivery_open_anchored($1,$2,$3::jsonb) as r",
            [
              tenant,
              id,
              {
                purpose: "auth_monthly_gift_proof",
                source_kind: "auth_request",
                source_id: id,
                recipient_kind: "login",
                recipient_id: recipient,
                submission_key: `auth/${s.A.tenant}/${randomUUID()}/auth_monthly_gift_proof`,
                request_digest: "a".repeat(64),
                consent: { allowed: true },
                sender_ready: true,
                metadata: {},
              },
            ],
          );

        await expect(
          openDelivery(s.fx.B.tenant, s.login.user),
        ).resolves.toMatchObject({ code: "42501" });
        await expect(
          openDelivery(s.A.tenant, randomUUID()),
        ).resolves.toMatchObject({ code: "42501" });
        const opened = await openDelivery(s.A.tenant, s.login.user);
        expect(opened.ok, opened.code).toBe(true);
        const deliveryId = readRowId(readColumn(opened.rows[0], "r"));
        await role(db, null);

        const logs = await db.query(
          "select id, tenant_id, purpose, source_id, recipient_id, staged_gift_id from public.email_send_logs where source_id=$1",
          [id],
        );

        expect(logs.rows).toEqual([
          {
            id: deliveryId,
            tenant_id: s.A.tenant,
            purpose: "auth_monthly_gift_proof",
            source_id: id,
            recipient_id: s.login.user,
            staged_gift_id: null,
          },
        ]);

        const written = await db.query(
          `select kind, reason, retention_class, recipient_kind, recipient_party_id, recipient_user_id
             from public.communication_events where email_send_log_id=$1`,
          [deliveryId],
        );

        expect(written.rows).toEqual([
          {
            kind: "account_access",
            reason: "auth_monthly_gift_proof",
            retention_class: "operational",
            recipient_kind: "party",
            recipient_party_id: s.party,
            recipient_user_id: null,
          },
        ]);

        await role(db, "service_role");

        const claimed = await attempt(
          db,
          "select public.mail_delivery_claim_anchored($1,$2,$3,$4,null,null,null,false) as r",
          [s.A.tenant, deliveryId, id, "a".repeat(64)],
        );

        expect(claimed.ok, claimed.code).toBe(true);
        const lease = readColumn(claimed.rows[0], "r");
        expect(lease).toMatchObject({ claimed: true });

        const settled = await attempt(
          db,
          "select public.mail_delivery_settle_anchored($1,$2,$3,'sent','proof-message',null,null,$4) as r",
          [s.A.tenant, deliveryId, id, readColumn(lease, "claimed_at")],
        );

        expect(settled.ok, settled.code).toBe(true);
        await role(db, null);

        const sent = await db.query(
          `select l.status as record, e.status as history
             from public.email_send_logs l
             join public.communication_events e on e.email_send_log_id=l.id
            where l.id=$1`,
          [deliveryId],
        );

        expect(sent.rows).toEqual([{ record: "sent", history: "sent" }]);
        await press(link);
        await expect(redeem(s.login, link).then(answerOf)).resolves.toEqual(
          PROVEN,
        );
        await role(db, "service_role");
        await expect(
          openDelivery(s.A.tenant, s.login.user),
        ).resolves.toMatchObject({ code: "42501" });
      }));

    it("anchors its mail only to a link whose proof is still issued to that login", () =>
      inTx(db, async () => {
        const s = await awaitingProof();
        const link = await issued(s);

        const id = readColumn(
          (
            await db.query(
              "select public.mail_link_source_id('monthly_gift_proof', $1) as id",
              [link.selector],
            )
          ).rows[0],
          "id",
        );

        const anchor = async (recipient: string) => {
          await db.query("savepoint anchor");

          try {
            await db.query(
              "select set_config('app.current_tenant_id', $1, true)",
              [s.A.tenant],
            );
            await db.query(
              "select private.require_mail_source($1,$2,$3::jsonb)",
              [
                s.A.tenant,
                id,
                JSON.stringify({
                  purpose: "auth_monthly_gift_proof",
                  source_kind: "auth_request",
                  source_id: id,
                  recipient_kind: "login",
                  recipient_id: recipient,
                  metadata: {},
                }),
              ],
            );
            await db.query("release savepoint anchor");

            return "anchored";
          } catch (error) {
            await db.query("rollback to savepoint anchor");

            return error instanceof Error ? error.message : String(error);
          }
        };

        await expect(anchor(s.login.user)).resolves.toBe("anchored");
        await expect(anchor(randomUUID())).resolves.toBe(
          "mail_anchor_not_found",
        );
        await db.query("savepoint open_proof");
        await db.query(
          "update private.recurring_proofs set status='ended', token_sha256=null, ended_at=clock_timestamp() where id=$1",
          [id],
        );
        await expect(anchor(s.login.user)).resolves.toBe(
          "mail_anchor_not_found",
        );
        await db.query("rollback to savepoint open_proof");
        await press(link);
        expect((await redeem(s.login, link)).rows).toEqual([{ r: PROVEN }]);
        await expect(anchor(s.login.user)).resolves.toBe(
          "mail_anchor_not_found",
        );

        const checks = await db.query(
          `select conname as name, convalidated as validated
             from pg_constraint
            where conrelid in ('public.email_send_logs'::regclass, 'public.communication_events'::regclass)
              and strpos(pg_get_constraintdef(oid), 'auth_monthly_gift_proof') > 0
            order by conname`,
        );

        expect(checks.rows).toEqual([
          { name: "communication_events_reason_check", validated: true },
          { name: "email_send_logs_gateway_record_check", validated: true },
          { name: "email_send_logs_purpose_check", validated: true },
        ]);
      }));

    async function withSessions(
      run: (s: Scene, second: pg.Client) => Promise<void>,
    ) {
      const second = new pg.Client({ connectionString: ADMIN_URL });
      await second.connect();
      let s: Scene | undefined;
      let installedHost = false;

      try {
        await db.query("begin");
        s = await awaitingProof();
        installedHost =
          (
            await db.query(
              "insert into private.core_surface_hosts (surface, host) values ('donor_account', $1) on conflict (surface) do nothing",
              [CORE_DONOR],
            )
          ).rowCount === 1;
        await run(s, second);
      } finally {
        await second.end();
        await db.query("rollback").catch(() => undefined);

        if (s) {
          const tenants = [s.fx.A.tenant, s.fx.B.tenant];
          await db.query("begin");

          if (installedHost) {
            await db.query(
              "delete from private.core_surface_hosts where surface='donor_account' and host=$1",
              [CORE_DONOR],
            );
          }

          await db.query(
            "alter table public.recurring_intake_contacts disable trigger recurring_intake_contacts_sealed",
          );
          await db.query("set local session_replication_role = replica");

          for (const table of [
            "private.recurring_proofs",
            "public.protected_action_links",
            "public.recurring_intake_contacts",
            "public.recurring_groups",
            "private.donor_email_provenance",
          ]) {
            await db.query(
              `delete from ${table} where tenant_id = any($1::uuid[])`,
              [tenants],
            );
          }

          await db.query(
            "alter table public.recurring_intake_contacts enable always trigger recurring_intake_contacts_sealed",
          );
          await db.query("commit");
          await removeTwoTenants(db, s.fx);
          await db.query("delete from auth.sessions where user_id = $1", [
            s.login.user,
          ]);
          await db.query("delete from auth.users where id = $1", [
            s.login.user,
          ]);
        }
      }
    }

    async function commitAfterOverlap<T>(
      second: pg.Client,
      start: () => Promise<T>,
    ) {
      const pid = readColumn(
        (await second.query("select pg_backend_pid() as pid")).rows[0],
        "pid",
      );

      let finished = false;

      const pending = start().finally(() => {
        finished = true;
      });

      await expect
        .poll(
          async () => {
            const blocked = await db.query(
              "select pg_backend_pid() = any(pg_blocking_pids($1)) as waiting",
              [pid],
            );

            return finished || readColumn(blocked.rows[0], "waiting");
          },
          { timeout: 5000, interval: 20 },
        )
        .toBe(true);
      await db.query("commit");
      const result = await pending;
      await second.query("commit");

      return result;
    }

    async function history(s: Scene, count: number) {
      await db.query(
        `insert into private.recurring_proofs
           (tenant_id,group_id,donor_id,user_id,mailbox_sha256,status,created_at,ended_at)
         select $1,$2,$3,$4,sha256(convert_to($5,'UTF8')),'ended',
                now()-n*interval '2 hours',now()-n*interval '2 hours'
           from generate_series(1,$6::int) n`,
        [s.A.tenant, s.group, s.donor, s.login.user, s.mailbox, count],
      );
    }

    it("counts ten requests per login in one organization over a rolling 24 hours", () =>
      inTx(db, async () => {
        const s = await awaitingProof();
        const owner = await person(db, s.fx.B, { donor: true });

        const b = {
          ...s,
          A: s.fx.B,
          donor: owner.donor ?? "",
          party: owner.party ?? "",
        };

        await history({ ...b, group: await anotherGift(b) }, 10);
        await history(s, 9);
        await db.query(
          "update private.recurring_proofs set created_at=now()-interval '25 hours' where tenant_id=$1 and created_at=now()-interval '18 hours'",
          [s.A.tenant],
        );
        const answers = [];

        for (let i = 0; i < 3; i += 1) {
          answers.push(await request(s.login, s.group).then(answerOf));
        }

        expect(answers).toEqual([
          { requested: true },
          { requested: true },
          { requested: false },
        ]);
      }));

    it("serializes the tenth request across two different gifts for the same login", () =>
      withSessions(async (s, second) => {
        const sibling = await anotherGift(s);
        await history(s, 9);
        await db.query("commit");
        await db.query("begin");
        await second.query("begin");
        await expect(request(s.login, s.group).then(answerOf)).resolves.toEqual(
          { requested: true },
        );

        const other = await commitAfterOverlap(second, () =>
          request(s.login, sibling, s.A.tenant, second),
        );

        expect(answerOf(other)).toEqual({ requested: false });
        await expect(proofs(s)).resolves.toHaveLength(10);
        await expect(proofs({ ...s, group: sibling })).resolves.toEqual([]);
      }));

    it("refuses a stale request snapshot that cannot see a concurrent commit", () =>
      inTx(db, async () => {
        await db.query("set transaction isolation level repeatable read");
        const s = await awaitingProof();
        await expect(request(s.login, s.group)).resolves.toMatchObject({
          code: "25001",
        });
      }));

    it("issues competing links to one mailbox without a unique violation, leaving only the newest usable", () =>
      withSessions(async (s, second) => {
        const sibling = { ...s, group: await anotherGift(s) };

        for (const gift of [s, sibling]) {
          await expect(
            request(s.login, gift.group).then(answerOf),
          ).resolves.toEqual({ requested: true });
        }

        await db.query("commit");
        await db.query("begin");
        await second.query("begin");
        const one = await issue(s.login.user, s);
        expect(one.answer).toMatchObject({ issued: true });

        const two = await commitAfterOverlap(second, () =>
          issue(s.login.user, sibling, "service_role", second),
        );

        expect(two.answer).toMatchObject({ issued: true });
        await expect(proofs(s)).resolves.toEqual([
          { status: "ended", tokened: false },
        ]);
        await expect(proofs(sibling)).resolves.toEqual([
          { status: "issued", tokened: true },
        ]);
      }));

    it.each([
      [
        "the selected assignment changes",
        "update authz.memberships set id=gen_random_uuid() where user_id=$1",
        "42501",
      ],
      [
        "the login epoch advances",
        "select private.advance_login_link_epoch($1)",
        REFUSED,
      ],
    ])(
      "rejects a concurrent redemption when %s before it acquires the lock",
      (name, change, expected) =>
        withSessions(async (s, second) => {
          await expect(
            request(s.login, s.group).then(answerOf),
          ).resolves.toEqual({ requested: true });
          const link = await press(await issue(s.login.user, s));
          await db.query("commit");
          await db.query("begin");
          await second.query("begin");
          await db.query(change, [s.login.user]);

          const result = await commitAfterOverlap(second, () =>
            redeem(s.login, link, second),
          );

          expect(answerOf(result), name).toEqual(expected);
          await expect(needsProof(s)).resolves.toBe(true);
        }),
    );

    it("redeems a link once when two sessions press it at the same moment", () =>
      withSessions(async (s, second) => {
        await expect(request(s.login, s.group).then(answerOf)).resolves.toEqual(
          { requested: true },
        );
        const link = await press(await issue(s.login.user, s));
        await db.query("commit");
        await db.query("begin");
        await second.query("begin");
        const one = await redeem(s.login, link);

        const two = await commitAfterOverlap(second, () =>
          redeem(s.login, link, second),
        );

        expect([answerOf(one), answerOf(two)]).toEqual([PROVEN, REFUSED]);
        await expect(needsProof(s)).resolves.toBe(false);
        await expect(proofs(s)).resolves.toEqual([
          { status: "proven", tokened: false },
        ]);
      }));
  },
);
