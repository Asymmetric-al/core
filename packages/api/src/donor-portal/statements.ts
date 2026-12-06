import { NextResponse, type NextRequest } from "next/server";

import { buildDonorPortalSnapshot } from "./model";
import { runDonorPortalOperation } from "./route-helpers";
import {
  getOwnedStatementDonations,
  resolveDonorPortalContext,
} from "./service";
import { formatMoney, isSupportedCurrency } from "../money";
import { ApiHttpError } from "../shared/http-errors";

const MIN_STATEMENT_YEAR = 2000;
const MAX_STATEMENT_YEAR_OFFSET = 1;

function displayAmount(minorUnits: number, currency: string): string {
  if (!Number.isSafeInteger(minorUnits) || !isSupportedCurrency(currency)) {
    return "Amount unavailable";
  }
  return formatMoney(minorUnits, currency, "en-US");
}

function parseStatementYear(value: string): number {
  const year = Number(value);
  const maxYear = new Date().getUTCFullYear() + MAX_STATEMENT_YEAR_OFFSET;
  if (!Number.isInteger(year) || year < MIN_STATEMENT_YEAR || year > maxYear) {
    throw new ApiHttpError(400, "Invalid statement year");
  }
  return year;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ year: string }> },
) {
  const { year: yearParam } = await params;

  return runDonorPortalOperation(request, async ({ supabaseAdmin, auth }) => {
    const year = parseStatementYear(yearParam);
    const { profile, donor } = await resolveDonorPortalContext(
      supabaseAdmin,
      auth.profileId,
      auth.tenantId,
    );
    const rows = await getOwnedStatementDonations({
      supabaseAdmin,
      donorId: donor.id,
      tenantId: auth.tenantId,
      year,
    });
    const portal = buildDonorPortalSnapshot({
      profile,
      donor,
      donations: rows,
      pledges: [],
      feedPreferences: null,
    });
    const totals = new Map<string, { gross: number; refunded: number }>();
    const giftLines = portal.donations.map((donation) => {
      const currency = donation.currency;
      const total = totals.get(currency) ?? { gross: 0, refunded: 0 };
      total.gross += donation.amountCents;
      total.refunded += donation.refundedAmountCents;
      totals.set(currency, total);
      return [
        new Date(donation.date).toLocaleDateString("en-US", {
          timeZone: "UTC",
        }),
        donation.id,
        donation.designation.name,
        currency,
        displayAmount(donation.amountCents, currency),
        displayAmount(donation.refundedAmountCents, currency),
      ].join("\t");
    });
    const totalsLines = [...totals.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, total]) =>
        [
          currency,
          displayAmount(total.gross, currency),
          displayAmount(total.refunded, currency),
        ].join("\t"),
      );

    const text = [
      `${year} Giving activity`,
      "Personal activity export of the settled gifts listed below.",
      "",
      `Donor: ${portal.profile.displayName}`,
      portal.profile.email ? `Email: ${portal.profile.email}` : null,
      `Gift count: ${portal.donations.length}`,
      "",
      "Currency\tOriginal gifts\tConfirmed refunds",
      ...totalsLines,
      "",
      "Gift date\tGift ID\tDesignation\tCurrency\tOriginal amount\tConfirmed refund",
      ...giftLines,
    ]
      .filter((line): line is string => line !== null)
      .join("\n");

    return new NextResponse(`${text}\n`, {
      headers: {
        "cache-control": "private, no-store",
        "content-disposition": `attachment; filename="giving-statement-${year}.txt"`,
        "content-type": "text/plain; charset=utf-8",
        "x-content-type-options": "nosniff",
      },
    });
  });
}
