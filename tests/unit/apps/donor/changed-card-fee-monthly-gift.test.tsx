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
import { z } from "zod";

import { MonthlyGifts } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/recurring-controls";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const FEE_CHANGED = "The card fee changed. Check the new total.";
const UNKNOWN = /We couldn’t confirm this change/;

const gift = {
  group_id: "6f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a10",
  status: "active",
  revision: 4,
  ctrl_state: "managed",
  amount_cents: 10_330,
  currency: "usd",
  lines: [
    {
      line_id: "0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e",
      label: "General fund",
      amount_cents: 10_000,
      is_fee_cover: false,
    },
    {
      line_id: "1b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e",
      label: "Processing fee",
      amount_cents: 330,
      is_fee_cover: true,
    },
  ],
  giving_tz: "UTC",
  anchor_date: "2026-11-10",
  next_date: "2027-02-10",
  invoice_status: "paid",
  cover_fees: true,
  card_fee_offered: true,
  card_rate_bps: 290,
  pm_brand: "visa",
  pm_last4: "4242",
  pm_exp_month: 5,
  pm_exp_year: 2031,
};

const send = vi.fn<typeof fetch>();

const list = (row: Partial<typeof gift>) =>
  Response.json({ commitments: [{ ...gift, ...row }], nextCursor: null });

const refused = (error: string, code?: string) =>
  Response.json({ error, code }, { status: 409 });

const asked = () =>
  send.mock.calls
    .filter(([input]) =>
      (input instanceof Request ? input.url : String(input)).endsWith(
        "/amount",
      ),
    )
    .map(([, init]) =>
      z
        .object({ cents: z.number(), fee: z.number(), revision: z.number() })
        .parse(JSON.parse(z.string().parse(init?.body))),
    );

const reads = () => send.mock.calls.length - asked().length;

const shown = () =>
  within(screen.getByRole("list", { name: "Your payment" }))
    .getAllByRole("listitem")
    .map((line) => line.textContent);

async function changeTo(dollars: string) {
  send.mockResolvedValueOnce(list({}));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MonthlyGifts donorId="donor" hasLegacy={false}>
        <p>Earlier page</p>
      </MonthlyGifts>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: /Change amount/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: dollars } });
}

const confirm = () =>
  fireEvent.click(screen.getByRole("button", { name: "Confirm amount" }));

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
});

test.each([
  [
    "another rate",
    { card_rate_bps: 220 },
    ["Card processing fee$4.81", "Total each month$204.81"],
    481,
  ],
  [
    "no question about the fee any more",
    { card_fee_offered: false },
    ["Card processing fee$3.30", "Total each month$203.30"],
    330,
  ],
])(
  "says that the card fee changed, reads the gift again and asks for the new total: %s",
  async (_change, now, total, fee) => {
    await changeTo("200");
    expect(shown().slice(1)).toEqual([
      "Card processing fee$6.28",
      "Total each month$206.28",
    ]);
    send
      .mockResolvedValueOnce(refused(FEE_CHANGED, "fee_changed"))
      .mockResolvedValueOnce(list(now));
    confirm();

    expect((await screen.findByRole("alert")).textContent).toBe(FEE_CHANGED);
    expect(screen.queryByText(UNKNOWN)).toBeNull();
    expect(reads()).toBe(2);
    expect(screen.getByRole("textbox")).toHaveProperty("value", "200");
    expect(shown().slice(1)).toEqual(total);
    expect(asked()).toEqual([{ cents: 20_000, fee: 628, revision: 4 }]);

    send
      .mockResolvedValueOnce(Response.json({ revision: 5 }))
      .mockResolvedValueOnce(list({ ...now, revision: 5 }));
    confirm();
    await waitFor(() => expect(asked()).toHaveLength(2));
    expect(asked()[1]).toEqual({ cents: 20_000, fee, revision: 4 });
    await screen.findByText("Amount change requested.");
    expect(screen.queryByText(FEE_CHANGED)).toBeNull();
  },
);

test("takes the notice away when the donor types another amount", async () => {
  await changeTo("200");
  send
    .mockResolvedValueOnce(refused(FEE_CHANGED, "fee_changed"))
    .mockResolvedValueOnce(list({ card_rate_bps: 220 }));
  confirm();
  await screen.findByText(FEE_CHANGED);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "50" } });
  expect(screen.queryByText(FEE_CHANGED)).toBeNull();
});

test("says why another refusal changed nothing, and shows the gift as it is now", async () => {
  const words = "This gift has changed. Reload before trying again.";
  await changeTo("200");
  send
    .mockResolvedValueOnce(refused(words))
    .mockResolvedValueOnce(list({ revision: 5 }));
  confirm();
  await screen.findByText(words);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByText(UNKNOWN)).toBeNull();
  expect(reads()).toBe(2);
});

test.each([
  ["an answer that never came", null],
  ["a server that failed", 503],
])("still calls the result unknown after %s", async (_what, status) => {
  await changeTo("200");

  if (status === null) {
    send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  } else {
    send.mockResolvedValueOnce(Response.json({ error: "Try." }, { status }));
  }

  confirm();
  await screen.findByText(UNKNOWN);
  expect(screen.queryByText(FEE_CHANGED)).toBeNull();
  expect(reads()).toBe(1);
});
