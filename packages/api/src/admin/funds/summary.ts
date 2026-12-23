import { z } from "zod";

import {
  FUND_RESTRICTION_CLASSES,
  FUND_VISIBILITIES,
  noStoreJson,
} from "./contract";
import { requireCrmAccess } from "../../crm/auth/access";
import {
  ApiHttpError,
  reportOperationFailure,
  toErrorResponse,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { parseAdminCrmReportParams } from "../crm/reports/query";
import { buildAdminCrmReport } from "../crm/reports/service";

import type {
  OperationContext,
  OperationOptions,
} from "../../shared/with-operation";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type {
  CrmReportRow,
  OrganizationFundSummary,
  OrganizationFundsSummaryResponse,
} from "@asym/database/types";

const activeFundRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  public_visibility: z.enum(FUND_VISIBILITIES),
  restriction_class: z.enum(FUND_RESTRICTION_CLASSES),
  shortcut_rank: z.number().nullable(),
});

type ActiveFundRow = z.infer<typeof activeFundRowSchema>;

const awaitingReviewRowSchema = z
  .object({
    fund_id: z.string(),
    gift_count: z.number().int().positive(),
    amount_cents: z.number().int().nullable(),
    currencies: z.array(z.string()),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    giftCount: row.gift_count,
    amountCents: row.amount_cents,
    currencies: row.currencies,
  }));

type AwaitingReview = NonNullable<OrganizationFundSummary["awaitingReview"]>;

const NOTHING_AWAITING: AwaitingReview = {
  amountCents: 0,
  currencies: [],
  giftCount: 0,
};

function assertRead(error: { message?: string } | null, message: string) {
  if (error) {
    throw new ApiHttpError(500, error.message || message);
  }
}

async function readActiveOrganizationFunds(
  sessionClient: RequestSessionClient,
  tenantId: string,
): Promise<ActiveFundRow[]> {
  const { data, error } = await sessionClient
    .from("funds")
    .select("id, name, public_visibility, restriction_class, shortcut_rank")
    .eq("tenant_id", tenantId)
    .eq("fund_kind", "organization")
    .is("system_purpose", null)
    .eq("is_active", true)
    .order("shortcut_rank", { ascending: true, nullsFirst: false })
    .order("name", { ascending: true });

  assertRead(error, "Failed to load organization funds.");

  return activeFundRowSchema.array().parse(data ?? []);
}

async function readAwaitingReview(
  sessionClient: RequestSessionClient,
  requestId: string,
): Promise<Map<string, AwaitingReview> | null> {
  const { data, error } = await sessionClient.rpc(
    "staff_organization_funds_awaiting_review",
  );

  const rows = awaitingReviewRowSchema.array().safeParse(data);

  if (error || !rows.success) {
    await reportOperationFailure(
      "admin.organization_funds.awaiting_review",
      error ?? rows.error,
      requestId,
      200,
    );

    return null;
  }

  return new Map(rows.data.map(({ fundId, ...review }) => [fundId, review]));
}

export function currenciesOf(metadata: CrmReportRow["metadata"] | undefined) {
  const value = metadata?.currencies;

  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export async function buildOrganizationFundsSummary(input: {
  sessionClient: RequestSessionClient;
  tenantId: string;
  dateFrom: string | null;
  dateTo: string | null;
  requestId: string;
}): Promise<Omit<OrganizationFundsSummaryResponse, "requestId">> {
  const [funds, report, awaiting] = await Promise.all([
    readActiveOrganizationFunds(input.sessionClient, input.tenantId),
    buildAdminCrmReport({
      params: {
        filters: {
          dateFrom: input.dateFrom,
          dateTo: input.dateTo,
          fundKind: "organization",
          search: null,
        },
        slice: "funds",
      },
      sessionClient: input.sessionClient,
      tenantId: input.tenantId,
    }),
    readAwaitingReview(input.sessionClient, input.requestId),
  ]);

  const rows = new Map(report.rows.map((row) => [row.id, row]));

  return {
    completeness: report.completeness,
    filters: { dateFrom: input.dateFrom, dateTo: input.dateTo },
    funds: funds.map((fund): OrganizationFundSummary => {
      const row = rows.get(fund.id);
      const currencies = currenciesOf(row?.metadata);

      return {
        awaitingReview: awaiting && (awaiting.get(fund.id) ?? NOTHING_AWAITING),
        currencies,
        donorCount: row?.donorCount ?? 0,
        giftCount: row?.giftCount ?? 0,
        id: fund.id,
        name: fund.name,
        netGivingCents: currencies.length > 1 ? null : (row?.amountCents ?? 0),
        publicVisibility: fund.public_visibility,
        restrictionClass: fund.restriction_class,
        shortcutRank: fund.shortcut_rank,
      };
    }),
  };
}

export const FUND_SUMMARY_ACCESS = Object.freeze({
  capability: "admin.reports.view",
} satisfies OperationOptions);

export async function readFundSummary({
  auth,
  request,
  requestId,
  sessionClient,
}: OperationContext) {
  const actor = requireCrmAccess(auth, {
    action: "crm.report.read",
    resourceType: "report",
  });

  try {
    const { filters } = parseAdminCrmReportParams(
      new URL(request.url).searchParams,
    );

    const summary = await buildOrganizationFundsSummary({
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
      requestId,
      sessionClient,
      tenantId: actor.tenantId,
    });

    return noStoreJson({ ...summary, requestId });
  } catch (error) {
    return toErrorResponse(
      error,
      "Failed to load organization funds.",
      requestId,
    );
  }
}

export const GET = withOperation(readFundSummary, FUND_SUMMARY_ACCESS);
