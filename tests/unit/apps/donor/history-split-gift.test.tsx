// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  dataTableFeatures,
  flexRender,
  useTable,
} from "@asym/ui/components/shadcn/data-table/tanstack";

import { columns } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/columns";
import DonorHistoryPage, {
  HistoryTransactionsCard,
  yearSummary,
} from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";
import {
  donorHistoryTransactionsCollection as history,
  toDonorHistoryTransaction,
} from "../../../../packages/database/collections/donor-history";
import type { DonorPortalHistoryGift } from "../../../../packages/database/collections/donor-history";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { getQueryClient } from "../../../../packages/database/providers/query-client";

const thisYear = new Date().getFullYear();

const splitGift = (
  extra: Partial<DonorPortalHistoryGift> = {},
): DonorPortalHistoryGift => ({
  id: "g-split",
  date: `${thisYear}-01-06T10:00:00`,
  amount: 103.3,
  amountCents: 10_330,
  currency: "USD",
  designation: { name: "2 purposes", type: "general", avatarUrl: null },
  missionary: null,
  fund: null,
  purposes: [
    { name: "Water Wells", amountCents: 4999 },
    { name: "Jordan Hale", amountCents: 5001 },
  ],
  feeCoverCents: 330,
  type: "One-Time",
  method: "Card",
  status: "Paid",
  receiptFile: { state: "ready", url: "/api/donor/receipt-files/g-split" },
  ...extra,
});

const reliefGift: DonorPortalHistoryGift = {
  id: "g-relief",
  date: `${thisYear}-01-05T10:00:00`,
  amount: 20,
  amountCents: 2000,
  currency: "USD",
  designation: { name: "Winter Relief", type: "fund", avatarUrl: null },
  missionary: null,
  fund: { id: "f-relief", name: "Winter Relief" },
  type: "One-Time",
  method: "Card",
  status: "Paid",
};

function stubLayout(narrow: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: narrow && query === "(max-width: 1279px)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (path: string) => {
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const rowTexts = (list: HTMLElement) =>
  within(list)
    .getAllByRole("listitem")
    .map((item) =>
      Array.from(item.children, (part) => part.textContent).join(" | "),
    );

function WideRow({ gift }: { gift: DonorPortalHistoryGift }) {
  const table = useTable({
    features: dataTableFeatures,
    columns,
    data: [toDonorHistoryTransaction(gift)],
  });

  return (
    <table>
      <tbody>
        {table.getRowModel().rows.map((row) => (
          <tr key={row.id}>
            {row.getAllCells().map((cell) => (
              <td key={cell.id}>
                {flexRender(cell.column.columnDef.cell, cell.getContext())}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PhoneCard({ gift }: { gift: DonorPortalHistoryGift }) {
  return (
    <HistoryTransactionsCard
      filteredTransactions={[toDonorHistoryTransaction(gift)]}
    />
  );
}

describe("a split gift in giving history", () => {
  it.each([
    ["the phone card", PhoneCard, "article"],
    ["the table row", WideRow, "row"],
  ])(
    "keeps one recipient, their fund and a separate fee in %s",
    async (_where, View, role) => {
      stubLayout(true);

      const gift = splitGift({
        designation: {
          name: "Jordan Hale",
          type: "missionary",
          avatarUrl: null,
        },
        missionary: {
          id: "worker-jordan",
          name: "Jordan Hale",
          avatarUrl: null,
        },
        fund: { id: "field", name: "Field support" },
        purposes: [{ name: "Jordan Hale", amountCents: 10_000 }],
        isAnonymous: true,
      });

      render(<View gift={gift} />);

      const row = within(
        await screen.findByRole(role, { name: /Jordan Hale/ }),
      );

      expect(
        rowTexts(row.getByRole("list", { name: "Gift to Jordan Hale" })),
      ).toEqual(["Jordan Hale | $100.00", "Processing fee | $3.30"]);
      expect(row.getAllByText("Jordan Hale")).toHaveLength(1);
      expect(row.getByText("Field support")).toBeTruthy();
      expect(row.getByText("Given anonymously")).toBeTruthy();
      expect(row.getByText("$103.30")).toBeTruthy();
      expect(
        row.getByRole("button", { name: /Download receipt for Jordan Hale/ }),
      ).toBeTruthy();
    },
  );

  it.each([
    ["the phone card", PhoneCard, "article"],
    ["the table row", WideRow, "row"],
  ])("lists each purpose with its amount in %s", async (_where, View, role) => {
    stubLayout(true);
    render(<View gift={splitGift()} />);
    const gift = await screen.findByRole(role, { name: /2 purposes/ });

    expect(
      rowTexts(
        within(gift).getByRole("list", { name: "What this gift was for" }),
      ),
    ).toEqual([
      "Water Wells | $49.99",
      "Jordan Hale | $50.01",
      "Processing fee | $3.30",
    ]);
    expect(within(gift).getByText("$103.30")).toBeTruthy();
    expect(within(gift).queryByText("No fund")).toBeNull();
    expect(
      within(gift).getByRole("button", {
        name: `Download receipt for 2 purposes, Jan 6, ${thisYear}, $103.30`,
      }),
    ).toBeTruthy();
  });

  it.each([
    ["JPY", 3000, 1200, 1800, "¥1,200", "¥1,800"],
    ["KWD", 12_345, 2345, 10_000, "KWD 2.345", "KWD 10.000"],
  ])(
    "writes %s amounts in that currency",
    async (currency, total, first, second, firstText, secondText) => {
      stubLayout(true);
      render(
        <PhoneCard
          gift={splitGift({
            currency,
            amountCents: total,
            purposes: [
              { name: "Water Wells", amountCents: first },
              { name: "Jordan Hale", amountCents: second },
            ],
            feeCoverCents: undefined,
          })}
        />,
      );

      expect(
        rowTexts(await screen.findByRole("list")).map((text) =>
          text.replaceAll("\u00A0", " "),
        ),
      ).toEqual([`Water Wells | ${firstText}`, `Jordan Hale | ${secondText}`]);
    },
  );

  it("names the purposes alone when their amounts are not known", async () => {
    stubLayout(true);
    render(
      <PhoneCard
        gift={splitGift({
          purposes: [
            { name: "Water Wells", amountCents: null },
            { name: "Jordan Hale", amountCents: null },
          ],
          feeCoverCents: undefined,
        })}
      />,
    );

    expect(rowTexts(await screen.findByRole("list"))).toEqual([
      "Water Wells",
      "Jordan Hale",
    ]);
  });

  it("shows no list for a gift with one purpose and no fee", async () => {
    stubLayout(true);
    render(<PhoneCard gift={reliefGift} />);

    await screen.findByRole("article", { name: "Gift to Winter Relief" });
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("is found by any of its purposes, and the year names each of them", async () => {
    stubLayout(true);
    const client = getQueryClient();
    client.setQueryData(["donor", "portal"], {
      profile: { displayName: "Avery Donor" },
    });
    client.setQueryData(
      ["donor", "history", "transactions"],
      [splitGift(), reliefGift].map(toDonorHistoryTransaction),
    );
    await history.preload();
    render(
      <QueryClientProvider client={client}>
        <DonorHistoryPage />
      </QueryClientProvider>,
    );
    await expect(screen.findAllByRole("article")).resolves.toHaveLength(2);

    fireEvent.change(screen.getByPlaceholderText("Name, fund or gift ID"), {
      target: { value: "jordan" },
    });

    expect(
      (await screen.findAllByRole("article")).map((card) =>
        card.getAttribute("aria-label"),
      ),
    ).toEqual(["Gift to 2 purposes"]);
  });

  it("stays on the wide table while the gifts below it are in view", async () => {
    stubLayout(false);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
    render(
      <HistoryTransactionsCard
        filteredTransactions={Array.from({ length: 10 }, (_, index) =>
          toDonorHistoryTransaction(splitGift({ id: `g-${index}` })),
        )}
      />,
    );

    const region = await screen.findByRole("region", {
      name: "Giving history",
    });

    const lists = () =>
      screen.getAllByRole("list", { name: "What this gift was for" });

    expect(lists()).toHaveLength(10);

    for (const box of region.querySelectorAll<HTMLElement>("div")) {
      box.scrollTop = 1200;
      fireEvent.scroll(box);
    }

    expect(lists()).toHaveLength(10);
  });

  it("ranks its purposes by what was kept after a refund, as other gifts are", () => {
    const refunded = toDonorHistoryTransaction(
      splitGift({
        amount: 100,
        amountCents: 10_000,
        refundedAmount: 90,
        refundedAmountCents: 9000,
        purposes: [
          { name: "Water Wells", amountCents: 9000 },
          { name: "Jordan Hale", amountCents: 1000 },
        ],
        feeCoverCents: undefined,
      }),
    );

    const relief = toDonorHistoryTransaction(reliefGift);
    const year = String(thisYear);

    expect(yearSummary([refunded, relief], year, year)).toBe(
      "2 gifts to Winter Relief and 2 others so far this year.",
    );
  });

  it("ranks a single purpose by the amount it kept without the retained processing fee", () => {
    const refunded = toDonorHistoryTransaction(
      splitGift({
        designation: { name: "Water Wells", type: "fund", avatarUrl: null },
        fund: { id: "water", name: "Water Wells" },
        refundedAmount: 81,
        refundedAmountCents: 8100,
        purposes: [
          { name: "Water Wells", amountCents: 10_000, keptCents: 1900 },
        ],
      }),
    );

    const relief = toDonorHistoryTransaction(reliefGift);
    const year = String(thisYear);

    expect(yearSummary([refunded, relief], year, year)).toBe(
      "2 gifts to Winter Relief and Water Wells so far this year.",
    );
  });

  it("ranks a purpose by its own balance when a refund was taken from another one", () => {
    const refunded = toDonorHistoryTransaction(
      splitGift({
        amount: 100,
        amountCents: 10_000,
        refundedAmount: 90,
        refundedAmountCents: 9000,
        purposes: [
          { name: "Jordan Hale", amountCents: 9000, keptCents: 0 },
          { name: "Water Wells", amountCents: 1000, keptCents: 1000 },
        ],
        feeCoverCents: undefined,
      }),
    );

    const year = String(thisYear);

    expect(yearSummary([refunded], year, year)).toBe(
      "1 gift to Water Wells and Jordan Hale so far this year.",
    );
  });

  it("counts in the year's sentence for each purpose, not as a recipient of its own", () => {
    const split = toDonorHistoryTransaction(splitGift());
    const relief = toDonorHistoryTransaction(reliefGift);
    const year = String(thisYear);

    expect(yearSummary([split], year, year)).toBe(
      "1 gift to Jordan Hale and Water Wells so far this year.",
    );
    expect(yearSummary([relief, split], year, year)).toBe(
      "2 gifts to Jordan Hale and 2 others so far this year.",
    );
  });
});
