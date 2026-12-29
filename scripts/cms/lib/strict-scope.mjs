import { readdirSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { isLocalCmsVerificationTarget } from "./env.mjs";
import { CMS_SCOPE } from "./local-data.mjs";
import { adminAppDir, repoRoot } from "./paths.mjs";
import { queryJson } from "./postgres.mjs";

export function requireStrictSettings(
  env,
  defaults = {},
  { requirePlaywrightUrls = true } = {},
) {
  const database = env.PAYLOAD_DATABASE_URI;

  if (!database || database !== env.SUPABASE_DB_URL) {
    throw new Error(
      "SUPABASE_DB_URL and PAYLOAD_DATABASE_URI must name the same disposable database.",
    );
  }

  const requiredUrls = [
    "NEXT_PUBLIC_SUPABASE_URL",
    ...(requirePlaywrightUrls
      ? [
          "PLAYWRIGHT_ADMIN_BASE_URL",
          "PLAYWRIGHT_BASE_URL",
          "PLAYWRIGHT_MISSIONARY_BASE_URL",
        ]
      : []),
  ];

  for (const key of requiredUrls) {
    if (!isLocalCmsVerificationTarget(env[key] ?? defaults[key], database)) {
      throw new Error(`${key} must be an HTTP origin on this machine.`);
    }
  }

  const optionalUrls = [
    ...(requirePlaywrightUrls
      ? []
      : [
          "PLAYWRIGHT_ADMIN_BASE_URL",
          "PLAYWRIGHT_BASE_URL",
          "PLAYWRIGHT_MISSIONARY_BASE_URL",
        ]),
    "PLAYWRIGHT_ADMIN_URL",
    "PLAYWRIGHT_DONOR_BASE_URL",
    "PLAYWRIGHT_DONOR_URL",
    "NEXT_PUBLIC_DONOR_URL",
    "DONOR_APP_URL",
  ];

  for (const key of optionalUrls) {
    if (env[key] && !isLocalCmsVerificationTarget(env[key], database)) {
      throw new Error(`${key} must be an HTTP origin on this machine.`);
    }
  }

  if (env.E2E_SUPABASE_STUB_URL) {
    throw new Error("Strict CMS refuses E2E_SUPABASE_STUB_URL.");
  }

  if ((env.E2E_AUTH_BYPASS ?? defaults.E2E_AUTH_BYPASS) !== "false") {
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

  return {
    database,
    adminEmail: env.DEMO_ADMIN_EMAIL,
  };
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

export { checkScopeRows, readScopeSites } from "./scope-sites.mjs";

export function selectedScopePeople(strict) {
  return strict ? Object.keys(CMS_SCOPE.people) : ["staffB"];
}

export async function verifyScopePeople(
  env,
  keys = Object.keys(CMS_SCOPE.people),
) {
  for (const key of keys) {
    const person = CMS_SCOPE.people[key];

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
