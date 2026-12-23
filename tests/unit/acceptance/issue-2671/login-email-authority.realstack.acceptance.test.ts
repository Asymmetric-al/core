import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readColumn, readRow } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { readRowId } from "../issue-2681/postgres-result";
import type { readRows } from "../issue-2681/postgres-result";
import {
  asCaller,
  attempt,
  existingDonor,
  inTx,
  role,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side } from "../issue-2681/wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the login address database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "every database reader shows the login's current address (AL-2671, FR-37)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    type Kind = "staff" | "admin" | "donor" | "missionary";

    async function signUp(side: Side, kind: Kind) {
      await role(db, null);
      const user = randomUUID();
      const old = `old.${user}@example.test`;
      const current = `new.${user}@example.test`;
      await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
        user,
        old,
      ]);
      const isStaff = kind === "staff" || kind === "admin";

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
             VALUES ($1, $2, $3::authz.membership_role, $4::authz.staff_role, $5) RETURNING id`,
            [
              user,
              side.tenant,
              isStaff ? "staff" : kind,
              isStaff ? "finance" : null,
              kind === "admin",
            ],
          )
        ).rows[0],
      );

      return { user, tenant: side.tenant, assignment, old, current };
    }

    type Login = Awaited<ReturnType<typeof signUp>>;

    const setLogin = (login: Pick<Login, "user">, email: string | null) =>
      db.query("UPDATE auth.users SET email = $2 WHERE id = $1", [
        login.user,
        email,
      ]);

    const setCopy = (login: Pick<Login, "user">, email: string | null) =>
      db.query("UPDATE public.profiles SET email = $2 WHERE user_id = $1", [
        login.user,
        email,
      ]);

    async function changeAddress(login: Login) {
      await setLogin(login, login.current);

      const { rows } = await db.query(
        `SELECT u.email AS login, p.email AS copy
           FROM auth.users AS u JOIN public.profiles AS p ON p.user_id = u.id
          WHERE u.id = $1`,
        [login.user],
      );

      expect(rows).toEqual([{ login: login.current, copy: login.old }]);
    }

    async function changedLogin(side: Side, kind: Kind) {
      const login = await signUp(side, kind);
      await changeAddress(login);

      return login;
    }

    const linkParty = (login: Login, party: string) =>
      db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         VALUES ($1, $2, $3, 'account_claim')`,
        [login.tenant, login.user, party],
      );

    async function changedDonor(side: Side, email: string | null = null) {
      const login = await changedLogin(side, "donor");
      const donor = await existingDonor(db, side, { name: "Avery", email });

      const party = String(
        readColumn(
          (
            await db.query("SELECT party_id FROM public.donors WHERE id = $1", [
              donor,
            ])
          ).rows[0],
          "party_id",
        ),
      );

      await linkParty(login, party);

      return { ...login, donor, party };
    }

    async function ask(
      who: Login,
      sql: string,
      params: unknown[] = [],
    ): Promise<ReturnType<typeof readRows>> {
      const answer = await asCaller(db, who, sql, params);
      expect(answer.ok, answer.message).toBe(true);

      return answer.rows;
    }

    it("lists each live member of the organization with the login's address, and never one of another organization", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const viewer = await changedLogin(A, "staff");
        const donor = await changedLogin(A, "donor");
        const deleted = await signUp(A, "missionary");
        await setLogin(deleted, "q0Hn3Zx7mN1vYyqkJ5rF2g");
        const outsider = await changedLogin(B, "staff");

        const rows = await ask(
          viewer,
          "SELECT user_id, email FROM public.tenant_member_directory($1::uuid)",
          [A.tenant],
        );

        expect(new Map(rows.map((row) => [row.user_id, row.email]))).toEqual(
          new Map([
            [viewer.user, viewer.current],
            [donor.user, donor.current],
            [deleted.user, null],
          ]),
        );
        expect(JSON.stringify(rows)).not.toContain(outsider.user);
      }));

    it("labels only the asked live members of the organization with the login's address", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const viewer = await changedLogin(A, "staff");
        const donor = await changedLogin(A, "donor");
        const unasked = await changedLogin(A, "donor");
        const outsider = await changedLogin(B, "staff");

        const rows = await ask(
          viewer,
          "SELECT profile_id, email FROM public.tenant_member_directory($1::uuid, $2::uuid[])",
          [A.tenant, [donor.user, outsider.user]],
        );

        expect(rows).toEqual([
          { profile_id: donor.user, email: donor.current },
        ]);
        expect(JSON.stringify(rows)).not.toContain(unasked.user);
      }));

    async function eveRecipient(admin: Login) {
      await db.query(
        "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'acceptance', 'login address fixture')",
        [admin.user],
      );

      const { rows } = await db.query(
        "SELECT private.eve_notification_recipient_eligible($1, $2) AS eligible",
        [admin.tenant, admin.user],
      );

      const saved = await attempt(
        db,
        "INSERT INTO public.eve_notification_recipient_configs (tenant_id, profile_id) VALUES ($1, $2)",
        [admin.tenant, admin.user],
      );

      return { ...readRow(rows[0]), saved: saved.ok ? "saved" : saved.message };
    }

    it("takes an administrator on the operator list as an Eve recipient by the login's address, whatever the copy holds", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await changedLogin(A, "admin");
        await setCopy(admin, "   ");
        await expect(eveRecipient(admin)).resolves.toEqual({
          eligible: true,
          saved: "saved",
        });

        for (const address of [null, "", "q0Hn3Zx7mN1vYyqkJ5rF2g"]) {
          const without = await signUp(A, "admin");
          await setLogin(without, address);
          await expect(eveRecipient(without), String(address)).resolves.toEqual(
            {
              eligible: false,
              saved: "eve_notification_platform_owner_required",
            },
          );
        }
      }));

    async function hasMailbox(donor: { tenant: string; donor: string }) {
      const { rows } = await db.query(
        "SELECT private.receipt_has_mailbox($1, $2) AS found",
        [donor.tenant, donor.donor],
      );

      return readColumn(rows[0], "found");
    }

    it("finds a receipt mailbox on the donor record first, then on the one linked login's address", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const donor = await changedDonor(A);
        await setCopy(donor, "not-an-address");
        await expect(hasMailbox(donor)).resolves.toBe(true);

        await setCopy(donor, donor.old);
        await setLogin(donor, null);
        await expect(hasMailbox(donor)).resolves.toBe(false);

        await db.query("UPDATE public.donors SET email = $2 WHERE id = $1", [
          donor.donor,
          "donor.record@example.test",
        ]);
        await expect(hasMailbox(donor)).resolves.toBe(true);

        await db.query("UPDATE public.donors SET email = NULL WHERE id = $1", [
          donor.donor,
        ]);
        await setLogin(donor, donor.current);
        await expect(hasMailbox(donor)).resolves.toBe(true);
        const second = await changedLogin(A, "donor");
        await linkParty(second, donor.party);
        await expect(hasMailbox(donor)).resolves.toBe(false);
      }));

    const statement = async (donor: Login) =>
      await ask(
        donor,
        "SELECT donor_name, donor_email FROM public.donor_annual_activity(2024)",
      );

    it("prints the login's address on the annual statement, then the donor record's when the login has none", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const donor = await changedDonor(A, "donor.record@example.test");
        await changedDonor(B, "other.organization@example.test");
        await expect(statement(donor)).resolves.toEqual([
          { donor_name: "Avery", donor_email: donor.current },
        ]);

        await db.query("UPDATE public.donors SET name = '  ' WHERE id = $1", [
          donor.donor,
        ]);
        await db.query(
          `UPDATE public.profiles
              SET display_name = NULL, full_name = NULL, first_name = NULL, last_name = NULL
            WHERE user_id = $1`,
          [donor.user],
        );
        await expect(statement(donor)).resolves.toEqual([
          { donor_name: donor.current, donor_email: donor.current },
        ]);

        await setLogin(donor, null);
        await expect(statement(donor)).resolves.toEqual([
          { donor_name: "Donor", donor_email: "donor.record@example.test" },
        ]);
      }));

    it("shows a donor their own login's address on their gifts", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const donor = await changedDonor(A);
        const other = await changedDonor(A);

        for (const giver of [donor, other]) {
          await db.query(
            `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status, gift_date)
             VALUES ($1, $2, 125, 'usd', 'completed', '2024-02-01')`,
            [A.tenant, giver.donor],
          );
        }

        const rows = await ask(
          donor,
          `SELECT gift -> 'donor' ->> 'id' AS donor, gift -> 'donor' -> 'profile' ->> 'email' AS email
             FROM pg_catalog.jsonb_array_elements(public.donor_own_donations()) AS gift`,
        );

        expect(rows).toEqual([{ donor: donor.donor, email: donor.current }]);
      }));

    it.each(["staff", "donor", "missionary"] as const)(
      "answers a %s's own profile save with the login's address and leaves the copy alone",
      (kind) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const login = await changedLogin(A, kind);

          const rows = await ask(
            login,
            `SELECT saved -> 'profile' ->> 'email' AS email, saved -> 'profile' ->> 'phone' AS phone
               FROM (SELECT public.update_own_profile($1, $2::jsonb, '{}'::jsonb) AS saved) AS answer`,
            [A.tenant, JSON.stringify({ phone: "+15551234567" })],
          );

          expect(rows).toEqual([
            { email: login.current, phone: "+15551234567" },
          ]);

          const copy = await db.query(
            "SELECT email FROM public.profiles WHERE user_id = $1",
            [login.user],
          );

          expect(copy.rows).toEqual([{ email: login.old }]);
        }),
    );

    async function loginEmails(tenant: string, users: string[]) {
      await role(db, "service_role");

      const answer = await attempt(
        db,
        "SELECT user_id, email FROM public.tenant_login_emails($1::uuid, $2::uuid[])",
        [tenant, users],
      );

      await role(db, null);
      expect(answer.ok, answer.message).toBe(true);

      return new Map(answer.rows.map((row) => [row.user_id, row.email]));
    }

    it("gives the server the addresses of the organization's own logins only", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const member = await changedLogin(A, "staff");
        const linked = await changedDonor(A);
        await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [
          linked.user,
        ]);
        const left = await changedLogin(A, "staff");
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE user_id = $1",
          [left.user],
        );
        const withoutAddress = await signUp(A, "staff");
        await setLogin(withoutAddress, null);
        const outsider = await changedLogin(B, "staff");
        const linkedOutsider = await changedDonor(B);

        const asked = [
          member,
          linked,
          left,
          withoutAddress,
          outsider,
          linkedOutsider,
        ].map((login) => login.user);

        await expect(loginEmails(A.tenant, asked)).resolves.toEqual(
          new Map([
            [member.user, member.current],
            [linked.user, linked.current],
          ]),
        );
        await expect(loginEmails(B.tenant, asked)).resolves.toEqual(
          new Map([
            [outsider.user, outsider.current],
            [linkedOutsider.user, linkedOutsider.current],
          ]),
        );
        await expect(loginEmails(A.tenant, [])).resolves.toEqual(new Map());
      }));

    it("lets no browser session read a login's address through the new functions", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const staff = await changedLogin(A, "admin");

        for (const name of ["anon", "authenticated"]) {
          await role(db, name);
          await expect(
            attempt(
              db,
              "SELECT * FROM public.tenant_login_emails($1::uuid, $2::uuid[])",
              [A.tenant, [staff.user]],
            ),
            name,
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        }

        for (const name of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ]) {
          await role(db, name);
          await expect(
            attempt(db, "SELECT private.login_current_email($1::uuid)", [
              staff.user,
            ]),
            name,
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        }

        await role(db, null);

        const { rows } = await db.query(
          `SELECT p.proname AS name, pg_catalog.pg_get_userbyid(held.grantee) AS grantee
             FROM pg_catalog.pg_proc AS p
             CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) AS held
            WHERE p.oid IN ('private.login_current_email(uuid)'::regprocedure,
                            'public.tenant_login_emails(uuid,uuid[])'::regprocedure)
            ORDER BY 1, 2`,
        );

        expect(rows).toEqual([
          { name: "login_current_email", grantee: "postgres" },
          { name: "tenant_login_emails", grantee: "postgres" },
          { name: "tenant_login_emails", grantee: "service_role" },
        ]);
      }));

    it("has no database function that reads the stored copy", async () => {
      const { rows } = await db.query(
        `SELECT p.oid::regprocedure::text AS reader
           FROM pg_catalog.pg_proc AS p
           JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
          WHERE n.nspname IN ('public', 'private', 'authz', 'platform', 'tenant_guard')
            AND p.prosrc ~ '\\mprofiles\\M'
            AND p.prosrc ~ '\\m(p|pr|v_profile|profile|profiles)\\.email\\M'
          ORDER BY 1`,
      );

      expect(rows).toEqual([]);
    });
  },
);
