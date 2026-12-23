import { NextResponse } from "next/server";

import { listDonorWallet } from "./wallet";
import { ApiHttpError } from "../shared/http-errors";
import { findOwnDonorRecord } from "../shared/queries";
import { withOperation } from "../shared/with-operation";

export const BILLING_UNAVAILABLE = {
  code: "billing_unavailable",
  error:
    "Saved payment methods and billing settings aren't available here yet.",
} as const;

const donorBilling = withOperation(
  async ({ sessionClient, auth, request }) => {
    const lookup = await findOwnDonorRecord(sessionClient, auth).catch(() => {
      throw new ApiHttpError(500, "Internal error");
    });

    if (lookup.status === "none") {
      throw new ApiHttpError(404, "Donor record not found");
    }

    if (lookup.status === "multiple") {
      throw new ApiHttpError(409, "Multiple donor records for this account");
    }

    return request.method === "GET"
      ? NextResponse.json(listDonorWallet())
      : NextResponse.json(BILLING_UNAVAILABLE, { status: 503 });
  },
  { roleClasses: ["donor"] },
);

export const GET = donorBilling;
export const POST = donorBilling;
