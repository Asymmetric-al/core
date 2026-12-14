import { hasServiceBearer } from "@asym/auth/bearer";
import { getAdminClient } from "@asym/database/supabase/admin";
import { serverEnv } from "@asym/env";
import { NextResponse } from "next/server";

import { logApiError } from "../shared/http-errors";

const MONEY_TABLES = [
  "donations",
  "donor_pledges",
  "staged_gifts",
  "staged_gift_allocations",
  "donation_saga_outbox",
] as const;

type AdminClient = NonNullable<ReturnType<typeof getAdminClient>["client"]>;

type QueryResult<T> = PromiseLike<{
  data: T[] | null;
  error: { message: string } | null;
}>;

type CleanupRpcs = {
  rpc(
    fn: "actor_gifts_without_donor",
    args: { p_tenant_id: string; p_user_id: string },
  ): QueryResult<string>;
  rpc(
    fn: "user_membership_tenants",
    args: { p_user_id: string },
  ): QueryResult<string>;
};

const DONOR_MONEY_TABLES = [
  "donations",
  "donor_pledges",
  "staged_gifts",
  "donation_saga_outbox",
] as const;

async function rowsOf<T>(query: QueryResult<T>): Promise<T[]> {
  const { data, error } = await query;

  if (error) {
    throw new Error(error.message);
  }

  return data ?? [];
}

async function hasGivingHistory(supabase: AdminClient, userId: string) {
  const named = async (
    table: (typeof MONEY_TABLES)[number],
    column: "missionary_id" | "donor_id",
    values: string[],
  ) => {
    if (values.length === 0) {
      return false;
    }

    let query;

    switch (table) {
      case "donations": {
        query = supabase
          .from("donations")
          .select("id", { count: "exact", head: true })
          .in(column, values);
        break;
      }

      case "donor_pledges": {
        query = supabase
          .from("donor_pledges")
          .select("id", { count: "exact", head: true })
          .in(column, values);
        break;
      }

      case "staged_gifts": {
        query = supabase
          .from("staged_gifts")
          .select("id", { count: "exact", head: true })
          .in(column, values);
        break;
      }

      case "staged_gift_allocations": {
        query = supabase
          .from("staged_gift_allocations")
          .select("id", { count: "exact", head: true })
          .in(column, values);
        break;
      }

      case "donation_saga_outbox": {
        query = supabase
          .from("donation_saga_outbox")
          .select("id", { count: "exact", head: true })
          .in(column, values);
        break;
      }
    }

    const { count, error } = await query;

    if (error) {
      throw new Error(error.message);
    }

    return (count ?? 0) > 0;
  };

  const rpcs = supabase as unknown as CleanupRpcs;

  const [
    links,
    membershipTenants,
    legacyMissionaries,
    legacyDonors,
    profileRows,
  ] = await Promise.all([
    rowsOf<{ party_id: string; tenant_id: string }>(
      supabase
        .from("account_links")
        .select("party_id, tenant_id")
        .eq("user_id", userId),
    ),
    rowsOf<string>(rpcs.rpc("user_membership_tenants", { p_user_id: userId })),
    rowsOf<{ id: string }>(
      supabase.from("missionaries").select("id").eq("profile_id", userId),
    ),
    rowsOf<{ id: string }>(
      supabase.from("donors").select("id").eq("profile_id", userId),
    ),
    rowsOf<{ tenant_id: string | null }>(
      supabase.from("profiles").select("tenant_id").eq("id", userId),
    ),
  ]);

  const partyIds = [...new Set(links.map((link) => link.party_id))];

  const [missionaries, linkedDonors] =
    partyIds.length === 0
      ? [[], []]
      : await Promise.all([
          rowsOf<{ id: string }>(
            supabase.from("missionaries").select("id").in("party_id", partyIds),
          ),
          rowsOf<{ id: string }>(
            supabase.from("donors").select("id").in("party_id", partyIds),
          ),
        ]);

  const missionaryIds = [
    ...new Set([
      ...missionaries.map((row) => row.id),
      ...legacyMissionaries.map((row) => row.id),
    ]),
  ];

  const donorIds = [
    ...new Set([
      ...linkedDonors.map((row) => row.id),
      ...legacyDonors.map((row) => row.id),
    ]),
  ];

  for (const table of MONEY_TABLES) {
    if (await named(table, "missionary_id", missionaryIds)) {
      return true;
    }
  }

  for (const table of DONOR_MONEY_TABLES) {
    if (await named(table, "donor_id", donorIds)) {
      return true;
    }
  }

  const tenantIds = [
    ...new Set([
      ...membershipTenants.filter((id): id is string => typeof id === "string"),
      ...links
        .map((row) => row.tenant_id)
        .filter((id): id is string => typeof id === "string"),
      ...profileRows
        .map((row) => row.tenant_id)
        .filter((id): id is string => typeof id === "string"),
    ]),
  ];

  for (const tenantId of tenantIds) {
    const gifts = await rowsOf(
      rpcs.rpc("actor_gifts_without_donor", {
        p_tenant_id: tenantId,
        p_user_id: userId,
      }),
    );

    if (gifts.length > 0) {
      return true;
    }
  }

  return false;
}

export async function POST(request: Request) {
  const cronSecret = serverEnv.CRON_SECRET;

  if (!cronSecret) {
    return NextResponse.json(
      { error: "Endpoint not configured" },
      { status: 503 },
    );
  }

  if (!hasServiceBearer(request, cronSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { client: supabase, error: adminError } = getAdminClient();

    if (!supabase) {
      return NextResponse.json({ error: adminError }, { status: 503 });
    }

    const { data: users, error } = await supabase.auth.admin.listUsers();

    if (error) {
      logApiError("auth.cleanup_demo_users.list", error);

      return NextResponse.json(
        { error: "Failed to list demo users." },
        { status: 500 },
      );
    }

    const now = Date.now();
    const twentyFourHoursAgo = now - 24 * 60 * 60 * 1000;

    const demoUsersToDelete = users.users.filter((user) => {
      const isDemo = user.email?.startsWith("demo-");
      const createdAt = new Date(user.created_at).getTime();

      return isDemo && createdAt < twentyFourHoursAgo;
    });

    console.log(`Found ${demoUsersToDelete.length} demo users to delete`);

    const deletedUsers: string[] = [];
    const retained: { id: string; reason: "giving history" }[] = [];
    const errors: { id: string; error: string }[] = [];

    for (const user of demoUsersToDelete) {
      if (await hasGivingHistory(supabase, user.id)) {
        retained.push({ id: user.id, reason: "giving history" });
        continue;
      }

      const { error: deleteError } = await supabase.auth.admin.deleteUser(
        user.id,
      );

      if (deleteError) {
        logApiError("auth.cleanup_demo_users.delete", deleteError);
        errors.push({ id: user.id, error: "Failed to delete demo user." });
      } else {
        deletedUsers.push(user.id);
      }
    }

    return NextResponse.json(
      {
        success: errors.length === 0,
        deletedCount: deletedUsers.length,
        deletedIds: deletedUsers,
        retained: retained.length > 0 ? retained : undefined,
        errors: errors.length > 0 ? errors : undefined,
      },
      { status: errors.length === 0 ? 200 : 500 },
    );
  } catch (error) {
    logApiError("auth.cleanup_demo_users", error);

    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
