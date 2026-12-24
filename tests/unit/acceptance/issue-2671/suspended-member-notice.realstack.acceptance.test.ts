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

const SIGNATURE = "public.current_user_in_suspended_organization(text)";

const ROLLBACK =
  "supabase/migrations/rollback_20270357361500_al2671_suspended_member_notice.sql";

type Role = "staff" | "missionary" | "donor";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "whether the signed-in person works for a suspended organization (AL-2671, FR-130)",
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

    async function ask(
      caller: { user: string; session: string } | null,
      role: string | null,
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

      const { rows } = await db.query(
        "SELECT public.current_user_in_suspended_organization($1) AS answer",
        [role],
      );

      await db.query("RESET ROLE");

      return readColumn(rows[0], "answer");
    }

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

    it("can be run by signed-in people only, with a fixed search path and no write", async () => {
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
        [SIGNATURE],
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
    });

    it("is gone after the rollback file", async () => {
      const body = readFileSync(ROLLBACK, "utf-8").replaceAll(
        /^(BEGIN|COMMIT);$/gmu,
        "",
      );

      await db.query(body);

      const { rows } = await db.query(
        "SELECT pg_catalog.to_regprocedure($1) IS NULL AS gone",
        [SIGNATURE],
      );

      expect(rows).toEqual([{ gone: true }]);
    });
  },
);
