/**
 * #2269 (P) live-PostgREST acceptance, spec r1 criteria C4-C7 (comment
 * 6385584133, approved 6385601889; OQ3: no CI step, Acceptance runs this
 * before sign-off and pastes the output into the PR). The real GET handler
 * runs on the request's own session, a donor JWT signed with the PostgREST
 * jwt-secret, and reads through donor_own_donations against a live PostgREST.
 * Skips unless the four required env vars are set (every CI job).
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
 *   DONATIONS_EMBED_IT_JWT_SECRET=<the same throwaway jwt-secret> \
 *   DONATIONS_EMBED_IT_ADMIN_DATABASE_URL=postgresql://postgres@127.0.0.1/<db> \
 *     bun x vitest run donations-embed.postgrest
 * Behind a gateway that checks apikey (a local Supabase stack's
 * <api>/rest/v1), also set DONATIONS_EMBED_IT_ANON_KEY to its anon key.
 * Fixture rows use random ids and are deleted afterwards.
 *
 * Owned by Acceptance. Implementers must not edit this file to satisfy their PR.
 */
import { createHmac, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import { ROLE_CLASS_HEADER } from "@asym/auth/request-headers";
import { NextRequest } from "next/server";
import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { GET } from "../../../../packages/api/src/donations";

const URL_ = process.env.DONATIONS_EMBED_IT_POSTGREST_URL ?? "";
const JWT = process.env.DONATIONS_EMBED_IT_SERVICE_JWT ?? "";
const DB_URL = process.env.DONATIONS_EMBED_IT_ADMIN_DATABASE_URL ?? "";
const SECRET = process.env.DONATIONS_EMBED_IT_JWT_SECRET ?? "";

const ANON =
  process.env.DONATIONS_EMBED_IT_ANON_KEY || "bare-postgrest-reads-no-apikey";

const LIVE = Boolean(URL_ && JWT && DB_URL && SECRET);
const BASE = "http://postgrest.invalid";
const u = (): string => randomUUID();

const [TA, PD, PM, PM2, MI, MI2, DN1, DN2, G1, G2, MD] = [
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

const FORBIDDEN_42501 = {
  code: "42501",
  details: null,
  hint: null,
  message: "active donor assignment required",
};

const realFetch = globalThis.fetch;

const responseSchema = z.looseObject({
  donations: z.array(
    z.looseObject({
      id: z.string(),
      donor: z.unknown(),
      missionary: z.looseObject({ profile: z.looseObject({ id: z.string() }) }),
    }),
  ),
});

const sessionToken = (sub: string) => {
  const part = (
    value:
      | { alg: string; typ: string }
      | { sub: string; role: string; aud: string; iat: number; exp: number },
  ) => Buffer.from(JSON.stringify(value)).toString("base64url");

  const now = Math.floor(Date.now() / 1000);

  const unsigned = `${part({ alg: "HS256", typ: "JWT" })}.${part({
    sub,
    role: "authenticated",
    aud: "authenticated",
    iat: now,
    exp: now + 600,
  })}`;

  return `${unsigned}.${createHmac("sha256", SECRET).update(unsigned).digest("base64url")}`;
};

const rest = (token: string) =>
  new NextRequest("http://localhost/api/donations", {
    method: "GET",
    headers: {
      authorization: `Bearer ${token}`,
      [ROLE_CLASS_HEADER]: "donor",
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
  });

describe.skipIf(!LIVE)("#2269 live PostgREST (P)", () => {
  let db: pg.Client;
  let token: string;

  let fail: {
    url: RegExp;
    status: number;
    body: typeof PGRST200 | typeof FORBIDDEN_42501;
  } | null = null;

  const asked: string[] = [];
  const unexpected: string[] = [];

  beforeAll(async () => {
    db = new pg.Client({ connectionString: DB_URL });
    await db.connect();
    const v = [TA, PD, PM, PM2, MI, MI2, DN1, DN2, G1, G2, MD];
    await db.query(
      `insert into public.tenants (id, name, slug) values ($1, 'acc2269 P', 'acc2269-p-' || $1);
       insert into auth.users (id) values ($2), ($3), ($4);
       insert into public.profiles (id, tenant_id, role) values ($2, $1, 'donor'), ($3, $1, 'missionary'), ($4, $1, 'missionary')
         on conflict (id) do update set tenant_id = excluded.tenant_id, role = excluded.role;
       -- D-18, AL-2677 WP4b PR 9: the donor acts under a live donor membership, the assignment the handler selects.
       insert into authz.memberships (id, user_id, tenant_id, role) values ($11, $2, $1, 'donor');
       -- D-18: the giving targets name their own tenant's entity.
       insert into public.legal_entities(id,tenant_id,name,country_code,currency,legal_name) values ($1,$1,'A','US','usd','A');
       insert into public.parties (id, tenant_id, display_name) values ($5, $1, 'Fixture'), ($6, $1, 'Fixture');
       insert into public.missionaries (id, tenant_id, profile_id,legal_entity_id,party_id) values ($5, $1, $3,$1,$5), ($6, $1, $4,$1,$6);
       -- D-18, AL-2678 WP5 rest 2a. each fixture donor names its Party through the Party writer, as every donor writer must before party_id becomes NOT NULL (r5b).
       insert into public.donors (id, tenant_id, party_id, profile_id, giving_preferences) values ($7, $1, public.donor_party_for_insert($1, $2, null, null), $2, '{"defaultAnonymousToRecipient": false}'), ($8, $1, public.donor_party_for_insert($1, null, null, null), null, '{}');
       insert into public.account_links (tenant_id, user_id, party_id, linked_via) select tenant_id, profile_id, party_id, 'profile_backfill' from public.donors where id = $7 union all select tenant_id, profile_id, party_id, 'profile_backfill' from public.missionaries where id in ($5, $6);
       insert into public.donations (id, tenant_id, donor_id, missionary_id, amount) values ($9, $1, $7, $5, 1000), ($10, $1, $8, $5, 2000);`.replaceAll(
        /\$(\d+)/g,
        (_m, i: string) => `'${v[Number(i) - 1]}'`,
      ),
    );
  });

  beforeEach(() => {
    asked.length = 0;
    unexpected.length = 0;
    token = sessionToken(PD);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", BASE);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", ANON);
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        let req: Request;

        try {
          req = new Request(input, init);
        } catch (error) {
          unexpected.push("Invalid request");
          throw error;
        }

        const { origin, pathname, searchParams } = new URL(req.url);
        asked.push(req.url);
        const operation = `${req.method} ${pathname}`;

        if (
          origin === BASE &&
          req.headers.get("authorization") === `Bearer ${token}`
        ) {
          if (operation === "GET /auth/v1/user") {
            return Response.json({ id: PD, email: null });
          }

          if (
            operation === "GET /rest/v1/profiles" &&
            searchParams.get("select") === "id" &&
            searchParams.get("user_id") === `eq.${PD}`
          ) {
            return Response.json({ id: PD });
          }

          if (operation === "POST /rest/v1/rpc/current_user_assignments") {
            return Response.json([
              {
                id: MD,
                user_id: PD,
                tenant_id: TA,
                updated_at: "1",
                role: "donor",
                staff_role: null,
                is_tenant_admin: false,
              },
            ]);
          }

          if (
            (operation === "POST /rest/v1/rpc/donor_own_donations" ||
              operation === "GET /rest/v1/field_policies") &&
            req.headers.get("x-asym-tenant") === TA &&
            req.headers.get("x-asym-assignment") === MD
          ) {
            if (fail?.url.test(req.url)) {
              return Response.json(fail.body, { status: fail.status });
            }

            return await realFetch(
              req.url.replace(`${BASE}/rest/v1`, URL_),
              init,
            );
          }
        }

        unexpected.push(operation);
        throw new Error(`Unexpected request: ${operation}`);
      },
    );
  });

  afterEach(() => {
    fail = null;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();

    if (unexpected.length > 0) {
      throw new Error(`Unexpected requests: ${unexpected.join(", ")}`);
    }
  });

  afterAll(async () => {
    await db.query(
      `delete from public.donations where tenant_id = $1; delete from public.giving_target_entity_locks where tenant_id = $1; delete from public.account_links where tenant_id = $1; delete from public.donors where tenant_id = $1;
       delete from public.missionaries where tenant_id = $1; delete from public.parties where tenant_id = $1; delete from authz.memberships where tenant_id = $1; delete from auth.users where id in ($2, $3, $4);
       delete from public.profiles where id in ($2, $3, $4); delete from public.legal_entities where tenant_id=$1; delete from public.tenants where id = $1;`.replaceAll(
        /\$(\d+)/g,
        (_m, i: string) => `'${[TA, PD, PM, PM2][Number(i) - 1]}'`,
      ),
    );
    await db.end();
  });

  it("C7 (P): REST GET /api/donations → 200, non-empty, nested donor.profile (D-18, AL-2678: each fixture missionary names a Party, the donor and missionaries that name a profile are linked to their Parties as the migration backfills, and the cleanup removes links and Parties before the tenant; D-18, AL-2677 WP4b PR 9: the handler reads through donor_own_donations on the request's own session, so the case first asserts that RPC was asked, and the donor's request names the donor membership it acts under and carries the donor's session)", async () => {
    const res = await GET(rest(token));
    const body: unknown = await res.json();
    expect(
      asked.filter((url) => url.includes("/rpc/donor_own_donations")),
      `the handler never asked donor_own_donations: ${res.status} ${JSON.stringify(body)}`,
    ).toHaveLength(1);
    expect(res.status, JSON.stringify(body)).toBe(200);
    const { donations } = responseSchema.parse(body);
    expect(donations.map((d) => d.id)).toEqual([G1]);
    const [donation] = donations;

    if (donation === undefined) {
      throw new TypeError("Missing donation");
    }

    expect(donation.donor).toMatchObject({
      id: DN1,
      profile: { id: PD },
    });
    expect(donation.missionary.profile.id).toBe(PM);
  });

  it.each([
    [
      "donations query",
      { url: /\/rpc\/donor_own_donations/, status: 400, body: PGRST200 },
      500,
      { error: "Failed to load donations" },
    ],
    [
      "donor scope check",
      { url: /\/rpc\/donor_own_donations/, status: 403, body: FORBIDDEN_42501 },
      403,
      { error: "Forbidden" },
    ],
  ] as const)(
    "C7 (P, injected): REST GET with a failing %s → its status, no PostgREST text (D-18, AL-2677 WP4b PR 9: the donations and the donor are read by the one donor_own_donations call, so the separate donor lookup case retires and the donor scope refusal, 42501 → 403, takes its place)",
    async (_what, fault, status, error) => {
      fail = fault;
      const res = await GET(rest(token));
      const text = await res.text();
      expect(
        asked.filter((url) => url.includes("/rpc/donor_own_donations")),
      ).toHaveLength(1);
      expect(res.status, text).toBe(status);
      expect(text).not.toMatch(
        /PGRST|relationship|schema cache|assignment required/i,
      );
      const requestId: unknown = expect.any(String);
      expect(JSON.parse(text)).toEqual({
        ...error,
        requestId,
      });
    },
  );
});

test("C4: D-18, AL-2677 WP4b PR 9: D-07 retires the donor GraphQL endpoint, and with it the C4 cases that drove its myDonations and mySupporters fields", () => {
  expect(
    existsSync(
      new URL("../../../../packages/graphql/handler.ts", import.meta.url),
    ),
  ).toBe(false);
});
