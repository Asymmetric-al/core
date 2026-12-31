// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import PaymentAccountsPage from "../../../../../../../apps/admin/app/(app)/settings/payments/page-client";
import { forgetUnconfirmedWrites } from "../../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const TERM = "Last compared with Stripe";
const NEVER = "Not compared yet";

const STALE =
  "Payments on this account haven’t been compared with Stripe recently. Missing or mismatched payments may not be flagged.";

const TWO_CONNECTIONS =
  "Not compared automatically: this Stripe account has more than one connection.";

const ago = (days: number, ms = 0) =>
  new Date(NOW - days * DAY - ms).toISOString();

const binding = {
  id: "binding-1",
  version: 1,
  status: "active",
  provider_account_ref: "acct_test123",
  livemode: false,
  activated_at: null,
  restricted_at: null,
  disconnected_at: null,
  created_at: ago(30),
  updated_at: ago(30),
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  window.history.replaceState({}, "", "/settings/payments");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  forgetUnconfirmedWrites();
});

async function show(
  currentBinding: typeof binding & {
    payments_compared_at?: string | null;
    comparable?: boolean;
  },
) {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      tenantId: "00000000-0000-0000-0000-000000000001",
      livemode: false,
      configured: true,
      liveModeRefused: false,
      cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
      requestId: "request-1",
      legalEntities: [
        {
          id: "00000000-0000-0000-0000-000000000010",
          name: "GiveHope Organization",
          legal_name: "GiveHope Organization",
          country_code: "US",
          currency: "usd",
          tax_id: null,
          tax_time_zone: null,
          missionary_statement: null,
          missionary_statement_version: 0,
          currentBinding,
          bindings: [binding],
          openIntent: null,
        },
      ],
    }),
  );

  render(<PaymentAccountsPage />);
  await screen.findByText("GiveHope Organization");
}

const line = () => {
  const value = screen.getByText(TERM).nextElementSibling;

  if (!(value instanceof HTMLElement)) {
    throw new TypeError("The last comparison has no value");
  }

  return value;
};

const shownTime = (at: string) =>
  new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(at));

test.each([
  ["an hour ago", ago(0, 60 * 60 * 1000)],
  ["exactly three days ago", ago(3)],
])(
  "AL-2671 FR-117 8: payments compared %s show the date and time and no warning",
  async (_label, comparedAt) => {
    await show({
      ...binding,
      payments_compared_at: comparedAt,
      comparable: true,
    });

    const time = within(line()).getByText(shownTime(comparedAt));
    expect(time.tagName).toBe("TIME");
    expect(time.getAttribute("datetime")).toBe(comparedAt);
    expect(screen.queryByText(STALE)).toBeNull();
  },
);

test("AL-2671 FR-117 8: payments compared more than three days ago show the date and warn", async () => {
  const comparedAt = ago(3, 1);
  await show({
    ...binding,
    payments_compared_at: comparedAt,
    comparable: true,
  });

  expect(line().textContent).toBe(shownTime(comparedAt));
  expect(screen.getByRole("alert").textContent).toBe(STALE);
});

test("AL-2671 FR-117 8: an account connected under three days ago and never compared says so without a warning", async () => {
  await show({
    ...binding,
    created_at: ago(2),
    payments_compared_at: null,
    comparable: true,
  });

  expect(line().textContent).toBe(NEVER);
  expect(screen.queryByText(STALE)).toBeNull();
});

test("AL-2671 FR-117 8: an account connected more than three days ago and never compared says so and warns", async () => {
  await show({ ...binding, payments_compared_at: null, comparable: true });

  expect(line().textContent).toBe(NEVER);
  expect(screen.getByRole("alert").textContent).toBe(STALE);
});

test("AL-2671 FR-117 8: an account with more than one connection says it is not compared, whatever its last time", async () => {
  await show({
    ...binding,
    payments_compared_at: ago(20),
    comparable: false,
  });

  expect(line().textContent).toBe(TWO_CONNECTIONS);
  expect(screen.queryByText(STALE)).toBeNull();
});

test.each([
  [
    "a disconnected account",
    {
      ...binding,
      status: "disconnected",
      payments_compared_at: ago(20),
      comparable: true,
    },
  ],
  ["an answer from a server that does not send the time", binding],
])("AL-2671 FR-117 8: %s has no line", async (_label, currentBinding) => {
  await show(currentBinding);

  expect(screen.getByText("Connected account")).toBeTruthy();
  expect(screen.queryByText(TERM)).toBeNull();
  expect(screen.queryByText(STALE)).toBeNull();
});
