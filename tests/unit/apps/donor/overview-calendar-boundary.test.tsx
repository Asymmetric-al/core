// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { DonorDashboardMainBody } from "../../../../apps/donor/features/donor/components/donor-dashboard-main-body";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

const machineZone =
  process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

const missionary = { id: "m-ana", name: "Ana Diaz", avatarUrl: null };

function gift(id: string, date: string, amountCents: number, status = "Paid") {
  return {
    id,
    date,
    amountCents,
    amount: amountCents / 100,
    refundedAmountCents: 0,
    refundedAmount: 0,
    currency: "usd",
    status,
    type: "One-Time",
    method: "Card",
    statementYear: Number(date.slice(0, 4)),
    designation: {
      id: missionary.id,
      name: missionary.name,
      type: "missionary",
      avatarUrl: null,
    },
    missionary,
    fund: null,
  };
}

function stubApi(donations: ReturnType<typeof gift>[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url.endsWith("/api/donor/portal")) {
        return Promise.resolve(
          Response.json({
            portal: {
              profile: { displayName: "Avery Lopez" },
              summary: { statementYears: [2026] },
              donations,
              donationsComplete: true,
              recurringGifts: [],
              organizationWebsiteHost: null,
            },
          }),
        );
      }

      if (url.endsWith("/api/donor/payment-methods")) {
        return Promise.resolve(
          Response.json({ status: "not_linked", methods: [] }),
        );
      }

      if (url.includes("/api/posts?")) {
        return Promise.resolve(Response.json({ posts: [] }));
      }

      return Promise.reject(new Error(`Unexpected request: ${url}`));
    }),
  );
}

async function settle(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function mountAt(now: Date) {
  vi.useFakeTimers({ now });
  render(
    <QueryProvider>
      <DonorDashboardMainBody />
    </QueryProvider>,
  );

  for (let step = 0; step < 10; step += 1) {
    await settle(10);
  }
}

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  vi.stubEnv("TZ", machineZone);
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("answers for 2027 after an overview mounted on 31 December crosses midnight", async () => {
  stubApi([
    gift("jan-a", "2027-01-01", 50_000),
    gift("jan-b", "2027-01-01", 20_667),
    gift("dec", "2026-12-15", 10_000),
  ]);
  await mountAt(new Date(2026, 11, 31, 23, 59));
  const before = screen.getByRole("region", { name: "Given in 2026" });
  expect(within(before).getByText("$100.00")).toBeTruthy();
  expect(within(before).getByText("1 gift")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Download 2026 giving activity" }),
  ).toBeNull();

  await settle(60_000);

  expect(screen.queryByRole("region", { name: "Given in 2026" })).toBeNull();
  const after = screen.getByRole("region", { name: "Given in 2027" });
  expect(within(after).getByText("$706.67")).toBeTruthy();
  expect(within(after).getByText("2 gifts")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Download 2026 giving activity" }),
  ).toBeTruthy();
});

test.each([
  {
    boundary: "an ordinary month",
    date: "2026-11-16T15:00:00",
    lastEvening: "2026-12-31T23:59:00-05:00",
  },
  {
    boundary: "the autumn clock change",
    date: "2026-10-01",
    lastEvening: "2026-11-15T23:59:00-05:00",
  },
  {
    boundary: "the spring clock change",
    date: "2026-02-01T23:30:00-05:00",
    lastEvening: "2026-03-18T23:59:00-04:00",
  },
])(
  "keeps the failed gift through day 45 and clears it at local midnight across $boundary",
  async ({ date, lastEvening }) => {
    vi.stubEnv("TZ", "America/New_York");
    stubApi([gift("failed", date, 3000, "Failed")]);
    await mountAt(new Date(lastEvening));
    expect(screen.getByText("A gift didn’t go through")).toBeTruthy();

    await settle(60_000);

    expect(screen.queryByText("A gift didn’t go through")).toBeNull();
  },
);
