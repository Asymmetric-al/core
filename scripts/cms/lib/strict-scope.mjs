import { readdirSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { isLocalCmsVerificationTarget } from "./env.mjs";
import { CMS_SCOPE } from "./local-data.mjs";
import { adminAppDir, repoRoot } from "./paths.mjs";
import { queryJson } from "./postgres.mjs";

export function requireStrictSettings(env) {
  const database = env.PAYLOAD_DATABASE_URI;

  if (!database || database !== env.SUPABASE_DB_URL) {
    throw new Error(
      "SUPABASE_DB_URL and PAYLOAD_DATABASE_URI must name the same disposable database.",
    );
  }

  for (const key of [
    "NEXT_PUBLIC_SUPABASE_URL",
    "CMS_BASE_URL",
    "PLAYWRIGHT_BASE_URL",
    "PLAYWRIGHT_MISSIONARY_BASE_URL",
  ]) {
    if (!isLocalCmsVerificationTarget(env[key], database)) {
      throw new Error(`${key} must be an HTTP origin on this machine.`);
    }
  }

  if (env.E2E_AUTH_BYPASS !== "false" || env.E2E_SUPABASE_STUB_URL) {
    throw new Error(
      "Strict CMS requires E2E_AUTH_BYPASS=false and real local sign-in.",
    );
  }

  if (env.DEMO_ADMIN_EMAIL !== CMS_SCOPE.people.staffB.email) {
    throw new Error("DEMO_ADMIN_EMAIL must name the seeded administrator.");
  }

  if (!env.DEMO_PASSWORD?.trim()) {
    throw new Error("DEMO_PASSWORD is required for strict CMS sign-in.");
  }
}

export function checkLedger(side, required, applied) {
  const seen = new Set(applied);

  for (const migration of required) {
    if (!seen.has(migration)) {
      throw new Error(
        `${side} migration ${migration} is missing from the local database.`,
      );
    }
  }
}

export function verifyMigrationLedgers() {
  const ledger = z.array(z.string());

  const core = readdirSync(path.join(repoRoot, "supabase/migrations"))
    .filter((name) => /^\d{14}_.+\.sql$/.test(name))
    .map((name) => name.slice(0, 14));

  const payload = readdirSync(path.join(adminAppDir, "src/migrations"))
    .filter((name) => /^\d+_.+\.ts$/.test(name))
    .map((name) => name.slice(0, -3));

  checkLedger(
    "Core",
    core,
    ledger.parse(
      queryJson(
        "select coalesce(json_agg(version),'[]') from supabase_migrations.schema_migrations",
      ),
    ),
  );
  checkLedger(
    "Payload",
    payload,
    ledger.parse(
      queryJson(
        "select coalesce(json_agg(name),'[]') from cms.payload_migrations",
      ),
    ),
  );

  return `${core.length} Core and ${payload.length} Payload migrations`;
}

const scopeRow = z.object({
  siteId: z.guid(),
  tenantId: z.guid(),
  host: z.string(),
  marker: z.string(),
  pageId: z.guid(),
  menuId: z.guid(),
  mediaId: z.guid(),
});

export function checkScopeRows(rows) {
  const resolved = {};

  for (const [key, site] of Object.entries(CMS_SCOPE.sites)) {
    const matches = rows.filter((row) => row.siteId === site.siteId);
    const parsed = scopeRow.safeParse(matches[0]);

    if (
      matches.length !== 1 ||
      !parsed.success ||
      Object.entries(site).some(
        ([field, value]) => parsed.data[field] !== value,
      )
    ) {
      throw new Error(
        `Expected exactly one ${key} fixture with its own organization, active website, presentation, page, menu and picture.`,
      );
    }

    resolved[key] = parsed.data;
  }

  return z.object({ A1: scopeRow, A2: scopeRow, B1: scopeRow }).parse(resolved);
}

export function readScopeSites(databaseUrl) {
  return checkScopeRows(
    queryJson(
      `
    select coalesce(json_agg(fixture),'[]') from (
      select s.id "siteId", s.tenant_id "tenantId", d.host, p.version_summary marker,
        p.parent_id "pageId", n.id "menuId", m.id "mediaId"
      from public.sites s
      join public.site_domains d on d.site_id=s.id and d.tenant_id=s.tenant_id and d.state='active' and 'website'=any(d.surfaces)
      join cms.site_presentations sp on sp.id=s.id and sp.tenant=s.tenant_id::text
      join cms._pages_v p on p.version_site_id=sp.id and p.version_tenant=sp.tenant and p.latest
      join cms.navigation n on n.site_id=s.id and n.tenant=s.tenant_id::text and n.label=p.version_summary
      join cms.navigation_items i on i._parent_id=n.id and i.page_id=p.parent_id
      join cms.media m on m.tenant=s.tenant_id::text and m.alt=p.version_summary and m.id::text=p.version_layout->0->>'backgroundImage'
      join public.media_assets a on a.id=m.id and a.tenant_id=s.tenant_id and a.status='ready'
      where s.status='active' and p.version_slug='${CMS_SCOPE.slug}'
    ) fixture
  `,
      { databaseUrl },
    ),
  );
}

export async function verifyScopePeople(env) {
  for (const [key, person] of Object.entries(CMS_SCOPE.people)) {
    const response = await fetch(
      new URL(
        "/auth/v1/token?grant_type=password",
        env.NEXT_PUBLIC_SUPABASE_URL,
      ),
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: person.email,
          password: env.DEMO_PASSWORD,
        }),
      },
    ).catch(() => null);

    const login = z
      .object({
        user: z.object({
          id: z.literal(person.id),
          email: z.literal(person.email),
        }),
        access_token: z.string(),
      })
      .safeParse(await response?.json().catch(() => null));

    if (!response?.ok || !login.success) {
      throw new Error(
        `Supabase password sign-in failed for ${key} (${response?.status ?? "Auth unavailable"}).`,
      );
    }

    const token = login.data.access_token.split(".")[1];

    const claims = z
      .object({ session_id: z.uuid(), sub: z.literal(person.id) })
      .safeParse(
        token ? JSON.parse(Buffer.from(token, "base64url").toString()) : null,
      );

    if (
      !claims.success ||
      !queryJson(
        `select exists(select 1 from auth.sessions where id='${claims.data.session_id}' and user_id='${person.id}')::text`,
        { databaseUrl: env.PAYLOAD_DATABASE_URI },
      )
    ) {
      throw new Error(
        `The ${key} sign-in did not create a session on the selected database.`,
      );
    }

    const memberships = queryJson(
      `
      select coalesce(json_agg(json_build_object('tenant',tenant_id,'canPublish',
        authz.assignment_capabilities(id) @> array['web_studio.edit','web_studio.publish'])), '[]')
      from authz.memberships where user_id='${person.id}' and role='staff' and is_active and revoked_at is null
    `,
      { databaseUrl: env.PAYLOAD_DATABASE_URI },
    );

    if (
      memberships.length !== person.staff.length ||
      person.staff.some(
        (tenant) =>
          !memberships.some((row) => row.tenant === tenant && row.canPublish),
      )
    ) {
      throw new Error(
        `The ${key} staff assignments or Web Studio capabilities do not match the fixture.`,
      );
    }
  }
}
