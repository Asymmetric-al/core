import { NextResponse } from "next/server";

import { giftWorker } from "./select";
import { loadPortalFieldPolicy, projectPortalRow } from "../projection/portal";
import { ApiHttpError, logApiError } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

const SQL_INT_MAX = 2_147_483_647;

const DONOR_DONATION_FIELDS = [
  "amount",
  "refund_amount",
  "currency",
  "status",
  "donation_type",
  "payment_method",
  "is_recurring",
  "recurring_interval",
  "gift_date",
  "processed_at",
  "completed_at",
  "failed_at",
  "refunded_at",
  "is_anonymous",
] as const;

const DONOR_MISSIONARY_FIELDS = [
  "mission_field",
  "funding_goal",
  "current_funding",
] as const;

type DonationRpcRow = Record<string, unknown> & {
  id: string;
  tenant_id: string;
  donor_id?: string | null;
  missionary_id?: string | null;
  fund_id?: string | null;
  status?: string | null;
  intake_format?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  donor?: unknown;
  missionary?: Record<string, unknown> | null;
};

type DonorDonationsClient = {
  rpc(
    fn: "donor_own_donations",
    args: { p_limit: number; p_offset: number },
  ): PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
};

function parseLimit(value: string | null, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);

  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }

  return Math.min(parsed, SQL_INT_MAX);
}

function parseOffset(value: string | null): number {
  if (value === null || value.trim() === "") {
    return 0;
  }

  const trimmed = value.trim();

  if (!/^-?\d+$/.test(trimmed)) {
    throw new ApiHttpError(400, "Invalid offset");
  }

  const parsed = Number(trimmed);

  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > SQL_INT_MAX) {
    throw new ApiHttpError(400, "Invalid offset");
  }

  return parsed;
}

export const GET = withOperation(
  async ({ sessionClient, auth, request }) => {
    const { searchParams } = new URL(request.url);
    const limit = parseLimit(searchParams.get("limit"), 20);
    const offset = parseOffset(searchParams.get("offset"));

    const rpcClient = sessionClient as unknown as DonorDonationsClient;

    const [donationsRes, donationPolicies, missionaryPolicies] =
      await Promise.all([
        rpcClient.rpc("donor_own_donations", {
          p_limit: limit,
          p_offset: offset,
        }),
        auth.assignment
          ? loadPortalFieldPolicy(sessionClient, "donor", "donations")
          : Promise.resolve(null),
        auth.assignment
          ? loadPortalFieldPolicy(sessionClient, "donor", "missionaries")
          : Promise.resolve(null),
      ]);

    if (donationsRes.error) {
      if (donationsRes.error.code === "21000") {
        return NextResponse.json(
          { error: "Multiple donor records for this account" },
          { status: 409 },
        );
      }

      if (donationsRes.error.code === "42501") {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }

      logApiError("donations.list", donationsRes.error);

      return NextResponse.json(
        { error: "Failed to load donations" },
        { status: 500 },
      );
    }

    const rawRows = Array.isArray(donationsRes.data)
      ? (donationsRes.data as DonationRpcRow[])
      : [];

    const donations = rawRows.map((donation) => {
      let projectedDonation: Record<string, unknown> = donation;

      if (auth.assignment && donationPolicies) {
        const allowed = projectPortalRow({
          surface: "donor",
          recordType: "donations",
          purpose: "donor.donations.list",
          policies: donationPolicies,
          assignment: auth.assignment,
          readableFields: DONOR_DONATION_FIELDS,
          row: donation,
        });

        projectedDonation = {
          id: donation.id,
          tenant_id: donation.tenant_id,
          donor_id: donation.donor_id ?? null,
          missionary_id: donation.missionary_id ?? null,
          fund_id: donation.fund_id ?? null,
          intake_format: donation.intake_format ?? null,
          created_at: donation.created_at ?? null,
          updated_at: donation.updated_at ?? null,
          donor: donation.donor ?? null,
          ...allowed,
        };
      }

      let missionary: Record<string, unknown> | null = null;

      if (donation.missionary) {
        const rawWorker = donation.missionary;

        if (auth.assignment && missionaryPolicies) {
          const allowedWorker = projectPortalRow({
            surface: "donor",
            recordType: "missionaries",
            purpose: "donor.donations.list",
            policies: missionaryPolicies,
            assignment: auth.assignment,
            readableFields: DONOR_MISSIONARY_FIELDS,
            row: rawWorker,
          });

          missionary = giftWorker({
            id: rawWorker.id,
            tenant_id: rawWorker.tenant_id,
            worker_public_profile: rawWorker.worker_public_profile ?? null,
            worker_public_name: rawWorker.worker_public_name ?? null,
            created_at: rawWorker.created_at ?? null,
            updated_at: rawWorker.updated_at ?? null,
            profile: rawWorker.profile ?? null,
            ...allowedWorker,
          });
        } else {
          missionary = giftWorker(rawWorker);
        }
      }

      return {
        ...projectedDonation,
        missionary,
      };
    });

    return NextResponse.json(
      { donations },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  },
  { roleClasses: ["donor"] },
);
