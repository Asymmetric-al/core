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
import { GET as getMetrics } from "../../../apps/admin/app/api/missionaries/[id]/metrics/route";
import { GET as getLocations } from "../../../packages/api/src/admin/locations/index";
import { GET as getInvitations } from "../../../packages/api/src/admin/members/invitations";
import { GET as getPublicationPolicies } from "../../../packages/api/src/admin/publication-policies";
import { GET_LEGAL_ENTITIES } from "../../../packages/api/src/admin/workers/read";
import { GET as getEmailTemplates } from "../../../packages/api/src/email/templates";
import { GET as getPdfTemplates } from "../../../packages/api/src/pdf-templates/index";
import { readApiSettings } from "../../../scripts/api-contract/stack.mjs";

import type pg from "pg";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const ROW_PREFIX = "ISM-50 row";

type Handler = (request: NextRequest) => Promise<Response>;

describeLive("Mission Control lists past the Data API row cap", (stack) => {
  const { maxRows } = readApiSettings(
    readFileSync(path.join(repoRoot, "supabase/config.toml"), "utf-8"),
  );

  const over = maxRows + 1;

  let db: pg.Client;
  let tenant: TenantFixture;
  let oldestPendingInvitation: string;

  beforeAll(async () => {
    db = await adminDatabase(stack);
    tenant = await createTenantFixture(db, "ISM50");
    const { tenantId, legalEntityId, userId } = tenant;

    await db.query(
      "update authz.memberships set is_tenant_admin = true where tenant_id = $1 and role = 'staff'",
      [tenantId],
    );

    const invitations = await db.query<{ id: string }>(
      `insert into public.membership_invitations
         (tenant_id, email, role, purpose, delivery_mode, selector, reason,
          verifier_digest_version, verifier_digest, status, invited_by,
          created_at, expires_at)
       select $1, 'ism50-' || g || '@invite.test', 'missionary', 'member_invite',
              'email', 'ism50sel' || lpad(g::text, 32, '0'), 'Join the team',
              1, sha256(convert_to(g::text, 'UTF8')), 'issued', $2,
              now() - make_interval(mins => g), now() + interval '6 days'
         from generate_series(1, $3::int) g
       returning id::text`,
      [tenantId, userId, over],
    );

    oldestPendingInvitation = invitations.rows.at(-1)?.id ?? "";

    const missionaries = Math.ceil(over / 2);
    await db.query(
      `with party as (
         insert into public.parties (tenant_id, display_name)
         select $1, '${ROW_PREFIX} missionary ' || g from generate_series(1, $3::int) g
         returning id
       ), worker as (
         insert into public.missionaries (tenant_id, legal_entity_id, party_id)
         select $1, $2, id from party
         returning id
       )
       insert into public.publication_policies
         (tenant_id, ministry_assignment_id, path, mode, reason, set_by,
          set_by_assignment_id, set_at)
       select $1, worker.id, p.path,
              case when worker.place = $3 then 'automatic' else 'review' end,
              'Trusted', $4, m.id, now() - make_interval(mins => worker.place::int)
         from (select id, row_number() over (order by id) as place from worker) worker
         cross join (values ('update'), ('profile')) as p(path)
         cross join authz.memberships m
        where m.tenant_id = $1 and m.role = 'staff'`,
      [tenantId, legalEntityId, missionaries, userId],
    );

    await db.query(
      `insert into public.email_templates (tenant_id, name)
       select $1, '${ROW_PREFIX} email ' || g from generate_series(1, $2::int) g`,
      [tenantId, over],
    );
    await db.query(
      `insert into public.pdf_templates (tenant_id, name, design)
       select $1, '${ROW_PREFIX} pdf ' || g, '{}'::jsonb from generate_series(1, $2::int) g`,
      [tenantId, over],
    );
    await db.query(
      `insert into public.legal_entities (tenant_id, name, country_code, currency, legal_name)
       select $1, '${ROW_PREFIX} entity ' || g, 'US', 'usd', '${ROW_PREFIX} entity ' || g
         from generate_series(1, $2::int) g`,
      [tenantId, maxRows],
    );
    await db.query(
      `insert into public.locations (tenant_id, title, lat, lng)
       select $1, '${ROW_PREFIX} location ' || g, 0, 0 from generate_series(1, $2::int) g`,
      [tenantId, maxRows],
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    if (db === undefined) {
      return;
    }

    if (tenant !== undefined) {
      for (const table of [
        "public.membership_invitations",
        "public.publication_policies",
        "public.email_templates",
        "public.pdf_templates",
      ]) {
        await db.query(`delete from ${table} where tenant_id = $1`, [
          tenant.tenantId,
        ]);
      }

      await db.query(
        "delete from public.missionaries where tenant_id = $1 and id <> $2",
        [tenant.tenantId, tenant.missionaryId],
      );
      await db.query(
        "delete from public.legal_entities where tenant_id = $1 and id <> $2",
        [tenant.tenantId, tenant.legalEntityId],
      );
    }

    const problems =
      tenant === undefined ? [] : await removeTenantFixture(db, tenant);

    await db.end();
    assert.deepEqual(problems, [], "fixture cleanup");
  });

  async function read<S extends z.ZodType>(
    handler: Handler,
    route: string,
    schema: S,
  ): Promise<z.infer<S>> {
    const claims = await claimsOfUser(db, tenant.userId);
    const token = mintToken(claims, stack.jwtSecret);
    const send = fetch;

    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const url = new URL(request.url);

        if (url.pathname === "/auth/v1/user") {
          return Response.json({ id: tenant.userId });
        }

        assert.isTrue(url.pathname.startsWith("/rest/v1/"), url.pathname);

        return await send(
          url.href.replace(`${url.origin}/rest/v1`, stack.postgrestUrl),
          request,
        );
      },
    );

    const response = await handler(
      new NextRequest(`https://admin.asymmetric.al${route}`, {
        headers: {
          authorization: `Bearer ${token}`,
          "x-asym-role-class": "staff",
        },
      }),
    );

    expect(response.status, route).toBe(200);

    return schema.parse(await response.json());
  }

  const ids = (rows: { id: string }[]) => new Set(rows.map((row) => row.id));
  const idRows = z.object({ id: z.string() }).array();

  test("staff metrics keep every moved legacy gift and the last correction, naming the donor only on the original gift", async () => {
    const { tenantId, donorId, fundId, missionaryId, donationId } = tenant;
    await db.query(
      `update public.donors set giving_preferences = '{"defaultAnonymousToRecipient": false}'
        where tenant_id = $1 and id = $2`,
      [tenantId, donorId],
    );
    await db.query(
      `with gifts as (
         insert into public.donations
           (tenant_id, donor_id, fund_id, amount, currency, status, intake_format, created_at)
         select $1, $2, $3, 1000 + g, 'usd', 'completed', 'legacy_header', now() - interval '1 day'
           from generate_series(1, $4::int) g
         returning tenant_id, id
       )
       insert into public.contribution_adjustments
         (tenant_id, donation_id, adjustment_type, effective_values, reason, source_surface)
       select tenant_id, id, 'missionary', jsonb_build_object('missionaryId', $5::text), 'Move to worker', 'api'
         from gifts`,
      [tenantId, donorId, fundId, maxRows, missionaryId],
    );
    await db.query(
      `insert into public.contribution_adjustments
         (tenant_id, donation_id, adjustment_type, effective_values, reason, source_surface)
       values ($1, $2, 'amount', '{"amountCents": 1739}', 'Correct the latest gift', 'api')`,
      [tenantId, donationId],
    );

    const { donations } = await read(
      (request) =>
        getMetrics(request, { params: Promise.resolve({ id: missionaryId }) }),
      `/api/missionaries/${missionaryId}/metrics`,
      z.object({
        donations: z.array(
          z.object({
            id: z.string(),
            amount: z.number(),
            donor_id: z.string().nullable(),
          }),
        ),
      }),
    );

    expect(donations).toHaveLength(over);
    expect(ids(donations).size).toBe(over);
    expect(donations.at(-1)).toEqual({
      id: donationId,
      amount: 1739,
      donor_id: donorId,
    });
    expect(donations.slice(0, -1).every((gift) => gift.donor_id === null)).toBe(
      true,
    );
  });

  test("lists every invitation, so the oldest pending one can still be revoked", async () => {
    const { invitations } = await read(
      getInvitations,
      "/api/admin/members/invitations",
      z.object({ invitations: idRows }),
    );

    expect(ids(invitations).size).toBe(over);
    expect(ids(invitations).has(oldestPendingInvitation)).toBe(true);
  });

  test("lists every publication policy, so an automatic one past the cap is not read as review", async () => {
    const { policies } = await read(
      getPublicationPolicies,
      "/api/admin/publication-policies",
      z.object({
        policies: z
          .strictObject({
            ministry_assignment_id: z.string(),
            path: z.string(),
            mode: z.string(),
            reason: z.string(),
            set_at: z.string(),
          })
          .array(),
      }),
    );

    const keys = new Set(
      policies.map((row) => `${row.ministry_assignment_id}/${row.path}`),
    );

    expect(keys.size).toBe(Math.ceil(over / 2) * 2);
    expect(policies.slice(maxRows).map((row) => row.mode)).toContain(
      "automatic",
    );
    expect(
      policies.filter((row) => row.mode === "automatic").map((row) => row.path),
    ).toEqual(expect.arrayContaining(["profile", "update"]));
  });

  test("lists every active email template", async () => {
    const { templates } = await read(
      getEmailTemplates,
      "/api/email/templates",
      z.object({ templates: idRows }),
    );

    expect(ids(templates).size).toBe(over);
  });

  test("lists every PDF template", async () => {
    const { templates } = await read(
      getPdfTemplates,
      "/api/pdf-templates",
      z.object({ templates: idRows }),
    );

    expect(ids(templates).size).toBe(over);
  });

  test("lists every legal entity a worker can be created under", async () => {
    const { legalEntities } = await read(
      GET_LEGAL_ENTITIES,
      "/api/admin/workers/legal-entities",
      z.object({ legalEntities: idRows }),
    );

    expect(ids(legalEntities).size).toBe(over);
  });

  test("lists every location", async () => {
    const { locations } = await read(
      getLocations,
      "/api/admin/locations",
      z.object({ locations: idRows }),
    );

    expect(ids(locations).size).toBe(over);
  });
});
