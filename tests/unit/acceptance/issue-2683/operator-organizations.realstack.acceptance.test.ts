import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { operatorOrganizationsAnswerSchema } from "../../../../packages/api/src/operator/tenant-answers";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";
import { fixtureSessionId } from "../shared/provider-session";

const NOT_OPERATOR = "platform: the caller is not a platform operator";

const NO_SECOND_FACTOR =
  "platform: a platform command needs a session verified with a second factor";

const BAD_LIMIT = "platform: the organization limit must be from 1 to 100";

const BAD_SEARCH =
  "platform: the organization search must be at most 200 characters";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2683 WP10 FR-84: the operators' list of organizations and their status (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let id = fixtureIds();
    const as = asRole(db, new Proxy({}, { get: (_t, k: string) => id[k] }));

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function tx(fn: () => Promise<void>) {
      id = { ...fixtureIds(), UOP: randomUUID(), UOUT: randomUUID() };
      const q = (k: string) => `'${id[k]}'`;
      await db.query("begin");

      try {
        await db.query(`${fixtureSql(id)}
          insert into auth.users (id) values (${q("UOP")}), (${q("UOUT")});
          delete from authz.memberships where user_id in (${q("UOP")}, ${q("UOUT")});
          insert into authz.platform_operators (user_id, added_by, reason)
            values (${q("UOP")}, 'acc2683', 'FR-84 acceptance operator');
          update public.tenants set name = 'acc2683 100% Alpha_One', slug = 'acc2683-alpha-' || id where id = ${q("TA")};
          update public.tenants set name = 'acc2683 Bravo', slug = 'acc2683-bravo-' || id where id = ${q("TB")};`);
        await fn();
      } finally {
        await db.query("rollback");
      }
    }

    function list(
      search: string | null,
      limit: number | null = 50,
      who: string | null = "UOP",
      aal = "aal2",
      role = "authenticated",
    ) {
      const asked = search === null ? "null" : db.escapeLiteral(search);

      return as(
        role,
        { sub: who, aal },
        `select public.operator_organizations(${asked}, ${limit}) as r`,
      );
    }

    async function read(search: string | null, limit = 50) {
      const out = await list(search, limit);
      expect([out.code, out.message]).toEqual([null, ""]);

      return operatorOrganizationsAnswerSchema.parse(readRow(out.rows[0]).r);
    }

    async function setStatus(tenant: string, status: string, reason: string) {
      const sessionId = await fixtureSessionId(db, "authenticated", id.UOP);

      await db.query(
        "select set_config('request.jwt.claims', $1, true), set_config('request.headers', '', true)",
        [
          JSON.stringify({
            session_id: sessionId,
            sub: id.UOP,
            role: "authenticated",
            aal: "aal2",
          }),
        ],
      );
      await db.query("set local role authenticated");
      await db.query("select public.set_tenant_status($1, $2, $3)", [
        id[tenant],
        status,
        reason,
      ]);
      await db.query("reset role");
    }

    it("lists organizations by name with the live status, to an operator who belongs to none of them", () =>
      tx(async () => {
        const before = await read("acc2683");
        expect(before.more).toBe(false);
        expect(before.organizations).toEqual([
          {
            id: id.TA,
            name: "acc2683 100% Alpha_One",
            slug: `acc2683-alpha-${id.TA}`,
            status: "active",
          },
          {
            id: id.TB,
            name: "acc2683 Bravo",
            slug: `acc2683-bravo-${id.TB}`,
            status: "active",
          },
        ]);

        await setStatus("TA", "suspended", "Billing hold");
        await setStatus("TB", "closed", "Offboarded");

        const after = await read("acc2683");
        expect(after.organizations.map((o) => o.status)).toEqual([
          "suspended",
          "closed",
        ]);
      }));

    it("returns only the ID, name, slug and status, and nothing from the audit log, when status changes are recorded", () =>
      tx(async () => {
        await setStatus("TA", "suspended", "Private reason in A");
        await setStatus("TB", "suspended", "Private reason in B");

        const recorded = await db.query(
          `select tenant_id from public.audit_logs
            where action = 'tenant_status_changed' and tenant_id in ($1, $2) and user_id = $3`,
          [id.TA, id.TB, id.UOP],
        );

        expect(recorded.rows).toHaveLength(2);

        const out = await list("acc2683");
        expect([out.code, out.message]).toEqual([null, ""]);
        expect(readRow(out.rows[0]).r).toEqual({
          organizations: [
            {
              id: id.TA,
              name: "acc2683 100% Alpha_One",
              slug: `acc2683-alpha-${id.TA}`,
              status: "suspended",
            },
            {
              id: id.TB,
              name: "acc2683 Bravo",
              slug: `acc2683-bravo-${id.TB}`,
              status: "suspended",
            },
          ],
          more: false,
        });
      }));

    it("names no audit table in either function", async () => {
      const { rows } = await db.query(
        `select n.nspname as schema, p.prosrc ~* 'audit' as reads_audit
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where p.proname = 'operator_organizations'
          order by 1`,
      );

      expect(rows).toEqual([
        { schema: "platform", reads_audit: false },
        { schema: "public", reads_audit: false },
      ]);
    });

    it("finds by part of the name or slug in any case, or by the whole ID, and treats % and _ as text", () =>
      tx(async () => {
        const found = async (search: string) =>
          (await read(search)).organizations.map((o) => o.id);

        await expect(found("  ACC2683 bRAVO ")).resolves.toEqual([id.TB]);
        await expect(found(`bravo-${id.TB}`)).resolves.toEqual([id.TB]);
        await expect(found(id.TA?.toUpperCase() ?? "")).resolves.toEqual([
          id.TA,
        ]);
        await expect(found("acc2683 100%")).resolves.toEqual([id.TA]);
        await expect(found("acc2683 %")).resolves.toEqual([]);
        await expect(found("acc2683_")).resolves.toEqual([]);
      }));

    it("says when more organizations match than it returns", () =>
      tx(async () => {
        const first = await read("acc2683", 1);
        expect(first.organizations.map((o) => o.id)).toEqual([id.TA]);
        expect(first.more).toBe(true);

        for (const everything of [null, "", "   "]) {
          const all = await read(everything, 1);
          expect(all.organizations).toHaveLength(1);
          expect(all.more).toBe(true);
        }
      }));

    it("refuses an operator at aal1, a tenant administrator, a person with no row, and callers with no session", () =>
      tx(async () => {
        for (const [who, aal, message] of [
          ["UOP", "aal1", NO_SECOND_FACTOR],
          ["UADM", "aal2", NOT_OPERATOR],
          ["UOUT", "aal2", NOT_OPERATOR],
        ] as const) {
          const out = await list("acc2683", 50, who, aal);
          expect([who, out.code, out.message]).toEqual([who, "42501", message]);
        }

        for (const role of ["anon", "service_role"]) {
          const out = await list("acc2683", 50, null, "aal2", role);
          expect([role, out.code]).toEqual([role, "42501"]);
        }
      }));

    it("refuses a limit outside 1 to 100 and a search longer than 200 characters", () =>
      tx(async () => {
        for (const limit of [null, 0, 101]) {
          const out = await list("acc2683", limit);
          expect([limit, out.code, out.message]).toEqual([
            limit,
            "22023",
            BAD_LIMIT,
          ]);
        }

        const long = await list("x".repeat(201));
        expect([long.code, long.message]).toEqual(["22023", BAD_SEARCH]);
      }));
  },
);
