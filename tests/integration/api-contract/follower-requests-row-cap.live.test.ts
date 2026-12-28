import { readFileSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  expect,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { createTenantFixture, removeTenantFixture } from "./fixtures";
import type { TenantFixture } from "./fixtures";
import { adminDatabase, claimsOfUser, describeLive } from "./live-stack";
import { mintToken } from "./tokens";
import { GET as getFollowerRequests } from "../../../packages/api/src/follower-requests/index";
import { readApiSettings } from "../../../scripts/api-contract/stack.mjs";

import type pg from "pg";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const listed = z.object({
  requests: z
    .object({
      id: z.string(),
      donor_id: z.string().nullable(),
      name: z.string(),
      status: z.string(),
      created_at: z.string(),
    })
    .array(),
});

describeLive(
  "a missionary's follow requests past the Data API row cap",
  (stack) => {
    const { maxRows } = readApiSettings(
      readFileSync(path.join(repoRoot, "supabase/config.toml"), "utf-8"),
    );

    const over = maxRows + 1;

    let db: pg.Client;
    let tenant: TenantFixture;
    let expected: { id: string; donor_id: string | null; named: boolean }[];

    beforeAll(async () => {
      db = await adminDatabase(stack);
      tenant = await createTenantFixture(db, "ISM44");
      const { tenantId, missionaryId } = tenant;

      await db.query(
        `with d as (
         select g, gen_random_uuid() as id,
                public.donor_party_for_insert($1, null, 'ISM-44 donor ' || g, null) as party
           from generate_series(1, $3::int) g)
       insert into public.donors
         (id, tenant_id, party_id, ministry_assignment_id, name, giving_preferences)
       select id, $1, party, $2, 'ISM-44 donor ' || g,
              jsonb_build_object('defaultAnonymousToRecipient', g % 3 = 0)
         from d`,
        [tenantId, missionaryId, over + 5],
      );

      await db.query(
        `insert into public.follower_requests
         (tenant_id, ministry_assignment_id, donor_id, status, access_level, created_at)
       select $1, $2, d.id,
              case when row_number() over (order by d.name) <= $3 then 'pending' else 'approved' end,
              'view',
              timestamptz '2026-12-01' + make_interval(mins => ((row_number() over (order by d.name)) % 250)::int)
         from public.donors d
        where d.tenant_id = $1 and d.name like 'ISM-44 donor %'`,
        [tenantId, missionaryId, over],
      );

      const { rows } = await db.query<{
        id: string;
        donor_id: string;
        named: boolean;
      }>(
        `select r.id::text, r.donor_id::text,
              (d.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false' as named
         from public.follower_requests r
         join public.donors d on d.id = r.donor_id
        where r.tenant_id = $1 and r.status = 'pending'
        order by r.created_at desc, r.id`,
        [tenantId],
      );

      expected = rows.map((row) => ({
        id: row.id,
        donor_id: row.named ? row.donor_id : null,
        named: row.named,
      }));
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    afterAll(async () => {
      if (db === undefined) {
        return;
      }

      if (tenant !== undefined) {
        await db.query(
          "delete from public.follower_requests where tenant_id = $1",
          [tenant.tenantId],
        );
        await db.query(
          "delete from public.donors where tenant_id = $1 and id <> $2",
          [tenant.tenantId, tenant.donorId],
        );
      }

      const problems =
        tenant === undefined ? [] : await removeTenantFixture(db, tenant);

      await db.end();
      assert.deepEqual(problems, [], "fixture cleanup");
    });

    async function list(status: string) {
      const claims = await claimsOfUser(db, tenant.userId);
      const token = mintToken(claims, stack.jwtSecret);
      const send = fetch;
      let reads = 0;

      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          const url = new URL(request.url);

          if (url.pathname === "/auth/v1/user") {
            return Response.json({ id: tenant.userId });
          }

          assert.isTrue(url.pathname.startsWith("/rest/v1/"), url.pathname);

          if (
            url.pathname === "/rest/v1/rpc/missionary_own_follower_requests"
          ) {
            reads += 1;
          }

          return await send(
            url.href.replace(`${url.origin}/rest/v1`, stack.postgrestUrl),
            request,
          );
        },
      );

      const response = await getFollowerRequests(
        new NextRequest(
          `https://missionary.asymmetric.al/api/follower-requests?status=${status}`,
          {
            headers: {
              authorization: `Bearer ${token}`,
              "x-asym-role-class": "missionary",
            },
          },
        ),
      );

      expect(response.status).toBe(200);

      return { requests: listed.parse(await response.json()).requests, reads };
    }

    test("lists every waiting request, newest first and then by id, each redacted as the function says", async () => {
      expect(expected).toHaveLength(over);

      const { requests, reads } = await list("pending");

      expect(reads).toBe(2);
      expect(requests.map((row) => row.id)).toEqual(
        expected.map((row) => row.id),
      );
      expect(requests.map((row) => row.donor_id)).toEqual(
        expected.map((row) => row.donor_id),
      );
      expect(new Set(requests.map((row) => row.status))).toEqual(
        new Set(["pending"]),
      );
      expect(
        requests.filter(
          (row, index) =>
            !expected[index]?.named && row.name.startsWith("ISM-44"),
        ),
      ).toEqual([]);
    });

    test("keeps the status filter", async () => {
      const { requests, reads } = await list("approved");

      expect(reads).toBe(1);
      expect(requests).toHaveLength(5);
      expect(new Set(requests.map((row) => row.status))).toEqual(
        new Set(["approved"]),
      );
    });
  },
);
