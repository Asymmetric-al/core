import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { readColumn } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

const IN_SUSPENDED = "public.current_user_in_suspended_organization(text)";
const NEVER_STAFF = "public.current_user_never_staff()";
const SIGNATURES = [IN_SUSPENDED, NEVER_STAFF];

const ROLLBACK =
  "supabase/migrations/rollback_20270357363100_al2671_suspended_member_notice.sql";

type Role = "staff" | "missionary" | "donor";

type Caller = { user: string; session: string };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "what the signed-in person is told about themselves (AL-2671, FR-130 and FR-155)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());
    beforeEach(() => db.query("BEGIN"));
    afterEach(() => db.query("ROLLBACK"));

    afterAll(() => db.end());

    async function organization(status = "suspended") {
      const id = randomUUID();
      await db.query(
        "INSERT INTO public.tenants (id, name, slug, status) VALUES ($1, 'Notice fixture', $2, $3)",
        [id, `notice-${id}`, status],
      );

      return id;
    }

    async function login() {
      const id = randomUUID();
      await db.query("INSERT INTO auth.users (id) VALUES ($1)", [id]);

      return id;
    }

    async function join(user: string, tenant: string, role: Role) {
      const id = randomUUID();
      await db.query(
        `INSERT INTO authz.memberships (id, user_id, tenant_id, role, staff_role, is_active)
         VALUES ($1, $2, $3, $4, $5, true)`,
        [id, user, tenant, role, role === "staff" ? "development" : null],
      );

      return id;
    }

    async function session(user: string, startedAgo = "1 minute") {
      const id = randomUUID();
      await db.query(
        "INSERT INTO auth.sessions (id, user_id, created_at) VALUES ($1, $2, clock_timestamp() - $3::interval)",
        [id, user, startedAgo],
      );

      return id;
    }

    async function tell(
      caller: Caller | null,
      question: string,
      values: unknown[] = [],
      headers: Record<string, string> = {},
    ) {
      await db.query(
        "SELECT set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)",
        [
          caller
            ? JSON.stringify({
                sub: caller.user,
                session_id: caller.session,
                role: "authenticated",
              })
            : "",
          JSON.stringify(headers),
        ],
      );
      await db.query("SET LOCAL ROLE authenticated");

      const { rows } = await db.query(question, values);
      await db.query("RESET ROLE");

      return readColumn(rows[0], "answer");
    }

    const ask = (
      caller: Caller | null,
      role: string | null,
      headers?: Record<string, string>,
    ) =>
      tell(
        caller,
        "SELECT public.current_user_in_suspended_organization($1) AS answer",
        [role],
        headers,
      );

    const neverStaff = (
      caller: Caller | null,
      headers?: Record<string, string>,
    ) =>
      tell(
        caller,
        "SELECT public.current_user_never_staff() AS answer",
        [],
        headers,
      );

    const endSessions = ({ user }: Caller) =>
      db.query("DELETE FROM auth.sessions WHERE user_id = $1", [user]);

    async function worker(role: Role, tenant: string) {
      const user = await login();
      await join(user, tenant, role);

      return { user, session: await session(user) };
    }

    it.each(["staff", "missionary"] as const)(
      "is true for a live %s membership of one, and for no other role they are asked about",
      async (role) => {
        const caller = await worker(role, await organization());
        const otherRole = role === "staff" ? "missionary" : "staff";

        await expect(ask(caller, role)).resolves.toBe(true);

        for (const asked of [otherRole, "donor", "", "STAFF", null]) {
          await expect(ask(caller, asked), String(asked)).resolves.toBe(false);
        }
      },
    );

    it("is false for a donor of one, whatever role is asked", async () => {
      const caller = await worker("donor", await organization());

      for (const asked of ["donor", "staff", "missionary"]) {
        await expect(ask(caller, asked)).resolves.toBe(false);
      }
    });

    it.each(["active", "closed"])(
      "is false for a member while the organization is %s",
      async (status) => {
        const tenant = await organization();
        const caller = await worker("staff", tenant);
        await db.query("UPDATE public.tenants SET status = $2 WHERE id = $1", [
          tenant,
          status,
        ]);

        await expect(ask(caller, "staff")).resolves.toBe(false);
      },
    );

    it.each(["staff", "missionary"] as const)(
      "is false once the person's own %s membership has ended, though they are still a donor there",
      async (role) => {
        const tenant = await organization();
        const user = await login();
        const membership = await join(user, tenant, role);
        await join(user, tenant, "donor");
        const caller = { user, session: await session(user) };
        await expect(ask(caller, role)).resolves.toBe(true);

        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [membership],
        );

        await expect(ask(caller, role)).resolves.toBe(false);
      },
    );

    it("is false for a stranger, also when their request names the suspended organization or a member's assignment", async () => {
      const suspended = await organization();
      const member = await login();
      const assignment = await join(member, suspended, "staff");
      const elsewhere = await worker("staff", await organization("active"));
      const nobody = await login();
      const stranger = { user: nobody, session: await session(nobody) };

      const named: Record<string, string>[] = [
        {},
        { "x-asym-tenant": suspended },
        { "x-asym-tenant": suspended, "x-asym-assignment": assignment },
      ];

      for (const caller of [elsewhere, stranger]) {
        for (const headers of named) {
          await expect(ask(caller, "staff", headers)).resolves.toBe(false);
        }
      }
    });

    it("is false without a signed-in person", async () => {
      await worker("staff", await organization());

      await expect(ask(null, "staff")).resolves.toBe(false);
    });

    it("is false while the person needs a new staff sign-in for the organization that is still active", async () => {
      const user = await login();
      await join(user, await organization(), "staff");
      await join(user, await organization("active"), "staff");

      await expect(
        ask({ user, session: await session(user) }, "staff"),
      ).resolves.toBe(true);
      await expect(
        ask({ user, session: await session(user, "13 hours") }, "staff"),
      ).resolves.toBe(false);
      await expect(ask({ user, session: randomUUID() }, "staff")).resolves.toBe(
        false,
      );
    });

    it.each(["donor", "missionary"] as const)(
      "says of a login that only ever was a %s that it never was staff, also after its session was revoked",
      async (role) => {
        const caller = await worker(role, await organization("active"));
        await expect(neverStaff(caller)).resolves.toBe(true);

        await endSessions(caller);
        await expect(neverStaff(caller)).resolves.toBe(true);
      },
    );

    it.each(["staff alone", "missionary", "donor"] as const)(
      "never says it of a staff login (also: %s), before or after its session was revoked",
      async (also) => {
        const tenant = await organization("active");
        const caller = await worker("staff", tenant);

        if (also !== "staff alone") {
          await join(caller.user, tenant, also);
        }

        await expect(neverStaff(caller)).resolves.toBe(false);

        await endSessions(caller);
        await expect(neverStaff(caller)).resolves.toBe(false);
      },
    );

    it("never says it of somebody whose staff membership was ended together with their session", async () => {
      const tenant = await organization("active");
      const caller = await worker("staff", tenant);
      await join(caller.user, tenant, "missionary");
      await tell(
        caller,
        "SELECT public.check_staff_session(NULL, false) AS answer",
      );

      await db.query(
        "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE user_id = $1 AND role = 'staff'",
        [caller.user],
      );
      await endSessions(caller);

      await expect(
        tell(
          caller,
          "SELECT public.check_staff_session(NULL, false) AS answer",
        ),
        "the staff check has forgotten them",
      ).resolves.toEqual({ state: "unrestricted" });
      await expect(neverStaff(caller)).resolves.toBe(false);
    });

    it.each(["suspended", "closed"])(
      "never says it of staff of a %s organization",
      async (status) => {
        const caller = await worker("staff", await organization(status));

        await expect(neverStaff(caller)).resolves.toBe(false);
      },
    );

    it("speaks about the signed-in person alone, whatever the request names, and not at all without one", async () => {
      const tenant = await organization("active");
      const colleague = await worker("staff", tenant);
      const assignment = await join(colleague.user, tenant, "missionary");
      const donor = await worker("donor", tenant);

      await expect(
        neverStaff(donor, {
          "x-asym-tenant": tenant,
          "x-asym-assignment": assignment,
        }),
      ).resolves.toBe(true);
      await expect(neverStaff(null)).resolves.toBe(false);
    });

    it.each(SIGNATURES)(
      "lets only signed-in people run %s, with a fixed search path and no write",
      async (signature) => {
        const { rows } = await db.query(
          `SELECT p.prosecdef AS definer, p.provolatile AS volatility, p.proconfig AS config,
                pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                pg_catalog.pg_get_function_result(p.oid) AS answer,
                ARRAY(SELECT DISTINCT coalesce(r.rolname::text, 'PUBLIC') AS grantee
                        FROM pg_catalog.aclexplode(p.proacl) AS acl
                        LEFT JOIN pg_catalog.pg_roles AS r ON r.oid = acl.grantee
                       ORDER BY grantee) AS grantees
           FROM pg_catalog.pg_proc AS p
          WHERE p.oid = $1::regprocedure`,
          [signature],
        );

        expect(rows).toEqual([
          {
            definer: true,
            volatility: "s",
            config: ['search_path=""'],
            owner: "postgres",
            answer: "boolean",
            grantees: ["authenticated", "postgres"],
          },
        ]);
      },
    );

    it("leaves neither question after the rollback file", async () => {
      const body = readFileSync(ROLLBACK, "utf-8").replaceAll(
        /^(BEGIN|COMMIT);$/gmu,
        "",
      );

      await db.query(body);

      const { rows } = await db.query(
        "SELECT signature FROM unnest($1::text[]) AS signature WHERE pg_catalog.to_regprocedure(signature) IS NOT NULL",
        [SIGNATURES],
      );

      expect(rows).toEqual([]);
    });
  },
);
