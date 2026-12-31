// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";

import { MonthlyGifts } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/recurring-controls";
import { toast } from "sonner";
import { entryAt } from "../../../../packages/api/tests/fixtures/defined";
import { DonorCommitment } from "@asym/api/donate/recurring-contract";
import type { JsonObject } from "@asym/database/types";
import { RecurringCommitmentsPanel } from "../../../../apps/admin/app/(app)/contributions/recurring-commitments-panel";
import {
  InfiniteQueryObserver,
  MutationObserver,
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

type MonthlyRead = {
  data?: JsonObject[];
  isError?: boolean;
  isPending?: boolean;
  error?: { status: number };
};

const apiFetch = vi.fn<typeof fetch>();
let monthlyRead: MonthlyRead = {};

const requestKey: unknown = expect.any(String);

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

const queryKey = ["donor", "recurring", "donor"];

function monthlyPage(data: JsonObject[]) {
  return {
    pages: [{ gifts: DonorCommitment.array().parse(data), nextCursor: null }],
    pageParams: [null],
  };
}

function monthlyResponse(...commitments: JsonObject[]) {
  return Response.json({ commitments, nextCursor: null });
}

function seededClient({ data, isError, error, isPending }: MonthlyRead) {
  const client = new QueryClient();

  client.setQueryDefaults(queryKey, {
    retryOnMount: false,
    refetchOnMount: false,
    enabled: !isPending,
  });

  const query = client
    .getQueryCache()
    .build(client, client.defaultQueryOptions({ queryKey }));

  if (data) {
    client.setQueryData(queryKey, monthlyPage(data));
  }

  if (isError) {
    query.setState({
      status: "error",
      error: Object.assign(new Error("Monthly gifts unavailable"), error),
    });
  }

  return client;
}

function show(hasLegacy: boolean, wallet = false) {
  const client = seededClient(monthlyRead);

  const view = render(
    <MonthlyGifts donorId="donor" hasLegacy={hasLegacy} wallet={wallet}>
      <p>Earlier page</p>
    </MonthlyGifts>,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );

  return { client, view };
}

function showFromApi(wallet = false) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MonthlyGifts donorId="donor" hasLegacy={false} wallet={wallet}>
        <p>Earlier page</p>
      </MonthlyGifts>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  const unexpected: string[] = [];

  apiFetch.mockImplementation(async (input) => {
    const path = input instanceof Request ? input.url : String(input);
    unexpected.push(path);
    throw new Error(`Unexpected monthly request to ${path}`);
  });
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    apiFetch(input, {
      ...init,
      headers: Object.fromEntries(new Headers(init?.headers)),
    }),
  );

  return () => {
    if (unexpected.length > 0) {
      throw new Error(
        `Unexpected monthly requests to ${unexpected.join(", ")}`,
      );
    }
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  apiFetch.mockReset();
  monthlyRead = {};
});

test("keeps the existing page while monthly gifts load", () => {
  monthlyRead = { isPending: true, isError: false };
  show(true);
  expect(screen.getByText("Earlier page")).toBeTruthy();
  expect(
    screen.getByRole("status", { name: "Loading monthly gifts" }),
  ).toBeTruthy();
});

test("keeps the existing page above the load error when monthly gifts fail", () => {
  monthlyRead = { isPending: false, isError: true };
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
    monthlyRead = {
      isPending: phase === "loading",
      isError: phase === "failed",
    };
    show(false);
    expect(screen.queryByText("Earlier page")).toBeNull();

    const indicator =
      phase === "failed"
        ? screen.getByRole("button", { name: "Try again" })
        : screen.getByRole("status", { name: "Loading monthly gifts" });

    expect(indicator).toBeTruthy();
  },
);

test("keeps an older wallet failure and retry available alongside monthly cards with no loaded methods", () => {
  const retry = vi.fn<React.MouseEventHandler<HTMLButtonElement>>();
  render(
    <QueryClientProvider client={seededClient({ data: [gift] })}>
      <MonthlyGifts donorId="donor" hasLegacy={false} wallet>
        <p role="alert">We couldn’t load your payment methods.</p>
        <button type="button" onClick={retry}>
          Try again
        </button>
      </MonthlyGifts>
    </QueryClientProvider>,
  );
  expect(screen.getByText(/ending in 4242/i)).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toMatch(/payment methods/);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledOnce();
});

test("keeps a known gift visible with a retry after a failed refresh", () => {
  const refetch = vi.spyOn(InfiniteQueryObserver.prototype, "refetch");
  apiFetch.mockResolvedValueOnce(monthlyResponse(gift));
  monthlyRead = { data: [gift], isError: true };
  show(false);
  expect(screen.getByText("$25.00 a month")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(refetch).toHaveBeenCalledOnce();
  expect(apiFetch).toHaveBeenCalledOnce();
  expect(entryAt(apiFetch.mock.calls, 0)[0]).toBe("/api/donor/recurring");
  expect(entryAt(apiFetch.mock.calls, 0)[1]?.credentials).toBe("same-origin");
});

test.each([401, 403, 404])(
  "withholds cached monthly gifts when access is refused with %s",
  (status) => {
    monthlyRead = { data: [gift], isError: true, error: { status } };
    show(false);
    expect(screen.queryByText("$25.00 a month")).toBeNull();
    expect(screen.getByRole("alert")).toBeTruthy();
  },
);

test("shows monthly gifts in place of an empty earlier list", () => {
  monthlyRead = { isPending: false, isError: false, data: [gift] };
  show(false);
  expect(screen.getByText("$25.00 a month")).toBeTruthy();
  expect(screen.queryByText("Earlier page")).toBeNull();
});

test.each([
  {
    wallet: false,
    giving_tz: "America/Los_Angeles",
    zone: "Pacific Time (America/Los_Angeles)",
    anchor_date: "2028-01-31",
    next_date: "2028-02-29",
    start: "Jan 31, 2028",
    dates: "Feb 29, 2028, Mar 31, 2028, Apr 30, 2028",
  },
  {
    wallet: true,
    giving_tz: "UTC",
    zone: "Coordinated Universal Time (UTC)",
    anchor_date: "2028-12-31",
    next_date: "2029-01-31",
    start: "Dec 31, 2028",
    dates: "Jan 31, 2029, Feb 28, 2029, Mar 31, 2029",
  },
])(
  "shows calendar dates across short months without moving the monthly start (wallet $wallet)",
  ({ wallet, giving_tz, zone, anchor_date, next_date, start, dates }) => {
    vi.stubEnv("TZ", "Pacific/Honolulu");
    monthlyRead = { data: [{ ...gift, giving_tz, anchor_date, next_date }] };
    show(true, wallet);
    expect(screen.getByText(/^Started /).textContent).toBe(`Started ${start}`);
    const upcoming = screen.getByText(/^Next gifts/);
    expect(upcoming.textContent).toContain(dates);
    expect(upcoming.textContent).toContain(zone);
  },
);

test("keeps the stored billing zone and dates when the browser cannot name it", () => {
  monthlyRead = { data: [{ ...gift, giving_tz: "Unknown/Zone" }] };
  show(false);
  const upcoming = screen.getByText(/^Next gifts/);
  expect(upcoming.textContent).toContain("Unknown/Zone");
  expect(upcoming.textContent).toContain("Jan 5, 2027");
});

test("previews the exact next gift date and same-day rule before an amount change", () => {
  vi.stubEnv("TZ", "Pacific/Honolulu");
  monthlyRead = {
    data: [{ ...gift, anchor_date: "2028-01-31", next_date: "2028-02-29" }],
  };
  show(false);
  fireEvent.click(screen.getByRole("button", { name: /Change amount/ }));
  expect(screen.getByRole("textbox").getAttribute("aria-required")).toBe(
    "true",
  );
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "20.35" } });
  const preview = screen.getByText(/^Request \$20\.35/);
  expect(preview.textContent).toContain("from Feb 29, 2028");
  expect(preview.textContent).toContain("on a gift date applies next month");
  expect(apiFetch).not.toHaveBeenCalled();
});

test("lists what a changed monthly gift with the fee comes to, as checkout does", () => {
  const [water] = gift.lines;
  assert.isDefined(water);
  monthlyRead = {
    data: [
      {
        ...gift,
        cover_fees: true,
        amount_cents: 7755,
        lines: [
          { ...water, label: "Clean Water Project" },
          {
            line_id: "0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5f",
            label: "Ana Diaz",
            amount_cents: 5000,
            is_fee_cover: false,
          },
          {
            line_id: "0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d60",
            label: "Processing fee",
            amount_cents: 255,
            is_fee_cover: true,
          },
        ],
      },
    ],
  };
  show(false);

  const shown = () => {
    const lines = screen.queryByRole("list", { name: "Your payment" });

    return lines
      ? within(lines)
          .getAllByRole("listitem")
          .map((line) => line.textContent)
      : null;
  };

  fireEvent.click(
    screen.getByRole("button", { name: /Change amount.*Clean Water Project/ }),
  );
  expect(shown()).toBeNull();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "50" } });

  expect(shown()).toEqual([
    "Gift to Clean Water Project$50.00",
    "Gift to Ana Diaz$50.00",
    "Card processing fee$3.30",
    "Total each month$103.30",
  ]);
  expect(screen.getByText(/^Request \$50\.00/).textContent).toContain(
    "your monthly total would be $103.30. Other destinations stay the same.",
  );
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "x" } });
  expect(shown()).toBeNull();
});

test("works out a changed monthly gift at the organization's present card rate, and asks for that fee (AL-705)", async () => {
  const [water] = gift.lines;
  assert.isDefined(water);
  monthlyRead = {
    data: [
      {
        ...gift,
        cover_fees: true,
        card_rate_bps: 220,
        amount_cents: 5181,
        lines: [
          { ...water, amount_cents: 5000 },
          {
            line_id: "0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d60",
            label: "Processing fee",
            amount_cents: 181,
            is_fee_cover: true,
          },
        ],
      },
    ],
  };
  show(false);
  expect(screen.getByText("$51.81 a month")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Change amount/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "100" } });

  expect(
    within(screen.getByRole("list", { name: "Your payment" }))
      .getAllByRole("listitem")
      .map((line) => line.textContent),
  ).toEqual([
    "Gift to General fund$100.00",
    "Card processing fee$2.56",
    "Total each month$102.56",
  ]);
  apiFetch
    .mockResolvedValueOnce(Response.json({ revision: 2 }))
    .mockResolvedValueOnce(monthlyResponse(gift));
  fireEvent.click(screen.getByRole("button", { name: "Confirm amount" }));

  const body: unknown = expect.stringContaining('"cents":10000,"fee":256');

  await waitFor(() =>
    expect(apiFetch).toHaveBeenCalledWith(
      expect.stringContaining("/amount"),
      expect.objectContaining({ body }),
    ),
  );
});

const FEE_STAYS =
  "The organization no longer asks donors to pay the card processing fee, so the fee in this gift doesn’t go up. To give without it, stop this gift and start a new one.";

test.each([
  ["up", false, 220, "200", "$3.30", "$203.30", 330],
  ["up, at a higher rate of now", false, 500, "200", "$3.30", "$203.30", 330],
  ["down", false, 220, "50", "$1.43", "$51.43", 143],
  [
    "up while donors can add the fee",
    true,
    220,
    "200",
    "$4.81",
    "$204.81",
    481,
  ],
  [
    "up, from a server that didn't say",
    undefined,
    220,
    "200",
    "$4.81",
    "$204.81",
    481,
  ],
] as const)(
  "shows and asks for the fee of a monthly gift that goes %s (AL-705)",
  async (_way, offered, rate, typed, fee, total, cents) => {
    const [water] = gift.lines;
    assert.isDefined(water);
    monthlyRead = {
      data: [
        {
          ...gift,
          cover_fees: true,
          card_fee_offered: offered,
          card_rate_bps: rate,
          amount_cents: 10_330,
          lines: [
            { ...water, amount_cents: 10_000 },
            {
              line_id: "0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d60",
              label: "Processing fee",
              amount_cents: 330,
              is_fee_cover: true,
            },
          ],
        },
      ],
    };
    show(false);
    expect(screen.queryByText(FEE_STAYS)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Change amount/ }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: typed } });

    expect(
      within(screen.getByRole("list", { name: "Your payment" }))
        .getAllByRole("listitem")
        .map((line) => line.textContent)
        .slice(1),
    ).toEqual([`Card processing fee${fee}`, `Total each month${total}`]);
    expect(screen.queryAllByText(FEE_STAYS)).toHaveLength(
      offered === false ? 1 : 0,
    );
    apiFetch
      .mockResolvedValueOnce(Response.json({ revision: 2 }))
      .mockResolvedValueOnce(monthlyResponse(gift));
    fireEvent.click(screen.getByRole("button", { name: "Confirm amount" }));

    const body: unknown = expect.stringContaining(`"fee":${cents}`);

    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith(
        expect.stringContaining("/amount"),
        expect.objectContaining({ body }),
      ),
    );
  },
);

test("says nothing about a fee when a monthly gift without one changes after the organization stopped asking for it (AL-705)", () => {
  monthlyRead = { data: [{ ...gift, card_fee_offered: false }] };
  show(false);
  fireEvent.click(screen.getByRole("button", { name: /Change amount/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "200" } });
  expect(screen.queryByText(FEE_STAYS)).toBeNull();
});

test("lists no fee when the donor's monthly gift has none", () => {
  monthlyRead = { data: [gift] };
  show(false);
  fireEvent.click(screen.getByRole("button", { name: /Change amount/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "30" } });

  expect(
    within(screen.getByRole("list", { name: "Your payment" }))
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual(["Gift to General fund$30.00", "Total each month$30.00"]);
});

test.each(["retry", "another control"])(
  "loads an older gift after a page retry and respects focus on %s",
  async (focus) => {
    const earlier = {
      ...gift,
      group_id: "61a05867-82ae-4cc4-87bb-df2395dce553",
      amount_cents: 3500,
      lines: [
        { ...entryAt(gift.lines, 0), label: "Teachers", amount_cents: 3500 },
      ],
    };

    apiFetch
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
    expect(apiFetch.mock.calls.map(([path]) => path)).toEqual([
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

  apiFetch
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
  expect(entryAt(apiFetch.mock.calls, 1)[0]).toBe(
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

  apiFetch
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
  expect(entryAt(apiFetch.mock.calls, 1)[0]).toBe(
    `/api/donor/recurring?after=${encodeURIComponent(cursor)}`,
  );
});

test.each([`other:${gift.group_id}`, "history:invalid", "current:"])(
  "rejects an invalid monthly page cursor (%s)",
  async (nextCursor) => {
    apiFetch.mockResolvedValueOnce(
      Response.json({ commitments: [gift], nextCursor }),
    );
    showFromApi();
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /load monthly gifts/i,
    );
    expect(
      screen.queryByRole("button", { name: "Show more monthly gifts" }),
    ).toBeNull();
    expect(apiFetch).toHaveBeenCalledOnce();
  },
);

test.each([false, true])(
  "hides restricted edits but keeps a stop available in the gift list (wallet %s)",
  async (wallet) => {
    apiFetch.mockResolvedValueOnce(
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
    }

    expect(
      Boolean(screen.queryByRole("button", { name: "Confirm stop" })),
    ).toBe(!wallet);
  },
);

const disconnected = {
  ...gift,
  ctrl_state: "control_lost",
  can_request_stop: true,
  can_edit: false,
};

const parked = { revision: 2, status: "stop_pending", outcome: "parked" };

const cancel = { action: "cancel", body: { revision: 1, key: requestKey } };

function parkStop(row: JsonObject) {
  apiFetch
    .mockResolvedValueOnce(Response.json(parked, { status: 202 }))
    .mockResolvedValueOnce(monthlyResponse(row));
}

function observeChange() {
  const change = vi.spyOn(MutationObserver.prototype, "mutate");

  async function expectPost(action: string) {
    const posts = apiFetch.mock.calls.filter(
      ([, init]) => init?.method === "POST",
    );

    expect(posts).toHaveLength(1);
    const [path, init] = entryAt(posts, 0);
    expect(path).toBe(`/api/donor/recurring/${gift.group_id}/${action}`);
    expect(init?.credentials).toBe("same-origin");
    expect(init?.headers).toMatchObject({ "content-type": "application/json" });
    const body: unknown = await new Response(init?.body).json();
    expect(change).toHaveBeenCalledExactlyOnceWith({ action, body });
  }

  return { change, expectPost };
}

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
    const { change, expectPost } = observeChange();

    const row = { ...disconnected, status };
    apiFetch.mockResolvedValueOnce(monthlyResponse(row));
    showFromApi();

    const stop = await screen.findByRole("button", {
      name: "Stop monthly gift",
    });

    expect(screen.queryByRole("button", { name: /amount|card/i })).toBeNull();
    fireEvent.click(stop);
    expect(screen.getByText(/payments may continue/i)).toBeTruthy();
    expect(screen.getByText(/contact the organization/i)).toBeTruthy();
    expect(screen.queryByText(/no charge today|provider.*confirm/i)).toBeNull();
    expect(change).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledOnce();
    parkStop(row);
    fireEvent.click(
      screen.getByRole("button", { name: "Record stop request" }),
    );
    await expectRecordedStop();
    expect(change).toHaveBeenCalledExactlyOnceWith(cancel);
    await expectPost("cancel");
  },
);

test("reports a parked stop when the gift disconnects during confirmation", async () => {
  const { change, expectPost } = observeChange();
  monthlyRead = { data: [gift] };
  show(false);
  fireEvent.click(screen.getByRole("button", { name: "Stop monthly gift" }));
  parkStop(gift);
  fireEvent.click(screen.getByRole("button", { name: "Confirm stop" }));
  await expectRecordedStop();
  expect(change).toHaveBeenCalledExactlyOnceWith(cancel);
  await expectPost("cancel");
});

test("uses a later managed stop result after a disconnected request was recorded", async () => {
  monthlyRead = { data: [disconnected] };

  const { change, expectPost } = observeChange();
  const { client, view } = show(false);

  fireEvent.click(screen.getByRole("button", { name: "Stop monthly gift" }));
  parkStop(disconnected);
  fireEvent.click(screen.getByRole("button", { name: "Record stop request" }));
  await expectRecordedStop();
  expect(change).toHaveBeenCalledExactlyOnceWith(cancel);
  await expectPost("cancel");
  client.setQueryData(queryKey, monthlyPage([{ ...failedStop, revision: 2 }]));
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
  const { change } = observeChange();
  monthlyRead = {
    data: [{ ...failedStop, ctrl_state: "control_lost", stop_failed: false }],
  };
  show(false);
  expect(screen.getByText("Stop pending")).toBeTruthy();
  await expectRecordedStop();
  expect(change).not.toHaveBeenCalled();
  expect(apiFetch).not.toHaveBeenCalled();
});

test.each([
  { ...gift, ctrl_state: "control_lost" },
  { ...disconnected, can_request_stop: false },
  { ...disconnected, ctrl_state: "quarantined" },
  { ...disconnected, status: "pending" },
  { ...disconnected, status: "not_started" },
  { ...disconnected, status: "cancelled" },
])("withholds changes for $ctrl_state / $status / $can_request_stop", (row) => {
  monthlyRead = { data: [row] };
  show(false);
  expect(screen.queryByRole("button")).toBeNull();
});

test("keeps the disconnected wallet read-only even when a stop is available in the gift list", () => {
  monthlyRead = { data: [disconnected] };
  show(false, true);
  expect(screen.queryByRole("button")).toBeNull();
});

test("does not say a disconnected stop was recorded after a refused request", async () => {
  const { change, expectPost } = observeChange();
  monthlyRead = { data: [disconnected] };
  show(false);
  fireEvent.click(screen.getByRole("button", { name: "Stop monthly gift" }));
  apiFetch.mockResolvedValueOnce(
    Response.json({ error: "Refused" }, { status: 403 }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Record stop request" }));
  await expect(screen.findByRole("alert")).resolves.toBeTruthy();
  expect(screen.queryByText(/stop request.*recorded/i)).toBeNull();
  expect(change).toHaveBeenCalledExactlyOnceWith(cancel);
  await expectPost("cancel");
});

test.each(["Stop failed", "Cancelled", "Access denied"])(
  "refreshes a pending stop only until it reports %s",
  async (outcome) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

    const settled =
      outcome === "Stop failed"
        ? failedStop
        : { ...failedStop, status: "cancelled", stop_failed: false };

    apiFetch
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

    await expect(
      outcome === "Access denied"
        ? screen.findByRole("alert")
        : screen.findByText(outcome),
    ).resolves.toBeTruthy();
    expect(Boolean(screen.queryByText("$25.00 a month"))).toBe(
      outcome !== "Access denied",
    );

    expect(Boolean(screen.queryByRole("button", { name: "Retry stop" }))).toBe(
      outcome === "Stop failed",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(apiFetch).toHaveBeenCalledTimes(2);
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
      apiFetch.mockResolvedValueOnce(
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
    expect(apiFetch).toHaveBeenCalledTimes(2);
  },
);

test.each(["Change amount for General fund", "Change card"])(
  "distinguishes Stop monthly gift from %s and keeps the edit notice",
  (action) => {
    monthlyRead = { data: [gift] };
    show(false);
    const stop = screen.getByRole("button", { name: "Stop monthly gift" });
    const edit = screen.getByRole("button", { name: action });
    expect(stop.dataset.variant).not.toBe(edit.dataset.variant);
    fireEvent.click(edit);
    expect(screen.getByText(/no charge today.*missed payments/i)).toBeTruthy();
    expect(screen.queryByText(/payment already in progress/i)).toBeNull();
  },
);

test.each([
  { row: gift, action: "Stop monthly gift" },
  { row: { ...gift, status: "past_due" }, action: "Stop monthly gift" },
  { row: failedStop, action: "Retry stop" },
])(
  "explains payments in progress before $action ($row.status)",
  ({ row, action }) => {
    monthlyRead = { data: [row] };
    show(false);
    const stop = screen.getByRole("button", { name: action });
    stop.focus();
    fireEvent.click(stop);
    expect(screen.queryByText(/no charge today|missed payments/i)).toBeNull();

    const confirm = screen.getByRole("button", {
      name: "Confirm stop",
      description:
        /all destinations.*payments may continue until the provider confirms/i,
    });

    expect(confirm.dataset.variant).toBe("destructive");
    expect(document.activeElement?.id).toBe(
      confirm.getAttribute("aria-describedby"),
    );
    expect(document.activeElement?.textContent).toMatch(
      /request won’t charge your card.*payment already in progress may still go through/i,
    );
    const back = screen.getByRole("button", { name: "Back" });
    back.focus();
    fireEvent.click(back);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: action }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
  },
);

test("lets the donor confirm another stop request without promising the gift has stopped", async () => {
  monthlyRead = { data: [failedStop] };
  const { change, expectPost } = observeChange();
  show(false);
  expect(screen.getByText(/payments may continue/i)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry stop" }));
  apiFetch
    .mockResolvedValueOnce(
      Response.json({ revision: 2, status: "stop_pending" }, { status: 202 }),
    )
    .mockResolvedValueOnce(
      monthlyResponse({ ...failedStop, revision: 2, stop_failed: false }),
    );
  fireEvent.click(screen.getByRole("button", { name: "Confirm stop" }));
  await waitFor(() => expect(change).toHaveBeenCalledWith(cancel));
  expect(screen.queryByText(/will stop/i)).toBeNull();
  await expect(screen.findByText("Stop pending")).resolves.toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry stop" })).toBeNull();
  await expectPost("cancel");
});

test.each([{ ctrl_state: "control_lost" }, { stop_failed: false }])(
  "withholds donor retry when a stop is already pending or control is lost",
  (override) => {
    monthlyRead = { data: [{ ...failedStop, ...override }] };
    show(false);
    expect(screen.queryByRole("button", { name: "Retry stop" })).toBeNull();
  },
);

test("distinguishes a failed amount from the last confirmed amount and offers another request", async () => {
  const row = { ...gift, amount_change: "failed" };
  monthlyRead = { data: [row] };
  const { change, expectPost } = observeChange();
  show(false);
  expect(screen.getByText(/amount change failed/i)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Change amount/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "20" } });
  expect(screen.queryByText(/will receive/)).toBeNull();
  apiFetch
    .mockResolvedValueOnce(Response.json({ revision: 2 }, { status: 202 }))
    .mockResolvedValueOnce(monthlyResponse(row));
  fireEvent.click(screen.getByRole("button", { name: "Confirm amount" }));
  await waitFor(() =>
    expect(change).toHaveBeenCalledWith({
      action: "amount",
      body: {
        revision: 1,
        key: requestKey,
        lineId: entryAt(gift.lines, 0).line_id,
        cents: 2000,
        fee: 0,
      },
    }),
  );
  await expectPost("amount");
});

test.each(["pending", "uncertain"])(
  "qualifies the amount while the change is %s and still allows a stop",
  (amount_change) => {
    monthlyRead = { data: [{ ...gift, amount_change }] };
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
    monthlyRead = {
      data: [{ ...gift, card_change: "failed", amount_change: "failed" }],
    };
    const { change, expectPost } = observeChange();
    show(false, wallet);
    expect(screen.getByText(/card change failed/i)).toBeTruthy();
    expect(screen.getByText(/amount change failed/i)).toBeTruthy();
    expect(screen.getByText(/ending in 4242/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry card change" }));
    apiFetch.mockResolvedValueOnce(
      Response.json({ error: "Setup unavailable" }, { status: 503 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Enter new card" }));
    await waitFor(() =>
      expect(change).toHaveBeenCalledWith({
        action: "payment-method/setup",
        body: { revision: 1 },
      }),
    );
    await expectPost("payment-method/setup");
  },
);

test.each([
  ["pending", /card change is pending/i],
  ["uncertain", /couldn’t confirm the card change/i],
] as const)(
  "withholds another card change while %s and keeps stop available",
  (card_change, message) => {
    monthlyRead = { data: [{ ...gift, card_change }] };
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
  monthlyRead = {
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

  const page = { commitments: [row], canCancel, canAdopt: false };
  apiFetch.mockResolvedValueOnce(Response.json(page));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecurringCommitmentsPanel />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
  await expect(screen.findByText("Stop failed")).resolves.toBeTruthy();

  return page;
}

test("requires a staff reason to requeue a failed stop and never promises cancellation", async () => {
  const success = vi.spyOn(toast, "success").mockReturnValue("monthly-stop");
  const page = await openStaff(true);
  const retry = screen.getByRole("button", { name: "Retry stop" });
  fireEvent.click(retry);
  expect(screen.getByText(/reason of 3 to 500/i)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Reason to cancel"), {
    target: { value: "Donor asked" },
  });
  expect(apiFetch).toHaveBeenCalledOnce();
  apiFetch
    .mockResolvedValueOnce(
      Response.json({
        result: { outcome: "already_stopping", group_id: gift.group_id },
      }),
    )
    .mockResolvedValueOnce(Response.json(page));
  fireEvent.click(retry);

  const headers: unknown = expect.objectContaining({
    "idempotency-key": requestKey,
  });

  await waitFor(() =>
    expect(apiFetch).toHaveBeenCalledWith(
      `/api/admin/recurring/${gift.group_id}/cancel`,
      expect.objectContaining({
        body: JSON.stringify({ reason: "Donor asked", revision: 1 }),
        credentials: "same-origin",
        method: "POST",
        headers,
      }),
    ),
  );
  await waitFor(() =>
    expect(success).toHaveBeenCalledWith(expect.stringMatching(/requested/i)),
  );
  expect(success).not.toHaveBeenCalledWith("The monthly gift will stop.");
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

const unverified = {
  group_id: gift.group_id,
  status: "active",
  revision: 1,
  ctrl_state: "managed",
  unverified: true,
  can_request_stop: true,
  stop_failed: false,
};

test("reads a gift awaiting proof only as its redacted shape", () => {
  expect(DonorCommitment.parse(unverified)).toEqual(unverified);
  expect(() =>
    DonorCommitment.parse({ ...unverified, amount_cents: 2500 }),
  ).toThrow(/amount_cents/);
  expect(() =>
    DonorCommitment.parse({
      ...gift,
      unverified: true,
      can_request_stop: true,
    }),
  ).toThrow(/unverified/);
});

test("shows a gift awaiting proof without its details and offers a stop and a confirm", async () => {
  const { change, expectPost } = observeChange();
  monthlyRead = { data: [unverified] };
  show(false);
  expect(screen.getByText("Unverified monthly gift")).toBeTruthy();
  expect(screen.getByText("Active")).toBeTruthy();
  expect(screen.queryByText(/\$|General fund|4242|visa|2026|2027/i)).toBeNull();
  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Confirm this gift", "Stop monthly gift"]);
  fireEvent.click(screen.getByRole("button", { name: "Stop monthly gift" }));
  expect(screen.getByText(/request a stop for this gift/i)).toBeTruthy();
  expect(screen.queryByText(/destinations/i)).toBeNull();
  apiFetch
    .mockResolvedValueOnce(
      Response.json({ revision: 2, status: "stop_pending" }, { status: 202 }),
    )
    .mockResolvedValueOnce(
      monthlyResponse({ ...unverified, revision: 2, status: "stop_pending" }),
    );
  fireEvent.click(screen.getByRole("button", { name: "Confirm stop" }));
  await waitFor(() => expect(change).toHaveBeenCalledWith(cancel));
  await expect(screen.findByText("Stop pending")).resolves.toBeTruthy();
  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Confirm this gift"]);
  await expectPost("cancel");
});

test("records a stop for a disconnected gift awaiting proof", async () => {
  const { change, expectPost } = observeChange();
  const row = { ...unverified, ctrl_state: "control_lost" };
  monthlyRead = { data: [row] };
  show(false);
  fireEvent.click(screen.getByRole("button", { name: "Stop monthly gift" }));
  parkStop(row);
  fireEvent.click(screen.getByRole("button", { name: "Record stop request" }));
  await expectRecordedStop();
  expect(change).toHaveBeenCalledExactlyOnceWith(cancel);
  await expectPost("cancel");
});

test.each([
  { ...unverified, can_request_stop: false },
  { ...unverified, ctrl_state: "control_lost", can_request_stop: false },
  { ...unverified, status: "past_due", can_request_stop: false },
  { ...unverified, status: "cancelled", can_request_stop: false },
  { ...unverified, status: "not_started", can_request_stop: false },
  { ...unverified, status: "pending", can_request_stop: true },
])(
  "offers no stop on a gift awaiting proof that cannot be stopped ($ctrl_state / $status / $can_request_stop)",
  (row) => {
    monthlyRead = { data: [row] };
    show(false);
    expect(screen.getByText("Unverified monthly gift")).toBeTruthy();
    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Confirm this gift"]);
    expect(screen.queryByText(/you can stop/i)).toBeNull();
  },
);

test("keeps a stop retry on a gift awaiting proof whose stop failed", () => {
  monthlyRead = {
    data: [
      {
        ...unverified,
        status: "stop_pending",
        can_request_stop: false,
        stop_failed: true,
      },
    ],
  };
  show(false);
  expect(screen.getByText("Stop failed")).toBeTruthy();
  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Confirm this gift", "Retry stop"]);
  expect(screen.queryByText(/\$|General fund|4242/)).toBeNull();
});

test("keeps the wallet's next page reachable behind a page of gifts awaiting proof", async () => {
  const later = {
    ...gift,
    group_id: "61a05867-82ae-4cc4-87bb-df2395dce553",
    amount_cents: 3500,
  };

  apiFetch
    .mockResolvedValueOnce(
      Response.json({
        commitments: [unverified],
        nextCursor: `current:${unverified.group_id}`,
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ error: "Unavailable" }, { status: 503 }),
    )
    .mockResolvedValueOnce(
      Response.json({ commitments: [later], nextCursor: null }),
    );
  showFromApi(true);

  const more = await screen.findByRole("button", {
    name: "Show more monthly gifts",
  });

  expect(screen.getByText("Earlier page")).toBeTruthy();
  expect(screen.queryByText("Unverified monthly gift")).toBeNull();
  fireEvent.click(more);
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /more monthly gifts/i,
  );
  const retry = screen.getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  const added = await screen.findByRole("heading", { name: "$35.00 a month" });
  await waitFor(() => expect(document.activeElement).toBe(added));
  expect(screen.queryByText("Unverified monthly gift")).toBeNull();
  expect(screen.getByText("Earlier page")).toBeTruthy();
});

test("focuses the first newly visible wallet gift after a gift awaiting proof", async () => {
  const later = {
    ...gift,
    group_id: "61a05867-82ae-4cc4-87bb-df2395dce553",
    amount_cents: 3500,
  };

  const hidden = {
    ...unverified,
    group_id: "7c2b9e14-5d3a-4f6b-8a1c-2e9d0f4b6a35",
  };

  apiFetch
    .mockResolvedValueOnce(
      Response.json({
        commitments: [gift],
        nextCursor: `current:${gift.group_id}`,
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ commitments: [hidden, later], nextCursor: null }),
    );
  showFromApi(true);

  const more = await screen.findByRole("button", {
    name: "Show more monthly gifts",
  });

  more.focus();
  fireEvent.click(more);
  const added = await screen.findByRole("heading", { name: "$35.00 a month" });
  await waitFor(() => expect(document.activeElement).toBe(added));
  expect(screen.queryByText("Unverified monthly gift")).toBeNull();
});

test("leaves a gift awaiting proof out of the wallet", () => {
  monthlyRead = { data: [unverified, gift] };
  show(false, true);
  expect(screen.queryByText("Unverified monthly gift")).toBeNull();
  expect(screen.getByText("$25.00 a month")).toBeTruthy();
});

test("offers no further page once access to monthly gifts is lost", () => {
  const client = seededClient({});
  client.setQueryData(queryKey, {
    pages: [
      {
        gifts: DonorCommitment.array().parse([unverified]),
        nextCursor: `current:${unverified.group_id}`,
      },
    ],
    pageParams: [null],
  });
  client
    .getQueryCache()
    .find({ queryKey })
    ?.setState({
      status: "error",
      error: Object.assign(new Error("Monthly gifts unavailable"), {
        status: 403,
      }),
    });
  render(
    <MonthlyGifts donorId="donor" hasLegacy={false} wallet>
      <p>Earlier page</p>
    </MonthlyGifts>,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  expect(screen.getByRole("alert").textContent).toMatch(/load monthly gifts/i);
  expect(
    screen.queryByRole("button", { name: "Show more monthly gifts" }),
  ).toBeNull();
});

test("opens on the monthly gift its link names", () => {
  const linked = { ...gift, group_id: "6f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a11" };
  monthlyRead = { data: [gift, { ...linked, amount_cents: 700 }] };
  window.history.replaceState(null, "", `#monthly-gift-${linked.group_id}`);

  show(false);

  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "$7.00 a month" }),
  );
  window.history.replaceState(null, "", window.location.pathname);
});

test("leaves focus alone when the link names something else", () => {
  monthlyRead = { data: [gift] };
  window.history.replaceState(null, "", "#monthly-gift-another");

  show(false);

  expect(document.activeElement).toBe(document.body);
  window.history.replaceState(null, "", window.location.pathname);
});

test("asks for a one-time link for a gift awaiting proof, shows the honest 202 copy, and never names or sends an address", async () => {
  monthlyRead = { data: [unverified] };
  show(false);

  const message =
    "If this gift can be confirmed, a link is on its way to the email address it was given with.";

  apiFetch.mockResolvedValueOnce(Response.json({ message }, { status: 202 }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm this gift" }));
  await expect(screen.findByText(message)).resolves.toBeTruthy();
  expect(
    screen.getByText("If no email arrives, contact the organization."),
  ).toBeTruthy();
  expect(apiFetch).toHaveBeenCalledOnce();
  const [path, init] = entryAt(apiFetch.mock.calls, 0);
  expect(path).toBe(`/api/donor/recurring/${unverified.group_id}/proof`);
  expect(init?.method).toBe("POST");
  await expect(new Response(init?.body).json()).resolves.toEqual({});
  expect(
    screen
      .getByRole("button", { name: "Confirm this gift" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(screen.queryByText(/@/)).toBeNull();
});

test("lets the donor ask again when the confirmation link could not be sent", async () => {
  monthlyRead = { data: [unverified] };
  show(false);
  apiFetch.mockResolvedValueOnce(
    Response.json({ error: "Unavailable" }, { status: 503 }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Confirm this gift" }));
  await expect(
    screen.findByText(/couldn’t send a link right now/i),
  ).resolves.toBeTruthy();
  expect(
    screen
      .getByRole("button", { name: "Confirm this gift" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

test("hides the confirm button for an unverified gift in the suspended view", () => {
  const client = seededClient({ data: [unverified] });

  const queryKeySuspended = ["donor", "suspended-recurring", "donor"];
  client.setQueryDefaults(queryKeySuspended, {
    retryOnMount: false,
    refetchOnMount: false,
  });
  client.setQueryData(queryKeySuspended, monthlyPage([unverified]));

  render(
    <MonthlyGifts
      donorId="donor"
      hasLegacy={false}
      wallet={false}
      source="suspended"
    >
      <p>Earlier page</p>
    </MonthlyGifts>,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  expect(screen.getByText("Unverified monthly gift")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Confirm this gift" }),
  ).toBeNull();
});
