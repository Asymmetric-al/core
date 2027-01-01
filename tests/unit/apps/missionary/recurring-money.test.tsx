// @vitest-environment jsdom

import { servePartners } from "./layout-shell";
import {
  onlineManager,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";
import { getQueryClient } from "@asym/database/providers";
import { useEffect } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { DonorsPageDetailRecurring } from "../../../../apps/missionary/app/donors/donors-page-detail-recurring";

const fixture = vi.hoisted<{
  currency: string | null;
  amount: number;
  onlyMonthly: boolean;
  failedRead: boolean;
  notSetUp: boolean;
  truncated: boolean;
  expected: number;
  support: Record<
    string,
    | string
    | number
    | boolean
    | string[]
    | Record<string, string | boolean | null>
    | null
  >;
}>(() => ({
  currency: "USD",
  amount: 70_667,
  onlyMonthly: false,
  failedRead: false,
  notSetUp: false,
  truncated: false,
  expected: 141_334,
  support: {},
}));

function SelectedPartner() {
  const {
    donors: { selectById, selected },
  } = useDonorsPageViewFields();

  useEffect(() => selectById("partner"), [selectById]);

  return (
    <>
      <button type="button" onClick={() => selectById("partner")}>
        Open the first partner
      </button>
      <button type="button" onClick={() => selectById("other-partner")}>
        Open the other partner
      </button>
      {selected ? <DonorsPageDetailRecurring donor={selected} /> : null}
    </>
  );
}

function monthlySupport(path: string, init: RequestInit) {
  if (
    (init.method ?? "GET") !== "GET" ||
    !/^\/api\/missionary\/recurring\?donorId=(?:other-)?partner$/.test(path)
  ) {
    throw new Error(`Unexpected request: ${init.method ?? "GET"} ${path}`);
  }

  if (fixture.notSetUp) {
    return Response.json(
      { error: "Not set up", code: "WORKER_RECORD_NOT_SET_UP" },
      { status: 409 },
    );
  }

  return fixture.failedRead
    ? Response.json({}, { status: 503 })
    : Response.json({
        support: [
          {
            donor_id: null,
            amount_cents: 5000,
            currency: "usd",
            status: "stop_pending",
            next_date: null,
            invoice_status: "paid",
            ...fixture.support,
          },
        ],
        truncated: fixture.truncated,
      });
}

const olderAnswer = { payment_method: "Visa ending in 4242" };

async function renderRecurring() {
  const partner = {
    id: "partner",
    name: "Partner",
    initials: "P",
    type: "Person" as const,
    status: "Active" as const,
    total_given: null,
    last_gift_date: null,
    last_gift_amount: null,
    frequency: "Monthly",
    email: "",
    phone: "",
    preferred_contact: null,
    location: "",
    address: {},
    joined_date: "2026-01-01",
    tags: [],
    score: 0,
    activities: [],
    has_active_pledge: false,
    is_anonymous: false,
    own_partner: true,
    can_edit: true,
    recurring_donations: fixture.onlyMonthly
      ? []
      : [
          {
            id: "commitment",
            amount: fixture.amount,
            currency: fixture.currency,
            frequency: "Monthly",
            status: "active",
            start_date: "2026-01-01",
            total_paid: fixture.amount,
            total_expected: fixture.expected,
            payments_completed: 1,
            payments_remaining: 1,
            ...olderAnswer,
          },
        ],
  };

  const client = servePartners(
    "missionary-1",
    [partner, { ...partner, id: "other-partner", name: "Other partner" }],
    monthlySupport,
  );

  if (fixture.failedRead || fixture.notSetUp) {
    const key = ["missionary", "monthly-support", "partner"];
    const defaults = client.getQueryDefaults(key);
    client.setQueryDefaults(key, { ...defaults, retry: false });
    onTestFinished(() => client.setQueryDefaults(key, defaults));
  }

  return await act(async () =>
    render(
      <QueryClientProvider client={client}>
        <DonorsPageViewProvider>
          <SelectedPartner />
        </DonorsPageViewProvider>
      </QueryClientProvider>,
    ),
  );
}

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: true,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }),
  });
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  fixture.currency = "USD";
  fixture.onlyMonthly = false;
  fixture.failedRead = false;
  fixture.notSetUp = false;
  fixture.truncated = false;
  fixture.amount = 70_667;
  fixture.expected = 141_334;
});

describe("recurring gift currency", () => {
  it("keeps the first monthly read loading while offline", async () => {
    await renderRecurring();
    const read = vi.fn(globalThis.fetch);
    vi.stubGlobal("fetch", read);
    onlineManager.setOnline(false);
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
    expect(read).not.toHaveBeenCalled();
    const panel = screen.getByTestId("monthly-support");
    expect(panel.querySelector('[data-slot="skeleton"]')).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("No monthly gifts.")).toBeNull();
    expect(
      screen.queryByText("No automatic monthly gifts to show."),
    ).toBeNull();

    act(() => onlineManager.setOnline(true));
    await screen.findByText(/last confirmed.*\$50\.00/i);
    expect(read).toHaveBeenCalledOnce();
    expect(panel.querySelector('[data-slot="skeleton"]')).toBeNull();
  });

  it("can retry a failed monthly read without contradicting support from a monthly gift", async () => {
    fixture.onlyMonthly = true;
    fixture.failedRead = true;

    await renderRecurring();
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
    await expect(
      screen.findByText("Could not load monthly gifts."),
    ).resolves.toBeTruthy();
    fixture.failedRead = false;
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await expect(
      screen.findByText(/last confirmed.*[$]50[.]00/i),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(/No recurring donations/i)).toBeNull();
  });

  it("shows last confirmed support without promising payments have stopped", async () => {
    await renderRecurring();
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
    await expect(
      screen.findByText(/last confirmed.*\$50\.00/i),
    ).resolves.toBeTruthy();
    expect(screen.getByText(/payments may continue/i)).toBeTruthy();
    expect(screen.queryByText("No upcoming gift")).toBeNull();
  });

  it("ISM-08: hands a monthly read refused as not set up to the page, which asks again, instead of a generic retry", async () => {
    fixture.onlyMonthly = true;
    fixture.notSetUp = true;

    await renderRecurring();
    const served = globalThis.fetch;
    const rosterReads = vi.fn();
    vi.stubGlobal("fetch", (path: string, init: RequestInit = {}) => {
      if (path === "/api/missionary/donors?limit=50&offset=0") {
        rosterReads();
      }

      return served(path, init);
    });
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
    await expect(screen.findByText("Not set up")).resolves.toBeTruthy();
    await waitFor(() => expect(rosterReads).toHaveBeenCalledOnce());
    expect(screen.queryByText("Could not load monthly gifts.")).toBeNull();
  });

  it("says when only the newest monthly gifts are shown", async () => {
    fixture.truncated = true;
    await renderRecurring();
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
    await expect(
      screen.findByText(
        "Showing the newest 100 monthly gifts. This partner has more.",
      ),
    ).resolves.toBeTruthy();
  });

  it("adds no note when every monthly gift is shown", async () => {
    await renderRecurring();
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
    await screen.findByText(/last confirmed.*\$50\.00/i);
    expect(screen.queryByText(/Showing the newest/)).toBeNull();
  });

  it("shows no payment method, also when the answer still carries one", async () => {
    const { container } = await renderRecurring();

    expect(screen.getByText("Total Paid")).toBeTruthy();
    expect(screen.queryByText(/payment method|visa|4242/i)).toBeNull();
    expect(container.querySelector("svg.lucide-credit-card")).toBeNull();
  });

  it("shows the pause and the resume date of a gift that also waits for its stop", async () => {
    onTestFinished(() => {
      fixture.support = {};
    });
    fixture.support = {
      status: "stop_pending",
      pause: { resumes_on: "2027-09-01", indefinite: false },
    };
    await renderRecurring();
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));

    await expect(
      screen.findByText("Paused — Resumes on Sep 1, 2027"),
    ).resolves.toBeTruthy();
    expect(screen.getByText("Stop pending")).toBeTruthy();
  });

  it.each([
    ["active", [], /active|next scheduled date|no upcoming gift/i],
    ["past_due", ["Past due"], /next scheduled date|no upcoming gift/i],
    ["stop_pending", ["Stop pending"], /payments may continue/i],
  ])(
    "says that a %s gift is not being collected, and promises nothing",
    async (status, badges, untrue) => {
      onTestFinished(() => {
        fixture.support = {};
      });
      fixture.support = { status, next_date: null, uncollected: true };
      await renderRecurring();
      fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));

      const words = await screen.findByText("Not being collected");
      const card = words.closest('[data-slot="card"]');

      for (const badge of badges) {
        expect(card?.textContent).toContain(badge);
      }

      expect(card?.textContent).toContain("$50.00 a month");
      expect(card?.textContent).not.toMatch(untrue);
    },
  );

  it.each<Record<string, boolean>>([{ uncollected: false }, {}])(
    "shows a gift as active with its next date when the answer says %j about collection",
    async (collection) => {
      onTestFinished(() => {
        fixture.support = {};
      });
      fixture.support = {
        ...collection,
        status: "active",
        next_date: "2027-03-10",
      };
      await renderRecurring();
      fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));

      await expect(
        screen.findByText("Next scheduled date Mar 10, 2027"),
      ).resolves.toBeTruthy();
      expect(screen.getByText("Active")).toBeTruthy();
      expect(screen.queryByText(/not being collected/i)).toBeNull();
    },
  );

  it.each([
    ["active", []],
    ["past_due", ["Past due"]],
  ])(
    "promises no date for a gift that is %s while the next date is not confirmed",
    async (status, badges) => {
      onTestFinished(() => {
        fixture.support = {};
      });
      fixture.support = { status, next_date: null, uncollected: false };
      await renderRecurring();
      fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));

      const words = await screen.findByText("No confirmed next gift date");
      const card = words.closest('[data-slot="card"]');

      expect(
        [...(card?.querySelectorAll('[data-slot="badge"]') ?? [])].map(
          (badge) => badge.textContent,
        ),
      ).toEqual(badges);
    },
  );

  it("says that an ended gift has no upcoming gift", async () => {
    onTestFinished(() => {
      fixture.support = {};
    });
    fixture.support = { status: "cancelled", next_date: null };
    await renderRecurring();
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));

    await expect(screen.findByText("No upcoming gift")).resolves.toBeTruthy();
    expect(screen.getByText("Cancelled")).toBeTruthy();
  });

  it.each([
    [
      "is skipping",
      { skipped_next: "2027-02-10", skipped_dates: [] },
      "This partner is skipping the gift on Feb 10, 2027.",
    ],
    [
      "skipped",
      { skipped_next: null, skipped_dates: ["2027-02-10", "2026-12-10"] },
      "This partner skipped the gift on Feb 10, 2027.",
    ],
  ])(
    "says in plain words that a partner %s a gift, without a warning or an action",
    async (_name, dates, words) => {
      onTestFinished(() => {
        fixture.support = {};
      });
      fixture.support = {
        ...dates,
        status: "active",
        next_date: "2027-03-10",
        invoice_status: "void",
      };
      await renderRecurring();
      fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));

      await expect(screen.findByText(words)).resolves.toBeTruthy();
      expect(screen.getByText("Next scheduled date Mar 10, 2027")).toBeTruthy();
      expect(screen.queryByText(/failed|past due|lapsed/i)).toBeNull();
      expect(screen.queryByRole("button", { name: /skip/i })).toBeNull();
    },
  );

  it.each([
    [
      { resumes_on: "2027-09-01", indefinite: false },
      "Paused — Resumes on Sep 1, 2027",
    ],
    [{ resumes_on: null, indefinite: true }, "Paused indefinitely"],
    [{ resumes_on: null, indefinite: false }, "Paused"],
  ])(
    "says that a partner's gift is paused %j, without a warning, a reason or an action",
    async (pause, words) => {
      onTestFinished(() => {
        fixture.support = {};
      });
      fixture.support = {
        pause,
        status: "active",
        next_date: pause.resumes_on ? "2027-09-10" : null,
        invoice_status: "void",
      };
      await renderRecurring();
      fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));

      const card = (await screen.findByText(words)).closest(
        '[data-slot="card"]',
      );

      expect(card?.textContent).not.toMatch(/active/i);
      expect(
        screen.queryByText(/failed|past due|lapsed|No upcoming gift/i),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: /pause|resume/i }),
      ).toBeNull();
    },
  );

  it.each([
    ["USD", 70_667, "$706.67"],
    ["JPY", 1000, "¥1,000"],
    ["BHD", 1234, "1.234"],
    ["USD", Number.MAX_SAFE_INTEGER, "$90,071,992,547,409.91"],
  ])("keeps %s original minor units", async (currency, amount, expected) => {
    fixture.currency = currency;
    fixture.amount = amount;
    fixture.expected = amount;
    await renderRecurring();
    expect(
      screen.getAllByText(expected, { exact: false }).length,
    ).toBeGreaterThan(0);
    expect(
      screen
        .getByRole("progressbar", { name: /^Recurring gift progress/ })
        .getAttribute("aria-valuenow"),
    ).toBe("100");
  });

  it.each([null, "XXX"])(
    "does not turn unknown %s commitments into USD or progress",
    async (currency) => {
      fixture.currency = currency;
      const { container } = await renderRecurring();
      expect(screen.queryByRole("progressbar")).toBeNull();
      expect(screen.getByText(/currencies are mixed or unknown/)).toBeTruthy();
      expect(container.textContent).not.toMatch(/\$|50%|100%/);
    },
  );

  it("does not claim completion of an ongoing commitment", async () => {
    fixture.expected = 0;
    await renderRecurring();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(
      screen.getByText("Ongoing recurring gift; no fixed total to compare."),
    ).toBeTruthy();
  });
});

describe("monthly gifts already loaded when a later read fails (AL-3339, ISM-04)", () => {
  const key = ["missionary", "monthly-support", "partner"];

  async function openLoadedGifts(options?: { retryDelay: number }) {
    const client = getQueryClient();
    const prefix = ["missionary", "monthly-support"];
    const defaults = client.getQueryDefaults(prefix);
    client.setQueryDefaults(prefix, options ?? { retry: false });
    onTestFinished(() => client.setQueryDefaults(prefix, defaults));
    await renderRecurring();
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
    await screen.findByText(/last confirmed.*\$50\.00/i);
    const served = globalThis.fetch;

    return {
      client,
      answerWith(answer: (path: string) => Response | Promise<Response>) {
        vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) =>
          path.startsWith("/api/missionary/recurring?")
            ? await answer(path)
            : await served(path, init),
        );
      },
      recover: () => vi.stubGlobal("fetch", served),
      async refresh() {
        await act(async () => {
          await client.refetchQueries({ queryKey: key });
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
          });
        });
      },
    };
  }

  it.each<[string, () => Response | Promise<Response>]>([
    ["the server fails", () => Response.json({}, { status: 500 })],
    ["the server is busy", () => Response.json({}, { status: 429 })],
    ["the answer is not JSON", () => new Response("<html>")],
    ["the answer has another shape", () => Response.json({ support: "none" })],
    [
      "the connection drops",
      () => Promise.reject(new TypeError("Failed to fetch")),
    ],
  ])("hides them behind a Retry that works when %s", async (_case, failure) => {
    fixture.truncated = true;
    const gifts = await openLoadedGifts();
    gifts.answerWith(failure);
    await gifts.refresh();

    expect(screen.getByRole("alert").textContent).toMatch(
      /^Could not (load|read) monthly gifts\./,
    );
    expect(screen.queryByText(/last confirmed/i)).toBeNull();
    expect(screen.queryByText(/Showing the newest 100/)).toBeNull();

    gifts.recover();
    const retry = screen.getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByText(/last confirmed.*\$50\.00/i)).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Monthly gifts" }),
    );
  });

  it.each(["before", "during"])(
    "hides monthly gifts when going offline %s a refresh until one resumed read succeeds",
    async (when) => {
      const gifts = await openLoadedGifts({ retryDelay: 0 });
      const resumed = Promise.withResolvers<Response>();
      const read = vi.fn(() => resumed.promise);
      gifts.answerWith(read);

      if (when === "before") {
        onlineManager.setOnline(false);
      } else {
        read.mockImplementationOnce(async () => {
          onlineManager.setOnline(false);
          throw new TypeError("Failed to fetch");
        });
      }

      const refresh = gifts.client.refetchQueries({ queryKey: key });
      await waitFor(() =>
        expect(gifts.client.getQueryState(key)).toMatchObject({
          fetchStatus: "paused",
          fetchFailureCount: when === "during" ? 1 : 0,
          error: null,
        }),
      );
      const notice = await screen.findByRole("alert");
      expect(notice.textContent).toContain("Your connection was lost.");
      expect(screen.queryByText(/last confirmed/i)).toBeNull();

      const paused = gifts.client
        .getQueryCache()
        .find({ queryKey: key })?.promise;

      const retry = screen.getByRole("button", { name: "Retry" });
      retry.focus();
      fireEvent.click(retry);
      fireEvent.click(retry);
      expect(read).toHaveBeenCalledTimes(when === "during" ? 1 : 0);

      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(retry.textContent).toContain("Trying again"));
      expect(document.activeElement).toBe(retry);
      expect(screen.getByRole("alert")).toBe(notice);
      expect(screen.queryByText(/last confirmed/i)).toBeNull();
      fireEvent.click(retry);
      await act(async () => {
        resumed.resolve(Response.json({ support: [] }));
        await refresh;
      });
      await screen.findByText("No automatic monthly gifts to show.");
      await expect(paused).resolves.toBeDefined();
      expect(screen.queryByText(/last confirmed/i)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(read).toHaveBeenCalledTimes(when === "during" ? 2 : 1);
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Monthly gifts" }),
      );
    },
  );

  async function checkResumedGifts() {
    const notice = await screen.findByRole("alert");
    expect(notice.textContent).toContain("Your connection was lost.");
    expect(screen.queryByText(/last confirmed/i)).toBeNull();
    expect(getQueryClient().getQueryState(key)).toMatchObject({
      fetchStatus: "fetching",
      error: null,
    });
    fireEvent.click(screen.getByRole("button", { name: /Trying again/ }));
  }

  it("keeps older gifts hidden when Monthly gifts reopens during a resumed automatic retry", async () => {
    const gifts = await openLoadedGifts({ retryDelay: 0 });
    const resumed = Promise.withResolvers<Response>();

    const read = vi
      .fn(() => resumed.promise)
      .mockImplementationOnce(async () => {
        onlineManager.setOnline(false);

        return Response.json({}, { status: 503 });
      });

    gifts.answerWith(read);

    const refresh = gifts.client.refetchQueries({ queryKey: key });
    await screen.findByRole("button", { name: "Retry" });
    expect(gifts.client.getQueryState(key)).toMatchObject({
      fetchStatus: "paused",
      fetchFailureCount: 1,
    });
    act(() => onlineManager.setOnline(true));
    await screen.findByRole("button", { name: /Trying again/ });

    const trigger = screen.getByRole("button", { name: "Monthly gifts" });
    fireEvent.click(trigger);
    expect(screen.queryByText(/last confirmed/i)).toBeNull();
    fireEvent.click(trigger);
    await checkResumedGifts();

    await act(async () => {
      resumed.resolve(Response.json({ support: [] }));
      await refresh;
    });
    await screen.findByText("No automatic monthly gifts to show.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  async function switchPartnersDuringReconnect(status: number) {
    const gifts = await openLoadedGifts();
    const resumed = Promise.withResolvers<Response>();
    const read = vi.fn(() => resumed.promise);
    const other = vi.fn(() => Response.json({ support: [] }));
    gifts.answerWith((path) =>
      path.endsWith("=other-partner") ? other() : read(),
    );
    onlineManager.setOnline(false);
    await gifts.client.refetchQueries({ queryKey: key });
    await screen.findByRole("button", { name: "Retry" });
    act(() => onlineManager.setOnline(true));
    await screen.findByRole("button", { name: /Trying again/ });

    fireEvent.click(
      screen.getByRole("button", { name: "Open the other partner" }),
    );
    await screen.findByText("No automatic monthly gifts to show.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/last confirmed/i)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Open the first partner" }),
    );
    await checkResumedGifts();

    await act(async () => {
      resumed.resolve(Response.json({ support: [] }, { status }));
    });
    expect(read).toHaveBeenCalledOnce();
    expect(other).toHaveBeenCalledOnce();

    return gifts;
  }

  it("clears the returning partner's warning on success through the next refresh", async () => {
    const gifts = await switchPartnersDuringReconnect(200);
    await screen.findByText("No automatic monthly gifts to show.");
    expect(screen.queryByRole("alert")).toBeNull();

    const next = Promise.withResolvers<Response>();
    gifts.answerWith(() => next.promise);
    const refresh = gifts.client.refetchQueries({ queryKey: key });
    const trigger = screen.getByRole("button", { name: "Monthly gifts" });
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    await screen.findByText("No automatic monthly gifts to show.");
    expect(gifts.client.isFetching({ queryKey: key })).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      next.resolve(Response.json({ support: [] }));
      await refresh;
    });
  });

  it("hides the returning partner's gifts and offers Retry after a 503", async () => {
    await switchPartnersDuringReconnect(503);
    await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("alert").textContent).toContain(
      "Could not load monthly gifts.",
    );
    expect(screen.queryByText(/last confirmed/i)).toBeNull();
  });

  it("withdraws the returning partner's gifts after a 403", async () => {
    const gifts = await switchPartnersDuringReconnect(403);
    await screen.findByText("Could not load monthly gifts.");
    expect(screen.queryByText(/last confirmed/i)).toBeNull();
    expect(gifts.client.getQueryData(key)).toBeUndefined();
  });

  it("keeps the first refusal when Retry is pressed twice before the next render", async () => {
    const gifts = await openLoadedGifts();
    gifts.answerWith(() => Response.json({}, { status: 503 }));
    await gifts.refresh();

    const answer = vi
      .fn(() => Response.json({}, { status: 503 }))
      .mockReturnValueOnce(Response.json({}, { status: 403 }));

    gifts.answerWith(answer);
    const retry = screen.getByRole("button", { name: "Retry" });

    act(() => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });

    await waitFor(() =>
      expect(gifts.client.isFetching({ queryKey: key })).toBe(0),
    );
    expect(answer).toHaveBeenCalledOnce();
    await screen.findByText("Could not load monthly gifts.");
    expect(gifts.client.getQueryData(key)).toBeUndefined();
    expect(screen.queryByText(/last confirmed/i)).toBeNull();
  });

  it.each([403, 404])(
    "keeps focus on a Retry that is refused with %i, and returns it to Monthly gifts once they load",
    async (status) => {
      const gifts = await openLoadedGifts();
      const trigger = screen.getByRole("button", { name: "Monthly gifts" });
      gifts.answerWith(() => Response.json({}, { status: 503 }));
      await gifts.refresh();

      const retry = screen.getByRole("button", { name: "Retry" });
      retry.focus();
      gifts.answerWith(() => Response.json({}, { status }));
      fireEvent.click(retry);
      await waitFor(() =>
        expect(gifts.client.getQueryData(key)).toBeUndefined(),
      );
      await screen.findByRole("button", { name: "Retry" });
      expect(screen.queryByText(/last confirmed/i)).toBeNull();
      expect(document.activeElement).toBe(retry);

      gifts.recover();
      fireEvent.click(retry);
      await screen.findByText(/last confirmed.*\$50\.00/i);
      expect(document.activeElement).toBe(trigger);
    },
  );

  it.each([403, 404])(
    "removes them on a %i, keeps another partner's, and a later failure does not bring them back",
    async (status) => {
      const gifts = await openLoadedGifts();
      fixture.support = { amount_cents: 7500 };
      onTestFinished(() => {
        fixture.support = {};
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Open the other partner" }),
      );
      await screen.findByText(/last confirmed.*\$75\.00/i);
      fireEvent.click(
        screen.getByRole("button", { name: "Open the first partner" }),
      );
      await screen.findByText(/last confirmed.*\$50\.00/i);
      gifts.answerWith(() => Response.json({}, { status }));
      await gifts.refresh();

      expect(screen.getByRole("alert").textContent).toContain(
        "Could not load monthly gifts.",
      );
      expect(screen.queryByText(/last confirmed/i)).toBeNull();
      expect(gifts.client.getQueryData(key)).toBeUndefined();

      gifts.answerWith(() => Response.json({}, { status: 500 }));
      await gifts.refresh();
      expect(screen.queryByText(/last confirmed/i)).toBeNull();
      expect(screen.queryByText(/may be out of date/i)).toBeNull();
      expect(screen.getByRole("alert").textContent).toContain(
        "Could not load monthly gifts.",
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Open the other partner" }),
      );
      expect(screen.getByText(/last confirmed.*\$75\.00/i)).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );
});
