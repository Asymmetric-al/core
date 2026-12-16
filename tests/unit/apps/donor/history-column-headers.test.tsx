// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";

import type { Transaction } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/types";
import { HistoryTransactionsCard } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: React.PropsWithChildren<{ href: string }>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@asym/database/hooks", () => ({
  useDonorHistoryTransactions: () => ({ data: [], isLoading: false }),
}));

const transactions: Transaction[] = [
  {
    id: "gift-1",
    date: "2026-02-05T12:00:00Z",
    amount: 30,
    recipient: "Jordan Hale",
    fund: null,
    type: "Recurring",
    method: "Card",
    status: "Paid",
  },
];

beforeEach(() => {
  // Desktop: the table, not the phone cards.
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("writes the history column headers in sentence case like the rest of the portal", async () => {
  render(<HistoryTransactionsCard filteredTransactions={transactions} />);
  const headers = await screen.findAllByRole("columnheader");
  const header1 = headers[0];
  assert.isDefined(header1);
  const head = header1.closest("thead");
  assert.isNotNull(head);

  expect(head.querySelector(".uppercase")).toBeNull();
  expect(
    headers
      .map((header) => header.textContent?.trim())
      .filter(
        (text) => text !== undefined && text !== "" && text !== "Receipt",
      ),
  ).toEqual(["Date", "Gift to", "Fund", "Amount", "Payment", "Status"]);
});

test("names the gifts table after the page instead of a generic label", async () => {
  render(<HistoryTransactionsCard filteredTransactions={transactions} />);
  await screen.findAllByRole("columnheader");

  const region = screen.getByRole("region", { name: "Giving history" });
  expect(
    within(region).getByRole("grid", { name: "Giving history" }),
  ).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Data table" })).toBeNull();
});

test("names each sort control by its column and says how it is sorted", async () => {
  render(<HistoryTransactionsCard filteredTransactions={transactions} />);
  await screen.findAllByRole("columnheader");

  const amount = screen.getByRole("button", { name: "Amount" });
  fireEvent.click(amount);
  expect(
    screen.getByRole("button", { name: /^Amount, sorted (de|a)scending$/ }),
  ).toBe(amount);

  const date = screen.getByRole("button", { name: "Date" });
  const cell = date.closest("th");
  assert.isNotNull(cell);
  expect(within(cell).getByText("Date")).toBeTruthy();
});
