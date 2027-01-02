import { expect } from "@playwright/test";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { DEMO_TENANT_ID } from "../../../packages/auth/constants";
import { isLoopbackDatabaseUrl } from "../../../packages/env/src/database-url.mjs";
import { readRowId } from "../../fixtures/pg-results";
import { isLocalHostname } from "../playwright-shared";
import { requireValue } from "./require-value";
import { deleteSensitiveReads } from "../../fixtures/sensitive-reads";

const createdUserSchema = z.object({ id: z.string() });
const profileRowsSchema = z.array(z.object({ user_id: z.string() }));
const sessionCookieSchema = z.object({ access_token: z.string().optional() });

/**
 * Helpers for e2e journeys that need a real Supabase Auth email: a local
 * Supabase stack (`supabase start`) and its mail catcher (Mailpit).
 *
 * They create and delete Auth users with the service-role key, so they refuse
 * any Supabase URL that is not on this machine. The database, which they
 * write memberships to through node-postgres, is judged by
 * isLoopbackDatabaseUrl, as every local-only tool judges one: node-postgres
 * follows a host in the URL's query over the one the URL shows (AL-2674).
 */
export interface AuthMailEnv {
  supabaseUrl: string;
  anonKey: string;
  serviceRoleKey: string;
  /** Mailpit's base URL, e.g. http://127.0.0.1:54324. */
  mailUrl: string;
  /**
   * The stack's database, for the memberships only it holds (authz is not on
   * the Data API). Set by `bun run test:e2e:auth-mail`.
   */
  dbUrl: string | null;
}

/** Throws, naming its host, unless an HTTP address is on this machine. */
function assertLocalHttp(url: string) {
  if (!isLocalHostname(new URL(url).hostname)) {
    throw new Error(
      `Auth mail e2e runs only against a local Supabase stack, not ${new URL(url).host}.`,
    );
  }
}

/** Throws, naming no part of the URL, unless it names a database on this machine. */
function assertLocalDatabase(dbUrl: string) {
  if (!isLoopbackDatabaseUrl(dbUrl)) {
    throw new Error(
      "Auth mail e2e runs only against a local Supabase stack, and E2E_AUTH_MAIL_DB_URL does not name a database on this machine.",
    );
  }
}

export function readAuthMailEnv(
  env: NodeJS.ProcessEnv = process.env,
): AuthMailEnv | null {
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim();

  const anonKey = (
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  )?.trim();

  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const mailUrl = env.E2E_AUTH_MAIL_URL?.trim();
  const dbUrl = env.E2E_AUTH_MAIL_DB_URL?.trim() || null;

  if (!supabaseUrl || !anonKey || !serviceRoleKey || !mailUrl) {
    return null;
  }

  for (const url of [supabaseUrl, mailUrl]) {
    assertLocalHttp(url);
  }

  if (dbUrl) {
    assertLocalDatabase(dbUrl);
  }

  return { supabaseUrl, anonKey, serviceRoleKey, mailUrl, dbUrl };
}

export function adminServerLogFile(env: NodeJS.ProcessEnv = process.env) {
  return (
    env.AUTH_MAIL_ADMIN_LOG_FILE?.trim() ||
    ".e2e-logs/auth-mail-admin-server.log"
  );
}

export function donorAccountZoneOf(
  port: number,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return env.AUTH_MAIL_DONOR_ACCOUNT_ADDRESSES === "1"
    ? `account.localhost:${port}`
    : undefined;
}

/** A unique address on a reserved domain, so no real mailbox is involved. */
export function uniqueTestEmail(label: string): string {
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  return `${label}-${nonce}@example.test`;
}

/**
 * The headers of every request that carries the service-role key: the Auth
 * admin writes (createConfirmedUser, deleteUser) and the profile read. An
 * AuthMailEnv can be built by hand, so the Supabase address is checked here
 * again, as the membership write checks its database (phase 16, Q6).
 */
function serviceHeaders(env: AuthMailEnv) {
  assertLocalHttp(env.supabaseUrl);

  return {
    apikey: env.serviceRoleKey,
    Authorization: `Bearer ${env.serviceRoleKey}`,
    "Content-Type": "application/json",
  };
}

/**
 * The membership a journey's person needs: memberships are the only authority
 * since AL-2675, and each app admits one class of row. A profile role grants
 * nothing.
 */
export type AuthMailMembership =
  | { role: "donor" }
  | { role: "missionary"; tenantId: string }
  | {
      role: "staff";
      staffRole: "finance" | "mobilizer" | "development" | "hr" | "member_care";
      tenantId: string;
    };

/** The demo organization the local stack's seed creates. */
export const AUTH_MAIL_TENANT_ID = DEMO_TENANT_ID;

/** The seed's second organization (supabase/seed.sql, Harbor Light Mission). */
export const AUTH_MAIL_SECOND_TENANT_ID =
  "00000000-0000-0000-0000-000000000002";

async function donorFixtureTransaction(
  url: string,
  work: (db: Client) => Promise<void>,
) {
  assertLocalDatabase(url);
  const db = new Client({ connectionString: url });
  await db.connect();

  try {
    await db.query("begin");
    await work(db);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.end();
  }
}

export async function seedDonorPortalFixture(
  dbUrl: string,
  id: string,
  email: string,
) {
  await donorFixtureTransaction(dbUrl, async (db) => {
    await db.query(
      "insert into authz.memberships (tenant_id,user_id,role) values ($1,$2,'donor') on conflict do nothing",
      [AUTH_MAIL_TENANT_ID, id],
    );
    await db.query(
      "insert into public.parties (id,tenant_id,display_name) values ($1,$2,'Auth Mail Donor')",
      [id, AUTH_MAIL_TENANT_ID],
    );
    await db.query(
      "insert into public.donors (id,tenant_id,party_id,name,email) values ($1,$2,$1,'Auth Mail Donor',$3)",
      [id, AUTH_MAIL_TENANT_ID, email],
    );
    await db.query(
      "insert into public.account_links (tenant_id,user_id,party_id,linked_via) values ($1,$2,$2,'profile_backfill')",
      [AUTH_MAIL_TENANT_ID, id],
    );
  });
}

export async function seedGiverDonor(
  dbUrl: string,
  email: string,
  tenantId: string = AUTH_MAIL_TENANT_ID,
): Promise<string> {
  let donorId = "";

  await donorFixtureTransaction(dbUrl, async (db) => {
    await db.query("select set_config('app.current_tenant_id', $1, true)", [
      tenantId,
    ]);

    const { rows } = await db.query(
      `select private.insert_giver_donor(
                $1::uuid, public.donor_party_for_insert($1::uuid, null, 'Auth Mail Giver', $2), 'Auth Mail Giver', $2, null) as id`,
      [tenantId, email],
    );

    donorId = readRowId(rows[0]);
  });

  return donorId;
}

export async function removeGiverDonor(
  dbUrl: string,
  donorId: string,
  tenantId: string = AUTH_MAIL_TENANT_ID,
) {
  await donorFixtureTransaction(dbUrl, async (db) => {
    const { rows } = await db.query(
      "select party_id as id from public.donors where tenant_id=$1 and id=$2",
      [tenantId, donorId],
    );

    const partyId = readRowId(rows[0]);
    await db.query(
      "delete from public.communication_events where tenant_id=$1 and recipient_party_id=$2",
      [tenantId, partyId],
    );
    await db.query(
      "delete from public.account_claim_requests where tenant_id=$1 and donor_id=$2",
      [tenantId, donorId],
    );
    await db.query(
      "delete from public.account_links where tenant_id=$1 and party_id=$2",
      [tenantId, partyId],
    );
    await db.query("delete from public.donors where tenant_id=$1 and id=$2", [
      tenantId,
      donorId,
    ]);
    await db.query("delete from public.parties where tenant_id=$1 and id=$2", [
      tenantId,
      partyId,
    ]);
  });
}

async function grantMembership(
  env: AuthMailEnv,
  userId: string,
  membership: Exclude<AuthMailMembership, { role: "donor" }>,
) {
  if (!env.dbUrl) {
    throw new Error(
      "A missionary or staff journey needs the stack's database: run it with `bun run test:e2e:auth-mail`.",
    );
  }

  // An AuthMailEnv can be built by hand, so the write checks again.
  assertLocalDatabase(env.dbUrl);
  const db = new Client({ connectionString: env.dbUrl });
  await db.connect();

  try {
    const { rowCount } = await db.query(
      `insert into authz.memberships (user_id, tenant_id, role, staff_role)
       values ($1, $2, $3, $4)`,
      [
        userId,
        membership.tenantId,
        membership.role,
        membership.role === "staff" ? membership.staffRole : null,
      ],
    );

    expect(rowCount).toBe(1);
  } finally {
    await db.end();
  }
}

export async function removeDonorPortalFixture(dbUrl: string, userId: string) {
  await donorFixtureTransaction(dbUrl, async (db) => {
    await db.query(
      "delete from public.communication_events where recipient_party_id=$1 or recipient_user_id=$1",
      [userId],
    );
    await db.query("delete from public.account_links where user_id=$1", [
      userId,
    ]);
    await db.query(
      "delete from public.donors where tenant_id=$1 and id=$2 and party_id=$2",
      [AUTH_MAIL_TENANT_ID, userId],
    );
    await db.query(
      "delete from public.parties where tenant_id=$1 and id=$2 and display_name='Auth Mail Donor'",
      [AUTH_MAIL_TENANT_ID, userId],
    );
  });
}

async function removeMemberships(dbUrl: string, userId: string) {
  await donorFixtureTransaction(dbUrl, async (db) => {
    await deleteSensitiveReads(db, [userId]);
    await db.query("delete from authz.memberships where user_id=$1", [userId]);
  });
}

export async function deleteUser(env: AuthMailEnv, userId: string) {
  if (env.dbUrl) {
    await removeDonorPortalFixture(env.dbUrl, userId);
    await removeMemberships(env.dbUrl, userId);
  }

  const response = await fetch(
    `${env.supabaseUrl}/auth/v1/admin/users/${userId}`,
    {
      method: "DELETE",
      headers: serviceHeaders(env),
    },
  );

  expect(response.ok, "delete the test login").toBe(true);
}

/** Creates a confirmed test login with the access required by its journey. */
export async function createConfirmedUser(
  env: AuthMailEnv,
  input: {
    email: string;
    password: string;
    membership: AuthMailMembership;
    /** Rows beyond the first, as a person in several organizations holds them. */
    moreMemberships?: readonly Exclude<AuthMailMembership, { role: "donor" }>[];
  },
): Promise<string> {
  const created = await fetch(`${env.supabaseUrl}/auth/v1/admin/users`, {
    method: "POST",
    headers: serviceHeaders(env),
    body: JSON.stringify({
      email: input.email,
      password: input.password,
      email_confirm: true,
      user_metadata: { first_name: "Auth", last_name: "Mail" },
    }),
  });

  expect(created.status, await created.clone().text()).toBe(200);
  const { id } = createdUserSchema.parse(await created.json());

  try {
    const { membership } = input;

    if (membership.role === "donor" && env.dbUrl) {
      await seedDonorPortalFixture(env.dbUrl, id, input.email);
    } else if (membership.role !== "donor") {
      await grantMembership(env, id, membership);
    }

    for (const more of input.moreMemberships ?? []) {
      await grantMembership(env, id, more);
    }

    return id;
  } catch (error) {
    await deleteUser(env, id);
    throw error;
  }
}

export async function findUserIdsByEmail(
  env: AuthMailEnv,
  email: string,
): Promise<string[]> {
  const response = await fetch(
    `${env.supabaseUrl}/rest/v1/profiles?select=user_id&email=eq.${encodeURIComponent(email)}`,
    { headers: serviceHeaders(env) },
  );

  expect(response.status, await response.clone().text()).toBe(200);
  const rows = profileRowsSchema.parse(await response.json());

  return rows.map(({ user_id }) => user_id);
}

/** The login behind an address, through the profile the sign-up trigger made. */
export async function findUserIdByEmail(
  env: AuthMailEnv,
  email: string,
): Promise<string | null> {
  const [userId = null] = await findUserIdsByEmail(env, email);

  return userId;
}

const SESSION_COOKIE =
  /^(?:__Host-)?(?:asym-session|sb-.+-auth-token(?:\.\d+)?)$/;

export async function sessionCookies(page: Page) {
  const cookies = await page.context().cookies();

  return cookies.filter(({ name }) => SESSION_COOKIE.test(name));
}

export async function liveSessionCookies(page: Page): Promise<string[]> {
  const cookies = await sessionCookies(page);

  return cookies.flatMap(({ name, expires }) =>
    expires === -1 || expires * 1000 > Date.now() ? [name] : [],
  );
}

export function sessionAccessToken(
  cookies: Awaited<ReturnType<BrowserContext["cookies"]>>,
): string {
  const chunks = new Map<string, [number, string][]>();

  for (const cookie of cookies) {
    const match = /^((?:__Host-)?sb-.+-auth-token)(?:\.(\d+))?$/.exec(
      cookie.name,
    );

    if (!match) {
      continue;
    }

    const cookieKey = requireValue(match[1], "auth cookie name");
    const parts = chunks.get(cookieKey) ?? [];
    parts.push([Number(match[2] ?? 0), cookie.value]);
    chunks.set(cookieKey, parts);
  }

  const [parts] = [...chunks.values()];

  if (!parts) {
    throw new Error("the browser holds no Supabase session cookie");
  }

  const joined = parts
    .sort(([a], [b]) => a - b)
    .map(([, value]) => value)
    .join("");

  const text = joined.startsWith("base64-")
    ? Buffer.from(joined.slice("base64-".length), "base64url").toString("utf-8")
    : decodeURIComponent(joined);

  const session = sessionCookieSchema.parse(JSON.parse(text));

  if (!session.access_token) {
    throw new Error("the session cookie holds no token");
  }

  return session.access_token;
}

export async function waitForHydratedControl(control: Locator) {
  await expect(control).toBeVisible();
  await expect
    .poll(() =>
      control.evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith("__reactFiber$")),
      ),
    )
    .toBe(true);
}

/**
 * Waits until the dev server has stopped sending the page's code, so the form
 * is hydrated. Text typed into a server-rendered field before hydration is
 * dropped when React takes the field over, which on a slow first compile sent
 * a form with an empty field.
 */
export async function waitForHydratedForm(page: Page) {
  await page.waitForLoadState("networkidle");

  const [field] = await page.locator("form input:visible").all();

  if (field) {
    await waitForHydratedControl(field);
  }
}

export async function waitForEditableField(field: Locator) {
  await expect(field).toBeEditable();
  await waitForHydratedControl(field);
}

/**
 * Requests each route once over HTTP, so a dev server compiles it before a
 * browser opens it. With the browser already on a page, a cold dev server
 * that compiled routes on demand reloaded that page every second or so for
 * minutes; the same journeys on a warm server ran without a reload.
 */
export async function warmUpRoutes(baseURL: string, paths: readonly string[]) {
  // The servers listen on 127.0.0.1; Node may resolve localhost to ::1.
  const origin = new URL(baseURL);
  origin.hostname = "127.0.0.1";

  for (const path of paths) {
    const response = await fetch(new URL(path, origin), {
      redirect: "manual",
      signal: AbortSignal.timeout(300_000),
    });

    expect(response.status, `warm-up ${path}`).toBeLessThan(500);
  }
}

/** Status of a password sign-in through the Auth API. */
export async function passwordSignInStatus(
  env: AuthMailEnv,
  email: string,
  password: string,
): Promise<number> {
  const response = await fetch(
    `${env.supabaseUrl}/auth/v1/token?grant_type=password`,
    {
      method: "POST",
      headers: { apikey: env.anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    },
  );

  return response.status;
}
