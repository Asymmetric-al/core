import {
  ScopeRefusedError,
  getAuthContext,
  hasContextRoleClass,
  requestScopeOf,
} from "@asym/auth/context";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { incompleteActivity, loadAnnualActivity } from "./annual-activity";
import { PROCESSING_FEE_NAME } from "../donate/fee-policy";
import { formatMoney } from "../money";
import { ApiHttpError, toErrorResponse } from "../shared/http-errors";
import { createRequestSessionClient } from "../shared/request-session-client";

const sourceNames = {
  legacy: "",
  posted: "Posted gift",
  import: "Imported",
  previous_system: "Imported · Recorded in previous system",
};

function field(value: string) {
  return value.replaceAll(/[\t\r\n]+/g, " ");
}

type ActivityGift = Awaited<
  ReturnType<typeof loadAnnualActivity>
>["gifts"][number];

function designationText(gift: ActivityGift) {
  const parts = (gift.purposes ?? []).map(({ name, gross }) => ({
    name,
    gross,
  }));

  const feeCover = gift.fee_cover ?? 0;

  if (feeCover > 0) {
    parts.push({ name: PROCESSING_FEE_NAME, gross: feeCover });
  }

  const total = parts.reduce((sum, part) => sum + part.gross, 0);

  if (parts.length === 0 || total !== gift.gross) {
    return gift.designation;
  }

  return parts
    .map(
      ({ name, gross }) =>
        `${name} ${formatMoney(gross, gift.currency, "en-US")}`,
    )
    .join("; ");
}

async function downloadActivity(
  request: NextRequest,
  params: Promise<{ year: string }>,
  readAuth: typeof getAuthContext,
) {
  try {
    const auth = await readAuth(request);

    if (auth.scopeRefused) {
      throw new ScopeRefusedError(auth.assignmentDenial);
    }

    if (!auth.userId) {
      throw new ApiHttpError(401, "Sign in to download giving activity.");
    }

    const scope = requestScopeOf(auth);

    if (!scope || !auth.profileId || !hasContextRoleClass(auth, "donor")) {
      throw new ApiHttpError(404, "Giving activity not found.");
    }

    const year = Number((await params).year);

    if (
      !Number.isInteger(year) ||
      year < 2000 ||
      year > new Date().getUTCFullYear() + 1
    ) {
      throw new ApiHttpError(400, "Invalid statement year");
    }

    const activity = await loadAnnualActivity(
      await createRequestSessionClient(request, scope),
      year,
    );

    const totals = new Map<string, { gross: number; refunded: number }>();

    const gifts = activity.gifts.map((row) => {
      const total = totals.get(row.currency) ?? { gross: 0, refunded: 0 };
      total.gross += row.gross;
      total.refunded += row.refunded;

      if (
        !Number.isSafeInteger(total.gross) ||
        !Number.isSafeInteger(total.refunded)
      ) {
        throw incompleteActivity();
      }

      totals.set(row.currency, total);

      return [
        row.date,
        row.id,
        field(designationText(row)),
        row.currency,
        formatMoney(row.gross, row.currency, "en-US"),
        formatMoney(row.refunded, row.currency, "en-US"),
        sourceNames[row.source],
      ].join("\t");
    });

    const text = [
      `${year} Giving activity`,
      "Personal activity export of the settled gifts listed below.",
      "Not an official statement.",
      "",
      `Donor: ${field(activity.name)}`,
      ...(activity.email ? [`Email: ${field(activity.email)}`] : []),
      `Gift count: ${gifts.length}`,
      "",
      "Currency\tOriginal gifts\tConfirmed refunds",
      ...[...totals]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, total]) =>
          [
            currency,
            formatMoney(total.gross, currency, "en-US"),
            formatMoney(total.refunded, currency, "en-US"),
          ].join("\t"),
        ),
      "",
      "Gift date\tGift ID\tDesignation\tCurrency\tOriginal amount\tConfirmed refund\tSource",
      ...gifts,
      "",
    ].join("\n");

    return new NextResponse(text, {
      headers: {
        "content-disposition": `attachment; filename="giving-statement-${year}.txt"`,
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    return toErrorResponse(error, "Unable to download giving activity.");
  }
}

export function createStatementGetHandler(readAuth = getAuthContext) {
  return (
    request: NextRequest,
    { params }: { params: Promise<{ year: string }> },
  ) => downloadActivity(request, params, readAuth);
}

export const GET = createStatementGetHandler();
