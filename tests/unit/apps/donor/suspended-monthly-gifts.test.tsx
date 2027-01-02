// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

const TENANT = "00000000-0000-4000-8000-000000000001";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000d1";
const USER = "00000000-0000-4000-8000-0000000000a1";
const GROUP = "6f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a10";

function gift(status: "active" | "stop_pending", revision: number) {
  return {
    group_id: GROUP,
    status,
    can_edit: false,
    revision,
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
}

const sent = vi.fn<typeof fetch>();
const closure = vi.fn<typeof fetch>();

beforeEach(() => {
  window.history.replaceState(null, "", "/auth/monthly-gifts");
  vi.resetModules();
  sent.mockReset();
  closure.mockReset();
  closure.mockResolvedValue(Response.json({ available: false }));
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>((input, init) =>
      input === "/api/auth/account-closure"
        ? closure(input, init)
        : sent(input, init),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

test("offers only the stop, sends it on the page's own route and scope, and then reads stop pending", async () => {
  sent
    .mockResolvedValueOnce(
      Response.json({ commitments: [gift("active", 1)], nextCursor: null }),
    )
    .mockResolvedValueOnce(
      Response.json({ revision: 2, status: "stop_pending" }, { status: 202 }),
    )
    .mockResolvedValue(
      Response.json({
        commitments: [gift("stop_pending", 2)],
        nextCursor: null,
      }),
    );

  const { SuspendedMonthlyGifts } =
    await import("../../../../apps/donor/app/auth/monthly-gifts/suspended-monthly-gifts");

  const { QueryProvider } =
    await import("../../../../packages/database/providers/query-provider");

  render(
    <QueryProvider>
      <SuspendedMonthlyGifts
        scope={{
          userId: USER,
          tenantId: TENANT,
          assignmentId: ASSIGNMENT,
          addressPrefix: "",
        }}
      />
    </QueryProvider>,
  );

  const stop = await screen.findByRole("button", {
    name: "Stop monthly gift",
  });

  expect(
    screen.getByText("Amount and card changes are unavailable."),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Change/ })).toBeNull();
  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Stop monthly gift"]);

  fireEvent.click(stop);
  fireEvent.click(screen.getByRole("button", { name: "Confirm stop" }));

  await expect(
    screen.findByText(
      "We’ve requested a stop. Payments may continue until the payment provider confirms.",
    ),
  ).resolves.toBeTruthy();

  const calls = sent.mock.calls.map(([address, init]) => {
    const headers = new Headers(init?.headers);

    return [
      z.string().parse(address),
      init?.method ?? "GET",
      headers.get("x-asym-tenant"),
      headers.get("x-asym-assignment"),
    ];
  });

  expect(calls.slice(0, 3)).toEqual([
    ["/api/donor/suspended/recurring", "GET", TENANT, ASSIGNMENT],
    [
      `/api/donor/suspended/recurring/${GROUP}/cancel`,
      "POST",
      TENANT,
      ASSIGNMENT,
    ],
    ["/api/donor/suspended/recurring", "GET", TENANT, ASSIGNMENT],
  ]);

  const stopBody = z
    .strictObject({ revision: z.int(), key: z.uuid() })
    .parse(JSON.parse(z.string().parse(sent.mock.calls[1]?.[1]?.body)));

  expect(stopBody.revision).toBe(1);
});

test("lists every gift with its stop when one still awaits proof", async () => {
  const unverified = "7a2e8d64-1b5c-4e49-8a1f-4d2a9a7e3b21";

  sent.mockResolvedValue(
    Response.json({
      commitments: [
        gift("active", 1),
        {
          group_id: unverified,
          status: "active",
          revision: 1,
          ctrl_state: "managed",
          unverified: true,
          can_request_stop: true,
          stop_failed: false,
          can_edit: false,
        },
      ],
      nextCursor: null,
    }),
  );

  const { SuspendedMonthlyGifts } =
    await import("../../../../apps/donor/app/auth/monthly-gifts/suspended-monthly-gifts");

  const { QueryProvider } =
    await import("../../../../packages/database/providers/query-provider");

  render(
    <QueryProvider>
      <SuspendedMonthlyGifts
        scope={{
          userId: USER,
          tenantId: TENANT,
          assignmentId: ASSIGNMENT,
          addressPrefix: "",
        }}
      />
    </QueryProvider>,
  );

  await expect(
    screen.findByRole("heading", { name: "Unverified monthly gift" }),
  ).resolves.toBeTruthy();
  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Stop monthly gift", "Stop monthly gift"]);
});

test.each([false, true])(
  "shows no live gift and respects account closure availability (%s)",
  async (available) => {
    closure.mockResolvedValue(Response.json({ available }));
    sent.mockResolvedValue(
      Response.json({ commitments: [], nextCursor: null }),
    );

    const { SuspendedMonthlyGifts } =
      await import("../../../../apps/donor/app/auth/monthly-gifts/suspended-monthly-gifts");

    const { QueryProvider } =
      await import("../../../../packages/database/providers/query-provider");

    render(
      <QueryProvider>
        <SuspendedMonthlyGifts
          scope={{
            userId: USER,
            tenantId: TENANT,
            assignmentId: ASSIGNMENT,
            addressPrefix: "",
          }}
        />
      </QueryProvider>,
    );

    await expect(
      screen.findByText(
        "You have no live monthly gifts with this organization.",
      ),
    ).resolves.toBeTruthy();
    expect(closure).toHaveBeenCalledOnce();

    const action = { name: "Send a code" };

    const buttons = available
      ? await screen.findAllByRole("button", action)
      : screen.queryAllByRole("button");

    expect(buttons).toHaveLength(available ? 1 : 0);
  },
);
