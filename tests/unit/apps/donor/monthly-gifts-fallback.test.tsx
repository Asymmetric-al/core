// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  query: {} as Record<string, unknown>,
}));

vi.mock("@asym/database/hooks", () => ({
  useDonorRecurring: () => state.query,
  useMonthlyChange: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

import { MonthlyGifts } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/recurring-controls";

const gift = {
  group_id: "6f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a10",
  status: "active",
  revision: 1,
  ctrl_state: "managed",
  amount_cents: 2500,
  currency: "usd",
  lines: [
    {
      line_id: "0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e",
      label: "General fund",
      amount_cents: 2500,
      is_fee_cover: false,
    },
  ],
  giving_tz: "UTC",
  anchor_date: "2026-11-05",
  next_date: "2027-01-05",
  invoice_status: "paid",
  cover_fees: false,
  pm_brand: "visa",
  pm_last4: "4242",
  pm_exp_month: 5,
  pm_exp_year: 2031,
};

function show(hasLegacy: boolean) {
  render(
    <MonthlyGifts donorId="donor" hasLegacy={hasLegacy}>
      <p>Earlier page</p>
    </MonthlyGifts>,
  );
}

afterEach(() => {
  cleanup();
  state.query = {};
});

it("keeps the existing page while monthly gifts load", () => {
  state.query = { isPending: true, isError: false };
  show(false);
  expect(screen.getByText("Earlier page")).toBeTruthy();
});

it("keeps the existing page above the load error when monthly gifts fail", () => {
  state.query = { isPending: false, isError: true, refetch: vi.fn() };
  show(false);
  const page = screen.getByText("Earlier page");
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toBe("We couldn’t load monthly gifts.");
  expect(
    page.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("shows monthly gifts in place of an empty earlier list", () => {
  state.query = { isPending: false, isError: false, data: [gift] };
  show(false);
  expect(screen.getByText("$25.00 a month")).toBeTruthy();
  expect(screen.queryByText("Earlier page")).toBeNull();
});
