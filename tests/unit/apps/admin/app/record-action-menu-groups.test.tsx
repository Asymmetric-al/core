// @vitest-environment jsdom

import { toast } from "sonner";
import {
  dataGridFeatures,
  useTable,
} from "@asym/ui/components/data-grid-panel";
import type { DataGridColumnDef } from "@asym/ui/components/data-grid-panel";
import { flexRender } from "@asym/ui/components/shadcn/data-table/tanstack";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getContributionColumns } from "../../../../../apps/admin/app/(app)/contributions/columns";
import { getCrmColumns } from "../../../../../apps/admin/app/(app)/crm/columns";
import type { ContributionGridRow } from "@asym/api/admin/contributions/types";
import type { CrmGridRow } from "@asym/database/types";

afterEach(cleanup);

function ActionCell<TData extends ContributionGridRow | CrmGridRow>({
  columns,
  record,
}: {
  columns: DataGridColumnDef<TData>[];
  record: TData;
}) {
  const table = useTable({
    features: dataGridFeatures,
    data: [record],
    columns,
  });

  const cell = table
    .getRowModel()
    .rows[0]?.getAllCells()
    .find((candidate) => candidate.column.id === "actions");

  return cell
    ? flexRender(cell.column.columnDef.cell, cell.getContext())
    : null;
}

const crmRecord: CrmGridRow = {
  id: "record-1",
  recordType: "individual",
  displayName: "Ada Lovelace",
  title: null,
  primaryOrganization: null,
  primaryContactLine: null,
  location: null,
  lifecycleStatus: "active",
  lastGiftAt: null,
  lifetimeGiving: 0,
  fundsGivenToSummary: null,
  lastTouchAt: null,
  nextTaskSummary: null,
  portalAccessLabel: "none",
  linkedAuthUserId: null,
  tags: [],
  assignedMissionaryName: null,
  avatarUrl: null,
  email: null,
  phone: null,
  notesPreview: null,
  createdAt: "2026-05-01T00:00:00.000Z",
  updatedAt: "2026-05-01T00:00:00.000Z",
};

const contribution: ContributionGridRow = {
  shared: {
    donationId: "donation-1",
    amountCents: 10_000,
    currencyCode: "USD",
    giftDate: "2026-05-30T00:00:00.000Z",
    donorId: "donor-1",
    donorName: "Ada Lovelace",
    designationSummary: {
      fundId: "fund-1",
      fundName: "General Fund",
      missionaryId: null,
      missionaryName: null,
      lineCount: 1,
    },
    paymentStatus: "completed",
    receiptStatus: "pending",
    crmPostStatus: null,
    refundState: "none",
    refundedAmountCents: 0,
    correctionState: "none",
    recurringLinkState: "none",
  },
  id: "donation-1",
  donorId: "donor-1",
  donorName: "Ada Lovelace",
  donorEmail: "ada@example.test",
  donorAvatar: null,
  donorType: null,
  donorPhone: null,
  donorLocation: null,
  organizationName: null,
  amount: 10_000,
  amountGross: 10_000,
  amountNet: null,
  amountFee: null,
  amountTaxDeductible: null,
  currency: "USD",
  date: "2026-05-30T00:00:00.000Z",
  contributionDate: "2026-05-30T00:00:00.000Z",
  createdAt: "2026-05-30T00:00:00.000Z",
  updatedAt: "2026-05-30T00:00:00.000Z",
  settlementDate: null,
  depositDate: null,
  status: "completed",
  subStatus: null,
  type: "One-time",
  paymentMethod: "Credit Card",
  source: "Online",
  fundId: "fund-1",
  fundCode: "GENERAL",
  fundName: "General Fund",
  missionaryId: null,
  missionaryName: null,
  campaignId: null,
  receiptStatus: "pending",
  receiptSent: false,
  receiptSentAt: null,
  stagedGiftId: null,
  stagedGiftStatus: null,
  stagedGiftReviewReason: null,
  crmPostStatus: null,
  annualStatementEligible: true,
  entryMethod: "api",
  reconciliationStatus: "unreconciled",
  transactionId: "transaction-1",
  externalTransactionId: null,
  processorTransactionId: "transaction-1",
  notes: null,
  notesPreview: null,
  isAnonymous: false,
  giverWithheld: false,
};

describe("record action menu groups", () => {
  it.each([null, "ada@example.test"])(
    "keeps CRM details in the labelled Actions group when email is %s",
    async (email) => {
      const record = { ...crmRecord, email };
      const onViewRecord = vi.fn<() => void>();
      render(
        <ActionCell
          columns={getCrmColumns({ onViewRecord, tagOptions: [] })}
          record={record}
        />,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "CRM actions for Ada Lovelace" }),
      );
      const group = await screen.findByRole("group", { name: "Actions" });

      const details = within(group).getByRole("menuitem", {
        name: "Open details",
      });

      expect(within(group).getAllByRole("menuitem")).toHaveLength(
        email ? 2 : 1,
      );
      expect(
        Boolean(within(group).queryByRole("menuitem", { name: "Copy email" })),
      ).toBe(Boolean(email));
      fireEvent.click(details);
      expect(onViewRecord).toHaveBeenCalledExactlyOnceWith(record);
    },
  );

  it("names each gift's menu by its amount, donor and date, not the donor alone", () => {
    render(
      <>
        <ActionCell
          columns={getContributionColumns({
            onViewContribution: vi.fn<() => void>(),
          })}
          record={contribution}
        />
        <ActionCell
          columns={getContributionColumns({
            onViewContribution: vi.fn<() => void>(),
          })}
          record={{
            ...contribution,
            id: "contribution-2",
            shared: {
              ...contribution.shared,
              amountCents: 2500,
              giftDate: "2026-04-15T12:00:00.000Z",
            },
            date: "2026-04-15T12:00:00.000Z",
          }}
        />
      </>,
    );

    // A recurring donor's gifts must not share one name.
    const names = screen
      .getAllByRole("button", { name: /^Contribution actions for/ })
      .map((button) => button.getAttribute("aria-label"));

    expect(names).toEqual([
      expect.stringMatching(
        /^Contribution actions for \$100\.00 from Ada Lovelace on May \d{1,2}, 2026$/,
      ),
      "Contribution actions for $25.00 from Ada Lovelace on Apr 15, 2026",
    ]);
  });

  it("includes both contribution actions in the labelled group", async () => {
    const onViewContribution = vi.fn<() => void>();
    render(
      <ActionCell
        columns={getContributionColumns({ onViewContribution })}
        record={contribution}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: /^Contribution actions for \$100\.00 from Ada Lovelace on /,
      }),
    );
    const group = await screen.findByRole("group", { name: "Actions" });
    // View details first, then the shareable link, then the processor ID.
    expect(
      within(group)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["View details", "Copy link", "Copy transaction ID"]);
    fireEvent.click(
      within(group).getByRole("menuitem", { name: "View details" }),
    );
    expect(onViewContribution).toHaveBeenCalledExactlyOnceWith(contribution);
  });

  it("copies the canonical contribution link", async () => {
    const toastStart = toast.getHistory().length;
    const notificationId: unknown = expect.any(Number);
    const writeText = vi.fn().mockResolvedValue(undefined);
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    try {
      render(
        <ActionCell
          columns={getContributionColumns({
            onViewContribution: vi.fn<() => void>(),
          })}
          record={contribution}
        />,
      );
      fireEvent.click(
        screen.getByRole("button", {
          name: /^Contribution actions for \$100\.00 from Ada Lovelace on /,
        }),
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Copy link" }),
      );
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/contributions/${contribution.id}`,
      );
      await vi.waitFor(() =>
        expect(toast.getHistory().slice(toastStart)).toContainEqual({
          type: "success",
          title: "Contribution link copied",
          dismissible: true,
          id: notificationId,
        }),
      );
    } finally {
      if (clipboard) {
        Object.defineProperty(navigator, "clipboard", clipboard);
      } else {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    }
  });

  it("offers no ID copy for a gift without its own processor ID", async () => {
    render(
      <ActionCell
        columns={getContributionColumns({
          onViewContribution: vi.fn<() => void>(),
        })}
        record={{ ...contribution, transactionId: null }}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: /^Contribution actions for \$100\.00 from Ada Lovelace on /,
      }),
    );
    const group = await screen.findByRole("group", { name: "Actions" });
    // The link already shares the gift; an internal ID is not a
    // transaction ID.
    expect(
      within(group)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["View details", "Copy link"]);
  });

  it("says when the transaction ID could not be copied, instead of doing nothing", async () => {
    const toastStart = toast.getHistory().length;
    const notificationId: unknown = expect.any(Number);
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });

    try {
      render(
        <ActionCell
          columns={getContributionColumns({
            onViewContribution: vi.fn<() => void>(),
          })}
          record={contribution}
        />,
      );
      fireEvent.click(
        screen.getByRole("button", {
          name: /^Contribution actions for \$100\.00 from Ada Lovelace on /,
        }),
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Copy transaction ID" }),
      );
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "error",
        title: "Could not copy to clipboard",
        dismissible: true,
        id: notificationId,
      });
    } finally {
      if (clipboard) {
        Object.defineProperty(navigator, "clipboard", clipboard);
      } else {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    }
  });
});
