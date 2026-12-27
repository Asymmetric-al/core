// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

import { afterEach, assert, expect, test, vi } from "vitest";

import { HistoryTransactionsCard } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";
import type { Transaction } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/types";
import { getDemoDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/demo-snapshot";
import { toDonorHistoryTransaction } from "../../../../packages/database/collections/donor-history";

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

test("shows the actual transaction identity, formatted amount/date and status in narrow history", async () => {
  installMobileMedia();
  render(<HistoryTransactionsCard filteredTransactions={transactions} />);
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Giving history" })).toBeNull(),
  );

  expect(screen.getByText("Field Team 1")).toBeTruthy();
  expect(screen.getAllByText("Nairobi Water Wells")).toHaveLength(2);
  expect(screen.getByText("No designation")).toBeTruthy();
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
  expect(screen.getAllByText("No fund")).toHaveLength(2);
  expect(screen.queryByText(/^General (support|fund)$/)).toBeNull();
  expect(screen.getAllByText("Payment")).toHaveLength(3);
  expect(screen.queryByText(/^Page \d+ of \d+$/)).toBeNull();
});

// WP2b, AL-2675: the receipt route is the app's own API, so the control
// downloads it through the own-API wrapper (a link would be a page load with
// no tenant header). Where this read the link's href and `download`
// attribute, it now reads the address the click downloads.
test("keeps the receipt link bound to its paid gift and offers none for a processing gift", async () => {
  installMobileMedia();
  render(<HistoryTransactionsCard filteredTransactions={transactions} />);

  const receipt = await screen.findByRole("button", {
    name: /^Download receipt for Field Team 1, /,
  });

  const transport = vi.fn<
    (path: string, init: RequestInit) => Promise<Response>
  >(async () => new Response("receipt"));

  vi.stubGlobal("fetch", transport);
  const clicked = vi.fn<(fileName: string) => void>();

  const record = (event: MouseEvent) => {
    const link = event.target;

    if (link instanceof HTMLAnchorElement && link.href === "blob:receipt") {
      event.preventDefault();
      clicked(link.download);
    }
  };

  document.addEventListener("click", record);
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL() {
        return "blob:receipt";
      }
      static override revokeObjectURL = revoke;
    },
  );
  vi.useFakeTimers();

  try {
    receipt.focus();
    expect(document.activeElement).toBe(receipt);
    const activate = vi.fn((event: Event) => event.preventDefault());
    receipt.addEventListener("click", activate);
    fireEvent.click(receipt);
    expect(activate).toHaveBeenCalledOnce();
    const transaction = transactions[0];
    assert.isDefined(transaction);
    expect(transport).toHaveBeenCalledWith(
      `/api/donor/receipt-files/${transaction.id}`,
      {
        credentials: "same-origin",
        headers: new Headers(),
        cache: "no-store",
        signal: undefined,
      },
    );
    await vi.waitFor(() =>
      expect(clicked).toHaveBeenCalledExactlyOnceWith("download"),
    );
    vi.advanceTimersByTime(60_000);
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:receipt");
  } finally {
    document.removeEventListener("click", record);
    vi.useRealTimers();
  }

  expect(
    screen.queryByRole("button", {
      name: /^Download receipt for No designation, /,
    }),
  ).toBeNull();

  // Statements live with the year summary, not on each gift.
  expect(screen.queryByRole("button", { name: "Open actions" })).toBeNull();
});

test("shows the receipt state on a phone for gifts awaiting review and reversed gifts", async () => {
  installMobileMedia();
  const [first, second] = transactions;
  assert.isDefined(first);
  assert.isDefined(second);
  render(
    <HistoryTransactionsCard
      filteredTransactions={[
        { ...first, status: "Received" },
        { ...second, status: "Reversed" },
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

test("says a year has no gifts yet instead of blaming filters that aren't set", () => {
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
