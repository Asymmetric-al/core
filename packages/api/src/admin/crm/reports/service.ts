import { singleCurrencyAmount, summarizeCurrencies } from "./currency-policy";
import { reportGroupRevision } from "./report-revision";
import { readStaffReportSnapshot } from "./snapshot";

import type { AdminCrmReportParams } from "./query";
import type { StaffReportSnapshot, StaffReportSnapshotRow } from "./snapshot";
import type { RequestSessionClient } from "../../../shared/request-session-client";
import type {
  AdminCrmReportCompleteness,
  AdminCrmReportResponse,
  CrmReportAmount,
  CrmReportRow,
} from "@asym/database/types";

interface ReportInput {
  sessionClient: RequestSessionClient;
  tenantId: string;
  params: AdminCrmReportParams;
  maxDonations?: number;
}

type GivingReportInput = Omit<ReportInput, "tenantId"> & {
  purpose: "view" | "export";
};

export function toAmount(amount: {
  currency: string | null;
  amount_cents: number;
}): CrmReportAmount {
  return {
    currency: amount.currency?.toUpperCase() ?? null,
    amountCents: amount.amount_cents,
  };
}

function giftDateInstant(date: string): string {
  return `${date}T00:00:00.000Z`;
}

type GivingReportRow = CrmReportRow & Required<Pick<CrmReportRow, "amounts">>;

function toReportRow(row: StaffReportSnapshotRow): GivingReportRow {
  const amounts = row.amounts.map((amount) => ({
    ...toAmount(amount),
    giftCount: amount.gift_count,
    donorCount: amount.donor_count,
    lastGiftAt: giftDateInstant(amount.last_gift_date),
  }));

  const summary = summarizeCurrencies(amounts);

  const money = {
    ...summary,
    currencies: summary.currencies.map((code) => code.toLowerCase()),
  };

  return {
    amountCents: singleCurrencyAmount(amounts),
    amounts,
    donorCount: row.donor_count,
    giftCount: row.gift_count,
    id: row.id,
    label: row.label,
    lastGiftAt: giftDateInstant(row.last_gift_date),
    metadata: row.fund_kind
      ? {
          fundKind: row.fund_kind,
          restrictionClass: row.restriction_class,
          ...money,
        }
      : money,
    status: row.status,
  };
}

export function reportCompleteness({
  completeness,
}: Pick<StaffReportSnapshot, "completeness">): AdminCrmReportCompleteness {
  return {
    complete:
      completeness.within_limit &&
      completeness.unresolved_reference_count === 0,
    withinLimit: completeness.within_limit,
    donationLimit: completeness.gift_limit,
    includedGiftCount: completeness.included_gift_count,
  };
}

function respond(
  params: AdminCrmReportParams,
  rows: CrmReportRow[],
  completeness: AdminCrmReportCompleteness,
  totals: AdminCrmReportResponse["totals"],
): AdminCrmReportResponse {
  return {
    audit: {
      exportRequired: true,
      loggedEvents: ["actor", "tenant", "filters", "rowCount", "timestamp"],
    },
    completeness,
    filters: params.filters,
    rows,
    rowsTruncated: rows.length < totals.rowCount,
    slice: params.slice,
    totals,
  };
}

async function readGivingReport(input: GivingReportInput) {
  const snapshot = await readStaffReportSnapshot({
    filters: input.params.filters,
    giftLimit: input.maxDonations,
    purpose: input.purpose,
    sessionClient: input.sessionClient,
    slice: input.params.slice,
  });

  const amounts = snapshot.totals.amounts.map(toAmount);
  const rows = snapshot.rows.map(toReportRow);

  const report = respond(input.params, rows, reportCompleteness(snapshot), {
    amountCents: singleCurrencyAmount(amounts),
    amounts,
    donorCount: snapshot.totals.donor_count,
    giftCount: snapshot.totals.gift_count,
    rowCount: snapshot.totals.row_count,
    ...summarizeCurrencies(amounts),
  });

  return { report, rows, snapshot };
}

export async function buildAdminCrmReport(
  input: ReportInput,
): Promise<AdminCrmReportResponse> {
  const { report } = await readGivingReport({
    ...input,
    purpose: "view",
  });

  return report;
}

export async function buildAdminCrmExportGroups(input: ReportInput) {
  const { slice } = input.params;

  const { report, rows, snapshot } = await readGivingReport({
    ...input,
    purpose: "export",
  });

  const anonymousIds = new Set(
    snapshot.rows.filter((row) => row.anonymous).map((row) => row.id),
  );

  return {
    slice: report.slice,
    search: slice === "donors" ? input.params.filters.search : null,
    rows: rows.map((row) => {
      const anonymous = anonymousIds.has(row.id);
      const groupId = `${slice}:${row.id}`;

      return {
        anonymous,
        revision: reportGroupRevision({
          tenantId: input.tenantId,
          slice,
          groupId,
          row,
          completeness: report.completeness,
          anonymous,
        }),
        tenant_id: input.tenantId,
        groupId,
        completeness: report.completeness,
        row,
      };
    }),
  };
}
