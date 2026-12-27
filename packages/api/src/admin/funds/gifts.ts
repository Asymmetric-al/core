import { requireCapability } from "@asym/auth/context";
import { z } from "zod";

import {
  FUND_RESTRICTION_CLASSES,
  UUID_PATTERN,
  noStoreJson,
} from "./contract";
import { requireCrmAccess } from "../../crm/auth/access";
import { ApiHttpError, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import {
  singleCurrencyAmount,
  summarizeCurrencies,
} from "../crm/reports/currency-policy";
import { reportCompleteness, toAmount } from "../crm/reports/service";
import { readStaffReportSnapshot } from "../crm/reports/snapshot";

import type {
  OperationContext,
  OperationOptions,
} from "../../shared/with-operation";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { OrganizationFundGiftsResponse } from "@asym/database/types";

const organizationFundRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  restriction_class: z.enum(FUND_RESTRICTION_CLASSES),
  is_active: z.boolean(),
});

type OrganizationFundRow = z.infer<typeof organizationFundRowSchema>;

function assertRead(error: { message?: string } | null, message: string) {
  if (error) {
    throw new ApiHttpError(500, error.message || message);
  }
}

async function readOrganizationFund(
  sessionClient: RequestSessionClient,
  tenantId: string,
  fundId: string,
): Promise<OrganizationFundRow> {
  const { data, error } = await sessionClient
    .from("funds")
    .select("id, name, restriction_class, is_active")
    .eq("tenant_id", tenantId)
    .eq("id", fundId)
    .eq("fund_kind", "organization")
    .is("system_purpose", null)
    .limit(1);

  assertRead(error, "Failed to load the fund.");
  const [fund] = organizationFundRowSchema.array().parse(data ?? []);

  if (!fund) {
    throw new ApiHttpError(404, "Organization fund not found.");
  }

  return fund;
}

export async function buildOrganizationFundGifts(input: {
  sessionClient: RequestSessionClient;
  tenantId: string;
  fundId: string | null;
}): Promise<Omit<OrganizationFundGiftsResponse, "requestId">> {
  const fund = input.fundId
    ? await readOrganizationFund(
        input.sessionClient,
        input.tenantId,
        input.fundId,
      )
    : null;

  const snapshot = await readStaffReportSnapshot({
    filters: {
      dateFrom: null,
      dateTo: null,
      fundKind: "organization",
      search: null,
    },
    fundId: fund?.id ?? null,
    purpose: "members",
    sessionClient: input.sessionClient,
    slice: "funds",
  });

  if (!snapshot.members) {
    throw new Error("The giving report left out the gifts behind the fund.");
  }

  const {
    donation_ids: donationIds,
    gifts_without_donation: giftsWithoutDonation,
    posted_gift_ids: postedGiftIds,
  } = snapshot.members;

  const completeness = reportCompleteness(snapshot);
  const amounts = snapshot.totals.amounts.map(toAmount);

  return {
    completeness: {
      ...completeness,
      complete:
        completeness.complete && giftsWithoutDonation === postedGiftIds.length,
    },
    currencies: summarizeCurrencies(amounts).currencies.map((code) =>
      code.toLowerCase(),
    ),
    donationIds: [...donationIds, ...postedGiftIds],
    fund: fund
      ? {
          id: fund.id,
          isActive: fund.is_active,
          name: fund.name,
          restrictionClass: fund.restriction_class,
        }
      : null,
    giftCount: snapshot.totals.gift_count,
    netGivingCents: singleCurrencyAmount(amounts),
  };
}

export const FUND_GIFTS_ACCESS = Object.freeze({
  capability: "admin.reports.view",
} satisfies OperationOptions);

export async function readFundGifts({
  auth,
  request,
  requestId,
  sessionClient,
}: OperationContext) {
  try {
    requireCapability(auth, "admin.gifts.manage");

    const actor = requireCrmAccess(auth, {
      action: "crm.report.read",
      resourceType: "report",
    });

    const fundId = new URL(request.url).searchParams.get("fundId");

    if (fundId !== null && !UUID_PATTERN.test(fundId)) {
      throw new ApiHttpError(400, "That fund link isn’t valid.");
    }

    const gifts = await buildOrganizationFundGifts({
      fundId,
      sessionClient,
      tenantId: actor.tenantId,
    });

    return noStoreJson({ ...gifts, requestId });
  } catch (error) {
    return toErrorResponse(
      error,
      "Failed to load the fund’s gifts.",
      requestId,
    );
  }
}

export const GET = withOperation(readFundGifts, FUND_GIFTS_ACCESS);
