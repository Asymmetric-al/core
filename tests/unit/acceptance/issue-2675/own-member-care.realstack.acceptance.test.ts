import {
  readCommand,
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { fixtureSessionId } from "../shared/provider-session";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, fixtureIds, fixtureSql } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const OTHER_ADMIN = "Another administrator must give you the Member care role";

const ALSO_ADMIN =
  "This Member care role is also an administrator role and cannot be given up here";

const PROTECTED = "This person's role cannot be changed here";
const OWN_ROLE = "Administrators cannot change their own role";
const OWN_REVOKE = "Administrators cannot revoke their own membership";

const NO_CAPABILITY =
  "tenant_guard: the selected assignment does not hold the capability this command requires";

const REASON = "I look after our three families";

type Ids = Record<string, string>;

type Ask = {
  tenant?: string;
  row?: string | null;
  reason?: string | null;
  schema?: "public" | "tenant_guard";
  role?: string;
  headers?: Record<string, string>;
  proof?: boolean;
  aal?: string;
};

const lit = (value: string | null) =>
  value === null ? "null" : `'${value.replaceAll("'", "''")}'`;

async function actAs(
  db: Client,
  userId: string,
  headers: Record<string, string>,
  opts: { role?: string; proof?: boolean; aal?: string } = {},
) {
  const role = opts.role ?? "authenticated";

  const sessionId = await fixtureSessionId(
    db,
    role,
    userId,
    headers["x-asym-tenant"],
  );

  if (opts.proof === false) {
    await db.query(
      "delete from private.staff_session_proofs where session_id = $1",
      [sessionId],
    );
  }

  await db.query(`set local role ${role}`);
  await db.query(
    `select set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', $2, true)`,
    [
      JSON.stringify({
        session_id: sessionId,
        sub: userId,
        role,
        aal: opts.aal ?? "aal1",
      }),
      JSON.stringify(headers),
    ],
  );
}

describe.skipIf(!ADMIN_URL)(
  "AL-2899: an administrator's own Member Care access (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let id: Ids = {};

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function tx(run: () => Promise<void>) {
      id = fixtureIds();

      for (const key of ["ADM2", "mAdm2", "missionary", "goal"]) {
        id[key] = randomUUID();
      }

      await db.query("begin");

      try {
        await db.query(fixtureSql(id));
        await db.query(
          `insert into auth.users (id) values ('${id.ADM2}');
           delete from authz.memberships where user_id = '${id.ADM2}';`,
        );
        await run();
      } finally {
        await db.query("rollback");
      }
    }

    async function call(
      who: string,
      sql: string,
      headers: Record<string, string>,
      opts: Ask = {},
    ) {
      await db.query("savepoint call");

      try {
        await actAs(db, readText(id[who]), headers, opts);
        const result = await db.query(sql);
        await db.query("reset role");
        await db.query(
          `select set_config('request.jwt.claims', '', true),
                  set_config('request.headers', '', true),
                  set_config('app.current_tenant_id', '', true)`,
        );
        await db.query("release savepoint call");

        return {
          rows: readRows(result.rows),
          code: null,
          message: "",
          hint: null,
        };
      } catch (error) {
        await db.query("rollback to savepoint call");
        const failure = readRow(error);

        return {
          rows: [],
          code: readText(failure.code ?? "?"),
          message: readText(failure.message ?? ""),
          hint: failure.hint ?? null,
        };
      }
    }

    function set(who: string, enabled: boolean | null, opts: Ask = {}) {
      const tenant = readText(id[opts.tenant ?? "TA"]);
      const reason = opts.reason === undefined ? REASON : opts.reason;

      const headers = opts.headers ?? {
        "x-asym-tenant": tenant,
        ...(opts.row && { "x-asym-assignment": readText(id[opts.row]) }),
      };

      return call(
        who,
        `select ${opts.schema ?? "public"}.set_own_member_care('${tenant}', ${enabled}, ${lit(reason)}) as r`,
        headers,
        opts,
      );
    }

    async function careRow(user = "UADM") {
      const { rows } = await db.query(
        `select id, is_tenant_admin, is_active, revoked_at is not null as revoked, granted_by
           from authz.memberships
          where user_id = $1 and tenant_id = $2 and role = 'staff' and staff_role = 'member_care'`,
        [id[user], id.TA],
      );

      return readRows(rows)[0] ?? null;
    }

    async function wholeRow(row: string) {
      const { rows } = await db.query(
        "select to_jsonb(m) as row from authz.memberships as m where id = $1",
        [id[row]],
      );

      return readRow(rows[0]).row;
    }

    async function written() {
      const memberships = await db.query(
        `select to_jsonb(m) as row from authz.memberships as m
          where tenant_id = any($1::uuid[]) order by id`,
        [[id.TA, id.TB]],
      );

      const audit = await db.query(
        "select to_jsonb(a) as row from public.audit_logs as a where tenant_id = any($1::uuid[]) order by id",
        [[id.TA, id.TB]],
      );

      return { memberships: memberships.rows, records: audit.rows };
    }

    async function records() {
      const { rows } = await db.query(
        `select user_id, action, resource_type, resource_id, details
           from public.audit_logs where tenant_id = $1
          order by created_at, id`,
        [id.TA],
      );

      return readRows(rows);
    }

    async function giveSecondAdministrator() {
      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
         values ($1, $2, $3, 'staff', 'development', true)`,
        [id.mAdm2, id.ADM2, id.TA],
      );
    }

    async function visibleGoals(row: string) {
      const seen = await call(
        "UADM",
        "select id from public.member_care_goals",
        {
          "x-asym-tenant": readText(id.TA),
          "x-asym-assignment": row,
        },
      );

      expect(seen.code, seen.message).toBeNull();

      return seen.rows.map((goal) => goal.id);
    }

    async function addGoal() {
      await db.query(
        `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         values ($1, $1, 'Entity A', 'US', 'usd', 'Entity A')`,
        [id.TA],
      );
      await db.query(
        `with party as (
           insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Fixture') returning id
         ) insert into public.missionaries (id, tenant_id, legal_entity_id, party_id)
           select $1, $2, $2, id from party`,
        [id.missionary, id.TA],
      );
      await db.query(
        `insert into public.member_care_goals (id, tenant_id, missionary_id, title)
         values ($1, $2, $3, 'Rest')`,
        [id.goal, id.TA, id.missionary],
      );
    }

    it("gives the only administrator a second row, leaves the administrator row as it was and writes one record", () =>
      tx(async () => {
        const before = await wholeRow("mAdm");
        const out = await set("UADM", true, { reason: `  ${REASON}\n` });
        expect(out.code, out.message).toBeNull();
        const care = readRow(await careRow());
        expect(care).toMatchObject({
          is_tenant_admin: false,
          is_active: true,
          revoked: false,
          granted_by: id.UADM,
        });
        expect(readCommand(out.rows[0])).toEqual({
          changed: true,
          enabled: true,
          tenant_id: id.TA,
          user_id: id.UADM,
          membership_id: care.id,
        });
        await expect(wholeRow("mAdm")).resolves.toEqual(before);
        await expect(records()).resolves.toEqual([
          {
            user_id: id.UADM,
            action: "membership_granted",
            resource_type: "membership",
            resource_id: care.id,
            details: {
              reason: REASON,
              assignment_id: id.mAdm,
              target_user_id: id.UADM,
              self_assigned: true,
              to: {
                membership_id: care.id,
                role: "staff",
                staff_role: "member_care",
                is_tenant_admin: false,
              },
            },
          },
        ]);
      }));

    it("opens care records under the new row only, and closes them when it is given up", () =>
      tx(async () => {
        await addGoal();
        await expect(visibleGoals(readText(id.mAdm))).resolves.toEqual([]);
        const on = await set("UADM", true);
        expect(on.code, on.message).toBeNull();
        const care = readText(readRow(await careRow()).id);
        await expect(visibleGoals(readText(id.mAdm))).resolves.toEqual([]);
        await expect(visibleGoals(care)).resolves.toEqual([id.goal]);
        const off = await set("UADM", false, { row: "mAdm" });
        expect(off.code, off.message).toBeNull();
        await expect(visibleGoals(care)).resolves.toEqual([]);
      }));

    it.each([
      {
        name: "staff without the administrator flag",
        ask: () => set("UDEV", true),
        code: "42501",
        message: NO_CAPABILITY,
      },
      {
        name: "a donor",
        ask: () => set("UDON", true),
        code: "42501",
        message: NO_CAPABILITY,
      },
      {
        name: "an administrator of another organization",
        ask: () => set("UADM", true, { tenant: "TB" }),
        code: "42501",
        message:
          "tenant_guard: the caller has no live assignment in this tenant",
      },
      {
        name: "a request that names no organization",
        ask: () => set("UADM", true, { headers: {} }),
        code: "42501",
        message:
          "tenant_guard: request tenant scope is required and must match command tenant",
      },
      {
        name: "no fresh proof",
        ask: () => set("UADM", true, { proof: false }),
        code: "42501",
        message: "Staff verification required.",
      },
      {
        name: "no reason",
        ask: () => set("UADM", true, { reason: null }),
        code: "22023",
        message: "A reason is required",
      },
      {
        name: "a blank reason",
        ask: () => set("UADM", true, { reason: " \n\t " }),
        code: "22023",
        message: "A reason is required",
      },
      {
        name: "a reason over 500 characters",
        ask: () => set("UADM", true, { reason: "x".repeat(501) }),
        code: "22023",
        message: "The reason is too long",
      },
      {
        name: "neither on nor off",
        ask: () => set("UADM", null),
        code: "22023",
        message: "Say whether Member Care access is given or given up",
      },
    ])("refuses $name and writes nothing", ({ ask, code, message }) =>
      tx(async () => {
        const before = await written();
        const out = await ask();
        expect([out.code, out.message]).toEqual([code, message]);
        await expect(written()).resolves.toEqual(before);
      }),
    );

    it("asks for the fresh proof by its own hint", () =>
      tx(async () => {
        const out = await set("UADM", true, { proof: false });
        expect(out.hint).toBe("FRESH_PROOF_REQUIRED");
      }));

    it("refuses while another person is an administrator, and allows it once they no longer are", () =>
      tx(async () => {
        await giveSecondAdministrator();
        const before = await written();
        const refused = await set("UADM", true);
        expect([refused.code, refused.message]).toEqual(["42501", OTHER_ADMIN]);
        await expect(written()).resolves.toEqual(before);
        await db.query(
          "update authz.memberships set is_active = false where id = $1",
          [id.mAdm2],
        );
        const allowed = await set("UADM", true);
        expect(allowed.code, allowed.message).toBeNull();
      }));

    it.each([true, false])(
      "refuses a platform operator (enabled: %s)",
      (enabled) =>
        tx(async () => {
          await db.query(
            "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'acceptance', 'AL-2899')",
            [id.UADM],
          );
          const before = await written();
          const out = await set("UADM", enabled);
          expect([out.code, out.message]).toEqual(["42501", PROTECTED]);
          await expect(written()).resolves.toEqual(before);
        }),
    );

    it("refuses in an organization that is not active", () =>
      tx(async () => {
        await db.query(
          "update public.tenants set status = 'suspended' where id = $1",
          [id.TA],
        );
        const before = await written();
        const out = await set("UADM", true);
        expect(out.code, out.message).toBe("42501");
        await expect(written()).resolves.toEqual(before);
      }));

    it("changes nothing when asked twice, and revives the same row when asked again after giving it up", () =>
      tx(async () => {
        const first = await set("UADM", true);
        expect(first.code, first.message).toBeNull();
        const care = readText(readRow(await careRow()).id);
        const afterFirst = await written();
        const again = await set("UADM", true, { row: "mAdm" });
        expect(readCommand(again.rows[0])).toMatchObject({
          changed: false,
          enabled: true,
          membership_id: care,
        });
        await expect(written()).resolves.toEqual(afterFirst);

        const off = await set("UADM", false, {
          row: "mAdm",
          reason: "Someone else took this over",
        });

        expect(readCommand(off.rows[0])).toMatchObject({
          changed: true,
          enabled: false,
          membership_id: care,
        });
        await expect(careRow()).resolves.toMatchObject({
          id: care,
          is_active: false,
          revoked: true,
        });
        const afterOff = await written();
        const offAgain = await set("UADM", false);
        expect(readCommand(offAgain.rows[0])).toMatchObject({
          changed: false,
          enabled: false,
          membership_id: null,
        });
        await expect(written()).resolves.toEqual(afterOff);

        const back = await set("UADM", true);
        expect(readCommand(back.rows[0])).toMatchObject({
          changed: true,
          membership_id: care,
        });
        await expect(careRow()).resolves.toMatchObject({
          id: care,
          is_active: true,
          revoked: false,
          is_tenant_admin: false,
        });
        const kept = await records();
        expect(
          kept
            .map((row) => readText(row.action))
            .toSorted((a, b) => a.localeCompare(b)),
        ).toEqual([
          "membership_granted",
          "membership_granted",
          "membership_revoked",
        ]);
        expect(kept.find((row) => row.action === "membership_revoked")).toEqual(
          {
            user_id: id.UADM,
            action: "membership_revoked",
            resource_type: "membership",
            resource_id: care,
            details: {
              reason: "Someone else took this over",
              assignment_id: id.mAdm,
              target_user_id: id.UADM,
              membership: {
                role: "staff",
                staff_role: "member_care",
                is_tenant_admin: false,
              },
            },
          },
        );
      }));

    it("lets the person give it up when a second administrator exists by then", () =>
      tx(async () => {
        const on = await set("UADM", true);
        expect(on.code, on.message).toBeNull();
        await giveSecondAdministrator();
        const off = await set("UADM", false, { row: "mAdm" });
        expect(off.code, off.message).toBeNull();
        await expect(careRow()).resolves.toMatchObject({ is_active: false });
      }));

    it("leaves a Member care row that carries the administrator flag alone", () =>
      tx(async () => {
        await db.query(
          "update authz.memberships set staff_role = 'member_care' where id = $1",
          [id.mAdm],
        );
        const before = await written();
        const on = await set("UADM", true);
        expect(readCommand(on.rows[0])).toMatchObject({
          changed: false,
          enabled: true,
          membership_id: id.mAdm,
        });
        const off = await set("UADM", false);
        expect([off.code, off.message]).toEqual(["42501", ALSO_ADMIN]);
        await expect(written()).resolves.toEqual(before);
      }));

    it("cannot be used from the Member care row itself, and the older commands still refuse a person's own row", () =>
      tx(async () => {
        const on = await set("UADM", true);
        expect(on.code, on.message).toBeNull();
        const care = readText(readRow(await careRow()).id);

        const underCare = await set("UADM", false, {
          headers: {
            "x-asym-tenant": readText(id.TA),
            "x-asym-assignment": care,
          },
        });

        expect([underCare.code, underCare.message]).toEqual([
          "42501",
          NO_CAPABILITY,
        ]);

        const headers = {
          "x-asym-tenant": readText(id.TA),
          "x-asym-assignment": readText(id.mAdm),
        };

        const revoked = await call(
          "UADM",
          `select public.revoke_membership('${id.TA}', '${care}', 'No')`,
          headers,
        );

        expect(revoked.message).toBe(OWN_REVOKE);

        const version = readRow(
          (
            await db.query(
              "select updated_at::text as at from authz.memberships where id = $1",
              [care],
            )
          ).rows[0],
        );

        const changed = await call(
          "UADM",
          `select public.change_membership_role('${id.TA}', '${care}', 'staff', 'member_care', true, 'No', '${readText(version.at)}')`,
          headers,
        );

        expect(changed.message).toBe(OWN_ROLE);
      }));

    it.each(["anon", "service_role"])(
      "gives %s no way to run the command",
      (role) =>
        tx(async () => {
          for (const schema of ["public", "tenant_guard"] as const) {
            const out = await set("UADM", true, { role, schema });
            expect(out.code, `${schema} as ${role}`).toBe("42501");
            expect(out.message, `${schema} as ${role}`).toMatch(
              /permission denied/,
            );
          }

          await expect(careRow()).resolves.toBeNull();
        }),
    );

    it("lets no signed-in person write the row or its record without the command", () =>
      tx(async () => {
        const headers = { "x-asym-tenant": readText(id.TA) };

        const row = await call(
          "UADM",
          `insert into authz.memberships (user_id, tenant_id, role, staff_role)
           values ('${id.UADM}', '${id.TA}', 'staff', 'member_care')`,
          headers,
        );

        expect(row.code, row.message).toBe("42501");

        for (const action of ["membership_granted", "membership_revoked"]) {
          const record = await call(
            "UADM",
            `insert into public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
             values ('${id.TA}', '${id.UADM}', '${action}', 'membership', '${id.mAdm}', '{}')`,
            headers,
          );

          expect(record.code, action).toBe("42501");
        }

        await expect(careRow()).resolves.toBeNull();
        await expect(records()).resolves.toEqual([]);
      }));

    async function readInvitation(sql: string, who: string, opts: Ask) {
      const issued = await call(
        who,
        sql,
        opts.tenant ? { "x-asym-tenant": opts.tenant } : {},
        opts,
      );

      expect(issued.code, issued.message).toBeNull();

      return readCommand(issued.rows[0]);
    }

    async function accept(
      who: string,
      invitation: ReturnType<typeof readCommand>,
    ) {
      const accepted = await call(
        who,
        `select public.accept_membership_invitation('${readText(invitation.selector)}', '${readText(invitation.verifier)}') as r`,
        {},
      );

      expect(accepted.code, accepted.message).toBeNull();
    }

    it("leaves a record of who, to whom, when and why for every way Member Care access is given or ended", () =>
      tx(async () => {
        for (const key of ["OPR", "NEW", "TC", "UD1"]) {
          id[key] = randomUUID();
        }

        const tag = readText(id.TA).slice(0, 8);

        const email = (who: string) =>
          `${who.toLowerCase()}-${tag}@example.org`;

        for (const who of ["OPR", "NEW"]) {
          await db.query(
            "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
            [id[who], email(who)],
          );
        }

        await db.query(
          "update auth.users set email = $2, email_confirmed_at = now() where id = $1",
          [id.UDEV, email("UDEV")],
        );
        await db.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2899 C', 'acc2899-' || $1::text)",
          [id.TC],
        );
        await db.query(
          "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'acceptance', 'AL-2899')",
          [id.OPR],
        );

        const own = await set("UADM", true, { reason: "own grant" });
        expect(own.code, own.message).toBeNull();
        const ownRow = readText(readRow(await careRow()).id);

        const ownEnd = await set("UADM", false, {
          row: "mAdm",
          reason: "own end",
        });

        expect(ownEnd.code, ownEnd.message).toBeNull();

        const invited = await readInvitation(
          `select public.invite_member('${id.TA}', '${email("UDEV")}', 'staff', 'member_care', false, 'by invitation') as r`,
          "UADM",
          { tenant: id.TA },
        );

        await accept("UDEV", invited);
        const invitedRow = readText(readRow(await careRow("UDEV")).id);

        const finance = readRow(
          (
            await db.query(
              `insert into authz.memberships (user_id, tenant_id, role, staff_role)
               values ($1, $2, 'staff', 'finance') returning id, updated_at::text as at`,
              [id.ADM2, id.TA],
            )
          ).rows[0],
        );

        const changed = await call(
          "UADM",
          `select public.change_membership_role('${id.TA}', '${readText(finance.id)}', 'staff', 'member_care', false, 'by role change', '${readText(finance.at)}') as r`,
          { "x-asym-tenant": readText(id.TA) },
        );

        expect(changed.code, changed.message).toBeNull();
        const changedRow = readText(readRow(await careRow("ADM2")).id);

        const revoked = await call(
          "UADM",
          `select public.revoke_membership('${id.TA}', '${changedRow}', 'ended by an administrator') as r`,
          { "x-asym-tenant": readText(id.TA) },
        );

        expect(revoked.code, revoked.message).toBeNull();

        const first = await readInvitation(
          `select public.issue_admin_invitation('${id.TC}', '${email("NEW")}', 'member_care', 'first administrator') as r`,
          "OPR",
          { aal: "aal2" },
        );

        await accept("NEW", first);

        const { rows } = await db.query(
          `select a.action,
                  a.user_id as who,
                  coalesce(a.details ->> 'target_user_id', a.details ->> 'email', m.user_id::text) as whom,
                  coalesce(a.details ->> 'reason', issued.details ->> 'reason') as why,
                  a.created_at is not null as dated,
                  a.resource_id
             from public.audit_logs as a
             left join authz.memberships as m
               on a.action = 'membership_invitation_accepted' and m.id::text = a.resource_id
             left join public.audit_logs as issued
               on a.action = 'membership_invitation_accepted'
              and issued.resource_id = a.details ->> 'invitation_id'
              and issued.action in ('membership_invitation_issued', 'operator_admin_invitation_issued')
            where a.tenant_id = any($1::uuid[])
              and 'member_care' in (a.details ->> 'staff_role', a.details -> 'to' ->> 'staff_role',
                                    a.details -> 'from' ->> 'staff_role', a.details -> 'membership' ->> 'staff_role')`,
          [[id.TA, id.TC]],
        );

        const row = (
          action: string,
          who: string,
          whom: string,
          why: string,
          resource: unknown,
        ) => ({
          action,
          who: id[who],
          whom,
          why,
          dated: true,
          resource_id: resource,
        });

        const newRow = readRow(
          (
            await db.query(
              "select id from authz.memberships where user_id = $1 and tenant_id = $2",
              [id.NEW, id.TC],
            )
          ).rows[0],
        ).id;

        const expected = [
          row(
            "membership_granted",
            "UADM",
            readText(id.UADM),
            "own grant",
            ownRow,
          ),
          row(
            "membership_revoked",
            "UADM",
            readText(id.UADM),
            "own end",
            ownRow,
          ),
          row(
            "membership_invitation_issued",
            "UADM",
            email("UDEV"),
            "by invitation",
            invited.invitation_id,
          ),
          row(
            "membership_invitation_accepted",
            "UDEV",
            readText(id.UDEV),
            "by invitation",
            invitedRow,
          ),
          row(
            "membership_role_changed",
            "UADM",
            readText(id.ADM2),
            "by role change",
            changedRow,
          ),
          row(
            "membership_revoked",
            "UADM",
            readText(id.ADM2),
            "ended by an administrator",
            changedRow,
          ),
          row(
            "operator_admin_invitation_issued",
            "OPR",
            email("NEW"),
            "first administrator",
            first.invitation_id,
          ),
          row(
            "membership_invitation_accepted",
            "NEW",
            readText(id.NEW),
            "first administrator",
            newRow,
          ),
        ];

        expect(rows).toHaveLength(expected.length);
        expect(rows).toEqual(expect.arrayContaining(expected));
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2899: taking the role beside a promotion (real stack, two connections)",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    const one = new Client({ connectionString: ADMIN_URL });
    const two = new Client({ connectionString: ADMIN_URL });
    const tenants: string[] = [];
    const users: string[] = [];

    beforeAll(() =>
      Promise.all([admin.connect(), one.connect(), two.connect()]),
    );

    afterAll(async () => {
      try {
        await one.query("rollback");
        await two.query("rollback");

        for (const [sql, values] of [
          ["delete from public.audit_logs where tenant_id = any($1)", tenants],
          [
            "delete from public.membership_invitations where tenant_id = any($1)",
            tenants,
          ],
          ["delete from authz.memberships where tenant_id = any($1)", tenants],
          [
            "delete from private.staff_session_proofs where tenant_id = any($1)",
            tenants,
          ],
          ["delete from public.tenants where id = any($1)", tenants],
          ["delete from auth.users where id = any($1)", users],
        ] as const) {
          await admin.query(sql, [values]);
        }
      } finally {
        await Promise.all([admin.end(), one.end(), two.end()]);
      }
    });

    async function organization() {
      const tenant = randomUUID();
      const owner = randomUUID();
      const colleague = randomUUID();
      const colleagueRow = randomUUID();
      const email = `colleague-${colleague}@example.org`;
      tenants.push(tenant);
      users.push(owner, colleague);
      await admin.query(
        `insert into public.tenants (id, name, slug) values ('${tenant}', 'acc2899 race', 'acc2899-race-${tenant}');
         insert into auth.users (id) values ('${owner}');
         insert into auth.users (id, email, email_confirmed_at) values ('${colleague}', '${email}', now());
         delete from authz.memberships where user_id in ('${owner}', '${colleague}');
         insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin) values
           ('${randomUUID()}', '${owner}', '${tenant}', 'staff', 'development', true),
           ('${colleagueRow}', '${colleague}', '${tenant}', 'staff', 'hr', false);`,
      );

      const version = readRow(
        (
          await admin.query(
            "select updated_at::text as at from authz.memberships where id = $1",
            [colleagueRow],
          )
        ).rows[0],
      );

      return {
        tenant,
        owner,
        colleague,
        email,
        take: `select public.set_own_member_care('${tenant}', true, 'race') as r`,
        promote: `select public.change_membership_role('${tenant}', '${colleagueRow}', 'staff', 'hr', true, 'race', '${readText(version.at)}') as r`,
      };
    }

    async function refusalOf(client: typeof two, command: string) {
      try {
        await client.query(command);

        return null;
      } catch (error) {
        return readText(readRow(error).message);
      }
    }

    async function race(
      first: string,
      second: string,
      org: Awaited<ReturnType<typeof organization>>,
      firstPerson = org.owner,
    ) {
      for (const [client, person] of [
        [one, firstPerson],
        [two, org.owner],
      ] as const) {
        await client.query("begin");
        await actAs(client, person, { "x-asym-tenant": org.tenant });
      }

      await one.query(first);

      const pid = readInteger(
        readRow((await two.query("select pg_backend_pid() as p")).rows[0]).p,
      );

      const waiting = refusalOf(two, second);

      await expect
        .poll(
          async () =>
            readRows(
              (
                await admin.query(
                  "select wait_event_type from pg_stat_activity where pid = $1",
                  [pid],
                )
              ).rows,
            )[0]?.wait_event_type,
          { timeout: 5000 },
        )
        .toBe("Lock");
      await one.query("commit");
      const message = await waiting;
      await two.query(message === null ? "commit" : "rollback");

      return message;
    }

    async function acceptance(org: Awaited<ReturnType<typeof organization>>) {
      await one.query("begin");
      await actAs(one, org.owner, { "x-asym-tenant": org.tenant });

      const issued = await one.query(
        `select public.invite_member('${org.tenant}', '${org.email}', 'staff', 'finance', true, 'race') as r`,
      );

      await one.query("commit");
      const invitation = readCommand(readRow(issued.rows[0]));

      return `select public.accept_membership_invitation('${readText(invitation.selector)}', '${readText(invitation.verifier)}') as r`;
    }

    async function state(tenant: string) {
      const { rows } = await admin.query(
        `select count(*) filter (where is_tenant_admin)::int as administrators,
                count(*) filter (where staff_role = 'member_care')::int as care
           from authz.memberships where tenant_id = $1 and is_active`,
        [tenant],
      );

      return readRow(rows[0]);
    }

    it("refuses the role when the promotion came first", async () => {
      const org = await organization();
      await expect(race(org.promote, org.take, org)).resolves.toBe(OTHER_ADMIN);
      await expect(state(org.tenant)).resolves.toEqual({
        administrators: 2,
        care: 0,
      });
    });

    it("refuses the role when a colleague accepted an administrator invitation first", async () => {
      const org = await organization();
      const accept = await acceptance(org);

      await expect(race(accept, org.take, org, org.colleague)).resolves.toBe(
        OTHER_ADMIN,
      );
      await expect(state(org.tenant)).resolves.toEqual({
        administrators: 2,
        care: 0,
      });
    });

    it("lets the promotion follow when the role came first", async () => {
      const org = await organization();
      await expect(race(org.take, org.promote, org)).resolves.toBeNull();
      await expect(state(org.tenant)).resolves.toEqual({
        administrators: 2,
        care: 1,
      });
    });
  },
);
