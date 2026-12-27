// @vitest-environment jsdom
import { ViewTransitionRouteLayerContext } from "@asym/lib/view-transitions";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  dataTableFeatures,
  useTable,
} from "@asym/ui/components/shadcn/data-table/tanstack";

import { columns } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/columns";
import DonorHistoryPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";
import {
  donorHistoryTransactionsCollection as history,
  toDonorHistoryTransaction,
} from "../../../../packages/database/collections/donor-history";
import type { DonorPortalHistoryGift } from "../../../../packages/database/collections/donor-history";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { getQueryClient } from "../../../../packages/database/providers/query-client";

const thisYear = new Date().getFullYear();

const portalGift = (
  id: string,
  day: number,
  target: { worker?: string; fund?: string },
  extra: Partial<DonorPortalHistoryGift> = {},
): DonorPortalHistoryGift => ({
  id,
  date: `${thisYear}-01-${String(day).padStart(2, "0")}T10:00:00`,
  amount: 50,
  designation: {
    name: target.worker ?? target.fund ?? "No designation",
    type: "general",
    avatarUrl: null,
  },
  missionary: target.worker
    ? { id: `m-${target.worker}`, name: target.worker, avatarUrl: null }
    : null,
  fund: target.fund ? { id: `f-${target.fund}`, name: target.fund } : null,
  type: "One-Time",
  method: "Card",
  status: "Paid",
  ...extra,
});

function RouteLayer({ children }: { children: React.ReactNode }) {
  return (
    <ViewTransitionRouteLayerContext value>
      <QueryClientProvider client={getQueryClient()}>
        {children}
      </QueryClientProvider>
    </ViewTransitionRouteLayerContext>
  );
}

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

async function show(gifts: DonorPortalHistoryGift[]) {
  const client = getQueryClient();
  client.setQueryData(["donor", "portal"], {
    profile: { displayName: "Avery Donor" },
  });
  client.setQueryData(
    ["donor", "history", "transactions"],
    gifts.map(toDonorHistoryTransaction),
  );
  await history.preload();
  render(<DonorHistoryPage />, { wrapper: RouteLayer });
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
  stubLayout(true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const cards = () => screen.findAllByRole("article", { name: /^Gift to / });

function fundOf(card: HTMLElement) {
  const value = within(card).getByText("Fund").nextElementSibling;
  assert.instanceOf(value, HTMLElement);

  return value;
}

describe("the fund of each gift in giving history", () => {
  it("shows the fund a gift went to, beside the same name in Gift to", async () => {
    await show([portalGift("g-water", 5, { fund: "Clean Water" })]);
    const [card] = await cards();
    assert.isDefined(card);

    expect(card.getAttribute("aria-label")).toBe("Gift to Clean Water");
    expect(fundOf(card).textContent).toBe("Clean Water");
    expect(screen.queryByText("General support")).toBeNull();
  });

  it("shows a dash that reads No fund for a gift to a worker", async () => {
    await show([portalGift("g-kofi", 5, { worker: "Kofi Mensah" })]);
    const [card] = await cards();
    assert.isDefined(card);
    const fund = fundOf(card);

    expect(card.getAttribute("aria-label")).toBe("Gift to Kofi Mensah");
    expect(within(fund).getByText("—").getAttribute("aria-hidden")).toBe(
      "true",
    );
    expect(within(fund).getByText("No fund").className).toBe("sr-only");
    expect(screen.queryByText("General support")).toBeNull();
  });

  it("finds a gift by its fund, whether it went to the fund or to a worker's fund", async () => {
    await show([
      portalGift("g-water", 5, { fund: "Clean Water" }),
      portalGift("g-team", 6, { worker: "Field Team 1", fund: "Clean Water" }),
      portalGift("g-kofi", 7, { worker: "Kofi Mensah" }),
    ]);
    await expect(cards()).resolves.toHaveLength(3);

    fireEvent.change(screen.getByPlaceholderText("Name, fund or gift ID"), {
      target: { value: "clean water" },
    });

    expect((await cards()).map((card) => fundOf(card).textContent)).toEqual([
      "Clean Water",
      "Clean Water",
    ]);
  });
});

describe("searching giving history without accents (FR-76)", () => {
  const gifts = [
    portalGift("e1b2-to-fund", 5, { fund: "Educación Quiñones" }),
    portalGift("e1b2-to-worker", 6, { worker: "José Quinones" }),
    portalGift(
      "e1b2-split",
      7,
      { fund: "Two purposes" },
      {
        purposes: [
          { name: "Quin\u0303ones family", amountCents: 2050 },
          { name: "Relief", amountCents: 2950 },
        ],
      },
    ),
    portalGift("e1b2-other", 8, { fund: "Quintero Relief" }),
  ];

  const found = async (typed: string) => {
    fireEvent.change(screen.getByPlaceholderText("Name, fund or gift ID"), {
      target: { value: typed },
    });

    return screen
      .queryAllByRole("article", { name: /^Gift to / })
      .map((card) => card.getAttribute("aria-label"));
  };

  it("finds a recipient, a fund and a purpose with or without the accents, however they are stored or typed", async () => {
    await show(gifts);
    await expect(cards()).resolves.toHaveLength(4);

    const every = await found("quin");
    expect(every).toHaveLength(4);

    for (const typed of ["quinones", " QUIÑONES ", "Quin\u0303ones"]) {
      const names = await found(typed);
      expect(names, typed).toHaveLength(3);
      expect(names, typed).not.toContain("Gift to Quintero Relief");
    }

    await expect(found("jose")).resolves.toEqual(["Gift to José Quinones"]);
  });

  it("still finds one gift by its ID, and never by an accented letter in place of the ID's own", async () => {
    await show(gifts);
    await expect(cards()).resolves.toHaveLength(4);

    await expect(found("E1B2-TO-W")).resolves.toEqual([
      "Gift to José Quinones",
    ]);
    await expect(found("é1b2")).resolves.toEqual([]);
  });
});

describe("sorting giving history by fund", () => {
  const gifts = [
    ...Array.from({ length: 10 }, (_, index) =>
      portalGift(`g-worker-${index}`, 28 - index, {
        worker: `Worker ${index}`,
      }),
    ),
    portalGift("g-water", 4, { fund: "Clean Water" }),
    portalGift("g-relief", 3, { fund: "Winter Relief" }),
    portalGift("g-building", 2, { fund: "building repairs" }),
    portalGift("g-late", 1, { worker: "Worker 10" }),
  ];

  function SortedFunds({ desc }: { desc: boolean }) {
    const table = useTable({
      features: dataTableFeatures,
      columns,
      data: gifts.map(toDonorHistoryTransaction),
      initialState: {
        sorting: [{ id: "fund", desc }],
        pagination: { pageIndex: 0, pageSize: 50 },
      },
    });

    return (
      <ol>
        {table.getRowModel().rows.map((row) => (
          <li key={row.id}>{row.original.fund ?? "no fund"}</li>
        ))}
      </ol>
    );
  }

  const workers = Array.from({ length: 11 }, () => "no fund");

  it.each([
    [
      "ascending",
      false,
      [...workers, "building repairs", "Clean Water", "Winter Relief"],
    ],
    [
      "descending",
      true,
      ["Winter Relief", "Clean Water", "building repairs", ...workers],
    ],
  ])("orders the funds by name, %s", (_order, desc, expected) => {
    render(<SortedFunds desc={desc} />);

    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(expected);
  });
});

describe("a gift given anonymously in giving history", () => {
  it("marks the gift, and says nothing on a gift whose choice is not known", async () => {
    await show([
      portalGift(
        "g-anonymous",
        6,
        { fund: "Clean Water" },
        { isAnonymous: true },
      ),
      portalGift("g-unposted", 5, { fund: "Relief" }, { status: "Received" }),
    ]);
    const [marked, unposted] = await cards();
    assert.isDefined(marked);
    assert.isDefined(unposted);

    expect(within(marked).getByText("Given anonymously")).toBeTruthy();
    expect(within(unposted).queryByText(/anonym/i)).toBeNull();
  });
});

describe("a gift that was never paid in giving history (FR-77)", () => {
  it("prints the day it was started under that name, and a paid gift's own date plainly", async () => {
    await show([
      portalGift(
        "g-processing",
        6,
        { fund: "Clean Water" },
        { status: "Processing", dateKind: "started" },
      ),
      portalGift("g-paid", 5, { fund: "Relief" }),
    ]);
    const [processing, paid] = await cards();
    assert.isDefined(processing);
    assert.isDefined(paid);

    expect(
      within(processing).getByText(`Started Jan 6, ${thisYear}`),
    ).toBeTruthy();
    expect(within(paid).getByText(`Jan 5, ${thisYear}`)).toBeTruthy();
    expect(within(paid).queryByText(/Started/)).toBeNull();
  });
});

describe("a gift that has no date at all in giving history (FR-77)", () => {
  it("is listed as No date after the dated gifts, whichever year is chosen, and counts in no year's total", async () => {
    await show([
      portalGift("g-undated", 1, { fund: "Relief" }, { date: "", amount: 70 }),
      portalGift("g-dated", 5, { fund: "Clean Water" }),
    ]);
    const [dated, undated, ...rest] = await cards();
    assert.isDefined(dated);
    assert.isDefined(undated);

    expect(rest).toEqual([]);
    expect(dated.getAttribute("aria-label")).toBe("Gift to Clean Water");
    expect(undated.getAttribute("aria-label")).toBe("Gift to Relief");
    expect(within(undated).getByText("No date")).toBeTruthy();
    expect(within(undated).getByText("$70.00")).toBeTruthy();
    expect(screen.getByText(/1 gift to Clean Water/)).toBeTruthy();
  });
});
