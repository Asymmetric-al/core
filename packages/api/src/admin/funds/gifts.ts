import { requireCapability } from "@asym/auth/context";
import { z } from "zod";

import {
  FUND_RESTRICTION_CLASSES,
  UUID_PATTERN,
  noStoreJson,
} from "./contract";
import { currenciesOf } from "./summary";
import { requireCrmAccess } from "../../crm/auth/access";
import { ApiHttpError, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { CRM_LOOKUP_CHUNK_SIZE } from "../crm/member-labels";
import { buildAdminCrmReportGiftSets } from "../crm/reports/service";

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

async function readPostedDonationIds(
  sessionClient: RequestSessionClient,
  tenantId: string,
  postedGiftIds: string[],
): Promise<Map<string, string>> {
  const donationByPostedGift = new Map<string, string>();

  for (
    let start = 0;
    start < postedGiftIds.length;
    start += CRM_LOOKUP_CHUNK_SIZE
  ) {
    const { data, error } = await sessionClient
      .from("posted_gifts")
      .select("id, donation_id")
      .eq("tenant_id", tenantId)
      .in("id", postedGiftIds.slice(start, start + CRM_LOOKUP_CHUNK_SIZE));

    assertRead(error, "Failed to load the posted gifts.");

    for (const row of (data ?? []) as {
      id: string;
      donation_id: string | null;
    }[]) {
      if (row.donation_id) {
        donationByPostedGift.set(row.id, row.donation_id);
      }
    }
  }

  return donationByPostedGift;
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

  const { giftSets, report } = await buildAdminCrmReportGiftSets({
    params: {
      filters: {
        dateFrom: null,
        dateTo: null,
        fundKind: "organization",
        search: null,
      },
      slice: "funds",
    },
    sessionClient: input.sessionClient,
    tenantId: input.tenantId,
  });

  const rows = fund
    ? report.rows.filter((row) => row.id === fund.id)
    : report.rows;

  const giftIds = new Set(
    rows.flatMap((row) => [...(giftSets.byRow.get(row.id) ?? [])]),
  );

  const postedGiftIds = [...giftIds].filter((id) => giftSets.posted.has(id));

  const donationByPostedGift = await readPostedDonationIds(
    input.sessionClient,
    input.tenantId,
    postedGiftIds,
  );

  const donationIds = new Set<string>();

  for (const id of giftIds) {
    const donationId = giftSets.posted.has(id)
      ? donationByPostedGift.get(id)
      : id;

    if (donationId) {
      donationIds.add(donationId);
    }
  }

  const currencies = [
    ...new Set(rows.flatMap((row) => currenciesOf(row.metadata))),
  ].sort();

  const amountCents = rows.reduce((sum, row) => sum + row.amountCents, 0);

  return {
    completeness: {
      ...report.completeness,
      complete:
        report.completeness.complete &&
        postedGiftIds.every((id) => donationByPostedGift.has(id)),
    },
    currencies,
    donationIds: [...donationIds].sort(),
    fund: fund
      ? {
          id: fund.id,
          isActive: fund.is_active,
          name: fund.name,
          restrictionClass: fund.restriction_class,
        }
      : null,
    giftCount: giftIds.size,
    netGivingCents: currencies.length > 1 ? null : amountCents,
  };
}

export const FUND_GIFTS_ACCESS = Object.freeze({
  capability: "admin.reports.view",
} satisfies OperationOptions);

export async function readFundGifts(
  { auth, request, requestId, sessionClient }: OperationContext,
  checkCapability: typeof requireCapability = requireCapability,
) {
  try {
    checkCapability(auth, "admin.gifts.manage");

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

export const GET = withOperation(
  (context) => readFundGifts(context),
  FUND_GIFTS_ACCESS,
);
