import {
  aroundEach,
  afterEach,
  beforeEach,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";

import {
  anon,
  database,
  required,
  service,
  url,
} from "./identity-keys.postgrest-fixture";
import { GET as notes } from "../../../../packages/api/src/admin/crm/notes";
import { GET as relationships } from "../../../../packages/api/src/admin/crm/relationships";
import {
  fixtureSetting,
  readResponseRows,
  readResponse,
  readResponseText,
} from "./harness";
import { readInteger } from "../../../fixtures/pg-results";

vi.hoisted(() => {
  const key = process.env.WP5_IDENTITY_IT_ANON_KEY;

  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", process.env.WP5_IDENTITY_IT_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", key);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", key);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
});

const privilegedRead = vi.fn(() => {
  throw new Error("A CRM read used the service key");
});

aroundEach(async (run) => {
  await runWithOperationResources(
    { createAuditLogger, getAdminClient: privilegedRead },
    run,
  );
});

beforeEach(() => {
  const key = service;

  const send = globalThis.fetch;
  const failures: unknown[] = [];

  const guarded: typeof fetch = async (input, init) => {
    try {
      const req = new Request(input, init);
      const address = new URL(req.url);

      if (!url || address.origin !== new URL(url).origin) {
        throw new Error("Unexpected CRM origin");
      }

      if (
        req.headers.get("apikey") === key ||
        req.headers.get("authorization") === `Bearer ${key}`
      ) {
        return privilegedRead();
      }

      return await send(req);
    } catch (error) {
      failures.push(error);
      throw error;
    }
  };

  vi.stubGlobal("fetch", guarded);

  return () => {
    vi.unstubAllGlobals();

    if (failures.length) {
      throw new AggregateError(failures, "CRM requests failed");
    }
  };
});

afterEach(() => {
  if (privilegedRead.mock.calls.length) {
    throw new Error("Unexpected privileged access");
  }
});

const PEOPLE = ["staff", "admin", "care", "staffB"] as const;

type Person = (typeof PEOPLE)[number];

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "AL-2678 WP5 rest r6 (plan line 999, ruling WP5 part 2 Q11): the CRM's notes and relationships page exactly in Postgres through the routes, on real staff tokens and real PostgREST, never the service key",
  () => {
    const TA = randomUUID();
    const TB = randomUUID();
    const user: Partial<Record<Person, string>> = {};
    const token: Partial<Record<Person, string>> = {};
    const membership: Partial<Record<Person, string>> = {};
    const db = new Client({ connectionString: database });

    const api = (
      path: string,
      init: Omit<RequestInit, "headers"> & {
        key: string;
        headers?: Record<string, string>;
      },
    ) =>
      fetch(`${url}/${path}`, {
        ...init,
        headers: {
          apikey: init.key,
          Authorization: `Bearer ${init.key}`,
          "Content-Type": "application/json",
          ...init.headers,
        },
      });

    async function prepareCrmPages() {
      if (
        !url ||
        !database ||
        !anon ||
        !service ||
        ![url, database].every((value) =>
          ["localhost", "127.0.0.1", "[::1]"].includes(new URL(value).hostname),
        )
      ) {
        throw new Error("A disposable local Supabase stack is required");
      }

      for (const who of PEOPLE) {
        const credentials = {
          email: `r6-${who}-${TA}@example.test`,
          password: randomUUID(),
        };

        const created = await api("auth/v1/admin/users", {
          key: service,
          method: "POST",
          body: JSON.stringify({ ...credentials, email_confirm: true }),
        });

        expect(created.ok, `Auth fixture ${who}: ${created.status}`).toBe(true);
        user[who] = readResponseText(await created.json(), "id");

        const login = await api("auth/v1/token?grant_type=password", {
          key: anon,
          method: "POST",
          body: JSON.stringify(credentials),
        });

        expect(login.ok, `Sign-in ${who}: ${login.status}`).toBe(true);
        token[who] = readResponseText(await login.json(), "access_token");
      }

      await db.connect();
      await db.query("begin");

      try {
        await db.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'r6 A', 'r6-a-' || $1::text), ($2::uuid, 'r6 B', 'r6-b-' || $2::text)",
          [TA, TB],
        );
        await db.query(
          "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'A', 'US', 'usd', 'A'), ($2, $2, 'B', 'US', 'usd', 'B')",
          [TA, TB],
        );
        await db.query(
          "delete from authz.memberships where user_id = any($1::uuid[])",
          [Object.values(user)],
        );

        for (const who of PEOPLE) {
          membership[who] = randomUUID();
          await db.query(
            "insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin) values ($1, $2, $3, 'staff', $4, $5)",
            [
              membership[who],
              user[who],
              who === "staffB" ? TB : TA,
              who === "care" ? "member_care" : "development",
              who === "admin",
            ],
          );
        }

        await db.query(
          `insert into public.crm_notes (tenant_id, title, body, visibility, created_at, updated_at)
           select $1, 'Note ' || (g % 7), 'Body ' || g, case when g <= 50 then 'restricted' else 'standard' end,
                  '2026-08-01T00:00:00Z'::timestamptz + make_interval(mins => g % 300),
                  '2026-08-01T00:00:00Z'::timestamptz + make_interval(mins => g % 300)
             from generate_series(1, 1500) g`,
          [TA],
        );
        await db.query(
          "insert into public.crm_notes (tenant_id, title, body, visibility) select $1, 'Tenant B note', 'Body', 'standard' from generate_series(1, 30)",
          [TB],
        );
        await db.query(
          `insert into public.donors (tenant_id, party_id, name, type, spouse, status, updated_at, created_at)
           select $1, public.donor_party_for_insert($1, null, 'Donor ' || (g % 40), null), 'Donor ' || (g % 40), 'individual',
                  case when g <= 100 then 'Spouse ' || g end, case when g % 3 = 0 then 'active' end,
                  '2026-08-01T00:00:00Z'::timestamptz + make_interval(mins => g % 50),
                  '2026-08-01T00:00:00Z'::timestamptz
             from generate_series(1, 700) g`,
          [TA],
        );
        await db.query(
          `with p as (insert into public.parties (tenant_id, display_name) select $1, 'Worker ' || g from generate_series(1, 150) g returning id)
           insert into public.missionaries (tenant_id, party_id, legal_entity_id, created_at, updated_at)
           select $1, p.id, $1, '2026-08-01T00:00:00Z', '2026-08-01T00:00:00Z' from p`,
          [TA],
        );
        await db.query(
          `insert into public.donor_pledges (tenant_id, donor_id, amount, frequency, status, start_date)
           select $1, null, 1000 + (g % 5) * 100, 'monthly', 'active', '2026-01-01' from generate_series(1, 200) g`,
          [TA],
        );
        await db.query(
          `insert into public.donors (tenant_id, party_id, name)
           select $1, public.donor_party_for_insert($1, null, 'Tenant B donor', null), 'Tenant B donor' from generate_series(1, 20)`,
          [TB],
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    }

    beforeAll(prepareCrmPages, 120_000);

    async function cleanUpCrmPages() {
      vi.unstubAllEnvs();

      try {
        await db.query("begin");

        for (const sql of [
          "delete from public.member_care_activities where tenant_id = any($1::uuid[])",
          "delete from public.crm_notes where tenant_id = any($1::uuid[])",
          "delete from public.donor_pledges where tenant_id = any($1::uuid[])",
          "delete from public.donors where tenant_id = any($1::uuid[])",
          "delete from public.missionaries where tenant_id = any($1::uuid[])",
          "delete from public.parties where tenant_id = any($1::uuid[])",
          "delete from public.audit_logs where tenant_id = any($1::uuid[])",
          "delete from public.legal_entities where tenant_id = any($1::uuid[])",
          "delete from authz.memberships where tenant_id = any($1::uuid[])",
          "delete from public.tenants where id = any($1::uuid[])",
        ]) {
          await db.query(sql, [[TA, TB]]);
        }

        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      } finally {
        await db.end();
        const failures: string[] = [];

        for (const who of PEOPLE) {
          if (user[who]) {
            const deleted = await api(`auth/v1/admin/users/${user[who]}`, {
              key: fixtureSetting(service),
              method: "DELETE",
            });

            if (!deleted.ok) {
              failures.push(`${who}: ${deleted.status}`);
            }
          }
        }

        expect(failures, "auth users the fixture could not delete").toEqual([]);
      }
    }

    afterAll(cleanUpCrmPages);

    function request(path: string, who: Person) {
      return new NextRequest(new URL(path, url), {
        headers: {
          authorization: `Bearer ${token[who]}`,
          "x-asym-tenant": who === "staffB" ? TB : TA,
          "x-asym-assignment": readResponseText(membership, who),
          "x-asym-role-class": "staff",
          "sec-fetch-site": "same-origin",
        },
      });
    }

    function isCursor(value: unknown): value is string {
      return typeof value === "string";
    }

    function readPage(page: ReturnType<typeof readResponse>) {
      if (!(page.nextCursor === null || isCursor(page.nextCursor))) {
        throw new TypeError("Expected a CRM page total and cursor");
      }

      const rows = readResponseRows(page.rows);

      return {
        ...page,
        rows,
        totalCount: readInteger(page.totalCount),
        nextCursor: page.nextCursor,
      };
    }

    type Answer = ReturnType<typeof readPage> & { report?: unknown };

    function firstPage(pages: Answer[] | undefined) {
      const first = pages?.[0];

      if (!first) {
        throw new TypeError("Expected a first CRM page");
      }

      return first;
    }

    async function allPages(
      route: (request: NextRequest) => Promise<Response>,
      base: string,
      who: Person,
    ) {
      const pages: Answer[] = [];
      let after: string | null = null;

      for (let guard = 0; guard < 40; guard += 1) {
        const path = `${base}${base.includes("?") ? "&" : "?"}limit=100${after ? `&after=${after}` : ""}`;
        const response = await route(request(path, who));
        const body = readResponse(await response.json());
        expect(response.status, JSON.stringify(body).slice(0, 300)).toBe(200);
        delete body.requestId;
        const page = readPage(body);

        pages.push(page);
        after = page.nextCursor;

        if (!after) {
          break;
        }
      }

      return pages;
    }

    const ids = (pages: Answer[]) =>
      pages.flatMap((page) =>
        page.rows.map((row) => readResponseText(row, "id")),
      );

    it("1,500 notes page exactly past 1,000: every page disjoint, the total exact for staff (restricted notes out) and for the administrator, an exact search total, nothing of B (red: no totalCount; the list stops at PostgREST's row cap)", async () => {
      for (const [who, expected] of [
        ["staff", 1450],
        ["admin", 1500],
      ] as const) {
        const pages = await allPages(notes, "/api/admin/crm/notes", who);
        const seen = ids(pages);
        expect([who, firstPage(pages).totalCount]).toEqual([who, expected]);
        expect([who, seen.length, new Set(seen).size]).toEqual([
          who,
          expected,
          expected,
        ]);
        expect(pages.every((page) => page.totalCount === expected)).toBe(true);
        expect(JSON.stringify(pages)).not.toContain("Tenant B note");
      }

      const staffPages = await allPages(notes, "/api/admin/crm/notes", "staff");
      expect(
        staffPages
          .flatMap((page) => page.rows)
          .some((row) => row.visibility === "restricted"),
      ).toBe(false);

      const titled = await allPages(
        notes,
        "/api/admin/crm/notes?q=note%203&sort=title&dir=asc",
        "staff",
      );

      expect(firstPage(titled).totalCount).toBe(
        Array.from({ length: 1500 }, (_, i) => i + 1).filter(
          (g) => g > 50 && g % 7 === 3,
        ).length,
      );
      expect(ids(titled)).toHaveLength(firstPage(titled).totalCount);
    });

    it("more than 1,050 relationships page exactly past 1,000 over tied keys: disjoint and complete, the page total the filtered set, the report the whole authorized set, nothing of B (red: no totalCount)", async () => {
      const pages = await allPages(
        relationships,
        "/api/admin/crm/relationships",
        "staff",
      );

      const seen = ids(pages);
      expect(firstPage(pages).totalCount).toBe(1150);
      expect([seen.length, new Set(seen).size]).toEqual([1150, 1150]);
      expect(readResponse(firstPage(pages).report).totalRows).toBe(1150);
      expect(JSON.stringify(pages)).not.toContain("Tenant B donor");

      const byName = ids(
        await allPages(
          relationships,
          "/api/admin/crm/relationships?sort=displayName&dir=asc",
          "staff",
        ),
      );

      expect([byName.length, new Set(byName).size]).toEqual([1150, 1150]);

      const filtered = await allPages(
        relationships,
        "/api/admin/crm/relationships?domain=households",
        "staff",
      );

      expect(firstPage(filtered).totalCount).toBe(100);
      expect(firstPage(filtered).report).toEqual(firstPage(pages).report);
    });

    it("care: a caller without care.access gets the same response, every page and filter, before and after care activity is added, sensitive or not; a care reader sees the activity they may and the sensitive counted", async () => {
      const listings = [
        "/api/admin/crm/relationships",
        "/api/admin/crm/relationships?domain=activity",
        "/api/admin/crm/relationships?q=check",
        "/api/admin/crm/relationships?sort=status&dir=asc",
      ];

      const capture = async (who: Person) => {
        const out: Record<string, Answer[]> = {};

        for (const listing of listings) {
          out[listing] = await allPages(relationships, listing, who);
        }

        return out;
      };

      const before = {
        staff: await capture("staff"),
        admin: await capture("admin"),
      };

      await db.query(
        `insert into public.member_care_activities (tenant_id, missionary_id, author_user_id, type, title, description, occurred_at)
         select $1, (select m.id from public.missionaries m where m.tenant_id = $1 order by m.id limit 1), $2, v.type, v.title, v.description, v.at::timestamptz
           from (values
             ('check_in', 'Weekly check-in', 'Follow-up call', '2026-08-02T00:00:00Z'),
             ('in_person_visit', 'Home visit', 'Visited', '2026-08-03T00:00:00Z'),
             ('pastoral_note', 'Pastoral note', 'Confidential', '2026-08-04T00:00:00Z'),
             ('crisis_intervention', 'Crisis intervention', 'Confidential crisis details', '2026-08-05T00:00:00Z'),
             ('video_call', 'A private call', 'Private', '2026-08-06T00:00:00Z')
           ) as v (type, title, description, at)`,
        [TA, user.care],
      );
      expect({
        staff: await capture("staff"),
        admin: await capture("admin"),
      }).toEqual(before);
      expect(
        firstPage(before.staff["/api/admin/crm/relationships"]).report,
      ).toMatchObject({
        excludedCareActivityCount: 0,
        recentActivityCount: 0,
        domainCounts: { activity: 0 },
      });

      const reader = await allPages(
        relationships,
        "/api/admin/crm/relationships?domain=activity",
        "care",
      );

      expect(
        reader
          .flatMap((page) =>
            page.rows.map((row) => readResponseText(row, "displayName")),
          )
          .sort(),
      ).toEqual(["Home visit", "Weekly check-in"]);
      expect(firstPage(reader).totalCount).toBe(2);
      expect(firstPage(reader).report).toMatchObject({
        excludedCareActivityCount: 3,
        recentActivityCount: 2,
        totalRows: 1152,
      });
      expect(JSON.stringify(reader)).not.toMatch(/Confidential|private call/i);
    });
  },
);
