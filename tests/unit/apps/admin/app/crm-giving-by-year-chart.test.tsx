// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

import { formatSharedContributionAmount } from "@asym/api/admin/contribution-shared";
import {
  GivingByYearChart,
  givingAxisFormatter,
} from "../../../../../apps/admin/app/(app)/crm/giving-by-year-chart";

import type { CrmDonorDetailResponse } from "@asym/database/types";

const detail: CrmDonorDetailResponse = {
  donor: {
    id: "donor-avery",
    name: "Avery Lopez",
    title: null,
    email: null,
    phone: null,
    primaryOrganization: null,
    location: null,
    status: null,
    kind: null,
    orgType: null,
    detailsWithheld: false,
    hasLogin: false,
    profileId: null,
    ownerAssignmentId: null,
    notesPreview: null,
    tags: [],
    avatarUrl: null,
    createdAt: null,
    updatedAt: null,
  },
  giftHistory: [
    {
      shared: {
        donationId: "gift-2025",
        amountCents: 12_500,
        currencyCode: "USD",
        giftDate: "2025-03-10",
        donorId: "donor-avery",
        donorName: "Avery Lopez",
        designationSummary: {
          fundId: null,
          fundName: "General Fund",
          missionaryId: null,
          missionaryName: null,
          lineCount: 1,
        },
        paymentStatus: "completed",
        receiptStatus: "sent",
        crmPostStatus: null,
        refundState: "none",
        refundedAmountCents: 0,
        correctionState: "none",
        recurringLinkState: "none",
      },
      id: "gift-2025",
      donationId: "gift-2025",
      stagedGiftId: null,
      amountCents: 12_500,
      currencyCode: "USD",
      giftDate: "2025-03-10",
      paymentStatus: "completed",
      receiptStatus: "sent",
      crmPostStatus: null,
      twentyRecordId: null,
      fundId: null,
      fundName: "General Fund",
      missionaryId: null,
      missionaryName: null,
    },
  ],
  giftHistoryTruncated: false,
  timelineActivityTruncated: false,
  timelineCommunicationTruncated: false,
  timeline: [],
  duplicateWarnings: [],
  support: {
    lifetimeGivingCents: 12_500,
    lastGiftAt: "2025-03-10",
    activeRecurringCommitments: 0,
    lapsedCommitments: 0,
    atRiskCommitments: 0,
    byFund: [],
    byMissionary: [],
  },
  privacy: {
    roleGate: "staff",
    restrictedNotesVisible: false,
    missionaryContactDataExposed: false,
  },
  reconciliation: { crmWriteMode: "disabled", platformPaymentTruth: true },
};

const yearRows = () =>
  screen.getAllByRole("rowheader").map((cell) => cell.textContent);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("shows yen at the same scale on the chart axis and in the tooltip", () => {
  expect(givingAxisFormatter("JPY")(10_000)).toBe("¥10K");
  expect(formatSharedContributionAmount(10_000, "JPY")).toBe("¥10,000");
  expect(givingAxisFormatter("USD")(10_000)).toBe("$100");
});

test("moves 'so far' to the new year and adds its row when an open chart crosses into 2027", async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 23, 59) });
  render(<GivingByYearChart detail={detail} isLoading={false} />);
  expect(yearRows()).toEqual(["2025", "2026 (so far)"]);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });

  expect(yearRows()).toEqual(["2025", "2026", "2027 (so far)"]);
  expect(screen.getByRole("row", { name: /2027 \(so far\)/ }).textContent).toBe(
    "2027 (so far)$0.000 gifts",
  );
});

test("renders no year on the server, where the browser's year is not yet known", () => {
  const html = renderToString(
    <GivingByYearChart detail={detail} isLoading={false} />,
  );

  expect(html).not.toContain("so far");
  expect(html).not.toContain("Giving by year");
});
