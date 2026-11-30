/**
 * #2269 (P) live-PostgREST acceptance, spec r1 criteria C4-C7 (comment
 * 6385584133, approved 6385601889; OQ3: no CI step, Acceptance runs this
 * before sign-off and pastes the output into the PR). The real handlers run
 * with a real supabase-js admin client against a live PostgREST; mocked only:
 * getAuthContext. Skips unless all three env vars are set (every CI job).
 * AL-2681 part C-2a retires POST /api/donations and GraphQL createDonation,
 * and with them the cases that drove them.
 *
 * Recipe (spec §0): PostgREST v14.18 static binary,
 *   postgrest-v14.18-linux-static-x86-64.tar.xz
 *   sha256 98de1c0be7787aea5f5e11a25f303ea0077634d6fc1000b687bfa825fd27d299
 * on a disposable PG17 with every migration + supabase/seed.sql, then these
 * hosted-Supabase-style grants (local test setup only, never a migration):
 *   grant usage on schema public to service_role;
 *   grant all on all tables in schema public to service_role;
 *   grant all on all sequences in schema public to service_role;
 *   grant execute on all functions in schema public to service_role;
 *   notify pgrst, 'reload schema';
 * PostgREST: db-schemas=public, db-anon-role=anon, a
 * throwaway jwt-secret and a locally minted HS256 {"role":"service_role"} JWT:
 *   DONATIONS_EMBED_IT_POSTGREST_URL=http://127.0.0.1:3000 \
 *   DONATIONS_EMBED_IT_SERVICE_JWT=<jwt> \
 *   DONATIONS_EMBED_IT_ADMIN_DATABASE_URL=postgresql://postgres@127.0.0.1/<db> \
 *     bun x vitest run donations-embed.postgrest
 * Fixture rows use random ids and are deleted afterwards.
 *
 * Owned by Acceptance. Implementers must not edit this file to satisfy their PR.
 */
import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { GET } from "../../../../packages/api/src/donations";
import { createGraphQLHandler } from "../../../../packages/graphql/handler";

import type { AuthContext } from "../../../../packages/auth/context";
import { membershipsForRole } from "../../../fixtures/auth-memberships";
import type * as AuthModule from "../../../../packages/auth/context";

const URL_ = process.env.DONATIONS_EMBED_IT_POSTGREST_URL ?? "";
const JWT = process.env.DONATIONS_EMBED_IT_SERVICE_JWT ?? "";
const DB_URL = process.env.DONATIONS_EMBED_IT_ADMIN_DATABASE_URL ?? "";
const LIVE = Boolean(URL_ && JWT && DB_URL);
const u = (): string => randomUUID();
const [TA, PD, PM, PM2, MI, MI2, DN1, DN2, G1, G2] = [
  u(),
  u(),
  u(),
  u(),
  u(),
  u(),
  u(),
  u(),
  u(),
  u(),
];

const PGRST200 = {
  code: "PGRST200",
  details:
    "Searched for a foreign key relationship between 'donations' and 'profiles' using the hint 'donor_id' in the schema 'public', but no matches were found.",
  hint: null,
  message:
    "Could not find a relationship between 'donations' and 'profiles' in the schema cache",
};
const s = vi.hoisted(() => ({
  auth: null as unknown,
  db: null as unknown as pg.Client,
  /** Fault injection: a request whose URL matches gets develop's real PGRST200 body. */
  fail: null as RegExp | null,
}));
vi.mock("@asym/auth/context", async (orig) => ({
  ...(await orig<typeof AuthModule>()),
  getAuthContext: async () => s.auth,
}));
vi.mock("@asym/database/supabase/admin", () => {
  const base = "http://postgrest.invalid";
  let client: ReturnType<typeof createClient> | undefined;
  const getAdminClient = () => {
    client ??= createClient(base, JWT || "no-db", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (input, init) =>
          s.fail?.test(String(input))
            ? new Response(JSON.stringify(PGRST200), {
                status: 400,
                headers: { "content-type": "application/json" },
              })
            : fetch(String(input).replace(`${base}/rest/v1`, URL_), init),
      },
    });
    return { client, error: null };
  };
  return { getAdminClient };
});
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));

const as = (profileId: string, role: string): AuthContext =>
  ({
    userId: profileId,
    email: null,
    tenantId: TA,
    role,
    // AL-2675: the role is read from the membership the request acts under.
    memberships: membershipsForRole(role, TA),
    profileId,
    isAuthenticated: true,
  }) as AuthContext;
type Gql = {
  data?: Record<
    string,
    Array<Record<string, unknown>> | Record<string, unknown> | null
  > | null;
  errors?: Array<{ message: string; extensions?: Record<string, unknown> }>;
};
async function gql(query: string): Promise<Gql> {
  const res = await createGraphQLHandler().POST(
    new Request("http://localhost/api/graphql", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify({ query }),
    }),
  );
  return (await res.json()) as Gql;
}
const rest = (method: "GET", body?: object) =>
  new NextRequest("http://localhost/api/donations", {
    method,
    headers: {
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: body && JSON.stringify(body),
  });
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- TODO(#2269): REST returns raw PostgREST rows with no declared contract (OQ2)
type Row = Record<string, any>;
const FIELDS = "id donor { id } missionary { id profile { id } }";

describe.skipIf(!LIVE)("#2269 live PostgREST (P)", () => {
  beforeAll(async () => {
    s.db = new pg.Client({ connectionString: DB_URL });
    await s.db.connect();
    const v = [TA, PD, PM, PM2, MI, MI2, DN1, DN2, G1, G2];
    await s.db.query(
      `insert into public.tenants (id, name, slug) values ($1, 'acc2269 P', 'acc2269-p-' || $1);
       insert into auth.users (id) values ($2), ($3), ($4);
       insert into public.profiles (id, tenant_id, role) values ($2, $1, 'donor'), ($3, $1, 'missionary'), ($4, $1, 'missionary')
         on conflict (id) do update set tenant_id = excluded.tenant_id, role = excluded.role;
       -- D-18: the giving targets name their own tenant's entity.
       insert into public.legal_entities(id,tenant_id,name,country_code,currency,legal_name) values ($1,$1,'A','US','usd','A');
       insert into public.parties (id, tenant_id, display_name) values ($5, $1, 'Fixture'), ($6, $1, 'Fixture');
       insert into public.missionaries (id, tenant_id, profile_id,legal_entity_id,party_id) values ($5, $1, $3,$1,$5), ($6, $1, $4,$1,$6);
       -- D-18, AL-2678 WP5 rest 2a. each fixture donor names its Party through the Party writer, as every donor writer must before party_id becomes NOT NULL (r5b).
       insert into public.donors (id, tenant_id, party_id, profile_id, giving_preferences) values ($7, $1, public.donor_party_for_insert($1, $2, null, null), $2, '{"defaultAnonymousToRecipient": false}'), ($8, $1, public.donor_party_for_insert($1, null, null, null), null, '{}');
       insert into public.account_links (tenant_id, user_id, party_id, linked_via) select tenant_id, profile_id, party_id, 'profile_backfill' from public.donors where id = $7 union all select tenant_id, profile_id, party_id, 'profile_backfill' from public.missionaries where id in ($5, $6);
       insert into public.donations (id, tenant_id, donor_id, missionary_id, amount) values ($9, $1, $7, $5, 1000), ($10, $1, $8, $5, 2000);`.replace(
        /\$(\d+)/g,
        (_m, i: string) => `'${v[Number(i) - 1]}'`,
      ),
    );
  });
  afterAll(async () => {
    await s.db.query(
      `delete from public.donations where tenant_id = $1; delete from public.giving_target_entity_locks where tenant_id = $1; delete from public.account_links where tenant_id = $1; delete from public.donors where tenant_id = $1;
       delete from public.missionaries where tenant_id = $1; delete from public.parties where tenant_id = $1; delete from auth.users where id in ($2, $3, $4);
       delete from public.profiles where id in ($2, $3, $4); delete from public.legal_entities where tenant_id=$1; delete from public.tenants where id = $1;`.replace(
        /\$(\d+)/g,
        (_m, i: string) => `'${[TA, PD, PM, PM2][Number(i) - 1]}'`,
      ),
    );
    await s.db.end();
  });

  afterEach(() => {
    s.fail = null;
  });

  it("C7 (P): REST GET /api/donations → 200, non-empty, nested donor.profile (D-18, AL-2678: each fixture missionary names a Party, the donor and missionaries that name a profile are linked to their Parties as the migration backfills, and the cleanup removes links and Parties before the tenant)", async () => {
    s.auth = as(PD, "donor");
    const res = await GET(rest("GET"));
    const body = (await res.json()) as { donations?: Row[] };
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.donations!.map((d) => d.id)).toEqual([G1]);
    expect(body.donations![0]!.donor).toMatchObject({
      id: DN1,
      profile: { id: PD },
    });
    expect(body.donations![0]!.missionary.profile.id).toBe(PM);
  });

  it("C4 (P): GraphQL myDonations → the donor's rows with donor.id = profile, no errors", async () => {
    s.auth = as(PD, "donor");
    const r = await gql(`{ myDonations { ${FIELDS} } }`);
    expect(r.errors, JSON.stringify(r.errors)).toBeUndefined();
    expect(r.data!.myDonations).toEqual([
      {
        id: G1,
        donor: { id: PD },
        missionary: { id: MI, profile: { id: PM } },
      },
    ]);
  });

  it("C4/C2 (P): GraphQL mySupporters → 2 rows, the guest's donor is null, no errors (D-18, AL-2678 WP5 part 2-r2s: mySupporters names only a donor who chose to be named, so the profiled donor's fixture says so)", async () => {
    s.auth = as(PM, "missionary");
    const r = await gql(`{ mySupporters { ${FIELDS} } }`);
    expect(r.errors, JSON.stringify(r.errors)).toBeUndefined();
    const m = { id: MI, profile: { id: PM } };
    expect(r.data!.mySupporters).toEqual(
      expect.arrayContaining([
        { id: G1, donor: { id: PD }, missionary: m },
        { id: G2, donor: null, missionary: m },
      ]),
    );
    expect(r.data!.mySupporters).toHaveLength(2);
  });

  it("C4 (P), AL-2678 WP5 part 2-r2s: mySupporters gives no donor for a profiled donor who chose to give anonymously", async () => {
    s.auth = as(PM, "missionary");
    await s.db.query(
      "update public.donors set giving_preferences = '{}' where id = $1",
      [DN1],
    );
    try {
      const r = await gql(`{ mySupporters { ${FIELDS} } }`);
      expect(r.errors, JSON.stringify(r.errors)).toBeUndefined();
      const m = { id: MI, profile: { id: PM } };
      expect(r.data!.mySupporters).toEqual(
        expect.arrayContaining([
          { id: G1, donor: null, missionary: m },
          { id: G2, donor: null, missionary: m },
        ]),
      );
      expect(JSON.stringify(r)).not.toContain(PD);
    } finally {
      await s.db.query(
        `update public.donors set giving_preferences = '{"defaultAnonymousToRecipient": false}' where id = $1`,
        [DN1],
      );
    }
  });

  it.each([
    ["donations query", /\/donations\?/],
    ["donor lookup", /\/donors\?/],
  ])(
    "C7 (P, injected): REST GET with a failing %s → 500, no PostgREST text",
    async (what, re) => {
      [s.auth, s.fail] = [as(PD, "donor"), re];
      const res = await GET(rest("GET"));
      const text = await res.text();
      expect(res.status, text).toBe(500);
      expect(text).not.toMatch(/PGRST|relationship|schema cache/i);
      if (what === "donations query")
        expect(JSON.parse(text)).toEqual({
          error: "Failed to load donations",
        });
    },
  );

  it.each([
    [
      "myDonations",
      "donations query",
      PD,
      "donor",
      /\/donations\?/,
      "DONATIONS_QUERY_FAILED",
    ],
    [
      "mySupporters",
      "donations query",
      PM,
      "missionary",
      /\/donations\?/,
      "DONATIONS_QUERY_FAILED",
    ],
    ["myDonations", "donor lookup", PD, "donor", /\/donors\?/, undefined],
    [
      "mySupporters",
      "missionary lookup",
      PM,
      "missionary",
      /\/missionaries\?/,
      undefined,
    ],
  ] as const)(
    "C4 (P, injected): GraphQL %s with a failing %s request → error, not []",
    async (field, _what, who, role, re, code) => {
      [s.auth, s.fail] = [as(who, role), re];
      const r = await gql(`{ ${field} { id } }`);
      expect(r.data?.[field] ?? null).toBeNull();
      expect(r.errors, JSON.stringify(r)).toHaveLength(1);
      if (code) expect(r.errors![0]!.extensions?.code).toBe(code);
    },
  );
});
