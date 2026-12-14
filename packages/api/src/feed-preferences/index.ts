import {
  getAuthContext,
  hasContextRoleClass,
  requestScopeOf,
  scopeRefusedHeaders,
} from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  ApiHttpError,
  logApiError,
  readJsonBodyOrNull,
  respondToSessionOutage,
} from "../shared/http-errors";
import { createRequestSessionClient } from "../shared/request-session-client";
import type { RequestSessionClient } from "../shared/request-session-client";

import type { DonorFeedPreferences, Tables } from "@asym/database/types";

const feedPreferencesUpdateSchema = z.object({
  showOrgPosts: z.boolean().optional(),
  showMissionaryPosts: z.boolean().optional(),
  followOrg: z.boolean().optional(),
  emailOrgPosts: z.boolean().optional(),
  emailMissionaryPosts: z.boolean().optional(),
});

const defaultFeedPreferencesResponse = {
  showOrgPosts: true,
  showMissionaryPosts: true,
  followOrg: false,
  emailOrgPosts: false,
  emailMissionaryPosts: false,
};

type SupabaseServerClient = RequestSessionClient;

type FeedPreferencesUpdate = z.infer<typeof feedPreferencesUpdateSchema>;

type FeedPreferencesUpsert = {
  donor_id: string;
  tenant_id: string;
  updated_at: string;
  show_org_posts?: boolean;
  show_missionary_posts?: boolean;
  follow_org?: boolean;
  email_org_posts?: boolean;
  email_missionary_posts?: boolean;
};

interface DonorIdentity {
  id: string;
}

type FeedContextRpcClient = {
  rpc(fn: "donor_own_feed_context"): PromiseLike<{
    data: { donor_id?: string | null }[] | null;
    error: { code?: string; message?: string } | null;
  }>;
};

type AuthenticatedDonorLookup =
  | { status: "unauthenticated" }
  | { status: "forbidden" }
  | { status: "missing-tenant" }
  | { status: "missing-donor" }
  | { status: "multiple-donors" }
  | { status: "found"; donor: DonorIdentity; tenantId: string };

async function openDonorSession(request: Request) {
  const auth = await getAuthContext(request).catch(respondToSessionOutage);

  if (auth instanceof Response) {
    return { refusal: auth } as const;
  }

  if (!auth.isAuthenticated) {
    return {
      refusal: NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: scopeRefusedHeaders(auth) },
      ),
    } as const;
  }

  if (!hasContextRoleClass(auth, "donor")) {
    return {
      refusal: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    } as const;
  }

  const supabase = await createRequestSessionClient(
    request,
    requestScopeOf(auth),
  );

  return { auth, supabase } as const;
}

async function findDonorByAuthenticatedUser(
  supabase: SupabaseServerClient,
  auth: AuthContext,
): Promise<AuthenticatedDonorLookup> {
  if (!auth.userId) {
    return { status: "unauthenticated" };
  }

  const tenantId = auth.isAuthenticated ? auth.tenantId : null;

  if (!tenantId) {
    return { status: "missing-tenant" };
  }

  const rpcClient = supabase as unknown as FeedContextRpcClient;
  const { data, error } = await rpcClient.rpc("donor_own_feed_context");

  if (error) {
    if (error.code === "42501") {
      return { status: "forbidden" };
    }

    if (error.code === "21000") {
      return { status: "multiple-donors" };
    }

    throw new Error("Failed to resolve donor context", { cause: error });
  }

  const rows = (data ?? []).filter(
    (row): row is { donor_id: string } => typeof row.donor_id === "string",
  );

  if (rows.length === 0) {
    return { status: "missing-donor" };
  }

  if (rows.length > 1) {
    return { status: "multiple-donors" };
  }

  return { status: "found", donor: { id: rows[0]!.donor_id }, tenantId };
}

function donorLookupFailure(lookup: AuthenticatedDonorLookup) {
  switch (lookup.status) {
    case "unauthenticated": {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    case "forbidden": {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    case "missing-tenant": {
      return NextResponse.json(
        { error: "Tenant context required" },
        { status: 403 },
      );
    }

    case "multiple-donors": {
      return NextResponse.json(
        { error: "Multiple donor records for this account" },
        { status: 409 },
      );
    }

    default: {
      return null;
    }
  }
}

async function readRequestBody(request: Request) {
  return await readJsonBodyOrNull(request);
}

function parseFeedPreferencesUpdate(body: unknown) {
  return feedPreferencesUpdateSchema.safeParse(body);
}

function toFeedPreferencesResponse(
  preferences:
    | Tables<"donor_feed_preferences">
    | DonorFeedPreferences
    | null
    | undefined,
) {
  return {
    showOrgPosts:
      preferences?.show_org_posts ??
      defaultFeedPreferencesResponse.showOrgPosts,
    showMissionaryPosts:
      preferences?.show_missionary_posts ??
      defaultFeedPreferencesResponse.showMissionaryPosts,
    followOrg:
      preferences?.follow_org ?? defaultFeedPreferencesResponse.followOrg,
    emailOrgPosts:
      preferences?.email_org_posts ??
      defaultFeedPreferencesResponse.emailOrgPosts,
    emailMissionaryPosts:
      preferences?.email_missionary_posts ??
      defaultFeedPreferencesResponse.emailMissionaryPosts,
  };
}

function toFeedPreferencesUpsert(
  donorId: string,
  tenantId: string,
  preferences: FeedPreferencesUpdate,
): FeedPreferencesUpsert {
  const payload: FeedPreferencesUpsert = {
    donor_id: donorId,
    tenant_id: tenantId,
    updated_at: new Date().toISOString(),
  };

  if (preferences.showOrgPosts !== undefined) {
    payload.show_org_posts = preferences.showOrgPosts;
  }

  if (preferences.showMissionaryPosts !== undefined) {
    payload.show_missionary_posts = preferences.showMissionaryPosts;
  }

  if (preferences.followOrg !== undefined) {
    payload.follow_org = preferences.followOrg;
  }

  if (preferences.emailOrgPosts !== undefined) {
    payload.email_org_posts = preferences.emailOrgPosts;
  }

  if (preferences.emailMissionaryPosts !== undefined) {
    payload.email_missionary_posts = preferences.emailMissionaryPosts;
  }

  return payload;
}

export async function GET(request: Request) {
  try {
    const session = await openDonorSession(request);

    if ("refusal" in session) {
      return session.refusal;
    }

    const { auth, supabase } = session;
    const donorLookup = await findDonorByAuthenticatedUser(supabase, auth);
    const failure = donorLookupFailure(donorLookup);

    if (failure) {
      return failure;
    }

    if (donorLookup.status !== "found") {
      return NextResponse.json(defaultFeedPreferencesResponse);
    }

    const { data: preferences, error } = await supabase
      .from("donor_feed_preferences")
      .select("*")
      .eq("donor_id", donorLookup.donor.id)
      .eq("tenant_id", donorLookup.tenantId)
      .maybeSingle();

    if (error) {
      if (error.code === "42501") {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }

      logApiError("feed_preferences.fetch", error);

      return NextResponse.json(
        { error: "Failed to fetch preferences" },
        { status: 500 },
      );
    }

    return NextResponse.json(toFeedPreferencesResponse(preferences));
  } catch (error) {
    logApiError("feed_preferences.fetch", error);

    return NextResponse.json(
      { error: "Failed to fetch preferences" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const session = await openDonorSession(request);

    if ("refusal" in session) {
      return session.refusal;
    }

    const { auth, supabase } = session;
    const donorLookup = await findDonorByAuthenticatedUser(supabase, auth);
    const failure = donorLookupFailure(donorLookup);

    if (failure) {
      return failure;
    }

    if (donorLookup.status !== "found") {
      return NextResponse.json({ error: "Donor not found" }, { status: 404 });
    }

    const parsed = parseFeedPreferencesUpdate(await readRequestBody(request));

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid preferences payload" },
        { status: 400 },
      );
    }

    const { data: updated, error } = await supabase
      .from("donor_feed_preferences")
      .upsert(
        toFeedPreferencesUpsert(
          donorLookup.donor.id,
          donorLookup.tenantId,
          parsed.data,
        ),
        { onConflict: "donor_id,tenant_id" },
      )
      .select()
      .single();

    if (error) {
      if (error.code === "42501") {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }

      logApiError("feed_preferences.update", error);

      return NextResponse.json(
        { error: "Failed to update preferences" },
        { status: 500 },
      );
    }

    return NextResponse.json(toFeedPreferencesResponse(updated));
  } catch (error) {
    if (error instanceof ApiHttpError && error.status === 415) {
      return NextResponse.json({ error: error.message }, { status: 415 });
    }

    logApiError("feed_preferences.update", error);

    return NextResponse.json(
      { error: "Failed to update preferences" },
      { status: 500 },
    );
  }
}
