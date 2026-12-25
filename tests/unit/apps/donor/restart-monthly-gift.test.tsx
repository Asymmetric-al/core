// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { RecurringCommitmentsPanel } from "../../../../apps/admin/app/(app)/contributions/recurring-commitments-panel";
import { MonthlyGifts } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/recurring-controls";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const OLD = "6f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a10";
const NEXT = "7f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a11";
const DONOR = "8f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a12";

const line = (id: string, label: string, fee = false) => ({
  line_id: id,
  label,
  amount_cents: 2500,
  is_fee_cover: fee,
});

const stopped = {
  group_id: OLD,
  status: "cancelled",
  revision: 4,
  ctrl_state: "managed",
  amount_cents: 2500,
  currency: "usd",
  lines: [line("0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e", "Clean water")],
  giving_tz: "UTC",
  anchor_date: "2026-11-10",
  next_date: null,
  following_date: null,
  skip: null,
  skipped_dates: [],
  pause: null,
  restart: "ready",
  restart_of: null,
  restarted_as: [],
  invoice_status: "paid",
  cover_fees: false,
  pm_brand: "visa",
  pm_last4: "4242",
  pm_exp_month: 5,
  pm_exp_year: 2031,
};

const follower = {
  group_id: NEXT,
  started_on: "2027-02-12",
  state: "running",
};

const running = {
  ...stopped,
  group_id: NEXT,
  status: "active",
  amount_cents: 3000,
  next_date: "2027-03-12",
  restart: "running",
  restart_of: { group_id: OLD, stopped_on: "2027-02-01" },
};

const send = vi.fn<typeof fetch>();

const page = (commitments: object[], nextCursor: string | null = null) =>
  Response.json({ commitments, nextCursor });

function open(wallet = false, source: "portal" | "suspended" = "portal") {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MonthlyGifts
        donorId="donor"
        hasLegacy={false}
        wallet={wallet}
        source={source}
      >
        <p>Earlier page</p>
      </MonthlyGifts>
    </QueryClientProvider>,
  );
}

const restartLink = () =>
  screen.queryByRole("link", { name: "Start this gift again" });

beforeEach(() => {
  send.mockReset().mockImplementation(async (input) => {
    throw new Error(
      `Unexpected request to ${input instanceof Request ? input.url : input.toString()}`,
    );
  });
  vi.stubGlobal("fetch", send);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("offers a stopped gift again with an address that carries only its ID", async () => {
  send.mockResolvedValueOnce(page([stopped]));
  open();

  const link = await screen.findByRole("link", {
    name: "Start this gift again",
  });

  expect(link.getAttribute("href")).toBe(`/checkout?restart=${OLD}`);
  expect(
    document.querySelector(`#${link.getAttribute("aria-describedby")}`)
      ?.textContent,
  ).toBe("$25.00 a month");
  expect(screen.queryByText(/its own monthly gift/)).toBeNull();
});

test("says that several destinations start one at a time, without counting the fee", async () => {
  const fee = line("2b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e", "Processing", true);
  const second = line("1b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e", "Ruth Example");
  send.mockResolvedValueOnce(
    page([
      { ...stopped, lines: [...stopped.lines, second, fee] },
      { ...stopped, group_id: NEXT, lines: [...stopped.lines, fee] },
    ]),
  );
  open();

  await expect(
    screen.findAllByText(
      "Each destination starts again as its own monthly gift, one at a time.",
    ),
  ).resolves.toHaveLength(1);
});

test.each([
  ["running", "active"],
  ["stopping", "stop_pending"],
])("offers nothing while the gift is %s", async (restart, status) => {
  send.mockResolvedValueOnce(page([{ ...stopped, status, restart }]));
  open();

  await screen.findByRole("heading", { name: "$25.00 a month" });
  expect(restartLink()).toBeNull();
});

test("says why a stopped gift that the provider hasn't confirmed as closed can't start again", async () => {
  send.mockResolvedValueOnce(page([{ ...stopped, restart: "unresolved" }]));
  open();

  await expect(
    screen.findByText(
      "The payment provider hasn’t confirmed that this gift, or one linked to it by a restart, is fully closed, so you can’t start it again. You can still set up a new monthly gift from the giving page.",
    ),
  ).resolves.toBeTruthy();
  expect(restartLink()).toBeNull();
});

test("offers a stopped gift again although its old account is gone", async () => {
  send.mockResolvedValueOnce(
    page([{ ...stopped, ctrl_state: "control_lost" }]),
  );
  open();

  await expect(
    screen.findByRole("link", { name: "Start this gift again" }),
  ).resolves.toBeTruthy();
  expect(screen.queryByText(/Changes are unavailable/)).toBeNull();
});

test("offers nothing on the payment methods page or for a gift that never started", async () => {
  send.mockResolvedValueOnce(page([stopped]));
  open(true);
  await screen.findByRole("heading", { name: "$25.00 a month" });
  expect(restartLink()).toBeNull();
  cleanup();

  send.mockResolvedValueOnce(
    page([{ ...stopped, status: "not_started", restart: null }]),
  );
  open();
  await screen.findByRole("heading", { name: "$25.00 a month" });
  expect(restartLink()).toBeNull();
});

test("links the two gifts, each from the other", async () => {
  send.mockResolvedValueOnce(
    page([running, { ...stopped, restarted_as: [follower] }]),
  );
  open();

  const forward = await screen.findByRole("link", {
    name: "Started again on Feb 12, 2027",
  });

  fireEvent.click(forward);
  expect(document.activeElement?.textContent).toBe("$30.00 a month");

  fireEvent.click(
    screen.getByRole("link", {
      name: "Follows the gift stopped on Feb 1, 2027",
    }),
  );
  expect(document.activeElement?.textContent).toBe("$25.00 a month");
});

test("loads the older gift that a link names", async () => {
  send
    .mockResolvedValueOnce(page([running], `history:${NEXT}`))
    .mockResolvedValueOnce(page([{ ...stopped, restarted_as: [follower] }]));
  open();

  fireEvent.click(
    await screen.findByRole("link", {
      name: "Follows the gift stopped on Feb 1, 2027",
    }),
  );
  await screen.findByRole("heading", { name: "$25.00 a month" });
  await waitFor(() =>
    expect(document.activeElement?.textContent).toBe("$25.00 a month"),
  );
});

test("says that the new gift is not confirmed yet, and looks again by itself", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  send
    .mockResolvedValueOnce(
      page([
        { ...stopped, restarted_as: [{ ...follower, state: "unconfirmed" }] },
      ]),
    )
    .mockResolvedValueOnce(
      page([running, { ...stopped, restarted_as: [follower] }]),
    );
  open();

  await expect(
    screen.findByText(
      "Started again on Feb 12, 2027, but its first payment isn’t confirmed yet.",
    ),
  ).resolves.toBeTruthy();
  expect(screen.queryByRole("link", { name: /^Started again/ })).toBeNull();

  await vi.advanceTimersByTimeAsync(5000);
  await expect(
    screen.findByRole("link", { name: "Started again on Feb 12, 2027" }),
  ).resolves.toBeTruthy();
});

test("says that a shortened pause is being confirmed, and looks again by itself", async () => {
  vi.useFakeTimers({
    toFake: ["Date", "setInterval", "clearInterval"],
    now: new Date("2027-02-15T12:00:00Z"),
  });

  const pause = {
    state: "paused",
    starts_on: "2027-02-10",
    resumes_on: "2027-02-20",
  };

  const paused = (confirming: boolean) =>
    page([
      {
        ...running,
        restart_of: null,
        next_date: "2027-03-12",
        pause: { ...pause, confirming },
      },
    ]);

  send.mockResolvedValueOnce(paused(true)).mockResolvedValueOnce(paused(false));
  open();

  await expect(
    screen.findByText(
      "Paused — Resumes on Feb 20, 2027. Next gift Mar 12, 2027. This change is being confirmed.",
    ),
  ).resolves.toBeTruthy();

  await vi.advanceTimersByTimeAsync(5000);
  await expect(
    screen.findByText(
      "Paused — Resumes on Feb 20, 2027. Next gift Mar 12, 2027.",
    ),
  ).resolves.toBeTruthy();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(send).toHaveBeenCalledTimes(2);
});

async function staffPanel(rows: object[], donorId?: string) {
  send.mockResolvedValueOnce(
    Response.json({
      commitments: rows.map((row) => ({
        donor_id: DONOR,
        donor_label: "Ada Rivera",
        needs_proof: false,
        cases: [],
        ...row,
      })),
      canCancel: true,
      canAdopt: false,
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecurringCommitmentsPanel donorId={donorId} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));

  await screen.findAllByRole("group", { name: /a month/ });
}

test("shows staff both gifts, each with a link to the other", async () => {
  await staffPanel([running, { ...stopped, restarted_as: [follower] }]);
  const first = screen.getByRole("group", { name: /\$30\.00 a month/ });
  const second = screen.getByRole("group", { name: /\$25\.00 a month/ });

  fireEvent.click(
    within(first).getByRole("link", {
      name: "Follows the gift stopped on February 1, 2027",
    }),
  );
  expect(document.activeElement?.closest("[role=group]")).toBe(second);

  fireEvent.click(
    within(second).getByRole("link", {
      name: "Started again on February 12, 2027",
    }),
  );
  expect(document.activeElement?.closest("[role=group]")).toBe(first);
  expect(
    screen.queryByRole("link", { name: "Start this gift again" }),
  ).toBeNull();
});

test("leads staff to the donor's record when the other gift is not on this page", async () => {
  await staffPanel([running]);

  expect(
    screen
      .getByRole("link", {
        name: "Follows the gift stopped on February 1, 2027",
      })
      .getAttribute("href"),
  ).toBe(`/crm?donor=${DONOR}`);
});

test("tells staff when the new gift is not confirmed, and that a pause change is not", async () => {
  await staffPanel([
    { ...stopped, restarted_as: [{ ...follower, state: "unconfirmed" }] },
    {
      ...running,
      restart_of: null,
      pause: {
        state: "paused",
        confirming: true,
        starts_on: "2027-02-10",
        resumes_on: "2027-02-20",
      },
    },
  ]);

  expect(
    screen.getByRole("link", {
      name: "Started again on February 12, 2027, but the first payment is not confirmed yet",
    }),
  ).toBeTruthy();
  expect(
    screen.getByText(
      "Paused by the donor from February 10, 2027. Resumes on February 20, 2027. This change is not confirmed at the payment provider yet.",
    ),
  ).toBeTruthy();
});

test("names the gift before as plain text for a suspended organization, whose page doesn't list it", async () => {
  send.mockResolvedValueOnce(page([running]));
  open(false, "suspended");

  await expect(
    screen.findByText("Follows the gift stopped on Feb 1, 2027"),
  ).resolves.toBeTruthy();
  expect(screen.queryByRole("link", { name: /Follows the gift/ })).toBeNull();
});
