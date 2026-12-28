// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { OrganizationFundSummary } from "@asym/database/types";
import {
  ALL_TIME_PERIOD,
  OrganizationFundShortcuts,
  OrganizationFundShortcutsView,
  pinnedOrganizationFunds,
} from "../../../../../../apps/admin/features/mission-control/components/organization-fund-shortcuts";
import { getQueryClient } from "../../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../../packages/database/providers/query-provider";

function fund(
  id: string,
  overrides: Partial<OrganizationFundSummary> = {},
): OrganizationFundSummary {
  return {
    id,
    name: `Fund ${id}`,
    restrictionClass: "unrestricted",
    publicVisibility: "hidden",
    shortcutRank: null,
    netGivingCents: 12_345,
    currencies: ["usd"],
    giftCount: 3,
    donorCount: 2,
    awaitingReview: { giftCount: 0, amountCents: 0, currencies: [] },
    ...overrides,
  };
}

afterEach(() => cleanup());

describe("refreshing pinned organization funds", () => {
  const key = ["admin", "organization-funds", "summary"];
  const client = getQueryClient();

  const allTime = (
    <OrganizationFundShortcuts
      period={ALL_TIME_PERIOD}
      periodLabel="All time"
    />
  );

  function pinned(netGivingCents: number) {
    return Response.json({
      filters: ALL_TIME_PERIOD,
      completeness: {
        complete: true,
        includedGiftCount: 3,
        donationLimit: null,
      },
      funds: [fund("Mercy", { shortcutRank: 1, netGivingCents })],
    });
  }

  beforeEach(() => {
    const defaults = client.getQueryDefaults(key);
    client.setQueryDefaults(key, { retry: false });

    return () => {
      client.clear();
      client.setQueryDefaults(key, defaults);
      vi.unstubAllGlobals();
    };
  });

  it("keeps the same period's figures with Retry, then withdraws them on refusal", async () => {
    const refusal = Promise.withResolvers<Response>();

    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(pinned(12_345))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockReturnValueOnce(refusal.promise)
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(pinned(7500));

    vi.stubGlobal("fetch", request);
    const view = render(allTime, { wrapper: QueryProvider });
    const amount = await view.findByText("$123.45");
    const link = view.getByRole("link", { name: "View gifts: Fund Mercy" });
    await act(() => client.invalidateQueries({ queryKey: key }));
    await view.findByText(/may be out of date/i);
    expect(view.getByText("$123.45")).toBe(amount);
    expect(view.getByRole("link", { name: "View gifts: Fund Mercy" })).toBe(
      link,
    );

    const retry = view.getByRole("button", { name: "Retry" });
    act(() => retry.focus());
    fireEvent.click(retry);
    fireEvent.click(retry);
    refusal.resolve(new Response(null, { status: 403 }));
    expect(request).toHaveBeenCalledTimes(3);
    await view.findByText("Couldn’t load the pinned organization funds.");
    expect(view.queryByText("$123.45")).toBeNull();
    expect(view.queryByText("Fund Mercy")).toBeNull();
    expect(client.getQueryData([...key, ALL_TIME_PERIOD])).toBeUndefined();

    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(request).toHaveBeenCalledTimes(4);
    expect(view.queryByText("$123.45")).toBeNull();
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    await view.findByText("$75.00");
    expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(document.activeElement).toBe(
      view.getByRole("heading", { name: "Organization funds" }),
    );
  });

  it.each([false, true])(
    "lands on the page when no funds remain unless focus moved (moved: %s)",
    async (moveFocus) => {
      const recovery = Promise.withResolvers<Response>();
      vi.stubGlobal(
        "fetch",
        vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(pinned(12_345))
          .mockResolvedValueOnce(new Response(null, { status: 500 }))
          .mockReturnValueOnce(recovery.promise),
      );

      const view = render(
        <>
          <h1>Reports</h1>
          <button type="button">Elsewhere</button>
          {allTime}
        </>,
        { wrapper: QueryProvider },
      );

      await view.findByText("$123.45");
      await act(() => client.invalidateQueries({ queryKey: key }));
      const retry = await view.findByRole("button", { name: "Retry" });
      act(() => retry.focus());
      fireEvent.click(retry);
      const elsewhere = view.getByRole("button", { name: "Elsewhere" });

      if (moveFocus) {
        act(() => elsewhere.focus());
      }

      recovery.resolve(
        Response.json({
          filters: ALL_TIME_PERIOD,
          completeness: {
            complete: true,
            includedGiftCount: 0,
            donationLimit: null,
          },
          funds: [],
        }),
      );
      await waitFor(() => expect(view.queryByText("$123.45")).toBeNull());
      expect(document.activeElement).toBe(
        moveFocus ? elsewhere : view.getByRole("heading"),
      );
    },
  );

  it("withdraws on 403 headers even when the period changes before the body arrives", async () => {
    const body = new TransformStream<Uint8Array, Uint8Array>();

    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(pinned(12_345))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(body.readable, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));

    vi.stubGlobal("fetch", request);
    const view = render(allTime, { wrapper: QueryProvider });
    await view.findByText("$123.45");
    await act(() => client.invalidateQueries({ queryKey: key }));
    const retry = await view.findByRole("button", { name: "Retry" });
    await act(async () => {
      fireEvent.click(retry);
    });
    const afterHeaders = client.getQueryState([...key, ALL_TIME_PERIOD]);

    view.rerender(
      <OrganizationFundShortcuts
        period={{ dateFrom: "2026-01-01", dateTo: "2026-01-31" }}
        periodLabel="January"
      />,
    );
    await body.writable.close();
    await view.findByText("Couldn’t load the pinned organization funds.");
    view.rerender(allTime);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(view.queryByText("$123.45")).toBeNull();
    expect(afterHeaders).toMatchObject({
      data: undefined,
      error: { status: 403 },
      fetchStatus: "idle",
    });
    expect(request).toHaveBeenCalledTimes(5);
  });

  it("blocks a failed new period and drops other periods after a refusal", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(pinned(12_345))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));

    vi.stubGlobal("fetch", request);
    const view = render(allTime, { wrapper: QueryProvider });
    await view.findByText("$123.45");
    view.rerender(
      <OrganizationFundShortcuts
        period={{ dateFrom: "2026-01-01", dateTo: null }}
        periodLabel="This year"
      />,
    );
    await view.findByText("Couldn’t load the pinned organization funds.");
    expect(view.queryByText("$123.45")).toBeNull();
    expect(client.getQueryData([...key, ALL_TIME_PERIOD])).toBeDefined();

    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(client.getQueryData([...key, ALL_TIME_PERIOD])).toBeUndefined(),
    );
    view.rerender(allTime);
    await view.findByText("Couldn’t load the pinned organization funds.");
    expect(view.queryByText("$123.45")).toBeNull();
    expect(request).toHaveBeenCalledTimes(4);
  });
});

describe("AL-2681 WP8d PR 2: organization fund shortcuts", () => {
  it("omits the strip when no fund is pinned", () => {
    const view = render(
      <OrganizationFundShortcutsView
        funds={[fund("a"), fund("b")]}
        periodLabel="All time"
      />,
    );

    expect(view.container.innerHTML).toBe("");
  });

  it("shows two of five funds as cards, in pin order", () => {
    const funds = [
      fund("a"),
      fund("b", { shortcutRank: 2, name: "Building Fund" }),
      fund("c"),
      fund("d", { shortcutRank: 1, name: "General Fund" }),
      fund("e"),
    ];

    expect(pinnedOrganizationFunds(funds).map((entry) => entry.id)).toEqual([
      "d",
      "b",
    ]);

    const view = render(
      <OrganizationFundShortcutsView funds={funds} periodLabel="All time" />,
    );

    const strip = view.getByRole("region", { name: "Organization funds" });
    const cards = strip.querySelectorAll('[data-slot="metric-card"]');
    expect(cards).toHaveLength(2);
    expect(cards[0]?.textContent).toContain("General Fund");
    expect(cards[1]?.textContent).toContain("Building Fund");
  });

  it("keeps the order when a pinned fund closes and drops only its card", () => {
    const funds = [
      fund("a", { shortcutRank: 1, name: "General Fund" }),
      fund("c", { shortcutRank: 3, name: "Mercy Fund" }),
    ];

    const view = render(
      <OrganizationFundShortcutsView funds={funds} periodLabel="All time" />,
    );

    const names = [
      ...view.container.querySelectorAll('[data-slot="metric-card"]'),
    ].map((card) => card.textContent ?? "");

    expect(names).toHaveLength(2);
    expect(names[0]).toContain("General Fund");
    expect(names[1]).toContain("Mercy Fund");
  });

  it("shows period net giving, the restriction class, gifts awaiting review apart, and a link to the gifts", () => {
    const view = render(
      <OrganizationFundShortcutsView
        funds={[
          fund("general-id", {
            name: "General Fund",
            shortcutRank: 1,
            netGivingCents: 850_000,
            restrictionClass: "purpose_restricted",
            awaitingReview: {
              giftCount: 1,
              amountCents: 700,
              currencies: ["usd"],
            },
          }),
        ]}
        periodLabel="Last 30 days"
      />,
    );

    const metric = view.container.querySelector('[data-slot="metric-card"]');
    assert.instanceOf(metric, HTMLElement);
    const card = within(metric);

    expect(card.getByText("$8,500.00")).toBeTruthy();
    expect(card.getByText(/Purpose-restricted/)).toBeTruthy();
    expect(card.getByText(/Awaiting review: \$7\.00 in 1 gift/)).toBeTruthy();
    const link = card.getByRole("link", { name: "View gifts: General Fund" });
    expect(link.getAttribute("href")).toBe("/contributions?fundId=general-id");
    expect(card.getAllByRole("link")).toHaveLength(1);
    expect(card.queryAllByRole("button")).toHaveLength(0);
  });

  it.each([
    [
      { complete: true, withinLimit: true },
      "Gifts awaiting review are not counted yet.",
    ],
    [
      { complete: false, withinLimit: false },
      "This period has more giving than these figures cover, so they are incomplete.",
    ],
    [
      { complete: false, withinLimit: true },
      "A fund, missionary or donor in this period couldn’t be read, so these figures are incomplete.",
    ],
    [
      { complete: false },
      "These figures may leave out gifts from this period, so they are incomplete.",
    ],
  ])(
    "FR-147: gives the real reason why the figures are incomplete (%j)",
    (completeness, sentence) => {
      const view = render(
        <OrganizationFundShortcutsView
          completeness={completeness}
          funds={[fund("a", { shortcutRank: 1 })]}
          periodLabel="All time"
        />,
      );

      const text = view.getByText(/^Period net giving/).textContent;
      expect(text?.endsWith(sentence), text ?? "").toBe(true);
    },
  );

  it("keeps the pinned cards and their giving when the awaiting-review figures couldn't be read, and says so once instead of leaving a silent zero", () => {
    const view = render(
      <OrganizationFundShortcutsView
        funds={[
          fund("a", {
            name: "General Fund",
            shortcutRank: 1,
            netGivingCents: 850_000,
            awaitingReview: null,
          }),
          fund("b", {
            name: "Mercy Fund",
            shortcutRank: 2,
            awaitingReview: null,
          }),
        ]}
        periodLabel="All time"
      />,
    );

    const cards = view.container.querySelectorAll('[data-slot="metric-card"]');
    expect(cards).toHaveLength(2);
    expect(cards[0]?.textContent).toContain("$8,500.00");
    expect(cards[0]?.textContent).not.toContain("Awaiting review");
    expect(
      view.getAllByText(
        /Gifts awaiting review are not counted, and their figures couldn’t be loaded/,
      ),
    ).toHaveLength(1);
  });

  it("never adds up gifts in different currencies", () => {
    const view = render(
      <OrganizationFundShortcutsView
        funds={[
          fund("m", {
            name: "Mercy Fund",
            shortcutRank: 1,
            netGivingCents: null,
            currencies: ["eur", "usd"],
          }),
        ]}
        periodLabel="All time"
      />,
    );

    const card = view.container.querySelector('[data-slot="metric-card"]');
    assert.isNotNull(card);

    expect(card.getAttribute("data-state")).toBe("unavailable");
    expect(card.textContent).toContain(
      "Gifts in this period are in more than one currency (EUR and USD), so net giving can't be added together.",
    );
  });
});
