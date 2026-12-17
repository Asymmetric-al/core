import { z } from "zod";

import {
  FUND_RESTRICTION_CLASSES,
  FUND_VISIBILITIES,
  noStoreJson,
} from "./contract";
import { requireCrmAccess } from "../../crm/auth/access";
import { ApiHttpError, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { CRM_LOOKUP_CHUNK_SIZE } from "../crm/member-labels";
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

const PAGE_SIZE = 1000;

const AWAITING_REVIEW_STATUSES = ["received", "needs_review", "ready_to_post"];

const activeFundRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  public_visibility: z.enum(FUND_VISIBILITIES),
  restriction_class: z.enum(FUND_RESTRICTION_CLASSES),
  shortcut_rank: z.number().nullable(),
});

type ActiveFundRow = z.infer<typeof activeFundRowSchema>;

interface AwaitingTotals {
  giftIds: Set<string>;
  amountCents: number;
  currencies: Set<string>;
}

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
  tenantId: string,
  fundIds: ReadonlySet<string>,
): Promise<Map<string, AwaitingTotals>> {
  const currencyByGift = new Map<string, string | null>();

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await sessionClient
      .from("staged_gifts")
      .select("id, currency")
      .eq("tenant_id", tenantId)
      .eq("intake_format", "line_based")
      .in("status", AWAITING_REVIEW_STATUSES)
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    assertRead(error, "Failed to load gifts awaiting review.");
    const page = (data ?? []) as { id: string; currency: string | null }[];

    for (const gift of page) {
      currencyByGift.set(gift.id, gift.currency?.toLowerCase() ?? null);
    }

    if (page.length === 0) {
      break;
    }
  }

  const byFund = new Map<string, AwaitingTotals>();
  const giftIds = [...currencyByGift.keys()];

  for (let start = 0; start < giftIds.length; start += CRM_LOOKUP_CHUNK_SIZE) {
    const chunk = giftIds.slice(start, start + CRM_LOOKUP_CHUNK_SIZE);

    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await sessionClient
        .from("staged_gift_allocations")
        .select("id, staged_gift_id, fund_id, amount")
        .eq("tenant_id", tenantId)
        .in("staged_gift_id", chunk)
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);

      assertRead(error, "Failed to load allocations awaiting review.");

      const page = (data ?? []) as {
        staged_gift_id: string;
        fund_id: string | null;
        amount: number | string | null;
      }[];

      for (const allocation of page) {
        const cents = Number(allocation.amount ?? 0);

        if (!allocation.fund_id || !fundIds.has(allocation.fund_id)) {
          continue;
        }

        if (!(cents > 0)) {
          continue;
        }

        const totals = byFund.get(allocation.fund_id) ?? {
          amountCents: 0,
          currencies: new Set<string>(),
          giftIds: new Set<string>(),
        };

        totals.amountCents += cents;
        totals.giftIds.add(allocation.staged_gift_id);
        const currency = currencyByGift.get(allocation.staged_gift_id);

        if (currency) {
          totals.currencies.add(currency);
        }

        byFund.set(allocation.fund_id, totals);
      }

      if (page.length === 0) {
        break;
      }
    }
  }

  return byFund;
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
}): Promise<Omit<OrganizationFundsSummaryResponse, "requestId">> {
  const [funds, report] = await Promise.all([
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
  ]);

  const awaiting = await readAwaitingReview(
    input.sessionClient,
    input.tenantId,
    new Set(funds.map((fund) => fund.id)),
  );

  const rows = new Map(report.rows.map((row) => [row.id, row]));

  return {
    completeness: report.completeness,
    filters: { dateFrom: input.dateFrom, dateTo: input.dateTo },
    funds: funds.map((fund): OrganizationFundSummary => {
      const row = rows.get(fund.id);
      const currencies = currenciesOf(row?.metadata);
      const review = awaiting.get(fund.id);
      const reviewCurrencies = [...(review?.currencies ?? [])].sort();

      return {
        awaitingReview: {
          amountCents:
            reviewCurrencies.length > 1 ? null : (review?.amountCents ?? 0),
          currencies: reviewCurrencies,
          giftCount: review?.giftIds.size ?? 0,
        },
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
