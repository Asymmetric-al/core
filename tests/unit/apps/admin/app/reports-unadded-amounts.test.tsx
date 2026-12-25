// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ReportsPageView } from "../../../../../apps/admin/app/(app)/reports/page-client";
import {
  buildGivingSummaryText,
  deriveFundRows,
  deriveGivingByFund,
  deriveReportKpis,
} from "../../../../../apps/admin/app/(app)/reports/report-model";
import { OrganizationFundShortcutsView } from "../../../../../apps/admin/features/mission-control/components/organization-fund-shortcuts";

import type {
  AdminCrmReportResponse,
  CrmReportRow,
} from "@asym/database/types";

const send = vi.fn<typeof fetch>(() => {
  throw new Error("Unexpected reports request");
});

beforeEach(() => {
  vi.stubGlobal("fetch", send);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function row(
  label: string,
  parts: readonly (readonly [string | null, number])[],
): CrmReportRow {
  const [first] = parts;
  const lastGiftAt = "2026-05-01T00:00:00.000Z";

  return {
    id: label,
    label,
    amountCents: parts.length === 1 && first?.[0] ? first[1] : null,
    amounts: parts.map(([currency, amountCents]) => ({
      currency,
      amountCents,
      giftCount: 1,
      donorCount: 1,
      lastGiftAt,
    })),
    giftCount: parts.length,
    donorCount: 1,
    lastGiftAt,
    status: null,
    metadata: {
      currencies: parts.map(
        ([currency]) => currency?.toLowerCase() ?? "unknown",
      ),
      hasMixedCurrencies: parts.length > 1,
      hasUnknownCurrency: parts.some(([currency]) => currency === null),
    },
  };
}

function report(
  rows: CrmReportRow[],
  overrides: Partial<AdminCrmReportResponse> = {},
): AdminCrmReportResponse {
  return {
    audit: {
      exportRequired: true,
      loggedEvents: ["actor", "tenant", "filters", "rowCount", "timestamp"],
    },
    completeness: {
      complete: true,
      withinLimit: true,
      donationLimit: 50_000,
      includedGiftCount: 4,
    },
    filters: { dateFrom: null, dateTo: null, search: null },
    rows,
    slice: "funds",
    totals: {
      amountCents: null,
      giftCount: 4,
      donorCount: 2,
      rowCount: rows.length,
    },
    ...overrides,
  };
}

describe("giving that has no single amount", () => {
  const mixed = report(
    [
      row("Mercy Fund", [
        ["CAD", 25_000],
        ["USD", 100_000],
      ]),
      row("General Fund", [["USD", 4000]]),
    ],
    {
      totals: {
        amountCents: null,
        giftCount: 3,
        donorCount: 2,
        rowCount: 2,
        currency: null,
        currencies: ["CAD", "USD"],
        hasMixedCurrencies: true,
        hasUnknownCurrency: false,
      },
    },
  );

  it("is never shown as zero, nor added up, in the figures, the list or the summary", () => {
    const [giving, gifts, average] = deriveReportKpis(mixed);

    expect(giving?.unavailableReason).toContain("CAD and USD");
    expect(average?.unavailableReason).toBeTruthy();
    expect(gifts?.value).toBe("3");
    expect(
      deriveFundRows(mixed).map(({ amountCents, share }) => [
        amountCents,
        share,
      ]),
    ).toEqual([
      [null, null],
      [4000, null],
    ]);

    const summary = buildGivingSummaryText(mixed);
    expect(summary).toContain("CAD and USD");
    expect(summary).not.toMatch(/\$|1,250|1,290|0\.00/);

    const view = render(
      <ReportsPageView isError={false} isLoading={false} report={mixed} />,
    );

    const list = within(view.getByRole("region", { name: "Funds" }));
    expect(list.getAllByText("CAD and USD").length).toBeGreaterThan(0);
    expect(list.getAllByText("$40.00").length).toBeGreaterThan(0);
    expect(view.container.textContent).not.toMatch(/\$0\.00|\$1,250|\$1,290/);
  });

  it("is said to have no currency recorded when that is why", () => {
    const unknown = report([row("Legacy Fund", [[null, 7000]])]);

    expect(deriveReportKpis(unknown)[0]?.unavailableReason).toMatch(
      /no currency recorded/i,
    );
    expect(buildGivingSummaryText(unknown)).not.toMatch(/\$|70\.00|0\.00/);

    const view = render(
      <ReportsPageView isError={false} isLoading={false} report={unknown} />,
    );

    expect(view.getAllByText("Currency unavailable").length).toBeGreaterThan(0);
    expect(view.container.textContent).not.toMatch(/\$0\.00|\$70\.00/);
  });

  it("leaves the giving chart out, rather than set one currency's bar beside another's", () => {
    const unread = report(
      [
        row("General Fund", [["USD", 4000]]),
        { ...row("Unread Fund", [["USD", 1]]), amountCents: null },
      ],
      {
        totals: {
          amountCents: 4000,
          giftCount: 2,
          donorCount: 1,
          rowCount: 2,
          currency: "USD",
          currencies: ["USD"],
        },
      },
    );

    expect(deriveGivingByFund(mixed)).toEqual([]);
    expect(deriveGivingByFund(unread)).toEqual([]);
  });

  it("sorts after every known amount, whichever way the list is sorted", () => {
    const view = render(
      <ReportsPageView
        isError={false}
        isLoading={false}
        report={{
          ...mixed,
          rows: [...mixed.rows, row("Relief Fund", [["USD", 9000]])],
        }}
      />,
    );

    const table = view.getByRole("table");

    const names = () =>
      within(table)
        .getAllByRole("row")
        .flatMap(
          (each) =>
            /(Mercy|General|Relief) Fund/.exec(each.textContent)?.[1] ?? [],
        );

    const pressGiving = () => {
      fireEvent.click(within(table).getByRole("button", { name: /^Giving/ }));
    };

    expect(names()).toEqual(["Relief", "General", "Mercy"]);

    pressGiving();
    pressGiving();
    expect(names()).toEqual(["General", "Relief", "Mercy"]);
  });

  it("reads as a reason, not an amount, on an organization fund's card", () => {
    const view = render(
      <OrganizationFundShortcutsView
        completeness={{ complete: false, withinLimit: false }}
        funds={[
          {
            id: "mercy",
            name: "Mercy Fund",
            restrictionClass: "unrestricted",
            publicVisibility: "hidden",
            shortcutRank: 1,
            netGivingCents: null,
            currencies: ["unknown"],
            giftCount: 1,
            donorCount: 1,
            awaitingReview: { giftCount: 0, amountCents: 0, currencies: [] },
          },
        ]}
        periodLabel="All time"
      />,
    );

    expect(view.container.textContent).toContain("no currency recorded");
    expect(view.container.textContent).not.toMatch(/\$\d/);
    expect(view.container.textContent).toContain("they are incomplete");
  });
});

describe("a report that leaves something out", () => {
  it.each([
    {
      withinLimit: false,
      text: "Incomplete report: totals cover only the most recent 50,000 gifts in this period.",
    },
    {
      withinLimit: true,
      text: "Incomplete report: a fund, missionary or donor in this period couldn’t be read.",
    },
  ])("names the true reason: $text", ({ text, withinLimit }) => {
    const capped = report([row("General Fund", [["USD", 4000]])], {
      completeness: {
        complete: false,
        withinLimit,
        donationLimit: 50_000,
        includedGiftCount: 50_000,
      },
      totals: { amountCents: 4000, giftCount: 1, donorCount: 1, rowCount: 1 },
    });

    const view = render(
      <ReportsPageView isError={false} isLoading={false} report={capped} />,
    );

    expect(view.getByRole("note").textContent).toBe(text);
    expect(buildGivingSummaryText(capped)).toContain(text);
  });

  it("says how many donors are listed when the list is cut", () => {
    const cut = report([row("Ada Giver", [["USD", 4000]])], {
      slice: "donors",
      rowsTruncated: true,
      totals: {
        amountCents: 9000,
        giftCount: 3,
        donorCount: 1003,
        rowCount: 1003,
      },
    });

    const view = render(
      <ReportsPageView isError={false} isLoading={false} report={cut} />,
    );

    expect(
      view.getByText(
        "The 1 largest of 1,003 donors are listed. Export the CSV for all of them.",
      ),
    ).toBeTruthy();
    expect(view.container.textContent).not.toContain("every donor is listed");
  });

  it("asks for a shorter period when the file is too large to add up", async () => {
    const failed = vi.spyOn(toast, "error").mockReturnValue("shown");
    send.mockResolvedValueOnce(Response.json({ error: "x" }, { status: 422 }));

    const view = render(
      <ReportsPageView
        isError={false}
        isLoading={false}
        report={report([row("General Fund", [["USD", 4000]])], {
          totals: {
            amountCents: 4000,
            giftCount: 1,
            donorCount: 1,
            rowCount: 1,
          },
        })}
      />,
    );

    fireEvent.click(view.getByRole("button", { name: "Export CSV" }));
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith("The file didn't download.", {
        description:
          "This period holds too much giving to add up at once. Choose a shorter period.",
      }),
    );
  });
});
