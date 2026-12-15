import { NextResponse } from "next/server";

import type { Json, JsonObject } from "@asym/database/types";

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

type DonationRpcRow = JsonObject & {
  id: string;
  tenant_id: string;
  donor_id?: string | null;
  missionary_id?: string | null;
  fund_id?: string | null;
  status?: string | null;
  intake_format?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  donor?: Json | null;
  missionary?: JsonObject | null;
};

function isJsonObject(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: Json | undefined): value is string {
  return typeof value === "string";
}

function optionalString(value: Json | undefined): string | null {
  return isString(value) ? value : null;
}

function parseDonationRpcRow(value: Json): DonationRpcRow | null {
  if (!isJsonObject(value)) {
    return null;
  }

  if (!isString(value.id) || !isString(value.tenant_id)) {
    return null;
  }

  const missionary = isJsonObject(value.missionary) ? value.missionary : null;

  return {
    ...value,
    id: value.id,
    tenant_id: value.tenant_id,
    donor_id: optionalString(value.donor_id),
    missionary_id: optionalString(value.missionary_id),
    fund_id: optionalString(value.fund_id),
    status: optionalString(value.status),
    intake_format: optionalString(value.intake_format),
    created_at: optionalString(value.created_at),
    updated_at: optionalString(value.updated_at),
    donor: value.donor ?? null,
    missionary,
  };
}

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

    const [donationsRes, donationPolicies, missionaryPolicies] =
      await Promise.all([
        sessionClient.rpc("donor_own_donations", {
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

    const rawRows: DonationRpcRow[] = Array.isArray(donationsRes.data)
      ? donationsRes.data.flatMap((item) => {
          const parsed = parseDonationRpcRow(item);

          return parsed ? [parsed] : [];
        })
      : [];

    const donations = rawRows.map((donation) => {
      let projectedDonation: JsonObject = donation;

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

        const nextDonation: JsonObject = {};

        Object.assign(
          nextDonation,
          {
            id: donation.id,
            tenant_id: donation.tenant_id,
            donor_id: donation.donor_id ?? null,
            missionary_id: donation.missionary_id ?? null,
            fund_id: donation.fund_id ?? null,
            intake_format: donation.intake_format ?? null,
            created_at: donation.created_at ?? null,
            updated_at: donation.updated_at ?? null,
            donor: donation.donor ?? null,
          },
          allowed,
        );

        projectedDonation = nextDonation;
      }

      let missionary: JsonObject | null = null;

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
