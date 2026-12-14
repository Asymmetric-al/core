import path from "node:path";
import { pathToFileURL } from "node:url";

import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { LOOPBACK_DATABASE_HOSTS } from "../../env/src/database-url.mjs";
import type { Database } from "../types";

type DemoRole =
  | "admin"
  | "missionary"
  | "donor"
  | "delivery"
  | "ticketing"
  | "machinery";

type SeedSummaryStatus = "created" | "updated" | "skipped";

interface SeedSummaryRow {
  role: DemoRole;
  email: string | null;
  status: SeedSummaryStatus;
  note?: string;
}

const DEMO_ROLES: DemoRole[] = [
  "admin",
  "missionary",
  "donor",
  "delivery",
  "ticketing",
  "machinery",
];

const DEMO_EMAIL_ENV: Record<DemoRole, string> = {
  admin: "DEMO_ADMIN_EMAIL",
  missionary: "DEMO_MISSIONARY_EMAIL",
  donor: "DEMO_DONOR_EMAIL",
  delivery: "DEMO_DELIVERY_EMAIL",
  ticketing: "DEMO_TICKETING_EMAIL",
  machinery: "DEMO_MACHINERY_EMAIL",
};

const DEFAULT_TENANT_ID = "00000000-0000-0000-0000-000000000001";

/**
 * Whether the Supabase URL names this machine: an http or https URL whose
 * host is on the one loopback host list, the list `isLoopbackDatabaseUrl`
 * decides with (packages/env/src/database-url.mjs), with no login in it.
 */
function isLoopbackSupabaseUrl(value: string) {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return false;
  }

  return (
    ["http:", "https:"].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    (LOOPBACK_DATABASE_HOSTS as readonly string[]).includes(url.hostname)
  );
}

function toDisplayName(role: DemoRole) {
  return `Demo ${role.charAt(0).toUpperCase()}${role.slice(1)}`;
}

const platformHealthSchema = z.object({
  environment: z.unknown(),
});

export function parsePlatformHealthEnvironment(data: unknown): unknown {
  const parsed = platformHealthSchema.safeParse(data);

  return parsed.success ? parsed.data.environment : null;
}

/**
 * Plan 7.5: seed only a database whose environment marker is `disposable`.
 * The marker is read through the release health function, which the service
 * key may call; a database without the function or the marker is refused.
 */
async function requireDisposableEnvironment(
  adminClient: SupabaseClient<Database>,
) {
  const { data, error } = await adminClient.rpc("platform_health");

  const environment = parsePlatformHealthEnvironment(data);

  if (error || environment !== "disposable") {
    throw new Error(
      `Refusing to seed demo users: the database ${
        error
          ? `has no readable environment marker (${error.message})`
          : environment
            ? `is marked ${String(environment)}`
            : "has no environment marker"
      }. Only a database marked disposable is reseeded (plan 7.5).`,
    );
  }
}

async function resolveTenantId(
  adminClient: SupabaseClient<Database>,
): Promise<string> {
  const { data, error } = await adminClient
    .from("tenants")
    .select("id")
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to resolve tenant id: ${error.message}`);
  }

  return data?.id ?? DEFAULT_TENANT_ID;
}

async function listUsersByEmail(
  adminClient: SupabaseClient<Database>,
): Promise<Map<string, string>> {
  const usersByEmail = new Map<string, string>();

  const { data, error } = await adminClient.auth.admin.listUsers({
    page: 1,
    perPage: 1000,
  });

  if (error) {
    throw new Error(`Failed to list auth users: ${error.message}`);
  }

  for (const user of data.users) {
    const email = user.email?.toLowerCase();

    if (email) {
      usersByEmail.set(email, user.id);
    }
  }

  return usersByEmail;
}

async function upsertProfile(
  adminClient: SupabaseClient<Database>,
  input: {
    userId: string;
    email: string;
    role: DemoRole;
    tenantId: string;
  },
) {
  const displayName = toDisplayName(input.role);

  const { error } = await adminClient.from("profiles").upsert(
    {
      id: input.userId,
      user_id: input.userId,
      email: input.email,
      first_name: "Demo",
      last_name: input.role,
      full_name: displayName,
      display_name: displayName,
      updated_at: new Date().toISOString(),
    },
    {
      onConflict: "id",
    },
  );

  if (error) {
    throw new Error(
      `Failed to upsert profile for ${input.email}: ${error.message}`,
    );
  }
}

async function run() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const demoPassword = process.env.DEMO_PASSWORD;

  if (!supabaseUrl || !serviceRoleKey || !demoPassword) {
    throw new Error(
      "Missing required env vars. Set NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and DEMO_PASSWORD.",
    );
  }

  // Demo logins with a known password belong on a local stack only (AL-2675
  // WP2c; record section 9). A hosted project gets none, with the seed's
  // published password (record D-24) or any other.
  if (!isLoopbackSupabaseUrl(supabaseUrl)) {
    throw new Error(
      "NEXT_PUBLIC_SUPABASE_URL is not on this machine. seed:demo:users creates demo logins with a known password on a local Supabase stack only (127.0.0.1, localhost or [::1]); a hosted project never gets them.",
    );
  }

  const adminClient = createClient<Database>(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  await requireDisposableEnvironment(adminClient);
  const tenantId = await resolveTenantId(adminClient);
  const usersByEmail = await listUsersByEmail(adminClient);
  const summary: SeedSummaryRow[] = [];

  for (const role of DEMO_ROLES) {
    const envName = DEMO_EMAIL_ENV[role];
    const email = process.env[envName]?.trim().toLowerCase() ?? "";

    if (!email) {
      summary.push({
        role,
        email: null,
        status: "skipped",
        note: `${envName} is not set`,
      });
      continue;
    }

    const existingUserId = usersByEmail.get(email);

    if (existingUserId) {
      const { error } = await adminClient.auth.admin.updateUserById(
        existingUserId,
        {
          password: demoPassword,
          email_confirm: true,
          user_metadata: {
            role,
          },
        },
      );

      if (error) {
        throw new Error(`Failed to update user ${email}: ${error.message}`);
      }

      await upsertProfile(adminClient, {
        userId: existingUserId,
        email,
        role,
        tenantId,
      });
      summary.push({ role, email, status: "updated" });
      continue;
    }

    const { data, error } = await adminClient.auth.admin.createUser({
      email,
      password: demoPassword,
      email_confirm: true,
      user_metadata: {
        role,
      },
      app_metadata: {
        provider: "email",
        providers: ["email"],
      },
    });

    if (error || !data.user?.id) {
      throw new Error(`Failed to create user ${email}: ${error?.message}`);
    }

    usersByEmail.set(email, data.user.id);
    await upsertProfile(adminClient, {
      userId: data.user.id,
      email,
      role,
      tenantId,
    });
    summary.push({ role, email, status: "created" });
  }

  console.table(summary);
}

const isMainEntry =
  typeof process.argv[1] === "string" &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMainEntry) {
  void run().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(`[seed-demo-users] ${message}`);
    process.exit(1);
  });
}
