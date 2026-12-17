import {
  readBlockingPids,
  readColumn,
  readInteger,
  readRow,
  readRowId,
  readRows,
} from "../../../fixtures/pg-results";
import { z } from "zod";
import { isString } from "../../helpers/workflow-values";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { fixtureSessionId } from "../shared/provider-session";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const invitationSchema = z.looseObject({
  selector: z.string(),
  verifier: z.string(),
  invitation_id: z.string(),
});

type Outcome =
  | { ok: true; r: ReturnType<typeof answerRow> }
  | { ok: false; code?: string };

function answerRow(result: { rows: unknown[] }) {
  const answer = result.rows.length === 1 ? readRow(result.rows[0]).r : null;

  if (!isRecord(answer)) {
    throw new Error(
      `expected one object answer, got ${JSON.stringify(result.rows)}`,
    );
  }

  return answer;
}

async function outcome(call: Promise<{ rows: unknown[] }>): Promise<Outcome> {
  let result;

  try {
    result = await call;
  } catch (error) {
    return {
      ok: false,
      code: isRecord(error) && isString(error.code) ? error.code : undefined,
    };
  }

  return { ok: true, r: answerRow(result) };
}

describe.skipIf(!ADMIN_URL)(
  "AL-2671 N4 1b (issue 2877 item 1, with issue 2835 items 3, 6 and 11): an invitation is accepted only on its own organization's name, a retry by the login that accepted is answered as the first, an active missionary is tied to the worker it was invited as, and the isolation check comes before the organization's lock (real stack)",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    const tenant = randomUUID();
    const otherName = randomUUID();
    const users: string[] = [];
    const opened = new Set<Client>();

    async function login() {
      const user = randomUUID();
      const mail = `n4-1b-accept-${user}@example.test`;
      await admin.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
        [user, mail],
      );
      users.push(user);
      await admin.query(
        "insert into public.profiles (id, user_id) values ($1, $1) on conflict (id) do nothing",
        [user],
      );
      await admin.query("delete from authz.memberships where user_id = $1", [
        user,
      ]);

      return { user, mail };
    }

    async function staff() {
      const { user } = await login();
      await admin.query(
        "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin) values ($1, $2, 'staff', 'development', true)",
        [user, tenant],
      );

      return user;
    }

    async function session(
      user: string,
      headers: Record<string, string> | null,
      isolation: "read committed" | "repeatable read" = "read committed",
    ) {
      const c = new Client({ connectionString: ADMIN_URL });
      await c.connect();
      opened.add(c);
      await c.query(`begin isolation level ${isolation}`);
      await c.query("set local lock_timeout = '20s'");

      const sessionId = await fixtureSessionId(
        c,
        "authenticated",
        user,
        headers?.["x-asym-tenant"],
      );

      await c.query(
        `set local role authenticated;
         select set_config('request.jwt.claims', '${JSON.stringify({ session_id: sessionId, sub: user, role: "authenticated" })}', true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', '${JSON.stringify(headers ?? {})}', true);`,
      );

      return c;
    }

    async function finish(c: Client) {
      await c.query("rollback").catch(() => undefined);
      await c.end().catch(() => undefined);
      opened.delete(c);
    }

    async function committed(
      user: string,
      headers: Record<string, string> | null,
      run: (c: Client) => Promise<Outcome>,
    ) {
      const c = await session(user, headers);

      try {
        const answer = await run(c);

        if (answer.ok) {
          await c.query("commit");
        }

        return answer;
      } finally {
        await finish(c);
      }
    }

    const onThisName = { "x-asym-tenant": tenant };

    async function invitation(email: string) {
      const by = await staff();

      const answer = await committed(by, onThisName, (c) =>
        outcome(
          c.query(
            "select public.invite_member($1, $2, 'missionary', null, false, 'Joining the field team') as r",
            [tenant, email],
          ),
        ),
      );

      expect(answer.ok, JSON.stringify(answer)).toBe(true);

      if (!answer.ok) {
        throw new Error(JSON.stringify(answer));
      }

      const issued = invitationSchema.parse(answer.r);
      expect(issued.selector).toEqual(expect.any(String));
      expect(issued.verifier).toEqual(expect.any(String));
      expect(issued.invitation_id).toEqual(expect.any(String));

      return issued;
    }

    async function workerInvitation(email: string) {
      const party = readRowId(
        (
          await admin.query(
            "insert into public.parties (tenant_id, display_name) values ($1, 'Worker Kestrel') returning id",
            [tenant],
          )
        ).rows[0],
      );

      await admin.query(
        "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id) values ($1, $2, null, $1)",
        [tenant, party],
      );
      const by = await staff();

      const answer = await committed(by, onThisName, (c) =>
        outcome(
          c.query(
            "select public.invite_worker(p_tenant_id => $1, p_email => $2, p_party_id => $3, p_display_name => null, p_legal_name => null, p_real_country => null, p_precise_location => null, p_legal_entity_id => null, p_reason => 'Sign in to your record') as r",
            [tenant, email, party],
          ),
        ),
      );

      expect(answer.ok, JSON.stringify(answer)).toBe(true);

      if (!answer.ok) {
        throw new Error(JSON.stringify(answer));
      }

      const issued = invitationSchema.parse(answer.r);
      expect(issued.selector).toEqual(expect.any(String));
      expect(issued.verifier).toEqual(expect.any(String));
      expect(issued.invitation_id).toEqual(expect.any(String));

      return { party, ...issued };
    }

    const accept = (c: Client, link: z.infer<typeof invitationSchema>) =>
      outcome(
        c.query("select public.accept_membership_invitation($1, $2) as r", [
          link.selector,
          link.verifier,
        ]),
      );

    const q = async (sql: string, args: unknown[]) =>
      readRows((await admin.query(sql, args)).rows);

    const memberships = (user: string) =>
      q(
        "select role::text, is_active, revoked_at is not null as revoked from authz.memberships where tenant_id = $1 and user_id = $2",
        [tenant, user],
      );

    const statusOf = async (invitationId: unknown) =>
      (
        await q(
          "select status from public.membership_invitations where tenant_id = $1 and id = $2",
          [tenant, invitationId],
        )
      )[0]?.status;

    beforeAll(async () => {
      await admin.connect();
      await admin.query(
        "insert into public.tenants (id, name, slug) values ($1::uuid, 'n4 1b acceptance', 'n4-1b-acceptance-' || $1::text)",
        [tenant],
      );
      await admin.query(
        "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'L', 'US', 'usd', 'L')",
        [tenant],
      );
    });

    afterAll(async () => {
      try {
        for (const c of opened) {
          await c.end().catch(() => undefined);
        }

        await admin.query(
          "delete from private.party_restricted where tenant_id = $1",
          [tenant],
        );

        for (const table of [
          "audit_logs",
          "membership_invitations",
          "account_links",
          "missionaries",
          "parties",
          "legal_entities",
        ]) {
          await admin.query(
            `delete from public.${table} where tenant_id = $1`,
            [tenant],
          );
        }

        await admin.query(
          "delete from authz.memberships where tenant_id = $1 or user_id = any($2::uuid[])",
          [tenant, users],
        );
        await admin.query(
          "delete from private.staff_session_proofs where tenant_id=$1",
          [tenant],
        );
        await admin.query("delete from public.tenants where id = $1", [tenant]);
        await admin.query("delete from auth.users where id = any($1::uuid[])", [
          users,
        ]);
      } finally {
        await admin.end();
      }
    });

    it("on, an invitation opened on another organization's name is refused with 42501 before anything is written: no membership, the invitation still issued", async () => {
      const { user, mail } = await login();
      const link = await invitation(mail);

      const answer = await committed(
        user,
        { "x-asym-tenant": otherName },
        (c) => accept(c, link),
      );

      expect(answer).toEqual({ ok: false, code: "42501" });
      await expect(memberships(user)).resolves.toEqual([]);
      await expect(statusOf(link.invitation_id)).resolves.toBe("issued");
    });

    it("on, the invitation's own name accepts it (guard)", async () => {
      const { user, mail } = await login();
      const link = await invitation(mail);
      const answer = await committed(user, onThisName, (c) => accept(c, link));
      expect(answer.ok, JSON.stringify(answer)).toBe(true);
      await expect(memberships(user)).resolves.toEqual([
        { role: "missionary", is_active: true, revoked: false },
      ]);
    });

    it("off, a request naming no organization accepts it as today (guard)", async () => {
      const { user, mail } = await login();
      const link = await invitation(mail);
      const answer = await committed(user, null, (c) => accept(c, link));
      expect(answer.ok, JSON.stringify(answer)).toBe(true);
      await expect(statusOf(link.invitation_id)).resolves.toBe("accepted");
    });

    it("a retry by the login that accepted, after the first answer was lost, is answered as the first; another login's retry is refused", async () => {
      const { user, mail } = await login();
      const link = await invitation(mail);
      const first = await committed(user, onThisName, (c) => accept(c, link));
      expect(first.ok, JSON.stringify(first)).toBe(true);
      const again = await committed(user, onThisName, (c) => accept(c, link));
      expect(again).toEqual(first);
      await expect(memberships(user)).resolves.toHaveLength(1);
      const { user: stranger } = await login();
      await expect(
        committed(stranger, onThisName, (c) => accept(c, link)),
      ).resolves.toEqual({ ok: false, code: "42501" });
      await expect(
        committed(user, { "x-asym-tenant": otherName }, (c) => accept(c, link)),
      ).resolves.toEqual({ ok: false, code: "42501" });
    });

    it("a retry is answered as the first only while what the first granted still stands: a revoked membership or a suspended organization answers 42501 (fix round R4)", async () => {
      const { user, mail } = await login();
      const link = await invitation(mail);
      const first = await committed(user, onThisName, (c) => accept(c, link));
      expect(first.ok, JSON.stringify(first)).toBe(true);
      await admin.query(
        "update authz.memberships set is_active = false, revoked_at = now() where tenant_id = $1 and user_id = $2",
        [tenant, user],
      );
      await expect(
        committed(user, onThisName, (c) => accept(c, link)),
      ).resolves.toEqual({ ok: false, code: "42501" });

      const { user: second, mail: secondMail } = await login();
      const secondLink = await invitation(secondMail);

      const secondFirst = await committed(second, onThisName, (c) =>
        accept(c, secondLink),
      );

      expect(secondFirst.ok, JSON.stringify(secondFirst)).toBe(true);
      await admin.query(
        "update public.tenants set status = 'suspended' where id = $1",
        [tenant],
      );

      try {
        await expect(
          committed(second, onThisName, (c) => accept(c, secondLink)),
        ).resolves.toEqual({ ok: false, code: "42501" });
      } finally {
        await admin.query(
          "update public.tenants set status = 'active' where id = $1",
          [tenant],
        );
      }

      await expect(
        committed(second, onThisName, (c) => accept(c, secondLink)),
      ).resolves.toEqual(secondFirst);
    });

    it("a retry answers 42501 once the grant it would report has changed: the administrator flag cleared, or the sub-role moved, without revoking the membership (issue 2877 item 13)", async () => {
      const { user, mail } = await login();
      const by = await staff();

      const issued = await committed(by, onThisName, (c) =>
        outcome(
          c.query(
            "select public.invite_member($1, $2, 'staff', 'development', true, 'A second administrator') as r",
            [tenant, mail],
          ),
        ),
      );

      expect(issued.ok, JSON.stringify(issued)).toBe(true);

      if (!issued.ok) {
        throw new Error(JSON.stringify(issued));
      }

      const link = invitationSchema.parse(issued.r);
      const first = await committed(user, onThisName, (c) => accept(c, link));
      expect(first).toMatchObject({ ok: true, r: { is_tenant_admin: true } });
      await expect(
        committed(user, onThisName, (c) => accept(c, link)),
      ).resolves.toEqual(first);
      await admin.query(
        "update authz.memberships set is_tenant_admin = false where tenant_id = $1 and user_id = $2",
        [tenant, user],
      );
      await expect(
        committed(user, onThisName, (c) => accept(c, link)),
      ).resolves.toEqual({ ok: false, code: "42501" });
      await admin.query(
        "update authz.memberships set is_tenant_admin = true, staff_role = 'finance' where tenant_id = $1 and user_id = $2",
        [tenant, user],
      );
      await expect(
        committed(user, onThisName, (c) => accept(c, link)),
      ).resolves.toEqual({ ok: false, code: "42501" });
    });

    it("a worker invitation's retry answers 42501 once the login is no longer tied to that worker (fix round R4)", async () => {
      const { user, mail } = await login();
      const link = await workerInvitation(mail);
      const first = await committed(user, onThisName, (c) => accept(c, link));
      expect(first.ok, JSON.stringify(first)).toBe(true);
      await admin.query(
        "delete from public.account_links where tenant_id = $1 and user_id = $2",
        [tenant, user],
      );
      await admin.query(
        "update public.missionaries set profile_id = null where tenant_id = $1 and party_id = $2",
        [tenant, link.party],
      );
      await expect(
        committed(user, onThisName, (c) => accept(c, link)),
      ).resolves.toEqual({ ok: false, code: "42501" });
    });

    it("two acceptances by the same login at once: the one that waited on the first is answered as the first, never 42501 (fix round R5)", async () => {
      const { user, mail } = await login();
      const link = await invitation(mail);
      const a = await session(user, onThisName);
      const b = await session(user, onThisName);

      try {
        const firstAnswer = await accept(a, link);
        expect(firstAnswer.ok, JSON.stringify(firstAnswer)).toBe(true);

        const pidOf = async (c: Client) =>
          readInteger(
            readColumn(
              (await c.query("select pg_backend_pid() as pid")).rows[0],
              "pid",
            ),
          );

        const [pidA, pidB] = [await pidOf(a), await pidOf(b)];
        const waiting = accept(b, link);
        const deadline = Date.now() + 30_000;

        for (;;) {
          const blockers = readBlockingPids(
            readColumn(
              (await admin.query("select pg_blocking_pids($1) as pids", [pidB]))
                .rows[0],
              "pids",
            ),
          );

          if (blockers.includes(pidA)) {
            break;
          }

          if (Date.now() > deadline) {
            throw new Error("session B was never blocked by session A");
          }

          await new Promise((resolve) => {
            setTimeout(resolve, 50);
          });
        }

        await a.query("commit");
        const secondAnswer = await waiting;
        expect(secondAnswer).toEqual(firstAnswer);
        await b.query("commit");
      } finally {
        await finish(a);
        await finish(b);
      }

      await expect(memberships(user)).resolves.toHaveLength(1);
    });

    it("a login already holding an active plain missionary membership is tied to the worker it was invited as and keeps its one membership (D-18, AL-2678 WP5-Expand: the tie is the login's invitation account link to the worker's Party, which acceptance writes in place of the worker row's profile_id)", async () => {
      const { user, mail } = await login();
      await admin.query(
        "insert into authz.memberships (user_id, tenant_id, role, is_active) values ($1, $2, 'missionary', true)",
        [user, tenant],
      );
      const link = await workerInvitation(mail);
      const answer = await committed(user, onThisName, (c) => accept(c, link));
      expect(answer.ok, JSON.stringify(answer)).toBe(true);
      expect(answer).toMatchObject({
        r: { revived: false, party_id: link.party },
      });
      await expect(memberships(user)).resolves.toEqual([
        { role: "missionary", is_active: true, revoked: false },
      ]);
      await expect(
        q(
          "select al.party_id, al.linked_via from public.account_links al join public.missionaries m on m.tenant_id = al.tenant_id and m.party_id = al.party_id where al.tenant_id = $1 and al.user_id = $2",
          [tenant, user],
        ),
      ).resolves.toEqual([{ party_id: link.party, linked_via: "invitation" }]);
      await expect(statusOf(link.invitation_id)).resolves.toBe("accepted");
    });

    it("a login whose missionary membership was revoked is revived and tied to the worker (guard)", async () => {
      const { user, mail } = await login();
      await admin.query(
        "insert into authz.memberships (user_id, tenant_id, role, is_active, revoked_at) values ($1, $2, 'missionary', false, now())",
        [user, tenant],
      );
      const link = await workerInvitation(mail);
      const answer = await committed(user, onThisName, (c) => accept(c, link));
      expect(answer.ok, JSON.stringify(answer)).toBe(true);
      expect(answer).toMatchObject({ r: { revived: true } });
      await expect(memberships(user)).resolves.toEqual([
        { role: "missionary", is_active: true, revoked: false },
      ]);
    });

    it("a worker invitation accepted at REPEATABLE READ answers 25001 before the organization's row is locked, even when that row changed after the snapshot", async () => {
      const { user, mail } = await login();
      const link = await workerInvitation(mail);
      const c = await session(user, onThisName, "repeatable read");

      try {
        await admin.query(
          "update public.tenants set name = name where id = $1",
          [tenant],
        );
        await expect(accept(c, link)).resolves.toEqual({
          ok: false,
          code: "25001",
        });
      } finally {
        await finish(c);
      }

      await expect(statusOf(link.invitation_id)).resolves.toBe("issued");
    });
  },
);
