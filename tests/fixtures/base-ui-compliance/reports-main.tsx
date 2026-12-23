import "virtual:base-ui-styles";
import "./analytics-fonts.css";

import React from "react";
import { createRoot } from "react-dom/client";

import { ContributionsMainBody } from "../../../apps/admin/app/(app)/contributions/main-body";
import { ReportsPageView } from "../../../apps/admin/app/(app)/reports/page-client";
import { makeMobileContribution } from "../../unit/apps/admin/app/contribution-mobile-fixture";

import type { AdminCrmReportResponse } from "../../../packages/database/types";

const LONG_FUND =
  "The Very Long Named Fund for Rural Community Health, Clean Water, Schooling and Emergency Relief in the Northern Highlands (2026 appeal)";

const TOTAL_CENTS = 124_754_143;

const gift = makeMobileContribution({
  receiptState: {
    state: "queued",
    factsVersion: 2,
    receiptNumber: 41,
    reason: null,
    attemptedAt: null,
    nextAttemptAt: null,
  },
});

gift.amount = TOTAL_CENTS;

gift.shared.amountCents = TOTAL_CENTS;

gift.shared.designationSummary.missionaryName = "Kofi Mensah";

const report: AdminCrmReportResponse & {
  totals: NonNullable<AdminCrmReportResponse["totals"]>;
} = {
  completeness: { complete: true, donationLimit: 50_000, includedGiftCount: 3 },
  audit: {
    exportRequired: true,
    loggedEvents: ["actor", "tenant", "filters", "rowCount", "timestamp"],
  },
  filters: { dateFrom: null, dateTo: null, search: null },
  rows: [
    [LONG_FUND, 123_846_397],
    ["Unassigned fund", 461_998],
    ["Children’s Education", 445_748],
  ].map(([label, amountCents], index) => ({
    amountCents: Number(amountCents),
    donorCount: 47,
    giftCount: 47,
    id: `fund_${index}`,
    label: String(label),
    lastGiftAt: "2026-12-21T00:00:00.000Z",
    metadata: {},
    status: null,
  })),
  slice: "funds",
  totals: {
    amountCents: TOTAL_CENTS,
    donorCount: 142,
    giftCount: 143,
    rowCount: 3,
  },
};

const gifts =
  new URLSearchParams(location.search).get("surface") === "contributions";

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Fixture root is missing");
}

createRoot(root).render(
  <main className="min-h-svh bg-background p-4 text-foreground">
    {gifts ? (
      <>
        <h1>Contributions</h1>
        <ContributionsMainBody
          data={[gift]}
          isLoading={false}
          onSelectContribution={() => undefined}
        />
      </>
    ) : (
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={report}
      />
    )}
  </main>,
);
