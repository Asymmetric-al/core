// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { afterEach, expect, it, vi } from "vitest";

import { HistoryTransactionsCard } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";
import type { Transaction } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/types";
import { getDemoDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/demo-snapshot";
import { toDonorHistoryTransaction } from "../../../../packages/database/collections/donor-history";

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children?: React.ReactNode;
    href: string;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@asym/database/hooks", () => ({
  useDonorHistoryTransactions: () => ({ data: [], isLoading: false }),
}));

const { ownApiDownloadMock } = vi.hoisted(() => ({
  ownApiDownloadMock: vi.fn(async () => undefined),
}));

vi.mock("@asym/database/own-api", () => ({
  ownApiDownload: ownApiDownloadMock,
  ownApiFetch: vi.fn(),
}));

const transactions: Transaction[] = getDemoDonorPortalSnapshot(
  "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a",
)
  .donations.map(toDonorHistoryTransaction)
  .map((tx) =>
    tx.status === "Paid"
      ? {
          ...tx,
          receiptFile: {
            state: "ready" as const,
            url: `/api/donor/receipt-files/${tx.id}`,
          },
        }
      : tx,
  );

function installMobileMedia() {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query === "(max-width: 1279px)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows the actual transaction identity, formatted amount/date and status in narrow history", async () => {
  installMobileMedia();
  render(<HistoryTransactionsCard filteredTransactions={transactions} />);
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Giving history" })).toBeNull(),
  );

  expect(screen.getByText("Field Team 1")).toBeTruthy();
  expect(screen.getByText("Nairobi Water Wells")).toBeTruthy();
  expect(screen.getByText("General fund")).toBeTruthy();
  expect(screen.getByText("$125.00")).toBeTruthy();
  expect(screen.getByText("$250.00")).toBeTruthy();
  expect(screen.getByText("$100.00")).toBeTruthy();
  expect(screen.getByText("Jun 15, 2026")).toBeTruthy();
  expect(screen.getByText("Apr 22, 2026")).toBeTruthy();
  expect(screen.getByText("Feb 10, 2026")).toBeTruthy();
  expect(screen.getAllByText("Paid")).toHaveLength(2);
  expect(screen.getByText("Processing")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Monthly gift" })).toBeTruthy();
  expect(screen.getAllByText("One-time gift")).toHaveLength(2);
  expect(screen.getAllByText("General support")).toHaveLength(3);
  expect(screen.getAllByText("Payment")).toHaveLength(3);
  expect(screen.getByText("Page 1 of 1")).toBeTruthy();
});

// WP2b, AL-2675: the receipt route is the app's own API, so the control
// downloads it through the own-API wrapper (a link would be a page load with
// no tenant header). Where this read the link's href and `download`
// attribute, it now reads the address the click downloads.
it("keeps the receipt link bound to its paid gift and offers none for a processing gift", async () => {
  installMobileMedia();
  render(<HistoryTransactionsCard filteredTransactions={transactions} />);

  const receipt = await screen.findByRole("button", {
    name: /^Download receipt for Field Team 1, /,
  });

  receipt.focus();
  expect(document.activeElement).toBe(receipt);
  const activate = vi.fn((event: Event) => event.preventDefault());
  receipt.addEventListener("click", activate);
  fireEvent.click(receipt);
  expect(activate).toHaveBeenCalledOnce();
  expect(ownApiDownloadMock).toHaveBeenCalledWith(
    `/api/donor/receipt-files/${transactions[0]!.id}`,
    {},
  );
  expect(
    screen.queryByRole("button", {
      name: /^Download receipt for General fund, /,
    }),
  ).toBeNull();

  // Statements live with the year summary, not on each gift.
  expect(screen.queryByRole("button", { name: "Open actions" })).toBeNull();
});

it("shows the receipt state on a phone for gifts awaiting review and reversed gifts", async () => {
  installMobileMedia();
  const [first, second] = transactions;
  render(
    <HistoryTransactionsCard
      filteredTransactions={[
        { ...first!, status: "Received" },
        { ...second!, status: "Reversed" },
      ]}
    />,
  );
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Giving history" })).toBeNull(),
  );
  expect(screen.getByText("Received · awaiting review")).toBeTruthy();
  expect(screen.getByText("No receipt due")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Download/ })).toBeNull();
});

it("says a year has no gifts yet instead of blaming filters that aren't set", () => {
  installMobileMedia();

  const view = render(
    <HistoryTransactionsCard
      filteredTransactions={[]}
      filtersActive={false}
      year="2027"
    />,
  );

  expect(screen.getByRole("status").textContent).toContain(
    "No gifts in 2027 yet",
  );
  expect(screen.queryByText(/clear the filters/)).toBeNull();

  view.rerender(
    <HistoryTransactionsCard
      filteredTransactions={[]}
      filtersActive
      year="2027"
    />,
  );
  expect(screen.getByRole("status").textContent).toContain("No gifts match");
});
