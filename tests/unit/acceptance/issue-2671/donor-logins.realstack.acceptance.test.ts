import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  said,
} from "./n5-2-signed-in-checkout-harness";
import { afterDonorMoves } from "../issue-2674/harness";
import { asCaller, endClean } from "../issue-2681/wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const MIGRATION = "20270357366799_al2671_donor_logins.sql";
const RELEASE = "20270357366800_al2671_donor_login_release.sql";
const MOVE = "20270357366801_al2671_donor_account_move.sql";
const VALIDATE = "20270357366802_al2671_validate_donor_moves.sql";
const SHARED = "donor.logins.example.test";
const ZONE = "give.logins.example.test";
const GENERATED = /^[0-9a-f]{32}@donor-login\.invalid$/;
const SECONDS = 1800;

const answerRow = z.object({ r: z.unknown() });
const idRow = z.tuple([z.object({ id: z.string() })]);
const statusAnswer = z.object({ status: z.string() });

const issuedAnswer = z.object({
  issued: z.boolean(),
  host: z.string().optional(),
});

const reservation = z.object({
  login_address: z.string(),
  user_id: z.string().nullable(),
});

const recorded = z.object({
  status: z.string(),
  request_id: z.string().optional(),
});

const secret = () => randomBytes(32).toString("base64url");

const RESERVE =
  "SELECT login_address, user_id FROM public.reserve_donor_login($1, $2, $3)";

const migrationText = (file: string) =>
  readFileSync(
    new URL(`../../../../supabase/migrations/${file}`, import.meta.url),
    "utf-8",
  ).replaceAll(/^(?:BEGIN|COMMIT);$/gmu, "");

type Login = { id: string; email: string };

const ADDRESS_READERS = {
  "private.keep_known_logins": "stores a connection when an address changes",
  "private.donor_move_plan": "checks the current mailbox for a move or return",
  "private.login_address_taken": "compares a shared login's own address",
  "private.login_by_email": "leaves donor logins out",
  "private.login_mailbox": "answers a donor login with its mailbox",
  "private.person_logins": "connects logins with the same confirmed mailbox",
  "private.reserve_donor_login": "answers with what the auth server knows",
  "private.resolve_invitation_for_caller":
    "a donor login accepts no invitation",
  "private.revoke_invitation_on_issuer_cleared": "staff logins only",
  "private.revoke_invitations_on_admin_loss": "staff logins only",
  "private.support_address_signs_in":
    "finds a donor login by its mailbox, only for a person with access to the organization",
  "public.login_address_at": "answers with what the auth server knows",
  "public.login_ids_at_address": "finds a donor login by its mailbox",
  "public.reset_unconfirmed_login": "answers with what the auth server knows",
  "public.tenant_member_directory": "answers a donor login with its mailbox",
};

describe.skipIf(!ADMIN_URL)(
  "each donor account has a login of its own (AL-2671, FR-59 and FR-87)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const second = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
      await second.connect();
    });

    afterAll(async () => {
      await endClean(db);
      await second.end();
    });

    const setZone = (zone: string | null) =>
      db.query(
        "UPDATE private.core_surface_hosts SET account_zone = $1 WHERE surface = 'donor_account'",
        [zone],
      );

    async function organization() {
      const { rows } = await db.query(
        "INSERT INTO public.tenants (name, slug, status) VALUES ('Organization', $1, 'active') RETURNING id",
        [`logins-${randomUUID()}`],
      );

      const [{ id }] = idRow.parse(rows);
      await db.query(
        "INSERT INTO public.sites (tenant_id, name, is_default) VALUES ($1, 'Website', true)",
        [id],
      );

      return id;
    }

    async function setting() {
      await db.query(
        `INSERT INTO private.core_surface_hosts (surface, host)
         VALUES ('donor_account', $1), ('staff', 'staff.logins.example.test')
         ON CONFLICT (surface) DO UPDATE SET host = excluded.host`,
        [SHARED],
      );
      await setZone(ZONE);

      return {
        A: await organization(),
        B: await organization(),
        mailbox: `giver-${randomUUID()}@example.test`,
      };
    }

    async function createLogin(email: string, confirmed = true) {
      const id = randomUUID();
      await db.query(
        `INSERT INTO auth.users (id, email, email_confirmed_at)
         VALUES ($1, $2, CASE WHEN $3 THEN now() END)`,
        [id, email, confirmed],
      );

      return id;
    }

    async function join(user: string, tenant: string, as = "donor") {
      const { rows } = await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role)
         VALUES ($1, $2, $3::authz.membership_role,
                 CASE WHEN $3 = 'staff' THEN 'development'::authz.staff_role END)
         RETURNING id`,
        [user, tenant, as],
      );

      return idRow.parse(rows)[0].id;
    }

    async function ask(name: string, params: unknown[], as = "service_role") {
      await forgetTenant();
      await role(db, as);

      const answer = await attempt(
        db,
        `SELECT public.${name}(${params.map((_, i) => `$${i + 1}`).join(", ")}) AS r`,
        params,
      );

      await role(db, null);

      return answer.ok
        ? z.tuple([answerRow]).parse(answer.rows)[0].r
        : said(answer);
    }

    const forgetTenant = () =>
      db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );

    async function value(sql: string, params: unknown[] = []) {
      const { rows } = await db.query(`SELECT (SELECT ${sql}) AS r`, params);

      return z.tuple([answerRow]).parse(rows)[0].r;
    }

    const siteOf = (tenant: string) =>
      value(
        "s.id FROM public.sites AS s WHERE s.tenant_id = $1 AND s.is_default",
        [tenant],
      );

    async function reserveFrom(
      anchor: { site?: unknown; link?: string },
      mailbox: string,
    ) {
      await forgetTenant();
      await role(db, "service_role");

      const { rows } = await db.query(RESERVE, [
        mailbox,
        anchor.site ?? null,
        anchor.link ?? null,
      ]);

      await role(db, null);

      return z.array(reservation).parse(rows);
    }

    const reserve = async (tenant: string, mailbox: string) =>
      await reserveFrom({ site: await siteOf(tenant) }, mailbox);

    async function reserved(tenant: string, mailbox: string) {
      const [row] = await reserve(tenant, mailbox);

      return reservation.parse(row);
    }

    async function donorLogin(
      tenant: string,
      mailbox: string,
      confirmed = true,
    ): Promise<Login> {
      const { login_address: email } = await reserved(tenant, mailbox);

      return { id: await createLogin(email, confirmed), email };
    }

    const loginAt = (tenant: string, mailbox: string) =>
      value("private.login_by_email($1::uuid, $2)", [tenant, mailbox]);

    const refusal = async (sql: string, params: unknown[]) =>
      said(await attempt(db, sql, params));

    it("reserves one address for an organization and a mailbox, and another at the next organization", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const first = await reserved(A, ` ${mailbox.toUpperCase()} `);
        expect(first.login_address).toMatch(GENERATED);
        expect(first.user_id).toBeNull();
        await expect(reserved(A, mailbox)).resolves.toEqual(first);
        expect((await reserved(B, mailbox)).login_address).not.toBe(
          first.login_address,
        );
      }));

    it("reserves nothing without a zone, for an operator, for a closed organization or for a generated address", () =>
      inTx(db, async () => {
        const { A } = await setting();
        const operator = `operator-${randomUUID()}@example.test`;
        await db.query(
          "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'test', 'test')",
          [await createLogin(operator)],
        );
        await expect(reserve(A, operator)).resolves.toEqual([]);
        await expect(
          reserve(A, `${"a".repeat(32)}@donor-login.invalid`),
        ).resolves.toEqual([]);
      }).then(() =>
        inTx(db, async () => {
          const { A, B, mailbox } = await setting();
          await db.query(
            "UPDATE public.tenants SET status = 'closed' WHERE id = $1",
            [B],
          );
          await expect(reserve(B, mailbox)).resolves.toEqual([]);
          await setZone(null);
          await expect(reserve(A, mailbox)).resolves.toEqual([]);
          await expect(
            value("count(*)::int FROM private.donor_logins"),
          ).resolves.toBe(0);
        }),
      ));

    it("gives two requests at the same moment the same address", async () => {
      const mailbox = `race-${randomUUID()}@example.test`;
      const tenant = randomUUID();
      const site = randomUUID();

      const { rows } = await db.query(
        "SELECT account_zone FROM private.core_surface_hosts WHERE surface = 'donor_account'",
      );

      const before = z
        .array(z.object({ account_zone: z.string().nullable() }))
        .parse(rows);

      await db.query(
        "INSERT INTO public.tenants (id, name, slug, status) VALUES ($1::uuid, 'Race', 'race-' || $1::text, 'active')",
        [tenant],
      );
      await db.query(
        "INSERT INTO public.sites (id, tenant_id, name, is_default) VALUES ($1, $2, 'Website', true)",
        [site, tenant],
      );
      await db.query(
        `INSERT INTO private.core_surface_hosts AS h (surface, host, account_zone) VALUES ('donor_account', $1, $2)
         ON CONFLICT (surface) DO UPDATE SET account_zone = excluded.account_zone`,
        [SHARED, ZONE],
      );

      try {
        const asked = [mailbox, site, null];

        await db.query("BEGIN");
        const first = await db.query(RESERVE, asked);
        await second.query("BEGIN");
        const waiting = second.query(RESERVE, asked);
        await db.query("COMMIT");
        expect((await waiting).rows).toEqual(first.rows);
        await second.query("COMMIT");
      } finally {
        await db.query("ROLLBACK");
        await second.query("ROLLBACK");
        await db.query(
          "DELETE FROM private.donor_logins WHERE tenant_id = $1",
          [tenant],
        );
        await db.query("DELETE FROM public.sites WHERE id = $1", [site]);
        await db.query("DELETE FROM public.tenants WHERE id = $1", [tenant]);
        await (before.length === 0
          ? db.query(
              "DELETE FROM private.core_surface_hosts WHERE surface = 'donor_account'",
            )
          : setZone(before[0]?.account_zone ?? null));
      }
    });

    it("binds the login when the auth server creates it, and refuses an address nobody reserved", () =>
      inTx(db, async () => {
        const { A, mailbox } = await setting();
        const insert = "INSERT INTO auth.users (id, email) VALUES ($1, $2)";

        for (const address of [
          `${"0".repeat(32)}@donor-login.invalid`,
          "anyone@Donor-Login.invalid",
        ]) {
          await expect(
            refusal(insert, [randomUUID(), address]),
          ).resolves.toMatch(/^42501.*donor_login_not_reserved/);
        }

        const login = await donorLogin(A, mailbox, false);
        await expect(reserved(A, mailbox)).resolves.toEqual({
          login_address: login.email,
          user_id: login.id,
        });
        await expect(
          refusal(insert, [randomUUID(), login.email]),
        ).resolves.toMatch(/^(?:23505|42501)/);
        await expect(
          value("email FROM public.profiles WHERE user_id = $1", [login.id]),
        ).resolves.toBe(mailbox);
        await expect(
          value("private.login_current_email($1)", [login.id]),
        ).resolves.toBe(mailbox);
        await expect(
          value("private.login_confirmed_email($1)", [login.id]),
        ).resolves.toBeNull();
        await db.query(
          "UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1",
          [login.id],
        );
        await expect(
          value("private.login_confirmed_email($1)", [login.id]),
        ).resolves.toBe(mailbox);
      }));

    it("empties an unfinished donor login, answers its generated address and leaves its mailbox alone", () =>
      inTx(db, async () => {
        const { A, mailbox } = await setting();
        const login = await donorLogin(A, mailbox, false);
        await db.query(
          `UPDATE auth.users
              SET encrypted_password = 'left', raw_user_meta_data = '{"first_name":"Left"}'
            WHERE id = $1`,
          [login.id],
        );
        await db.query(
          "UPDATE public.profiles SET first_name = 'Left' WHERE user_id = $1",
          [login.id],
        );

        await expect(
          ask("reset_unconfirmed_login", [login.id]),
        ).resolves.toEqual({ state: "waiting", email: login.email });
        await expect(
          value(
            `jsonb_build_object('password', u.encrypted_password, 'data', u.raw_user_meta_data,
                                'mailbox', p.email, 'name', p.first_name)
               FROM auth.users AS u JOIN public.profiles AS p ON p.user_id = u.id
              WHERE u.id = $1`,
            [login.id],
          ),
        ).resolves.toEqual({ password: "", data: {}, mailbox, name: null });
        await expect(loginAt(A, mailbox)).resolves.toBe(login.id);

        await db.query(
          "UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1",
          [login.id],
        );
        await expect(
          ask("reset_unconfirmed_login", [login.id]),
        ).resolves.toEqual({ state: "confirmed" });
      }));

    it("reserves the finish of one login without holding up the same mailbox at another organization", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const atA = await donorLogin(A, mailbox, false);
        const atB = await donorLogin(B, mailbox, false);

        const lease = (login: Login) => ask("reserve_login_finish", [login.id]);

        await expect(lease(atA)).resolves.toMatchObject({
          account: `login-password:${atA.id}`,
        });
        await expect(lease(atA)).resolves.toBeNull();
        await expect(lease(atB)).resolves.toMatchObject({
          account: `login-password:${atB.id}`,
        });
      }));

    it("never lets the address of a donor login change, and never keeps a change waiting on it", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const login = await donorLogin(A, mailbox);
        const other = await reserved(B, mailbox);

        for (const [column, to] of [
          ["email", mailbox],
          ["email", other.login_address],
          ["email", null],
          ["email_change", mailbox],
        ] as const) {
          await expect(
            refusal(`UPDATE auth.users SET ${column} = $2 WHERE id = $1`, [
              login.id,
              to,
            ]),
            `${column} ${to}`,
          ).resolves.toMatch(/^42501.*donor_login_address_is_fixed/);
        }

        await db.query(
          "UPDATE auth.users SET email = email, email_change = '' WHERE id = $1",
          [login.id],
        );

        const colleague = await createLogin(
          `staff-${randomUUID()}@example.test`,
        );

        await join(colleague, A, "staff");
        await expect(
          refusal("UPDATE auth.users SET email = $2 WHERE id = $1", [
            colleague,
            other.login_address,
          ]),
        ).resolves.toMatch(/^42501.*donor_login_has_other_use/);
      }));

    it.each([
      ["deleted", "DELETE FROM auth.users WHERE id = $1 AND $2::text <> ''"],
      [
        "ended by the auth server, which keeps the login",
        `UPDATE auth.users SET email = $2, email_change = $2, deleted_at = now() WHERE id = $1`,
      ],
    ])(
      "forgets the mailbox of a donor login that is %s, and leaves the other organization's",
      (_how, end) =>
        inTx(db, async () => {
          const { A, B, mailbox } = await setting();
          await db.query(
            "ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz",
          );
          const login = await donorLogin(A, mailbox);
          const other = await donorLogin(B, mailbox);
          await db.query(end, [login.id, randomBytes(32).toString("base64")]);

          await expect(
            value(
              "jsonb_agg(user_id) FROM private.donor_logins WHERE mailbox = $1",
              [mailbox],
            ),
          ).resolves.toEqual([other.id]);
          await expect(loginAt(A, mailbox)).resolves.toBeNull();

          const next = await reserved(A, mailbox);
          expect(next.user_id).toBeNull();
          expect(next.login_address).not.toBe(login.email);
        }),
    );

    it("keeps a donor login at its own organization, as a donor and nothing else", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const login = await donorLogin(A, mailbox);
        const fixed = /^42501.*donor_login_has_one_donor_account/;

        const member =
          "INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role) VALUES ($1, $2, $3::authz.membership_role, $4::authz.staff_role)";

        await expect(
          refusal(member, [login.id, B, "donor", null]),
        ).resolves.toMatch(fixed);
        await expect(
          refusal(member, [login.id, A, "missionary", null]),
        ).resolves.toMatch(fixed);
        await expect(
          refusal(member, [login.id, A, "staff", "development"]),
        ).resolves.toMatch(fixed);
        await expect(
          refusal(
            "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'test', 'test')",
            [login.id],
          ),
        ).resolves.toMatch(fixed);

        const party = async (tenant: string) => {
          const { rows } = await db.query(
            "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Giver') RETURNING id",
            [tenant],
          );

          return idRow.parse(rows)[0].id;
        };

        const link =
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')";

        await expect(
          refusal(link, [B, login.id, await party(B)]),
        ).resolves.toMatch(fixed);
        await db.query(link, [A, login.id, await party(A)]);
        await join(login.id, A);
      }));

    it("finds the login of one organization, keeps a shared login where it has an account, and never a colleague's", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const shared = await createLogin(mailbox);
        const atA = await join(shared, A);
        await join(shared, B, "staff");

        await expect(loginAt(A, mailbox)).resolves.toBe(shared);
        await expect(reserved(A, mailbox)).resolves.toEqual({
          login_address: mailbox,
          user_id: shared,
        });
        await expect(loginAt(B, mailbox)).resolves.toBeNull();
        await expect(ask("login_address_at", [A, mailbox])).resolves.toBe(
          mailbox,
        );
        await expect(ask("login_address_at", [B, mailbox])).resolves.toMatch(
          GENERATED,
        );

        const own = await donorLogin(B, mailbox);
        const membership = await join(own.id, B);
        await expect(loginAt(B, mailbox.toUpperCase())).resolves.toBe(own.id);
        await expect(ask("login_address_at", [B, mailbox])).resolves.toBe(
          own.email,
        );
        await expect(
          value("private.login_by_email($1)", [mailbox]),
        ).resolves.toBe(shared);
        await expect(
          ask("organization_account_membership", [B, mailbox]),
        ).resolves.toBe(membership);
        await expect(
          ask("organization_account_membership", [A, mailbox]),
        ).resolves.toBe(atA);
        await expect(ask("login_ids_at_address", [mailbox])).resolves.toEqual(
          [shared, own.id].toSorted(),
        );

        await role(db, "service_role");

        const { rows } = await db.query(
          "SELECT tenant_id, user_id, email FROM public.donor_account_addresses($1) ORDER BY user_id = $2",
          [mailbox, own.id],
        );

        await role(db, null);
        expect(rows).toEqual([
          { tenant_id: A, user_id: shared, email: mailbox },
          { tenant_id: B, user_id: own.id, email: mailbox },
        ]);
      }));

    it("creates no login for an address reserved before the zone was taken away, and goes on without a zone", () =>
      inTx(db, async () => {
        const { A, mailbox } = await setting();
        const { login_address: address } = await reserved(A, mailbox);
        const { login_address: moving } = await reserved(A, `other-${mailbox}`);
        const other = await createLogin(`shared-${mailbox}`);
        await setZone(null);

        for (const [sql, params] of [
          [
            "INSERT INTO auth.users (id, email) VALUES ($1, $2)",
            [randomUUID(), address],
          ],
          ["UPDATE auth.users SET email = $2 WHERE id = $1", [other, moving]],
        ] as const) {
          await expect(refusal(sql, [...params]), sql).resolves.toMatch(
            /^42501.*donor_login_needs_an_account_zone/,
          );
        }

        await expect(
          value(
            "count(*)::int FROM private.donor_logins WHERE user_id IS NOT NULL",
          ),
        ).resolves.toBe(0);
        await expect(reserve(A, mailbox)).resolves.toEqual([]);
        const shared = await createLogin(mailbox);
        await expect(loginAt(A, mailbox)).resolves.toBe(shared);
        await expect(ask("login_address_at", [A, mailbox])).resolves.toBe(
          mailbox,
        );

        await setZone(ZONE);
        await expect(reserved(A, mailbox)).resolves.toEqual({
          login_address: address,
          user_id: null,
        });
        const login = await createLogin(address);
        await expect(loginAt(A, mailbox)).resolves.toBe(login);
      }));

    it("answers as before while no zone is written", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const shared = await createLogin(mailbox);
        await join(shared, A, "staff");
        await setZone(null);
        await expect(loginAt(A, mailbox)).resolves.toBe(shared);
        await expect(loginAt(B, mailbox)).resolves.toBe(shared);
        await expect(ask("login_address_at", [A, mailbox])).resolves.toBe(
          mailbox,
        );
      }));

    it("answers an unknown mailbox with a new generated address each time", () =>
      inTx(db, async () => {
        const { A, mailbox } = await setting();
        const first = await ask("login_address_at", [A, mailbox]);
        const next = await ask("login_address_at", [A, mailbox]);
        expect(first).toMatch(GENERATED);
        expect(next).toMatch(GENERATED);
        expect(next).not.toBe(first);
      }));

    it("tells a person their own mailbox, and gives the other functions to the server only", () =>
      inTx(db, async () => {
        const { A, mailbox } = await setting();
        const login = await donorLogin(A, mailbox);
        const assignment = await join(login.id, A);

        const answer = await asCaller(
          db,
          { user: login.id, tenant: A, assignment },
          "SELECT public.own_login_mailbox() AS r",
        );

        expect(answer.ok, said(answer)).toBe(true);
        expect(answer.rows).toEqual([{ r: mailbox }]);
        await expect(ask("own_login_mailbox", [], "anon")).resolves.toMatch(
          /^42501/,
        );

        for (const as of ["anon", "authenticated"]) {
          await expect(
            ask("login_address_at", [A, mailbox], as),
          ).resolves.toMatch(/^42501/);
          await expect(
            ask("reserve_donor_login", [mailbox, await siteOf(A), null], as),
          ).resolves.toMatch(/^42501/);
        }

        for (const as of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ]) {
          await expect(
            value(
              "has_table_privilege($1, 'private.donor_logins', 'SELECT, INSERT, UPDATE, DELETE')",
              [as],
            ),
            as,
          ).resolves.toBe(false);
        }
      }));

    const issueRecovery = async (membership: string, who: Login, to: string) =>
      issuedAnswer.parse(
        await ask("issue_membership_protected_link", [
          membership,
          "donor_account",
          "recovery",
          who.id,
          to,
          secret(),
          randomBytes(32),
          randomBytes(64),
          SECONDS,
        ]),
      ).issued;

    it("mails a recovery link to the mailbox of one organization's login only", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const atA = await donorLogin(A, mailbox);
        const atB = await donorLogin(B, mailbox);
        const memberA = await join(atA.id, A);
        await join(atB.id, B);
        await expect(issueRecovery(memberA, atA, mailbox)).resolves.toBe(true);
        await expect(issueRecovery(memberA, atA, atA.email)).resolves.toBe(
          false,
        );
        await expect(issueRecovery(memberA, atB, mailbox)).resolves.toBe(false);
        await expect(
          value("private.login_by_email($1)", [atA.email]),
        ).resolves.toBeNull();
      }));

    async function changeAddress(
      who: Login,
      membership: string,
      from: string,
      to: string,
      { applied = true, before = async () => {} } = {},
    ) {
      const sides = {
        address_change_current: {
          selector: secret(),
          verifier: randomBytes(32),
          landing: randomBytes(32),
        },
        address_change_new: {
          selector: secret(),
          verifier: randomBytes(32),
          landing: randomBytes(32),
        },
      };

      const { address_change_current: current, address_change_new: fresh } =
        sides;

      const answer = issuedAnswer.parse(
        await ask("issue_address_change", [
          membership,
          "donor_account",
          who.id,
          from,
          to,
          current.selector,
          current.verifier,
          randomBytes(64),
          fresh.selector,
          fresh.verifier,
          randomBytes(64),
          SECONDS,
          true,
          await value("private.login_link_epoch($1)::int", [who.id]),
        ]),
      );

      if (!answer.issued) {
        return "not issued";
      }

      let last: z.infer<typeof recorded> = { status: "none" };

      for (const [kind, side] of Object.entries(sides)) {
        await ask("press_protected_link", [
          side.selector,
          "donor_account",
          side.verifier,
          0,
          null,
          side.landing,
          randomBytes(64),
        ]);
        last = recorded.parse(
          await ask("record_address_change", [
            side.selector,
            "donor_account",
            side.landing,
            0,
            kind,
            who.id,
          ]),
        );
      }

      if (last.status !== "ready") {
        return last.status;
      }

      await before();

      return statusAnswer.parse(
        await ask("finish_address_change", [
          fresh.selector,
          "donor_account",
          fresh.landing,
          0,
          "address_change_new",
          who.id,
          last.request_id,
          applied,
        ]),
      ).status;
    }

    const mailboxOf = (who: Login) =>
      value("private.login_mailbox($1)", [who.id]);

    it("changes the mailbox at one organization and leaves the auth server and the other organization alone", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const atA = await donorLogin(A, mailbox);
        const atB = await donorLogin(B, mailbox);
        const memberA = await join(atA.id, A);
        await join(atB.id, B);
        const next = `next-${randomUUID()}@example.test`;

        await expect(
          changeAddress(atA, memberA, mailbox, next, { applied: false }),
        ).resolves.toBe("declined");
        await expect(mailboxOf(atA)).resolves.toBe(mailbox);
        await expect(changeAddress(atA, memberA, mailbox, next)).resolves.toBe(
          "applied",
        );
        await expect(mailboxOf(atA)).resolves.toBe(next);
        await expect(mailboxOf(atB)).resolves.toBe(mailbox);
        await expect(loginAt(A, next)).resolves.toBe(atA.id);
        await expect(loginAt(A, mailbox)).resolves.toBeNull();
        await expect(
          value("email FROM auth.users WHERE id = $1", [atA.id]),
        ).resolves.toBe(atA.email);
      }));

    it("declines a mailbox that has an account at the same organization, not one that has it elsewhere", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const login = await donorLogin(A, mailbox);
        const member = await join(login.id, A);
        const separate = `separate-${randomUUID()}@example.test`;
        const shared = `shared-${randomUUID()}@example.test`;
        const elsewhere = `elsewhere-${randomUUID()}@example.test`;
        await donorLogin(A, separate);
        await join(await createLogin(shared), A);
        await join(await createLogin(elsewhere), B);

        await expect(
          changeAddress(login, member, mailbox, separate),
        ).resolves.toBe("declined");
        await expect(
          changeAddress(login, member, mailbox, shared),
        ).resolves.toBe("declined");
        await expect(mailboxOf(login)).resolves.toBe(mailbox);
        await expect(
          changeAddress(login, member, mailbox, elsewhere),
        ).resolves.toBe("applied");
      }));

    it("declines a change to a generated address, for a separate login and for a shared one", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const separate = await donorLogin(A, mailbox);
        const shared = `shared-${randomUUID()}@example.test`;
        const login = { id: await createLogin(shared), email: shared };

        for (const [who, tenant, from] of [
          [separate, A, mailbox],
          [login, B, shared],
        ] as const) {
          const member = await join(who.id, tenant);

          for (const to of [
            `${"0".repeat(32)}@donor-login.invalid`,
            "someone@donor-login.invalid",
          ]) {
            await expect(
              value("private.login_address_taken($1, $2, $3)", [
                tenant,
                who.id,
                ` ${to.toUpperCase()} `,
              ]),
            ).resolves.toBe(true);
            await expect(changeAddress(who, member, from, to)).resolves.toBe(
              "declined",
            );
          }

          await expect(mailboxOf(who)).resolves.toBe(from);
        }
      }));

    it("declines when the mailbox gets an account between the second confirmation and the change", () =>
      inTx(db, async () => {
        const { A, mailbox } = await setting();
        const login = await donorLogin(A, mailbox);
        const member = await join(login.id, A);

        const takers = [
          (address: string) => donorLogin(A, address),
          async (address: string) => await join(await createLogin(address), A),
        ];

        for (const take of takers) {
          const next = `next-${randomUUID()}@example.test`;
          await expect(
            changeAddress(login, member, mailbox, next, {
              before: async () => {
                await take(next);
              },
            }),
          ).resolves.toBe("declined");
          await expect(mailboxOf(login)).resolves.toBe(mailbox);
        }
      }));

    async function mailedLink(tenant: string, mailbox: string) {
      const selector = secret();
      const verifier = randomBytes(32);
      const landing = randomBytes(32);

      const { rows } = await db.query(
        `INSERT INTO public.tenant_email_settings (tenant_id) VALUES ($1)
         ON CONFLICT (tenant_id) DO UPDATE SET updated_at = now() RETURNING id`,
        [tenant],
      );

      expect(
        issuedAnswer.parse(
          await ask("issue_sign_in", [
            tenant,
            idRow.parse(rows)[0].id,
            mailbox,
            selector,
            verifier,
            randomBytes(32),
            SECONDS,
          ]),
        ).issued,
      ).toBe(true);

      return {
        selector,
        prove: () =>
          expect(
            ask("redeem_sign_in", [tenant, selector, verifier, null, landing]),
          ).resolves.toMatchObject({ status: "redeemed", email: mailbox }),
        bind: (user: string) =>
          ask("bind_sign_in", [tenant, selector, landing, user]),
      };
    }

    async function signInLink(tenant: string, mailbox: string) {
      const link = await mailedLink(tenant, mailbox);
      await link.prove();

      return link.bind;
    }

    it("reads the organization of a sign-in from its proven link, for the mailbox of that link only", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const atA = await mailedLink(A, mailbox);
        const atB = await mailedLink(B, mailbox);
        const link = atA.selector;
        await expect(reserveFrom({ link }, mailbox)).resolves.toEqual([]);
        await atA.prove();
        await atB.prove();
        await expect(
          reserveFrom({ link }, `other-${mailbox}`),
        ).resolves.toEqual([]);
        const own = await reserveFrom({ link }, ` ${mailbox.toUpperCase()} `);
        expect(own).toEqual(await reserve(A, mailbox));
        const other = await reserveFrom({ link: atB.selector }, mailbox);
        expect(other).toEqual(await reserve(B, mailbox));
        expect(other).not.toEqual(own);

        const login = await createLogin(own[0]?.login_address ?? "");
        await expect(reserveFrom({ link }, mailbox)).resolves.toEqual([
          { login_address: own[0]?.login_address, user_id: login },
        ]);
        await expect(atA.bind(login)).resolves.toBe(true);
        await expect(reserveFrom({ link }, mailbox)).resolves.toEqual([]);
      }));

    it("reserves nothing for a link whose time is over, of another kind, or of a closed organization", () =>
      inTx(db, async () => {
        const { A, mailbox } = await setting();

        const changes = [
          "landing_expires_at = now() - interval '1 second'",
          "kind = 'registration', code_digest = NULL",
          "status = 'replaced'",
        ];

        for (const change of changes) {
          const { selector: link, prove } = await mailedLink(A, mailbox);
          await prove();
          await db.query(
            `UPDATE public.protected_action_links SET ${change} WHERE selector = $1`,
            [link],
          );
          await expect(reserveFrom({ link }, mailbox), change).resolves.toEqual(
            [],
          );
          await db.query(
            "DELETE FROM public.protected_action_links WHERE selector = $1",
            [link],
          );
        }

        const { selector: link, prove } = await mailedLink(A, mailbox);
        await prove();
        await db.query(
          "UPDATE public.tenants SET status = 'closed' WHERE id = $1",
          [A],
        );
        await expect(reserveFrom({ link }, mailbox)).resolves.toEqual([]);
      }));

    it("reserves nothing without exactly one stored row to read the organization from", () =>
      inTx(db, async () => {
        const { A, mailbox } = await setting();
        const { selector: link, prove } = await mailedLink(A, mailbox);
        await prove();
        const site = await siteOf(A);

        for (const anchor of [
          {},
          { site, link },
          { site: randomUUID() },
          { site: A },
          { link: secret() },
        ]) {
          await expect(reserveFrom(anchor, mailbox)).resolves.toEqual([]);
        }

        await expect(
          value("count(*)::int FROM private.donor_logins"),
        ).resolves.toBe(0);
      }));

    it("reserves from a Site only while that Site is active", () =>
      inTx(db, async () => {
        const { A, mailbox } = await setting();

        const { rows } = await db.query(
          "INSERT INTO public.sites (tenant_id, name, is_default, status) VALUES ($1, 'Second', false, 'inactive') RETURNING id",
          [A],
        );

        const [{ id: site }] = idRow.parse(rows);
        await expect(reserveFrom({ site }, mailbox)).resolves.toEqual([]);
        await expect(
          value("count(*)::int FROM private.donor_logins"),
        ).resolves.toBe(0);
        await db.query(
          "UPDATE public.sites SET status = 'active' WHERE id = $1",
          [site],
        );
        await expect(reserveFrom({ site }, mailbox)).resolves.toEqual(
          await reserve(A, mailbox),
        );
      }));

    it("reads the Site or the link again as the organization it entered, and refuses the row of another one", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const { selector: link, prove } = await mailedLink(A, mailbox);
        await prove();
        const site = await siteOf(A);

        const command = async (
          tenant: string,
          anchor: { site?: unknown; link?: string },
        ) => {
          await forgetTenant();
          await role(db, "service_role");

          const answer = await attempt(
            db,
            "SELECT login_address, user_id FROM tenant_guard.reserve_donor_login($1, $2, $3, $4)",
            [tenant, mailbox, anchor.site ?? null, anchor.link ?? null],
          );

          await role(db, null);

          return answer;
        };

        for (const anchor of [{ site }, { link }]) {
          await expect(command(B, anchor).then(said)).resolves.toMatch(
            /^42501.*donor_login_anchor_not_found/,
          );
        }

        for (const anchor of [{}, { site, link }]) {
          await expect(command(A, anchor).then(said)).resolves.toMatch(
            /^42501.*donor_login_anchor_not_found/,
          );
        }

        await expect(
          value("count(*)::int FROM private.donor_logins"),
        ).resolves.toBe(0);

        const own = await reserve(A, mailbox);

        for (const anchor of [{ site }, { link }]) {
          const answer = await command(A, anchor);
          expect(answer.ok, said(answer)).toBe(true);
          expect(answer.rows).toEqual(own);
        }
      }));

    it("writes a reservation only for the guard, at the organization it entered", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();

        const write =
          "SELECT login_address, user_id FROM private.reserve_donor_login($1, $2)";

        for (const as of ["anon", "authenticated", "service_role"]) {
          await role(db, as);
          await expect(refusal(write, [A, mailbox]), as).resolves.toMatch(
            /^42501/,
          );
          await role(db, null);
        }

        await forgetTenant();
        await role(db, "tenant_guard");
        await expect(refusal(write, [A, mailbox])).resolves.toMatch(
          /^42501.*did not enter this organization/,
        );
        await db.query("SELECT tenant_guard.enter($1)", [A]);
        await expect(refusal(write, [B, mailbox])).resolves.toMatch(
          /^42501.*did not enter this organization/,
        );
        const { rows } = await db.query(write, [A, mailbox]);
        await role(db, null);
        expect(rows).toEqual(await reserve(A, mailbox));
      }));

    it("signs in with a mailed link only the login of the organization that sent it", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const atA = await donorLogin(A, mailbox);
        const atB = await donorLogin(B, mailbox);
        const signIn = await signInLink(A, mailbox);
        await expect(signIn(atB.id)).resolves.toBe(false);
        await expect(signIn(atA.id)).resolves.toBe(true);
      }));

    it("signs in a shared login where the mailbox has no login of its own, and not beside one", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const shared = await createLogin(mailbox);
        await join(shared, A);
        await expect((await signInLink(B, mailbox))(shared)).resolves.toBe(
          true,
        );

        const own = await donorLogin(B, mailbox);
        const signIn = await signInLink(B, mailbox);
        await expect(signIn(shared)).resolves.toBe(false);
        await expect(signIn(own.id)).resolves.toBe(true);
        await expect((await signInLink(A, mailbox))(shared)).resolves.toBe(
          true,
        );
      }));

    it("still signs in a shared login that has the donor account, beside an own login that has none", () =>
      inTx(db, async () => {
        const { A, mailbox } = await setting();
        const own = await donorLogin(A, mailbox);
        const shared = await createLogin(mailbox);
        const signIn = await signInLink(A, mailbox);
        await expect(signIn(shared)).resolves.toBe(false);
        await join(shared, A);
        await expect(signIn(shared)).resolves.toBe(true);
        await expect(loginAt(A, mailbox)).resolves.toBe(shared);
        expect(own.id).not.toBe(shared);
      }));

    async function recordAt(tenant: string, mailbox: string) {
      await db.query(
        "INSERT INTO public.legal_entities (tenant_id, name, country_code, currency, legal_name) VALUES ($1, 'E', 'US', 'usd', 'E')",
        [tenant],
      );
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', $1, true)",
        [tenant],
      );
      await db.query(
        `SELECT private.insert_giver_donor(
                  $1::uuid, public.donor_party_for_insert($1::uuid, null, 'Giver', $2), 'Giver', $2, null)`,
        [tenant, mailbox],
      );
    }

    const asDonor = (
      user: string,
      tenant: string,
      sql: string,
      params: unknown[],
    ) =>
      asCaller(db, { user, tenant, assignment: randomUUID() }, sql, params, {
        "x-asym-tenant": tenant,
      });

    async function openClaim(user: string, tenant: string) {
      const token = secret();

      const started = await asDonor(
        user,
        tenant,
        "SELECT public.start_account_claim($1) AS r",
        [tenant],
      );

      expect(started.ok, said(started)).toBe(true);

      const { issued } = issuedAnswer.parse(
        await ask("issue_account_claim_link", [
          await siteOf(tenant),
          user,
          secret(),
          randomBytes(32),
          randomBytes(64),
          createHash("sha256").update(token).digest(),
        ]),
      );

      return { issued, token };
    }

    const claimLink = async (user: string, tenant: string) =>
      (await openClaim(user, tenant)).issued;

    async function redeemClaim(user: string, tenant: string, token: string) {
      const answer = await asDonor(
        user,
        tenant,
        "SELECT public.redeem_account_claim($1, $2) AS r",
        [tenant, token],
      );

      expect(answer.ok, said(answer)).toBe(true);

      return answer.ok
        ? statusAnswer.parse(z.tuple([answerRow]).parse(answer.rows)[0].r)
            .status
        : said(answer);
    }

    const claimsAt = (tenant: string) =>
      value(
        "count(*)::int FROM public.account_claim_requests WHERE tenant_id = $1",
        [tenant],
      );

    it("claims the record that carries the mailbox, at that organization only", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const login = await donorLogin(A, mailbox);
        await recordAt(A, mailbox);
        await recordAt(B, mailbox);
        await expect(claimLink(login.id, A)).resolves.toBe(true);
        await expect(
          value(
            `jsonb_agg(jsonb_build_array(tenant_id, email_normalized, status))
               FROM public.account_claim_requests WHERE requested_by = $1`,
            [login.id],
          ),
        ).resolves.toEqual([[A, mailbox, "pending"]]);
      }));

    it("gives a claim link to the organization's own login alone, and still lets a shared login register where the mailbox has no login", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const shared = await createLogin(mailbox);
        await recordAt(A, mailbox);
        await expect(claimLink(shared, A)).resolves.toBe(false);
        await setZone(null);
        await expect(claimLink(shared, A)).resolves.toBe(true);
        await setZone(ZONE);
        await recordAt(B, mailbox);
        await donorLogin(B, mailbox);
        await expect(claimLink(shared, B)).resolves.toBe(false);

        const register = async (tenant: string, user: string) =>
          issuedAnswer.parse(
            await ask("issue_registration_link", [
              await siteOf(tenant),
              user,
              fresh,
              secret(),
              randomBytes(32),
              randomBytes(64),
              SECONDS,
            ]),
          ).issued;

        const fresh = `fresh-${randomUUID()}@example.test`;
        const waiting = await createLogin(fresh, false);
        await expect(register(A, waiting)).resolves.toBe(true);
        await donorLogin(B, fresh);
        await expect(register(B, waiting)).resolves.toBe(false);
      }));

    it("opens no claim for the login of another organization", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const atA = await donorLogin(A, mailbox);
        await recordAt(B, mailbox);
        await expect(claimLink(atA.id, B)).resolves.toBe(false);
        await expect(claimsAt(B)).resolves.toBe(0);

        const atB = await donorLogin(B, mailbox);
        await expect(claimLink(atB.id, B)).resolves.toBe(true);
        await expect(claimsAt(B)).resolves.toBe(1);
      }));

    it("leaves the record to the organization's own login when a shared login opens an older claim link", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const shared = await createLogin(mailbox);
        await join(shared, A);
        await recordAt(B, mailbox);
        await setZone(null);
        const late = await openClaim(shared, B);
        expect(late.issued).toBe(true);
        await setZone(ZONE);

        const own = await donorLogin(B, mailbox);
        await expect(redeemClaim(shared, B, late.token)).resolves.toBe(
          "refused",
        );
        await expect(
          value(
            `details ->> 'reason' FROM public.audit_logs
              WHERE tenant_id = $1 AND action = 'account_claim_refused'`,
            [B],
          ),
        ).resolves.toBe("other_login_serves_mailbox");
        await expect(loginAt(B, mailbox)).resolves.toBe(own.id);

        await db.query(
          "UPDATE public.account_claim_requests SET status = 'expired', resolved_at = now() WHERE tenant_id = $1",
          [B],
        );
        const claim = await openClaim(own.id, B);
        expect(claim.issued).toBe(true);
        await expect(redeemClaim(own.id, B, claim.token)).resolves.toBe(
          "linked",
        );
        await expect(loginAt(B, mailbox)).resolves.toBe(own.id);
      }));

    async function linkParty(
      user: string,
      tenant: string,
      via: string,
      gave = false,
    ) {
      const { rows } = await db.query(
        "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Person') RETURNING id",
        [tenant],
      );

      const party = idRow.parse(rows)[0].id;
      await db.query(
        "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, $4)",
        [tenant, user, party, via],
      );

      if (gave) {
        await db.query(
          "SELECT pg_catalog.set_config('app.current_tenant_id', $1, true)",
          [tenant],
        );
        await db.query(
          "SELECT private.insert_giver_donor($1::uuid, $2::uuid, 'Giver', null, null)",
          [tenant, party],
        );
      }
    }

    it("never takes a missionary's workspace login for a donor login, unless that missionary gave", () =>
      inTx(db, async () => {
        const { A } = await setting();

        for (const via of ["invitation", "profile_backfill"]) {
          const mailbox = `worker-${randomUUID()}@example.test`;
          const worker = await createLogin(mailbox);
          await join(worker, A, "missionary");
          await linkParty(worker, A, via);
          await expect(loginAt(A, mailbox), via).resolves.toBeNull();
          const own = await donorLogin(A, mailbox);
          expect(own.id).not.toBe(worker);
          await expect(loginAt(A, mailbox), via).resolves.toBe(own.id);
        }

        const mailbox = `giver-${randomUUID()}@example.test`;
        const giver = await createLogin(mailbox);
        await join(giver, A, "missionary");
        await linkParty(giver, A, "invitation", true);
        await expect(loginAt(A, mailbox)).resolves.toBe(giver);
        await expect(reserved(A, mailbox)).resolves.toEqual({
          login_address: mailbox,
          user_id: giver,
        });
      }));

    it("declines a shared login's change to a mailbox that has its own login where the shared one has a donor account", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const taken = `taken-${randomUUID()}@example.test`;
        await donorLogin(A, taken);

        const change = async (prepare: (shared: string) => Promise<void>) => {
          const from = `from-${randomUUID()}@example.test`;
          const shared = await createLogin(from);
          const member = await join(shared, B);
          await prepare(shared);

          return await changeAddress(
            { id: shared, email: from },
            member,
            from,
            taken,
          );
        };

        const live = async (shared: string) => {
          await join(shared, A);
        };

        const end = (column: string) => async (shared: string) => {
          await db.query(
            `UPDATE authz.memberships SET ${column} WHERE id = $1`,
            [await join(shared, A)],
          );
        };

        await expect(change(live)).resolves.toBe("declined");
        await expect(
          change((shared) => linkParty(shared, A, "account_claim", true)),
        ).resolves.toBe("declined");
        await expect(change(end("is_active = false"))).resolves.toBe("applied");
        await expect(change(end("revoked_at = now()"))).resolves.toBe(
          "applied",
        );
        await expect(
          change((shared) => linkParty(shared, A, "invitation")),
        ).resolves.toBe("applied");
        await expect(loginAt(A, mailbox)).resolves.toBeNull();
      }));

    it("declines a platform operator's mailbox, as any taken one", () =>
      inTx(db, async () => {
        const { A, mailbox } = await setting();
        const login = await donorLogin(A, mailbox);
        const member = await join(login.id, A);
        const operator = `operator-${randomUUID()}@example.test`;
        await db.query(
          "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'test', 'test')",
          [await createLogin(operator)],
        );
        await expect(
          changeAddress(login, member, mailbox, operator),
        ).resolves.toBe("declined");
        await expect(mailboxOf(login)).resolves.toBe(mailbox);
      }));

    it("changes to a mailbox that was only reserved, and takes the reservation's place", () =>
      inTx(db, async () => {
        const { A, B, mailbox } = await setting();
        const login = await donorLogin(A, mailbox);
        const member = await join(login.id, A);
        const next = `next-${randomUUID()}@example.test`;
        const unused = await reserved(A, next);
        const elsewhere = await reserved(B, next);
        await expect(changeAddress(login, member, mailbox, next)).resolves.toBe(
          "applied",
        );
        await expect(loginAt(A, next)).resolves.toBe(login.id);
        await expect(reserved(A, next)).resolves.toEqual({
          login_address: login.email,
          user_id: login.id,
        });
        await expect(reserved(B, next)).resolves.toEqual(elsewhere);
        await expect(
          refusal("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
            randomUUID(),
            unused.login_address,
          ]),
        ).resolves.toMatch(/donor_login_not_reserved/);
      }));

    it("finds no login at a generated address", () =>
      inTx(db, async () => {
        const { A, mailbox } = await setting();
        const login = await donorLogin(A, mailbox);
        await expect(
          ask("login_ids_at_address", [login.email]),
        ).resolves.toEqual([]);
        await expect(ask("login_ids_at_address", [mailbox])).resolves.toEqual([
          login.id,
        ]);
      }));

    it("shows staff the mailbox of each member, never a generated address", () =>
      inTx(db, async () => {
        const { A, mailbox } = await setting();
        const donor = await donorLogin(A, mailbox);
        await join(donor.id, A);
        const address = `staff-${randomUUID()}@example.test`;
        const user = await createLogin(address);
        const assignment = await join(user, A, "staff");
        const nameless = await createLogin(`no-address-${randomUUID()}`);
        await join(nameless, A);

        const listed = await asCaller(
          db,
          { user, tenant: A, assignment },
          "SELECT user_id, email FROM public.tenant_member_directory($1)",
          [A],
        );

        expect(listed.ok, said(listed)).toBe(true);

        const members = z
          .array(
            z.object({ user_id: z.string(), email: z.string().nullable() }),
          )
          .parse(listed.ok ? listed.rows : []);

        expect(new Map(members.map((row) => [row.user_id, row.email]))).toEqual(
          new Map([
            [donor.id, mailbox],
            [user, address],
            [nameless, null],
          ]),
        );
      }));

    it("knows every function that reads the address of a login", async () => {
      const { rows } = await db.query(
        `SELECT DISTINCT n.nspname || '.' || p.proname AS id
           FROM pg_catalog.pg_proc AS p
           JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
          WHERE n.nspname IN ('public', 'private', 'tenant_guard', 'authz', 'platform')
            AND p.prosrc ~* 'auth\\.users' AND p.prosrc ~* '\\memail\\M'
          ORDER BY 1`,
      );

      expect(
        z
          .array(z.object({ id: z.string() }))
          .parse(rows)
          .map(({ id }) => id),
      ).toEqual(Object.keys(ADDRESS_READERS).toSorted());
    });

    it("goes back only while no donor login exists, and then leaves every function as it was", () =>
      inTx(db, async () => {
        const functions = `string_agg(md5(pg_get_functiondef(p.oid) || p.proowner || coalesce(p.proacl::text, '')), ''
                                    ORDER BY p.oid::regprocedure::text)
             FROM pg_catalog.pg_proc AS p
             JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
            WHERE p.prokind = 'f' AND n.nspname IN ('public', 'private', 'tenant_guard', 'authz', 'platform')`;

        const down =
          migrationText(`rollback_${RELEASE}`) +
          migrationText(`rollback_${MIGRATION}`);

        await db.query("SET LOCAL search_path = ''");
        const after = await value(functions);
        await db.query("SAVEPOINT used");

        const { A, mailbox } = await setting();
        await donorLogin(A, mailbox);
        await expect(refusal(down, [])).resolves.toMatch(/Donor logins exist/);
        await db.query("ROLLBACK TO SAVEPOINT used");
        await db.query(afterDonorMoves.back);
        await db.query(migrationText(`rollback_${VALIDATE}`));
        await db.query(migrationText(`rollback_${MOVE}`));
        await db.query(down);
        await expect(
          value("to_regclass('private.donor_logins')"),
        ).resolves.toBeNull();
        await expect(value(functions)).resolves.not.toBe(after);
        await db.query(migrationText(MIGRATION));
        await db.query(migrationText(RELEASE));
        await db.query(migrationText(MOVE));
        await db.query(migrationText(VALIDATE));
        await db.query(afterDonorMoves.forward);
        await expect(value(functions)).resolves.toBe(after);
      }));
  },
);
