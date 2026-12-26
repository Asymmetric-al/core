// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { RecurringCommitmentsPanel } from "../../../../apps/admin/app/(app)/contributions/recurring-commitments-panel";
import { MonthlyGifts } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/recurring-controls";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const groupId = "6f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a10";
const lineId = "0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e";

const gift = {
  group_id: groupId,
  status: "active",
  revision: 4,
  ctrl_state: "managed",
  amount_cents: 7500,
  currency: "usd",
  lines: [
    {
      line_id: lineId,
      label: "General fund",
      amount_cents: 4000,
      is_fee_cover: false,
    },
    {
      line_id: "1b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e",
      label: "Ruth Example",
      amount_cents: 3500,
      is_fee_cover: false,
    },
  ],
  giving_tz: "UTC",
  anchor_date: "2026-11-10",
  next_date: "2027-02-10",
  following_date: "2027-03-10",
  skip: null,
  skipped_dates: [],
  can_skip: true,
  invoice_status: "paid",
  cover_fees: false,
  pm_brand: "visa",
  pm_last4: "4242",
  pm_exp_month: 5,
  pm_exp_year: 2031,
};

const requested = {
  ...gift,
  revision: 5,
  can_skip: false,
  skip: { date: "2027-02-10", state: "requested" },
};

const confirmed = {
  ...requested,
  next_date: "2027-03-10",
  following_date: "2027-04-10",
  skip: { date: "2027-02-10", state: "confirmed" },
};

const send = vi.fn<typeof fetch>();

const list = (...commitments: GiftRow[]) =>
  Response.json({ commitments, nextCursor: null });

type GiftRow = Omit<
  Partial<typeof gift>,
  "skip" | "following_date" | "skipped_dates" | "can_skip"
> & {
  skip?: { date: string; state: string } | null;
  amount_change?: string;
  card_change?: string;
  following_date?: string | null;
  skipped_dates?: string[];
  can_skip?: boolean;
  can_edit?: boolean;
};

async function open(row: GiftRow = gift, wallet = false) {
  const client = new QueryClient();
  send.mockResolvedValueOnce(list(row));
  render(
    <QueryClientProvider client={client}>
      <MonthlyGifts donorId="donor" hasLegacy={false} wallet={wallet}>
        <p>Earlier page</p>
      </MonthlyGifts>
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "$75.00 a month" });

  return client;
}

const skipButton = () =>
  screen.queryByRole("button", { name: "Skip next gift" });

function press(name: string) {
  const button = screen.getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
}

beforeEach(() => {
  send.mockReset().mockImplementation(async (input) => {
    throw new Error(
      `Unexpected request to ${input instanceof Request ? input.url : String(input)}`,
    );
  });
  vi.stubGlobal("fetch", send);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("shows the date, amount, every destination, that nothing is owed and the gift after it, before anything is sent", async () => {
  await open();
  press("Skip next gift");

  const preview = screen.getByText(/^Skip your/);
  expect(preview.textContent).toBe(
    "Skip your $75.00 gift on Feb 10, 2027 to General fund and Ruth Example. You won’t owe it later. Your next gift would then be on Mar 10, 2027.",
  );
  expect(document.activeElement?.contains(preview)).toBe(true);
  expect(
    screen
      .getByRole("button", { name: "Confirm skip" })
      .getAttribute("aria-describedby"),
  ).toBe(document.activeElement?.id);
  expect(send).toHaveBeenCalledOnce();
});

test("goes back without a request and returns focus to the button", async () => {
  await open();
  press("Skip next gift");
  press("Back");

  expect(document.activeElement).toBe(skipButton());
  expect(send).toHaveBeenCalledOnce();
});

test("sends the date shown with its revision and key, then says the skip is requested", async () => {
  await open();
  press("Skip next gift");
  send
    .mockResolvedValueOnce(
      Response.json(
        { revision: 5, effectiveDate: "2027-02-10" },
        { status: 202 },
      ),
    )
    .mockResolvedValueOnce(list(requested));
  press("Confirm skip");

  await expect(
    screen.findByText(
      "Skip requested for your gift on Feb 10, 2027. We’ll show here when it is set.",
    ),
  ).resolves.toBeTruthy();
  expect(skipButton()).toBeNull();
  expect(screen.queryByText(/will be skipped/)).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "$75.00 a month" }),
  );

  const [path, init] = send.mock.calls[1] ?? [];
  expect(path).toBe(`/api/donor/recurring/${groupId}/skip`);
  const body: unknown = await new Response(init?.body).json();
  expect(
    z
      .strictObject({
        key: z.uuid(),
        revision: z.literal(4),
        date: z.literal("2027-02-10"),
      })
      .safeParse(body).success,
  ).toBe(true);
});

test("follows a requested skip until it is set", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  await open(requested);
  send.mockResolvedValueOnce(list(confirmed));
  await vi.advanceTimersByTimeAsync(5000);

  await expect(
    screen.findByText("Your gift on Feb 10, 2027 will be skipped."),
  ).resolves.toBeTruthy();
  expect(screen.getByText(/^Next gifts/).textContent).toContain(
    "Mar 10, 2027, Apr 10, 2027, May 10, 2027",
  );
  expect(skipButton()).toBeNull();
});

test.each([
  [
    "uncertain",
    "We couldn’t confirm that your gift on Feb 10, 2027 will be skipped. It may still be charged. Contact the organization before trying again.",
  ],
  [
    "failed",
    "We couldn’t skip your gift on Feb 10, 2027. It may still be charged.",
  ],
])("says plainly when a skip is %s", async (state, words) => {
  await open({
    ...requested,
    can_skip: state === "failed",
    skip: { date: "2027-02-10", state },
  });

  expect(screen.getByText(words)).toBeTruthy();
  expect(screen.queryByText(/will be skipped\.$/)).toBeNull();
  expect(Boolean(skipButton())).toBe(state === "failed");
});

test("keeps skipped dates in the gift's history", async () => {
  await open({ ...gift, skipped_dates: ["2027-01-10", "2026-12-10"] });

  expect(screen.getByText(/^Skipped/).textContent).toBe(
    "Skipped gifts · Jan 10, 2027, Dec 10, 2026",
  );
  expect(screen.getByText("Active")).toBeTruthy();
});

const tooLate =
  "This gift is already being processed, so it was not skipped. You can choose to skip the one after it.";

const refusal = (error: string) => Response.json({ error }, { status: 409 });

test("closes the panel when the gift is already being processed, and asks again for the gift after it", async () => {
  await open();
  press("Skip next gift");
  send.mockResolvedValueOnce(refusal(tooLate)).mockResolvedValueOnce(
    list({
      ...gift,
      next_date: "2027-03-10",
      following_date: "2027-04-10",
    }),
  );
  press("Confirm skip");

  const message = await screen.findByText(tooLate);
  expect(message.closest("[role='status']")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Confirm skip" })).toBeNull();
  expect(screen.queryByText(/Skip requested/)).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "$75.00 a month" }),
  );
  expect(send).toHaveBeenCalledTimes(3);

  press("Skip next gift");
  expect(screen.getByText(/^Skip your/).textContent).toContain(
    "gift on Mar 10, 2027 to",
  );
  expect(screen.queryByText(tooLate)).toBeNull();
  expect(send).toHaveBeenCalledTimes(3);
});

test("keeps the date the donor read when the list moves on behind an open panel", async () => {
  const client = await open();
  press("Skip next gift");
  send.mockResolvedValueOnce(
    list({
      ...gift,
      next_date: "2027-03-10",
      following_date: "2027-04-10",
    }),
  );
  await client.invalidateQueries();
  await screen.findByText(/^Next gifts.*Mar 10, 2027, Apr 10, 2027/);

  expect(screen.getByText(/^Skip your/).textContent).toBe(
    "Skip your $75.00 gift on Feb 10, 2027 to General fund and Ruth Example. You won’t owe it later. Your next gift would then be on Mar 10, 2027.",
  );
  send
    .mockResolvedValueOnce(refusal(tooLate))
    .mockResolvedValueOnce(list(gift));
  press("Confirm skip");
  await screen.findByText(tooLate);

  const body: unknown = await new Response(
    send.mock.calls[2]?.[1]?.body,
  ).json();

  expect(body).toMatchObject({ date: "2027-02-10" });
});

test.each([
  ["skip", { skip: { date: "2027-02-10", state: "uncertain" } }],
  ["amount change", { amount_change: "uncertain" }],
  ["card change", { card_change: "uncertain" }],
])("offers only the stop while a %s is uncertain", async (_name, change) => {
  await open({ ...gift, ...change });

  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Stop monthly gift"]);
});

test.each(["Change amount for General fund", "Change card"])(
  "closes an open form (%s) when a requested skip becomes uncertain",
  async (name) => {
    const client = await open(requested);
    press(name);
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    send.mockResolvedValueOnce(
      list({
        ...requested,
        skip: { date: "2027-02-10", state: "uncertain" },
      }),
    );
    await client.invalidateQueries();
    await screen.findByText(/^We couldn’t confirm that your gift/);

    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Stop monthly gift"]);
  },
);

test("offers no skip for a gift that awaits proof", async () => {
  send.mockResolvedValueOnce(
    Response.json({
      commitments: [
        {
          group_id: groupId,
          status: "active",
          revision: 4,
          ctrl_state: "managed",
          unverified: true,
          can_request_stop: true,
          stop_failed: false,
        },
      ],
      nextCursor: null,
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MonthlyGifts donorId="donor" hasLegacy={false}>
        <p>Earlier page</p>
      </MonthlyGifts>
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "Unverified monthly gift" });

  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Confirm this gift", "Stop monthly gift"]);
});

test("never claims a skip when the answer is lost, and repeats the same request", async () => {
  await open();
  press("Skip next gift");
  send
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ revision: 5 }, { status: 202 }))
    .mockResolvedValueOnce(list(requested));
  press("Confirm skip");
  expect((await screen.findByRole("alert")).textContent).toBe(
    "We couldn’t confirm this change. Reload your gift before trying again.",
  );
  press("Confirm skip");
  await screen.findByText(/^Skip requested/);

  expect(send.mock.calls[2]?.[1]?.body).toBe(send.mock.calls[1]?.[1]?.body);
});

test("does not bring a finished request back after the date has passed", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  await open();
  press("Skip next gift");
  send
    .mockResolvedValueOnce(Response.json({ revision: 5 }, { status: 202 }))
    .mockResolvedValueOnce(list(requested));
  press("Confirm skip");
  await screen.findByText(/^Skip requested/);
  send.mockResolvedValueOnce(
    list({
      ...confirmed,
      skip: null,
      can_skip: true,
      skipped_dates: ["2027-02-10"],
    }),
  );
  await vi.advanceTimersByTimeAsync(5000);

  await screen.findByText(/^Skipped gifts/);
  await waitFor(() => {
    expect(screen.queryByText(/^Skip requested/)).toBeNull();
  });
});

test.each([
  ["a suspended organization", { can_edit: false }, false],
  ["no permission to skip", { can_skip: false }, false],
  ["a server without skipping", { can_skip: undefined }, false],
  ["no following gift", { following_date: null }, false],
  ["the wallet", {}, true],
])("offers no skip for %s", async (_name, change, wallet) => {
  await open({ ...gift, ...change }, wallet);

  expect(skipButton()).toBeNull();
});

test.each([
  [
    { skip: { date: "2027-02-10", state: "requested" } },
    "The donor asked to skip the gift on February 10, 2027. It is not set yet.",
  ],
  [
    { skip: { date: "2027-02-10", state: "confirmed" } },
    "The gift on February 10, 2027 will be skipped, as the donor asked. It is set at the payment provider.",
  ],
  [
    { skip: { date: "2027-02-10", state: "failed" } },
    "The donor asked to skip the gift on February 10, 2027, but the skip failed. The gift is still planned.",
  ],
  [
    { skipped_dates: ["2027-02-10"], invoice_status: "void" },
    "Skipped by the donor · February 10, 2027",
  ],
])("tells staff in plain words about a skip %j", async (change, words) => {
  send.mockResolvedValueOnce(
    Response.json({
      commitments: [
        { ...gift, ...change, donor_id: null, needs_proof: false, cases: [] },
      ],
      canCancel: true,
      canAdopt: false,
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecurringCommitmentsPanel />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));

  await expect(screen.findByText(words)).resolves.toBeTruthy();
  expect(screen.queryByText(/payment failed|past due|lapsed/i)).toBeNull();
  expect(screen.queryByRole("button", { name: /skip/i })).toBeNull();
});
