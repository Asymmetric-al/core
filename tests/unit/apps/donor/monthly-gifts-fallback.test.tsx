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

const state = vi.hoisted(() => ({
  query: {} as Record<string, unknown>,
  change: vi.fn(),
  fetch: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@asym/database/hooks", () => ({
  useDonorRecurring: () => state.query,
  useMonthlyChange: () => ({ isPending: false, mutateAsync: state.change }),
}));

vi.mock("@asym/database/own-api", () => ({ ownApiFetch: state.fetch }));

vi.mock("sonner", () => ({ toast: { success: state.toast } }));

import { MonthlyGifts } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/recurring-controls";
import { RecurringCommitmentsPanel } from "../../../../apps/admin/app/(app)/contributions/recurring-commitments-panel";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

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

const failedStop = {
  ...gift,
  status: "stop_pending",
  next_date: null,
  stop_failed: true,
};

it("lets the donor confirm another stop request without promising the gift has stopped", async () => {
  state.query = { data: [failedStop] };
  show(false);
  expect(screen.getByText(/payments may continue/i)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry stop" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm stop" }));
  await waitFor(() =>
    expect(state.change).toHaveBeenCalledWith({
      action: "cancel",
      body: { revision: 1, key: expect.any(String) },
    }),
  );
  expect(screen.queryByText(/will stop/i)).toBeNull();
});

it.each([{ ctrl_state: "control_lost" }, { stop_failed: false }])(
  "withholds donor retry when a stop is already pending or control is lost",
  (override) => {
    state.query = { data: [{ ...failedStop, ...override }] };
    show(false);
    expect(screen.queryByRole("button", { name: "Retry stop" })).toBeNull();
  },
);

it("distinguishes a failed amount from the last confirmed amount and offers another request", async () => {
  state.query = { data: [{ ...gift, amount_change: "failed" }] };
  show(false);
  expect(screen.getByText(/amount change failed/i)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Change amount/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "20" } });
  expect(screen.queryByText(/will receive/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Confirm amount" }));
  await waitFor(() =>
    expect(state.change).toHaveBeenCalledWith({
      action: "amount",
      body: {
        revision: 1,
        key: expect.any(String),
        lineId: gift.lines[0]!.line_id,
        cents: 2000,
        fee: 0,
      },
    }),
  );
});

it.each(["pending", "uncertain"])(
  "qualifies the amount while the change is %s and still allows a stop",
  (amount_change) => {
    state.query = { data: [{ ...gift, amount_change }] };
    show(false);
    expect(screen.getByText(/last confirmed/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Change amount/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Stop monthly gift" }),
    ).toBeTruthy();
  },
);

async function openStaff(canCancel: boolean, ctrl_state = "managed") {
  const row = {
    ...failedStop,
    ctrl_state,
    donor_id: null,
    needs_proof: false,
    cases: [],
  };

  state.fetch.mockImplementation(async (_path: string, options?: RequestInit) =>
    options?.method === "POST"
      ? Response.json({
          result: { outcome: "already_stopping", group_id: gift.group_id },
        })
      : Response.json({ commitments: [row], canCancel, canAdopt: false }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecurringCommitmentsPanel />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
  expect(await screen.findByText("Stop failed")).toBeTruthy();
}

it("requires a staff reason to requeue a failed stop and never promises cancellation", async () => {
  await openStaff(true);
  const retry = screen.getByRole("button", { name: "Retry stop" });
  fireEvent.click(retry);
  expect(screen.getByText(/reason of 3 to 500/i)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Reason to cancel"), {
    target: { value: "Donor asked" },
  });
  fireEvent.click(retry);
  await waitFor(() =>
    expect(state.fetch).toHaveBeenCalledWith(
      `/api/admin/recurring/${gift.group_id}/cancel`,
      expect.objectContaining({
        body: JSON.stringify({ reason: "Donor asked", revision: 1 }),
        method: "POST",
        headers: expect.objectContaining({
          "idempotency-key": expect.any(String),
        }),
      }),
    ),
  );
  await waitFor(() =>
    expect(state.toast).toHaveBeenCalledWith(
      expect.stringMatching(/requested/i),
    ),
  );
  expect(state.toast).not.toHaveBeenCalledWith("The monthly gift will stop.");
});

it.each([
  [false, "managed"],
  [true, "control_lost"],
] as const)(
  "keeps failed stops visible without offering unavailable staff actions (%s, %s)",
  async (canCancel, control) => {
    await openStaff(canCancel, control);
    expect(screen.queryByRole("button", { name: "Retry stop" })).toBeNull();
  },
);
