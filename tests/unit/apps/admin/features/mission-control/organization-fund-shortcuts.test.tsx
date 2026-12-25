// @vitest-environment jsdom

import { cleanup, render, within } from "@testing-library/react";
import { assert, afterEach, describe, expect, it } from "vitest";

import type { OrganizationFundSummary } from "@asym/database/types";
import {
  OrganizationFundShortcutsView,
  pinnedOrganizationFunds,
} from "../../../../../../apps/admin/features/mission-control/components/organization-fund-shortcuts";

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
