// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import AnalyticsLoading from "../../../apps/missionary/app/analytics/loading";
import AnalyticsPage from "../../../apps/missionary/app/analytics/page-client";
import { browserSessionCookiePolicy } from "../../../packages/database/session-cookie";
import { givingLastYear, metricsPath } from "../../fixtures/missionary-metrics";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED", "false");
});

afterAll(() => vi.unstubAllEnvs());

function session(id: string) {
  const email = "staff@example.test";

  return Response.json({
    user: { id: "user-1", email },
    profile: {
      id,
      user_id: "user-1",
      email,
      first_name: null,
      last_name: null,
      display_name: null,
      avatar_url: null,
    },
  });
}

type Gift = Omit<ReturnType<typeof gift>, "currency"> & {
  currency: string | null;
};

const OFFLINE_NOTICE =
  /^Checks and bank transfers [^.]*after the latest import aren’t shown yet\.$/u;

let readingSession = false;
let currentProfileId = "m-1";
let metrics: Promise<Response>;
let metricsByProfile = new Map<string, () => Promise<Response>>();

function giving(gifts: Gift[]) {
  return Promise.resolve(
    Response.json({
      currency: "USD",
      lastYear: givingLastYear(gifts, new Date()),
      donations: gifts.map((entry, index) => ({
        id: String(index),
        amount: entry.amountCents,
        currency: entry.currency,
        created_at: entry.date,
        status: entry.status,
        donation_type: entry.type,
      })),
    }),
  );
}

let waiting: ReturnType<typeof Promise.withResolvers<Response>>;

const transport = vi.fn(async (path: string, init: RequestInit) => {
  if ((init.method ?? "GET") === "GET") {
    if (path === "/api/auth/session?profile=1") {
      return readingSession ? await waiting.promise : session(currentProfileId);
    }

    const perProfile = metricsByProfile.get(path);

    if (perProfile) {
      return await perProfile();
    }

    if (path === metricsPath("m-1")) {
      return await metrics;
    }
  }

  throw new Error(`Unexpected analytics request: ${path}`);
});

async function showAnalytics() {
  await act(async () => {
    render(<AnalyticsPage />);
  });
}

/** A month offset from now, mid-month so time zones can't move it. */
function monthsAgo(months: number) {
  const now = new Date();

  return new Date(
    now.getFullYear(),
    now.getMonth() - months,
    10,
    12,
  ).toISOString();
}

const gift = (
  months: number,
  amountCents: number,
  donorId: string | null,
  type: "recurring" | "one_time" | "offline" = "recurring",
) => ({
  amountCents,
  currency: "USD",
  date: monthsAgo(months),
  donorId,
  type,
  status: "completed",
});

beforeEach(() => {
  readingSession = false;
  currentProfileId = "m-1";
  metricsByProfile = new Map();
  waiting = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", transport);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  metrics = giving([
    gift(1, 10_000, "a"),
    gift(2, 10_000, "a"),
    gift(3, 5000, "b", "one_time"),
    gift(4, 15_000, null, "offline"),
    // The year before: partners a and c.
    gift(14, 10_000, "a"),
    gift(15, 10_000, "c"),
  ]);
});

afterEach(() => {
  cleanup();
  waiting.resolve(Response.json({}));
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type === "rejected") {
      throw result.value;
    }
  }

  vi.useRealTimers();
});

/** Freezes only the clock, so the months the page shows are known. */
function freezeClock(date: Date) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(date);
}

/** Each body row of a table as its cells' text. */
function bodyRows(table: HTMLElement) {
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => [...row.children].map((cell) => cell.textContent));
}

function showMonthlyAmounts() {
  const toggle = screen.getByRole("button", { name: "Monthly amounts" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");

  return toggle;
}

describe("missionary analytics", () => {
  it("describes a single gift and a single returning partner", async () => {
    metrics = giving([gift(1, 74_123, "a"), gift(13, 12_000, "a")]);
    await showAnalytics();
    expect(
      within(screen.getByRole("region", { name: "Typical gift" })).getByText(
        "One completed gift in the last 12 months",
      ),
    ).toBeTruthy();
    expect(
      within(
        screen.getByRole("region", { name: "Partners who gave again" }),
      ).getByText("1 of 1 partner from the year before gave again"),
    ).toBeTruthy();
  });

  it("identifies the missing completed gifts when a payment is still processing", async () => {
    metrics = giving([{ ...gift(1, 74_123, "a"), status: "processing" }]);
    await showAnalytics();
    expect(
      screen.getByText("No completed gifts in the last 12 months."),
    ).toBeTruthy();
  });

  it("asks for two years up to this month for the signed-in missionary", async () => {
    await showAnalytics();
    expect(transport).toHaveBeenCalledWith(
      metricsPath("m-1"),
      expect.anything(),
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Analytics" }),
    ).toBeTruthy();
    expect(
      screen.queryByText(/aren’t calculated|aren't calculated/),
    ).toBeNull();
  });

  it("states each number with a written comparison", async () => {
    await showAnalytics();

    const given = screen.getByRole("region", {
      name: "Given in the last 12 months",
    });

    for (const role of ["heading", "region", "button", "link"]) {
      const wallets = screen.queryAllByRole(role, { name: /\bwallet\b/iu });
      expect(wallets).toHaveLength(0);
    }

    expect(within(given).getByText("$400.00")).toBeTruthy();
    expect(
      within(given).getByText("Up 100% on the 12 months before ($200.00)"),
    ).toBeTruthy();

    const retention = screen.getByRole("region", {
      name: "Partners who gave again",
    });

    expect(within(retention).getByText("50%")).toBeTruthy();
    expect(
      within(retention).getByText(
        "1 of 2 partners from the year before gave again",
      ),
    ).toBeTruthy();

    const typical = screen.getByRole("region", { name: "Typical gift" });
    expect(within(typical).getByText("$100.00")).toBeTruthy();
    expect(
      within(typical).getByText("Middle of 4 gifts · average $100.00"),
    ).toBeTruthy();
  });

  it("states the middle gift as the typical one, apart from the average", async () => {
    metrics = giving([
      gift(1, 70_667, "a"),
      gift(2, 1050, "b", "one_time"),
      gift(3, 12_345, "c", "one_time"),
    ]);
    await showAnalytics();
    const typical = screen.getByRole("region", { name: "Typical gift" });
    expect(within(typical).getByText("$123.45")).toBeTruthy();
    expect(
      within(typical).getByText("Middle of 3 gifts · average $280.21"),
    ).toBeTruthy();
  });

  it("shows how people gave as parts of the whole", async () => {
    await showAnalytics();
    const mix = screen.getByRole("region", { name: "How people gave" });
    expect(within(mix).getByText("Recurring")).toBeTruthy();
    expect(within(mix).getByText("$200.00 · 50%")).toBeTruthy();
    expect(within(mix).getByText("$50.00 · 13%")).toBeTruthy();
    expect(within(mix).getByText("$150.00 · 38%")).toBeTruthy();

    // One bar split by kind, in the same colours as the home chart.
    const bar = within(mix).getByRole("img", {
      name: "Recurring 50%, One-time 13%, Offline (cash and checks) 38%",
    });

    expect(
      [...bar.children].map((part) => part.getAttribute("data-kind")),
    ).toEqual(["recurring", "one-time", "offline"]);
    // Each part is as wide as its share of the total.
    expect(
      [...bar.children].map((part) => {
        assert.instanceOf(part, HTMLElement);

        return part.style.getPropertyValue("--share");
      }),
    ).toEqual(["50%", "12.5%", "37.5%"]);
  });

  it("shows exact amounts with cents, never rounded to whole dollars", async () => {
    metrics = giving([
      gift(1, 70_667, "a"),
      gift(2, 12_345, "b", "one_time"),
      gift(14, 50_000, "a"),
    ]);
    await showAnalytics();

    const given = screen.getByRole("region", {
      name: "Given in the last 12 months",
    });

    expect(within(given).getByText("$830.12")).toBeTruthy();
    expect(
      within(given).getByText("Up 66% on the 12 months before ($500.00)"),
    ).toBeTruthy();
    const typical = screen.getByRole("region", { name: "Typical gift" });
    expect(within(typical).getByText("$415.06")).toBeTruthy();
    expect(
      within(typical).getByText("Middle of 2 gifts · average $415.06"),
    ).toBeTruthy();
    const mix = screen.getByRole("region", { name: "How people gave" });
    expect(within(mix).getByText("$706.67 · 85%")).toBeTruthy();
    expect(within(mix).getByText("$123.45 · 15%")).toBeTruthy();
  });

  it("gives the year-over-year chart a table of its monthly values", async () => {
    freezeClock(new Date(2026, 10, 10, 12));
    metrics = giving([
      gift(1, 10_000, "a"),
      gift(2, 10_000, "a"),
      gift(3, 5000, "b", "one_time"),
      gift(4, 15_000, null, "offline"),
      gift(14, 10_000, "a"),
      gift(15, 10_050, "c"),
    ]);
    await showAnalytics();

    const chart = screen.getByRole("region", {
      name: "The last 12 months beside the year before",
    });

    // The summary sentence stays as it was, with the exact amount.
    expect(
      within(chart).getByText(
        "Each month of the last 12 against the same month a year earlier. Your strongest month was Jul ($150.00).",
      ),
    ).toBeTruthy();
    // No image wrapper repeats what the table says.
    expect(within(chart).queryByRole("img")).toBeNull();
    const toggle = showMonthlyAmounts();

    const table = within(chart).getByRole("table", {
      name: "The last 12 months beside the year before, December 2025 to November 2026",
    });

    expect(table.closest(".sr-only")).toBeNull();
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["Month", "Last 12 months", "Year before"]);
    expect(
      within(table)
        .getAllByRole("rowheader")
        .map((header) => header.textContent),
    ).toEqual([
      "December 2025",
      "January 2026",
      "February 2026",
      "March 2026",
      "April 2026",
      "May 2026",
      "June 2026",
      "July 2026",
      "August 2026",
      "September 2026",
      "October 2026",
      "November 2026",
    ]);
    expect(bodyRows(table).slice(7)).toEqual([
      ["July 2026", "$150.00", "$0.00"],
      ["August 2026", "$50.00", "$100.50"],
      ["September 2026", "$100.00", "$100.00"],
      ["October 2026", "$100.00", "$0.00"],
      ["November 2026", "$0.00", "$0.00"],
    ]);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(chart).queryByRole("table")).toBeNull();
  });

  it("names months without the year when the 12 months share one", async () => {
    freezeClock(new Date(2026, 11, 10, 12));
    // Gifts are dated from the frozen clock, not the real one, so the test
    // keeps its data whatever today's date is.
    metrics = giving([gift(1, 10_000, "a"), gift(14, 10_000, "a")]);
    await showAnalytics();
    showMonthlyAmounts();

    const table = screen.getByRole("table", {
      name: "The last 12 months beside the year before, January 2026 to December 2026",
    });

    const months = within(table)
      .getAllByRole("rowheader")
      .map((header) => header.textContent);

    expect(months[0]).toBe("January");
    expect(months.at(-1)).toBe("December");
  });

  it("says under the figures that check and bank-transfer gifts are not shown yet (8B-R13, FR-98)", async () => {
    await showAnalytics();
    const notice = await screen.findByText(OFFLINE_NOTICE);
    const lastFigure = screen.getByRole("region", { name: "Typical gift" });

    const chart = screen.getByRole("region", {
      name: "The last 12 months beside the year before",
    });

    expect(
      lastFigure.compareDocumentPosition(notice) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      notice.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getAllByText(OFFLINE_NOTICE)).toHaveLength(1);
  });

  it("says the same when there is no gift to show, where a mailed check matters most (8B-R13, FR-98)", async () => {
    metrics = giving([]);
    await showAnalytics();
    await screen.findByText("No completed gifts in the last 12 months.");
    expect(screen.getAllByText(OFFLINE_NOTICE)).toHaveLength(1);
  });

  it("reads a gift older than both reporting years as no gifts, not as an unknown currency (FR-99)", async () => {
    metrics = giving([gift(24, 10_050, "a")]);
    await showAnalytics();
    await screen.findByText("No completed gifts in the last 12 months.");
    expect(document.body.textContent).not.toMatch(/unavailable|currenc/iu);
  });

  it("says so plainly when there is no history yet", async () => {
    metrics = giving([]);
    await showAnalytics();
    expect(
      screen.getByText("No completed gifts in the last 12 months."),
    ).toBeTruthy();
  });

  it("keeps the previous year available when there are no recent gifts", async () => {
    metrics = giving([gift(13, 15_000, "a")]);
    await showAnalytics();
    const mix = screen.getByRole("region", { name: "How people gave" });
    expect(
      within(mix).getByText("No completed gifts in the last 12 months."),
    ).toBeTruthy();
    expect(within(mix).queryByRole("img")).toBeNull();
    showMonthlyAmounts();
    expect(screen.getByRole("table").textContent).toContain("$150.00");
  });

  it("keeps the unauthenticated loading identity boundary", async () => {
    readingSession = true;
    metrics = waiting.promise;
    await showAnalytics();
    expect(transport).toHaveBeenCalledExactlyOnceWith(
      "/api/auth/session?profile=1",
      expect.anything(),
    );
    expect(
      screen.getByRole("status", { name: "Loading analytics" }),
    ).toBeTruthy();
  });

  it.each([
    ["a failed load", { error: "offline" }, 503],
    [
      "an answer without the last year",
      { currency: "USD", donations: [] },
      200,
    ],
    [
      "legacy figures without a giving summary",
      {
        currency: "USD",
        donations: [],
        current_funding: 93_157,
        raisedCents: 61_283,
        last12Cents: 74_319,
      },
      200,
    ],
  ])("reports %s with a way forward", async (_label, answer, status) => {
    metrics = Promise.resolve(Response.json(answer, { status }));
    await showAnalytics();
    expect(screen.getByRole("alert").textContent).toContain(
      "We couldn’t load your giving history.",
    );
    expect(
      screen.queryByRole("region", { name: "Given in the last 12 months" }),
    ).toBeNull();
    expect(document.body.textContent).not.toMatch(/\$[0-9]/u);
  });

  it("clears the previous missionary's retry failure card when the signed-in missionary switches mid-retry", async () => {
    const previousSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const retryM1 = Promise.withResolvers<Response>();
    const pendingM2 = Promise.withResolvers<Response>();
    let restoreCookie: (() => void) | undefined;

    try {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
      const policy = browserSessionCookiePolicy();
      assert.isNotNull(policy);

      let signal = "sig-m-1";

      const cookieSpy = vi
        .spyOn(document, "cookie", "get")
        .mockImplementation(() => `${policy.signalName}=${signal}`);

      restoreCookie = () => cookieSpy.mockRestore();

      let callsM1 = 0;

      metricsByProfile = new Map([
        [
          metricsPath("m-1"),
          () => {
            callsM1 += 1;

            return callsM1 === 1
              ? Promise.resolve(
                  Response.json({ error: "offline" }, { status: 503 }),
                )
              : retryM1.promise;
          },
        ],
        [metricsPath("m-2"), () => pendingM2.promise],
      ]);

      await showAnalytics();
      expect(screen.getByRole("alert").textContent).toContain(
        "We couldn’t load your giving history.",
      );

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(
        screen.getByRole("button", { name: "Trying again…" }),
      ).toBeTruthy();

      currentProfileId = "m-2";
      signal = "sig-m-2";

      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });

      expect(screen.queryByRole("alert")).toBeNull();
      expect(
        screen.getByRole("status", { name: "Loading analytics" }),
      ).toBeTruthy();

      await act(async () => {
        pendingM2.resolve(await giving([gift(1, 25_000, "p-2")]));
      });

      expect(
        within(
          screen.getByRole("region", { name: "Given in the last 12 months" }),
        ).getByText("$250.00"),
      ).toBeTruthy();

      await act(async () => {
        retryM1.resolve(Response.json({ error: "offline" }, { status: 503 }));
      });

      expect(screen.queryByRole("alert")).toBeNull();
      expect(
        within(
          screen.getByRole("region", { name: "Given in the last 12 months" }),
        ).getByText("$250.00"),
      ).toBeTruthy();
    } finally {
      restoreCookie?.();
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", previousSupabaseUrl);
      retryM1.resolve(Response.json({ error: "offline" }, { status: 503 }));
      pendingM2.resolve(Response.json({ error: "offline" }, { status: 503 }));
    }
  });
});

describe("Analytics currency containment", () => {
  it.each(["JPY", null, "XXX"])(
    "does not combine USD with %s",
    async (currency) => {
      metrics = giving([
        gift(1, 70_667, "a"),
        { ...gift(2, 1000, "b"), currency },
        gift(14, 1000, "a"),
      ]);
      await showAnalytics();
      expect(
        screen.getAllByText(/currencies are mixed or unknown/).length,
      ).toBeGreaterThan(0);
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryByRole("img")).toBeNull();
      expect(
        screen.getByRole("region", { name: "Given in the last 12 months" })
          .textContent,
      ).not.toMatch(/\$|Up \d|Down \d/);
      expect(
        screen.getByRole("region", { name: "Partners who gave again" })
          .textContent,
      ).toContain("100%");
    },
  );

  it.each([
    ["JPY", 1000, "¥1,000"],
    ["BHD", 1234, "1.234"],
    ["USD", Number.MAX_SAFE_INTEGER, "$90,071,992,547,409.91"],
  ])(
    "keeps %s original units in the accessible chart table",
    async (currency, amount, expected) => {
      metrics = giving([{ ...gift(1, amount, "a"), currency }]);
      await showAnalytics();
      showMonthlyAmounts();
      expect(screen.getByRole("table").textContent).toContain(expected);
    },
  );
});

// The browser suite measures the fit; jsdom has no layout, so these pin the
// class chain it depends on (see the comments in page-client.tsx).
describe("Analytics stat cards fit their figures", () => {
  const STAT_TITLES = [
    "Given in the last 12 months",
    "Partners who gave again",
    "Typical gift",
  ];

  it("goes three across from the cards' own column width, not the viewport alone", async () => {
    await showAnalytics();

    const grids = new Set(
      STAT_TITLES.map(
        (name) => screen.getByRole("region", { name }).parentElement,
      ),
    );

    expect(grids.size).toBe(1);
    const [grid] = [...grids];
    expect(grid?.classList.contains("md:@2xl/stats:grid-cols-3")).toBe(true);
    expect(grid?.classList.contains("md:grid-cols-3")).toBe(false);
    expect(grid?.parentElement?.classList.contains("@container/stats")).toBe(
      true,
    );
  });

  it("steps a value down one size in a card too narrow for six figures, never truncating it", async () => {
    await showAnalytics();

    for (const name of STAT_TITLES) {
      const card = screen.getByRole("region", { name });
      const content = card.querySelector('[data-slot="card-content"]');
      const value = content?.querySelector("p");
      // The repository lint rejects restyling CardContent from the app
      // (shadcn/no-restyle), so a plain wrapper the width of the content box
      // is the query container.
      const valueBox = value?.parentElement;
      expect(valueBox?.parentElement).toBe(content);
      expect(valueBox?.classList.contains("@container/stat")).toBe(true);
      expect(value?.classList.contains("text-2xl")).toBe(true);
      expect(value?.classList.contains("@min-[14rem]/stat:text-3xl")).toBe(
        true,
      );
      expect(value?.classList.contains("wrap-anywhere")).toBe(true);
      expect(value?.classList.contains("text-3xl")).toBe(false);

      for (const element of [card, content, valueBox, value]) {
        expect(element?.className).not.toMatch(
          /\b(truncate|text-ellipsis|line-clamp-\d|overflow-hidden|overflow-clip)\b/,
        );
      }
    }
  });

  it.each(["route", "metrics"])(
    "keeps the heading, three stats and two stacked reports while loading the %s",
    async (stage) => {
      if (stage === "route") {
        render(<AnalyticsLoading />);
      } else {
        metrics = waiting.promise;
        await showAnalytics();
      }

      const skeleton = '[data-slot="skeleton"]';
      expect(document.querySelectorAll(skeleton)).toHaveLength(5);
      expect(
        screen.getByRole("heading", { level: 1, name: "Analytics" }),
      ).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
      const status = screen.getByRole("status", { name: "Loading analytics" });
      const grid = status.firstElementChild;
      expect(status.classList.contains("@container/stats")).toBe(true);
      expect(grid?.classList.contains("md:@2xl/stats:grid-cols-3")).toBe(true);
      expect(grid?.classList.contains("md:grid-cols-3")).toBe(false);
      expect(grid?.querySelectorAll(skeleton)).toHaveLength(STAT_TITLES.length);
      expect(status.querySelectorAll(`:scope > ${skeleton}`)).toHaveLength(2);
    },
  );
});
