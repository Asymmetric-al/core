// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { afterEach, expect, test, vi } from "vitest";

import { MonthlyGifts } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/recurring-controls";
import { useDonorRecurring } from "../../../../packages/database/hooks/donor-recurring";
import { RecurringCommitmentsPanel } from "../../../../apps/admin/app/(app)/contributions/recurring-commitments-panel";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const state = vi.hoisted(() => ({
  query: {} as Record<string, unknown>,
  recurring: vi.fn(),
  change: vi.fn(),
  fetch: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@asym/database/hooks", () => ({
  useDonorRecurring: state.recurring,
  useMonthlyChange: () => ({ isPending: false, mutateAsync: state.change }),
}));

vi.mock("@asym/database/own-api", () => ({ ownApiFetch: state.fetch }));

vi.mock("sonner", () => ({ toast: { success: state.toast } }));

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

function show(hasLegacy: boolean, wallet = false) {
  state.recurring.mockReturnValue(state.query);

  return render(
    <MonthlyGifts donorId="donor" hasLegacy={hasLegacy} wallet={wallet}>
      <p>Earlier page</p>
    </MonthlyGifts>,
  );
}

function showFromApi(wallet = false) {
  state.recurring.mockImplementation(useDonorRecurring);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MonthlyGifts donorId="donor" hasLegacy={false} wallet={wallet}>
        <p>Earlier page</p>
      </MonthlyGifts>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  state.fetch.mockReset();
  state.change.mockReset();
  state.query = {};
});

test("keeps the existing page while monthly gifts load", () => {
  state.query = { isPending: true, isError: false };
  show(true);
  expect(screen.getByText("Earlier page")).toBeTruthy();
  expect(
    screen.getByRole("status", { name: "Loading monthly gifts" }),
  ).toBeTruthy();
});

test("keeps the existing page above the load error when monthly gifts fail", () => {
  state.query = { isPending: false, isError: true, refetch: vi.fn() };
  show(true);
  const page = screen.getByText("Earlier page");
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toBe("We couldn’t load monthly gifts.");
  expect(
    page.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test.each(["loading", "failed"])(
  "does not report an empty gift history while the monthly read is %s",
  (phase) => {
    state.query = {
      isPending: phase === "loading",
      isError: phase === "failed",
    };
    show(false);
    expect(screen.queryByText("Earlier page")).toBeNull();

    if (phase === "failed") {
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    } else {
      expect(
        screen.getByRole("status", { name: "Loading monthly gifts" }),
      ).toBeTruthy();
    }
  },
);

test("keeps an older wallet failure and retry available alongside monthly cards with no loaded methods", () => {
  const retry = vi.fn<React.MouseEventHandler<HTMLButtonElement>>();
  state.recurring.mockReturnValue({ data: [gift] });
  render(
    <MonthlyGifts donorId="donor" hasLegacy={false} wallet>
      <p role="alert">We couldn’t load your payment methods.</p>
      <button type="button" onClick={retry}>
        Try again
      </button>
    </MonthlyGifts>,
  );
  expect(screen.getByText(/ending in 4242/i)).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toMatch(/payment methods/);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledOnce();
});

test("keeps a known gift visible with a retry after a failed refresh", () => {
  const refetch = vi.fn().mockResolvedValue({});
  state.query = { data: [gift], isError: true, refetch };
  show(false);
  expect(screen.getByText("$25.00 a month")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(refetch).toHaveBeenCalledOnce();
});

test.each([401, 403, 404])(
  "withholds cached monthly gifts when access is refused with %s",
  (status) => {
    state.query = { data: [gift], isError: true, error: { status } };
    show(false);
    expect(screen.queryByText("$25.00 a month")).toBeNull();
    expect(screen.getByRole("alert")).toBeTruthy();
  },
);

test("shows monthly gifts in place of an empty earlier list", () => {
  state.query = { isPending: false, isError: false, data: [gift] };
  show(false);
  expect(screen.getByText("$25.00 a month")).toBeTruthy();
  expect(screen.queryByText("Earlier page")).toBeNull();
});

test.each(["retry", "another control"])(
  "loads an older gift after a page retry and respects focus on %s",
  async (focus) => {
    const earlier = {
      ...gift,
      group_id: "61a05867-82ae-4cc4-87bb-df2395dce553",
      amount_cents: 3500,
      lines: [{ ...gift.lines[0]!, label: "Teachers", amount_cents: 3500 }],
    };

    state.fetch
      .mockResolvedValueOnce(
        Response.json({ commitments: [gift], nextCursor: gift.group_id }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: "Unavailable" }, { status: 503 }),
      )
      .mockResolvedValueOnce(
        Response.json({ commitments: [earlier], nextCursor: null }),
      );
    showFromApi();
    await expect(screen.findByText("$25.00 a month")).resolves.toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Show more monthly gifts" }),
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /more monthly gifts/i,
    );
    const stop = screen.getByRole("button", { name: "Stop monthly gift" });
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);

    if (focus === "another control") {
      stop.focus();
    }

    const firstAdded = await screen.findByRole("heading", {
      name: "$35.00 a month",
    });

    await waitFor(() =>
      expect(document.activeElement).toBe(
        focus === "retry" ? firstAdded : stop,
      ),
    );
    expect(
      screen.getAllByRole("button", { name: "Stop monthly gift" }),
    ).toHaveLength(2);
    expect(state.fetch.mock.calls.map(([path]) => path)).toEqual([
      "/api/donor/recurring",
      `/api/donor/recurring?after=${gift.group_id}`,
      `/api/donor/recurring?after=${gift.group_id}`,
    ]);
    expect(
      screen.queryByRole("button", { name: "Show more monthly gifts" }),
    ).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

const failedStop = {
  ...gift,
  status: "stop_pending",
  next_date: null,
  stop_failed: true,
};

test("shows a moved gift once with its latest status and keeps the older page reachable", async () => {
  const cursor = `current:${gift.group_id}`;

  const older = {
    ...gift,
    group_id: "61a05867-82ae-4cc4-87bb-df2395dce553",
    amount_cents: 3500,
  };

  state.fetch
    .mockResolvedValueOnce(
      Response.json({ commitments: [gift], nextCursor: cursor }),
    )
    .mockResolvedValueOnce(
      Response.json({
        commitments: [{ ...gift, status: "cancelled", next_date: null }, older],
        nextCursor: null,
      }),
    );
  showFromApi();
  fireEvent.click(
    await screen.findByRole("button", { name: "Show more monthly gifts" }),
  );
  await expect(screen.findByText("$35.00 a month")).resolves.toBeTruthy();
  expect(screen.getAllByText("$25.00 a month")).toHaveLength(1);
  expect(screen.getByText("Cancelled")).toBeTruthy();
  expect(
    screen.getAllByRole("button", { name: "Stop monthly gift" }),
  ).toHaveLength(1);
  expect(state.fetch.mock.calls[1]![0]).toBe(
    `/api/donor/recurring?after=${encodeURIComponent(cursor)}`,
  );
});

test("follows a history cursor after a full page of earlier gifts", async () => {
  const previous = { ...gift, status: "cancelled", next_date: null };
  const cursor = `history:${previous.group_id}`;

  const earlier = {
    ...previous,
    group_id: "61a05867-82ae-4cc4-87bb-df2395dce553",
    amount_cents: 3500,
  };

  state.fetch
    .mockResolvedValueOnce(
      Response.json({ commitments: [previous], nextCursor: cursor }),
    )
    .mockResolvedValueOnce(
      Response.json({ commitments: [earlier], nextCursor: null }),
    );
  showFromApi();
  fireEvent.click(
    await screen.findByRole("button", { name: "Show more monthly gifts" }),
  );
  await expect(screen.findByText("$35.00 a month")).resolves.toBeTruthy();
  expect(screen.getAllByText("Cancelled")).toHaveLength(2);
  expect(state.fetch.mock.calls[1]![0]).toBe(
    `/api/donor/recurring?after=${encodeURIComponent(cursor)}`,
  );
});

test.each([`other:${gift.group_id}`, "history:invalid", "current:"])(
  "rejects an invalid monthly page cursor (%s)",
  async (nextCursor) => {
    state.fetch.mockResolvedValueOnce(
      Response.json({ commitments: [gift], nextCursor }),
    );
    showFromApi();
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /load monthly gifts/i,
    );
    expect(
      screen.queryByRole("button", { name: "Show more monthly gifts" }),
    ).toBeNull();
    expect(state.fetch).toHaveBeenCalledOnce();
  },
);

test.each([false, true])(
  "hides restricted edits but keeps a stop available in the gift list (wallet %s)",
  async (wallet) => {
    state.fetch.mockResolvedValueOnce(
      Response.json({
        commitments: [{ ...gift, can_edit: false }],
        nextCursor: null,
      }),
    );
    showFromApi(wallet);
    await expect(screen.findByText("$25.00 a month")).resolves.toBeTruthy();
    expect(
      screen.queryAllByRole("button", { name: /Change (amount|card)/ }),
    ).toHaveLength(0);

    if (!wallet) {
      fireEvent.click(
        screen.getByRole("button", { name: "Stop monthly gift" }),
      );
      expect(screen.getByRole("button", { name: "Confirm stop" })).toBeTruthy();
    }
  },
);

const disconnected = {
  ...gift,
  ctrl_state: "control_lost",
  can_request_stop: true,
  can_edit: false,
};

const parked = { revision: 2, status: "stop_pending", outcome: "parked" };

async function expectRecordedStop() {
  const notice = await screen.findByText(/stop request.*recorded.*pending/i);
  expect(notice.textContent).toMatch(/payments may continue/i);
  expect(notice.textContent).toMatch(/contact the organization/i);
  expect(screen.queryByText(/provider.*confirm|will stop/i)).toBeNull();
  expect(
    screen.queryByRole("button", { name: /stop|change amount|card/i }),
  ).toBeNull();
}

test.each(["active", "past_due"])(
  "records a stop for an eligible disconnected %s gift without offering edits",
  async (status) => {
    state.fetch.mockResolvedValueOnce(
      Response.json({
        commitments: [{ ...disconnected, status }],
        nextCursor: null,
      }),
    );
    showFromApi();

    const stop = await screen.findByRole("button", {
      name: "Stop monthly gift",
    });

    expect(screen.queryByRole("button", { name: /amount|card/i })).toBeNull();
    fireEvent.click(stop);
    expect(screen.getByText(/payments may continue/i)).toBeTruthy();
    expect(screen.getByText(/contact the organization/i)).toBeTruthy();
    expect(screen.queryByText(/no charge today|provider.*confirm/i)).toBeNull();
    expect(state.change).not.toHaveBeenCalled();
    state.change.mockResolvedValueOnce(parked);
    fireEvent.click(
      screen.getByRole("button", { name: "Record stop request" }),
    );
    await expectRecordedStop();
    expect(state.change).toHaveBeenCalledExactlyOnceWith({
      action: "cancel",
      body: { revision: 1, key: expect.any(String) },
    });
  },
);

test("reports a parked stop when the gift disconnects during confirmation", async () => {
  state.query = { data: [gift] };
  show(false);
  fireEvent.click(screen.getByRole("button", { name: "Stop monthly gift" }));
  state.change.mockResolvedValueOnce(parked);
  fireEvent.click(screen.getByRole("button", { name: "Confirm stop" }));
  await expectRecordedStop();
});

test("uses a later managed stop result after a disconnected request was recorded", async () => {
  state.query = { data: [disconnected] };

  const view = show(false);

  fireEvent.click(screen.getByRole("button", { name: "Stop monthly gift" }));
  state.change.mockResolvedValueOnce(parked);
  fireEvent.click(screen.getByRole("button", { name: "Record stop request" }));
  await expectRecordedStop();
  state.recurring.mockReturnValue({ data: [{ ...failedStop, revision: 2 }] });
  view.rerender(
    <MonthlyGifts donorId="donor" hasLegacy={false} wallet={false}>
      <p>Earlier page</p>
    </MonthlyGifts>,
  );
  expect(screen.getByText("Stop failed")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Retry stop" })).toBeTruthy();
  expect(screen.queryByText(/stop request.*recorded/i)).toBeNull();
});

test("keeps a disconnected stop pending after reload without inviting a retry", async () => {
  state.query = {
    data: [{ ...failedStop, ctrl_state: "control_lost", stop_failed: false }],
  };
  show(false);
  expect(screen.getByText("Stop pending")).toBeTruthy();
  await expectRecordedStop();
  expect(state.change).not.toHaveBeenCalled();
});

test.each([
  { ...gift, ctrl_state: "control_lost" },
  { ...disconnected, can_request_stop: false },
  { ...disconnected, ctrl_state: "quarantined" },
  { ...disconnected, status: "pending" },
  { ...disconnected, status: "not_started" },
  { ...disconnected, status: "cancelled" },
])("withholds changes for $ctrl_state / $status / $can_request_stop", (row) => {
  state.query = { data: [row] };
  show(false);
  expect(screen.queryByRole("button")).toBeNull();
});

test("keeps the disconnected wallet read-only even when a stop is available in the gift list", () => {
  state.query = { data: [disconnected] };
  show(false, true);
  expect(screen.queryByRole("button")).toBeNull();
});

test("does not say a disconnected stop was recorded after a refused request", async () => {
  state.query = { data: [disconnected] };
  show(false);
  fireEvent.click(screen.getByRole("button", { name: "Stop monthly gift" }));
  state.change.mockRejectedValueOnce(new Error("Refused"));
  fireEvent.click(screen.getByRole("button", { name: "Record stop request" }));
  await expect(screen.findByRole("alert")).resolves.toBeTruthy();
  expect(screen.queryByText(/stop request.*recorded/i)).toBeNull();
});

test.each(["Stop failed", "Cancelled", "Access denied"])(
  "refreshes a pending stop only until it reports %s",
  async (outcome) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

    const settled =
      outcome === "Stop failed"
        ? failedStop
        : { ...failedStop, status: "cancelled", stop_failed: false };

    state.fetch
      .mockResolvedValueOnce(
        Response.json({
          commitments: [{ ...failedStop, stop_failed: false }],
          nextCursor: null,
        }),
      )
      .mockResolvedValueOnce(
        outcome === "Access denied"
          ? Response.json({ error: "Access denied" }, { status: 403 })
          : Response.json({ commitments: [settled], nextCursor: null }),
      );
    showFromApi();
    await expect(screen.findByText("Stop pending")).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry stop" })).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    if (outcome === "Access denied") {
      await expect(screen.findByRole("alert")).resolves.toBeTruthy();
      expect(screen.queryByText("$25.00 a month")).toBeNull();
    } else {
      await expect(screen.findByText(outcome)).resolves.toBeTruthy();
    }

    expect(Boolean(screen.queryByRole("button", { name: "Retry stop" }))).toBe(
      outcome === "Stop failed",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(state.fetch).toHaveBeenCalledTimes(2);
  },
);

test.each([
  ["amount_change", /last confirmed/i, /amount change failed/i],
  ["card_change", /card change is pending/i, /card change failed/i],
] as const)(
  "shows a refused %s without a reload and stops refreshing",
  async (field, pending, failed) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

    for (const stateName of ["pending", "failed"]) {
      state.fetch.mockResolvedValueOnce(
        Response.json({
          commitments: [{ ...gift, [field]: stateName }],
          nextCursor: null,
        }),
      );
    }

    showFromApi();
    await expect(screen.findByText(pending)).resolves.toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await expect(screen.findByText(failed)).resolves.toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: field === "amount_change" ? /Change amount/ : "Retry card change",
      }),
    ).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(state.fetch).toHaveBeenCalledTimes(2);
  },
);

test("lets the donor confirm another stop request without promising the gift has stopped", async () => {
  state.query = { data: [failedStop] };
  show(false);
  expect(screen.getByText(/payments may continue/i)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry stop" }));
  state.change.mockResolvedValueOnce({ revision: 2, status: "stop_pending" });
  fireEvent.click(screen.getByRole("button", { name: "Confirm stop" }));
  await waitFor(() =>
    expect(state.change).toHaveBeenCalledWith({
      action: "cancel",
      body: { revision: 1, key: expect.any(String) },
    }),
  );
  expect(screen.queryByText(/will stop/i)).toBeNull();
});

test.each([{ ctrl_state: "control_lost" }, { stop_failed: false }])(
  "withholds donor retry when a stop is already pending or control is lost",
  (override) => {
    state.query = { data: [{ ...failedStop, ...override }] };
    show(false);
    expect(screen.queryByRole("button", { name: "Retry stop" })).toBeNull();
  },
);

test("distinguishes a failed amount from the last confirmed amount and offers another request", async () => {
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

test.each(["pending", "uncertain"])(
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

test.each([false, true])(
  "offers a fresh setup after a refused card change in the gift list and wallet (wallet %s)",
  async (wallet) => {
    state.query = {
      data: [{ ...gift, card_change: "failed", amount_change: "failed" }],
    };
    show(false, wallet);
    expect(screen.getByText(/card change failed/i)).toBeTruthy();
    expect(screen.getByText(/amount change failed/i)).toBeTruthy();
    expect(screen.getByText(/ending in 4242/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry card change" }));
    fireEvent.click(screen.getByRole("button", { name: "Enter new card" }));
    await waitFor(() =>
      expect(state.change).toHaveBeenCalledWith({
        action: "payment-method/setup",
        body: { revision: 1 },
      }),
    );
  },
);

test.each([
  ["pending", /card change is pending/i],
  ["uncertain", /couldn’t confirm the card change/i],
] as const)(
  "withholds another card change while %s and keeps stop available",
  (card_change, message) => {
    state.query = { data: [{ ...gift, card_change }] };
    show(false);
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /card/i })).toBeNull();
    expect(screen.queryByText(/card change failed/i)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Stop monthly gift" }),
    ).toBeTruthy();
  },
);

test("confirms only a successful card change without promising a missed payment", () => {
  state.query = {
    data: [
      { ...gift, invoice_status: "payment_failed", card_change: "succeeded" },
    ],
  };
  show(false);
  expect(screen.getByText(/card updated for future gifts/i)).toBeTruthy();
  expect(screen.getByText(/remains unpaid/i)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Change card" })).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Retry card change" }),
  ).toBeNull();
});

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
  await expect(screen.findByText("Stop failed")).resolves.toBeTruthy();
}

test("requires a staff reason to requeue a failed stop and never promises cancellation", async () => {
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

test.each([
  [false, "managed"],
  [true, "control_lost"],
] as const)(
  "keeps failed stops visible without offering unavailable staff actions (%s, %s)",
  async (canCancel, control) => {
    await openStaff(canCancel, control);
    expect(screen.queryByRole("button", { name: "Retry stop" })).toBeNull();
  },
);
