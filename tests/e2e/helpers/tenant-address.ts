import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import { z } from "zod";

import { DEMO_TENANT_ID } from "../../../packages/auth/constants";
import { appServerEnv, stubAppEnv } from "../../../scripts/e2e/server-env.mjs";
import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "../../../packages/auth/e2e-auth";
import type {
  E2EAuthAppSurface,
  E2EAuthMembership,
  E2EAuthSession,
} from "../../../packages/auth/e2e-auth";
import {
  parseTenantAddress,
  stripTenantAddress,
  withTenantAddress,
} from "../../../packages/auth/tenant-address";
import fixtures from "../fixtures/tenant-people.json";

import type { BrowserContext, Page } from "@playwright/test";

/**
 * Signed-in pages of Mission Control and the missionary workspace live under
 * the tenant in the page address (plan 5.2; AL-2675). Suites build those
 * addresses and read them back through these helpers.
 */

const TENANT_NAMES: ReadonlyMap<string, string> = new Map(
  Object.entries(fixtures.tenantNames),
);

const fixtureMembershipSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  role: z.enum(["donor", "missionary", "staff"]),
  staffRole: z
    .enum(["finance", "mobilizer", "development", "hr", "member_care"])
    .nullable(),
  isTenantAdmin: z.boolean(),
});

const fixturePersonSchema = z.object({
  userId: z.string(),
  role: z.enum(["donor", "missionary", "admin", "staff", "super_admin"]),
  memberships: z.array(fixtureMembershipSchema),
});

interface StubControlBody {
  membershipId?: string;
}

declare global {
  interface Window {
    next?: {
      router?: {
        push: (href: string) => void;
      };
    };
  }
}

export const TENANTS = fixtures.tenants;

/**
 * How the chooser names a fixture organization: by its name, which a real
 * session reads from `public.current_user_organizations()` (the stub on a
 * production build), or by a short form of its id for an E2E bypass identity,
 * which has no rows behind it to name.
 */
export function organizationLabel(tenantId: string): string {
  if (!signsInThroughStub) {
    return `Organization ${tenantId.slice(0, 8)}…${tenantId.slice(-4)}`;
  }

  const name = TENANT_NAMES.get(tenantId);

  if (!name) {
    throw new Error(`Unknown fixture tenant id: ${tenantId}`);
  }

  return name;
}

export const DEMO_TENANT_PREFIX = `/${DEMO_TENANT_ID}`;

/** A signed-in page address in the demo organization, as the app's links build it. */
export function demoTenantPath(path: string): string {
  return withTenantAddress(DEMO_TENANT_PREFIX, path);
}

/** A signed-in page address in any tenant, with an optional sub-role suffix. */
export function tenantPath(
  tenantId: string,
  path: string,
  subRole: string | null = null,
): string {
  return withTenantAddress(
    subRole ? `/${tenantId}~${subRole}` : `/${tenantId}`,
    path,
  );
}

/** The pathname the page files see: the address without its tenant prefix. */
export function routePathname(url: string | URL): string {
  return stripTenantAddress(new URL(url).pathname);
}

export type FixturePerson = keyof typeof fixtures.people;

export function fixturePerson(name: FixturePerson): {
  userId: string;
  role: E2EAuthSession["role"];
  memberships: E2EAuthMembership[];
} {
  return fixturePersonSchema.parse(fixtures.people[name]);
}

/**
 * The Supabase stub a production build is pointed at
 * (`tests/e2e/fixtures/supabase-stub.mjs`); unset in development, where the
 * E2E bypass signs fixture people in.
 */
const STUB_URL = process.env.E2E_SUPABASE_STUB_URL ?? null;

export const signsInThroughStub = STUB_URL !== null;

function requireStubUrl(): string {
  if (!STUB_URL) {
    throw new Error("E2E_SUPABASE_STUB_URL is required for stub sessions.");
  }

  return STUB_URL;
}

async function stubControl(
  route: "reset" | "revoke",
  body: StubControlBody = {},
) {
  const response = await fetch(new URL(`/__stub/${route}`, requireStubUrl()), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(`stub ${route}: ${response.status}`);
  }
}

/** A Supabase session cookie the stub accepts; the token is not signed. */
async function addStubSession(
  context: Pick<BrowserContext, "addCookies">,
  baseURL: string,
  userId: string,
) {
  const expiresAt = Math.floor(Date.now() / 1000) + 6 * 3600;

  const accessToken = [
    ...[
      { alg: "HS256", typ: "JWT" },
      {
        sub: userId,
        exp: expiresAt,
        aud: "authenticated",
        role: "authenticated",
        session_id: randomUUID(),
      },
    ].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")),
    "stub-not-a-real-signature",
  ].join(".");

  const session = {
    access_token: accessToken,
    refresh_token: "stub-refresh-token",
    token_type: "bearer",
    expires_in: 6 * 3600,
    expires_at: expiresAt,
    user: {
      id: userId,
      aud: "authenticated",
      role: "authenticated",
      email: `${userId}@example.test`,
      app_metadata: { provider: "email", providers: ["email"] },
      user_metadata: {},
      created_at: "2026-11-17T00:00:00.000Z",
    },
  };

  const ref = new URL(requireStubUrl()).hostname.split(".")[0];
  await context.addCookies([
    {
      name: `sb-${ref}-auth-token`,
      value: `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
      url: baseURL,
      sameSite: "Lax",
    },
  ]);
}

/** Signs a fixture person in to one app, replacing any earlier session. */
export async function signInAs(
  page: { context: () => Pick<BrowserContext, "addCookies" | "clearCookies"> },
  surface: E2EAuthAppSurface,
  name: FixturePerson,
  baseURL: string,
) {
  const person = fixturePerson(name);
  const context = page.context();
  await context.clearCookies();

  if (signsInThroughStub) {
    await addStubSession(context, baseURL, person.userId);

    return;
  }

  const primaryMembership = person.memberships[0];

  if (!primaryMembership) {
    throw new Error(`Fixture person ${name} has no memberships.`);
  }

  const value = await createE2EAuthCookieValue({
    userId: person.userId,
    role: person.role,
    tenantId: primaryMembership.tenantId,
    memberships: person.memberships,
  });

  await context.addCookies([
    {
      name: E2E_AUTH_COOKIE_NAMES[surface],
      value,
      url: baseURL,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

/**
 * Revokes one of a signed-in fixture person's memberships, as revoking it
 * changes the live rows: on a production build, in the Supabase stub (undo
 * with `restoreRevokedMemberships`); in development, by re-signing the
 * person's bypass identity without the row.
 */
export async function revokeMembership(
  page: Page,
  surface: E2EAuthAppSurface,
  name: FixturePerson,
  membershipId: string,
  baseURL: string,
) {
  if (signsInThroughStub) {
    await stubControl("revoke", { membershipId });

    return;
  }

  const person = fixturePerson(name);

  const memberships = person.memberships.filter(
    (membership) => membership.id !== membershipId,
  );

  const primaryMembership = memberships[0];

  // The bypass identity names its first row as its tenant, so one must be
  // left, and the one named must go (JR13); revoking a person's only row is
  // the stub's case alone.
  if (!primaryMembership || memberships.length === person.memberships.length) {
    throw new Error(
      `revokeMembership: ${name} must keep a row and lose ${membershipId}; on the development bypass a person's only row cannot be revoked`,
    );
  }

  await page.context().addCookies([
    {
      name: E2E_AUTH_COOKIE_NAMES[surface],
      value: await createE2EAuthCookieValue({
        userId: person.userId,
        role: person.role,
        tenantId: primaryMembership.tenantId,
        memberships,
      }),
      url: baseURL,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

/** Gives the Supabase stub its fixture rows back (production builds only). */
export async function restoreRevokedMemberships() {
  if (signsInThroughStub) {
    await stubControl("reset");
  }
}

/** The scope the page's `TenantDocument` was rendered with. */
export async function documentScope(page: Page, timeout = 90_000) {
  const read = () =>
    page.locator("[data-tenant-scope]").evaluateAll((markers) =>
      markers.map((marker) => ({
        pathname: location.pathname,
        prefix: marker.getAttribute("data-tenant-scope"),
        assignment: marker.getAttribute("data-tenant-assignment"),
      })),
    );

  let scopes: Awaited<ReturnType<typeof read>> = [];
  await expect(async () => {
    const previous = scopes;
    scopes = await read();
    expect(scopes, "Expected one [data-tenant-scope] marker").toHaveLength(1);
    expect(scopes, "Expected a settled [data-tenant-scope] marker").toEqual(
      previous,
    );
  }).toPass({ timeout, intervals: [50, 100, 250] });

  const [scope] = scopes;

  if (!scope?.assignment) {
    throw new Error("Expected a tenant marker with a data-tenant-assignment");
  }

  const address = parseTenantAddress(scope.pathname);

  if (address && scope.prefix !== address.prefix) {
    throw new Error(
      `Expected tenant scope ${address.prefix}, received ${scope.prefix}`,
    );
  }

  return { prefix: scope.prefix, assignment: scope.assignment };
}

/** Counts full document loads in the main frame; a soft navigation issues none. */
export function trackDocumentLoads(page: Page): string[] {
  const documents: string[] = [];
  page.on("request", (request) => {
    if (
      request.resourceType() === "document" &&
      request.frame() === page.mainFrame()
    ) {
      documents.push(new URL(request.url()).pathname);
    }
  });

  return documents;
}

/** Pushes a soft navigation through the app's client router. */
export async function softNavigate(page: Page, href: string) {
  await page.evaluate((target) => {
    const next = window.next;

    if (!next?.router) {
      throw new Error("The client router is not exposed.");
    }

    next.router.push(target);
  }, href);
}

/**
 * Runs `run` against a second production server of the same build, bound to
 * the loopback IP literal 127.0.0.1 (record D-19; council round 1, A19).
 * There Next treats the proxy's tenant-address rewrite as external, and the
 * proxy must answer 500 rather than render a page without its tenant. The
 * server is stopped afterwards.
 */
export async function withServerBoundToLoopbackLiteral(
  app: "admin" | "missionary",
  port: number,
  run: (baseURL: string) => Promise<void>,
) {
  const env = appServerEnv(["EXPOSE_TESTING_API", "E2E_SUPABASE_STUB_URL"]);
  const stub = signsInThroughStub && env.ASYM_USE_CI_ENV_DEFAULTS === "1";

  const server = spawn(
    "bun",
    [
      ...(stub ? ["--no-env-file"] : []),
      "run",
      "--cwd",
      `apps/${app}`,
      "start",
      "--",
      "--port",
      String(port),
      "--hostname",
      "127.0.0.1",
    ],
    {
      detached: true,
      env: {
        ...(stub ? stubAppEnv(env) : env),
        NODE_ENV: "production",
      },
      stdio: "ignore",
    },
  );

  const baseURL = `http://127.0.0.1:${port}`;

  try {
    const deadline = Date.now() + 90_000;

    for (;;) {
      try {
        await fetch(`${baseURL}/login`, { redirect: "manual" });
        break;
      } catch {
        if (Date.now() > deadline) {
          throw new Error(`No production server answered on ${baseURL}.`);
        }

        await new Promise<void>((resolve) => {
          setTimeout(resolve, 500);
        });
      }
    }

    await run(baseURL);
  } finally {
    try {
      if (server.pid !== undefined) {
        process.kill(-server.pid, "SIGTERM");
      }
    } catch {
      // Already stopped.
    }
  }
}

/**
 * A route's prerendered shell is the same for every tenant, and it must hold
 * no tenant at all: two tenants could otherwise receive the same leaked
 * value, a read cached without its tenant argument or a default tenant id,
 * and still share one shell (record D-19, second condition; council round 1,
 * A15). So no fixture tenant id, no organization name and no document scope.
 */
export function tenantFreeShellProblems(shell: string): string[] {
  const problems: string[] = [];

  for (const tenantId of Object.values(fixtures.tenants)) {
    if (shell.includes(tenantId)) {
      problems.push(`tenant id ${tenantId}`);
    }
  }

  for (const name of Object.values(fixtures.tenantNames)) {
    if (shell.includes(name)) {
      problems.push(`organization name ${name}`);
    }
  }

  if (shell.includes("data-tenant-scope")) {
    problems.push("a document scope");
  }

  return problems;
}
