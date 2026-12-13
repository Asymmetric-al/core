import {
  getAuthContext,
  hasContextCapability,
  requestScopeOf,
  requireCapability,
} from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import { isE2EAuthBypassEnabled } from "@asym/auth/e2e-auth";
import { getAdminClient } from "@asym/database/supabase/admin";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import type { AdminContributionsListAnswer } from "./answers";
import { parseAdminContributionsParams } from "./query";
import { listAdminContributions } from "./service";
import { toErrorResponse } from "../../shared/http-errors";
import { loadLineBasedGiftLines } from "../../shared/line-based-gifts";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../../shared/request-session-client";
import { asPostedContributionRowsClient } from "../contribution-shared/posted-rows";
import type { PostedContributionRowsClient } from "../contribution-shared/posted-rows";

const UNAVAILABLE_POSTED_ROWS_CLIENT: PostedContributionRowsClient = {
  rpc: async () => ({
    data: null,
    error: { message: "Posted contribution row reader unavailable." },
  }),
};

function createLocalE2EPostedRowsClient(
  supabaseAdmin: AdminSupabaseClient,
  ctx: AuthenticatedContext,
): PostedContributionRowsClient {
  const approver = hasContextCapability(
    ctx,
    "contributions.approve_corrections",
  );

  const requester = hasContextCapability(
    ctx,
    "contributions.request_corrections",
  );

  return {
    async rpc(_fn, args) {
      if (
        args.p_tenant_id !== ctx.tenantId ||
        args.p_donation_ids.length === 0 ||
        args.p_donation_ids.length > 100
      ) {
        return { data: [], error: null };
      }

      const [postedResult, lineBasedResult] = await Promise.all([
        supabaseAdmin
          .from("posted_gifts")
          .select("id, donation_id")
          .eq("tenant_id", ctx.tenantId)
          .in("donation_id", args.p_donation_ids),
        supabaseAdmin
          .from("donations")
          .select("id")
          .eq("tenant_id", ctx.tenantId)
          .eq("intake_format", "line_based")
          .in("id", args.p_donation_ids),
      ]);

      if (postedResult.error) {
        return { data: null, error: postedResult.error };
      }

      if (lineBasedResult.error) {
        return { data: null, error: lineBasedResult.error };
      }

      const lineBasedIds = new Set(
        ((lineBasedResult.data ?? []) as Array<{ id: string }>).map(
          (row) => row.id,
        ),
      );

      const gifts = (
        (postedResult.data ?? []) as Array<{ id: string; donation_id: string }>
      )
        .filter((row) => lineBasedIds.has(row.donation_id))
        .sort((left, right) =>
          left.donation_id.localeCompare(right.donation_id),
        );

      if (gifts.length === 0) {
        return { data: [], error: null };
      }

      const donationIds = gifts.map((gift) => gift.donation_id);
      const postedGiftIds = gifts.map((gift) => gift.id);

      const [
        linesByDonation,
        postedLinesResult,
        correctionEntriesResult,
        requestsResult,
      ] = await Promise.all([
        loadLineBasedGiftLines(supabaseAdmin, ctx.tenantId, donationIds),
        supabaseAdmin
          .from("posted_gift_lines")
          .select("posted_gift_id")
          .eq("tenant_id", ctx.tenantId)
          .in("posted_gift_id", postedGiftIds),
        supabaseAdmin
          .from("posted_gift_entries")
          .select("posted_gift_id")
          .eq("tenant_id", ctx.tenantId)
          .in("posted_gift_id", postedGiftIds)
          .eq("entry_kind", "correction_delta"),
        supabaseAdmin
          .from("contribution_correction_requests")
          .select("posted_gift_id, requested_by_profile_id, status")
          .eq("tenant_id", ctx.tenantId)
          .in("posted_gift_id", postedGiftIds)
          .in("status", ["decision_pending", "decision_approved"])
          .neq("action_type", "refund"),
      ]);

      if (postedLinesResult.error) {
        return { data: null, error: postedLinesResult.error };
      }

      if (correctionEntriesResult.error) {
        return { data: null, error: correctionEntriesResult.error };
      }

      if (requestsResult.error) {
        return { data: null, error: requestsResult.error };
      }

      const lineCounts = new Map<string, number>();

      for (const row of (postedLinesResult.data ?? []) as Array<{
        posted_gift_id: string;
      }>) {
        lineCounts.set(
          row.posted_gift_id,
          (lineCounts.get(row.posted_gift_id) ?? 0) + 1,
        );
      }

      const requestRows = (requestsResult.data ?? []) as Array<{
        posted_gift_id: string;
        requested_by_profile_id: string | null;
        status: string;
      }>;

      const appliedPostedGiftIds = new Set([
        ...(
          (correctionEntriesResult.data ?? []) as Array<{
            posted_gift_id: string;
          }>
        ).map((row) => row.posted_gift_id),
        ...requestRows
          .filter((row) => row.status === "decision_approved")
          .map((row) => row.posted_gift_id),
      ]);

      const pendingPostedGiftIds = new Set(
        requestRows
          .filter(
            (row) =>
              row.status === "decision_pending" &&
              (approver ||
                (requester && row.requested_by_profile_id === ctx.userId)),
          )
          .map((row) => row.posted_gift_id),
      );

      return {
        data: gifts.map((gift) => ({
          donation_id: gift.donation_id,
          correction_state: pendingPostedGiftIds.has(gift.id)
            ? "pending"
            : appliedPostedGiftIds.has(gift.id)
              ? "applied"
              : "none",
          line_count: lineCounts.get(gift.id) ?? 0,
          lines: (linesByDonation.get(gift.donation_id) ?? []).map(
            ({ donation_id: _donationId, ...rest }) => rest,
          ),
        })),
        error: null,
      };
    },
  };
}

function requireAdminSupabase() {
  const { client, error } = getAdminClient();

  if (!client) {
    throw new Error(error || "Admin client unavailable");
  }

  return client;
}

export async function GET(request: NextRequest) {
  try {
    const supabaseAdmin = requireAdminSupabase();
    const auth = await getAuthContext(request);
    requireCapability(auth, "admin.gifts.manage");
    const ctx = auth as AuthenticatedContext;

    const params = parseAdminContributionsParams(
      new URL(request.url).searchParams,
    );

    const scope = requestScopeOf(ctx);

    const postedClient: PostedContributionRowsClient =
      scope && requestCarriesSupabaseSession(request)
        ? asPostedContributionRowsClient(
            await createRequestSessionClient(request, scope),
          )
        : scope && isE2EAuthBypassEnabled()
          ? createLocalE2EPostedRowsClient(supabaseAdmin, ctx)
          : UNAVAILABLE_POSTED_ROWS_CLIENT;

    const result = await listAdminContributions(
      supabaseAdmin,
      ctx.tenantId,
      params,
      { postedClient },
    );

    return NextResponse.json(result satisfies AdminContributionsListAnswer);
  } catch (error) {
    return toErrorResponse(error, "Failed to load contributions.");
  }
}
