import {
  getAuthContext,
  requireRoleClass,
  type AuthenticatedContext,
} from "@asym/auth/context";
import { getAdminClient } from "@asym/database/supabase/admin";
import { type NextRequest, NextResponse } from "next/server";

import { DONATION_WITH_PARTIES_SELECT, giftWorker } from "./select";
import { toErrorResponse } from "../shared/http-errors";
import { loadOpenAttributionHeldDonationIds } from "../shared/line-based-gifts";
import { findOwnDonor, type OwnDonorLookup } from "../shared/queries";

function getSupabaseAdmin() {
  const { client, error } = getAdminClient();
  if (!client) return { supabaseAdmin: null, error };
  return { supabaseAdmin: client, error: null };
}

export async function GET(request: NextRequest) {
  try {
    const { supabaseAdmin, error } = getSupabaseAdmin();
    if (!supabaseAdmin) {
      return NextResponse.json(
        { error: error ?? "Admin client unavailable" },
        { status: 503 },
      );
    }

    const auth = await getAuthContext(request);
    requireRoleClass(auth, ["donor"]);
    const ctx = auth as AuthenticatedContext;

    const { searchParams } = new URL(request.url);
    const limit = parseInt(searchParams.get("limit") || "20");
    const offset = parseInt(searchParams.get("offset") || "0");

    let lookup: OwnDonorLookup<{ id: string }>;
    try {
      lookup = await findOwnDonor(supabaseAdmin, {
        userId: ctx.userId,
        tenantId: ctx.tenantId,
      });
    } catch (donorError) {
      console.error("[donations] Donor lookup failed", donorError);
      return NextResponse.json(
        { error: "Failed to load donations" },
        { status: 500 },
      );
    }
    if (lookup.status === "multiple") {
      return NextResponse.json(
        { error: "Multiple donor records for this account" },
        { status: 409 },
      );
    }
    if (lookup.status === "none") {
      return NextResponse.json({ donations: [] });
    }
    const donor = lookup.donor;

    const { data, error: queryError } = await supabaseAdmin
      .from("donations")
      .select(DONATION_WITH_PARTIES_SELECT)
      .eq("donor_id", donor.id)
      .eq("tenant_id", ctx.tenantId)
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1);

    if (queryError) {
      console.error("[donations] Donations query failed", queryError);
      return NextResponse.json(
        { error: "Failed to load donations" },
        { status: 500 },
      );
    }
    const rawRows = data ?? [];
    const lineBasedIds = rawRows
      .filter(
        (donation) =>
          (donation as { intake_format?: string | null }).intake_format ===
          "line_based",
      )
      .map((donation) => donation.id);
    const heldIds = await loadOpenAttributionHeldDonationIds(
      supabaseAdmin,
      ctx.tenantId,
      lineBasedIds,
    );
    const donations = rawRows
      .filter((donation) => !heldIds.has(donation.id))
      .map((donation) => ({
        ...donation,
        missionary: donation.missionary
          ? giftWorker(
              donation.missionary as unknown as Record<string, unknown>,
            )
          : null,
      }));
    return NextResponse.json(
      { donations },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    return toErrorResponse(e);
  }
}
