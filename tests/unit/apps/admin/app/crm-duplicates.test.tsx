// @vitest-environment jsdom
import { navigation } from "@asym/config/navigation";
import {
  ADMIN_CRM_DUPLICATE_PAIR_QUERY_KEY,
  useCrmDuplicatePairs,
} from "@asym/database/hooks";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import type {
  DuplicatePairDetail,
  DuplicatePairSummary,
  DuplicatePairsPage,
} from "@asym/database/types";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  PathParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { useEffect, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NuqsTestingAdapter } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { DuplicatePairComparison } from "../../../../../apps/admin/app/(app)/crm/duplicates/duplicate-pair-comparison";
import CrmDuplicatesPageClient from "../../../../../apps/admin/app/(app)/crm/duplicates/page-client";
import CrmDuplicatePairPageClient from "../../../../../apps/admin/app/(app)/crm/duplicates/[pairId]/page-client";
import { CrmNavigation } from "../../../../../apps/admin/app/(app)/crm/navigation";

let currentPathname = "/crm/duplicates";
let currentPairId = "51400000-0000-4000-8000-000000000001";

const router = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  refresh: vi.fn(),
  bfcacheId: "crm-duplicates",
};

const PAIR_A = "51400000-0000-4000-8000-000000000001";
const PAIR_B = "51400000-0000-4000-8000-000000000002";
const LEFT_DONOR = "51400000-0000-4000-8000-000000000011";
const LEFT_PARTY = "51400000-0000-4000-8000-000000000012";
const RIGHT_DONOR = "51400000-0000-4000-8000-000000000021";
const RIGHT_PARTY = "51400000-0000-4000-8000-000000000022";
const HOME_PARTY = "51400000-0000-4000-8000-000000000031";

const UNKNOWN_KIND_COPY =
  "Kind not known. This record can't be merged or redirected until a documented fact says what it is.";

const sampleSummaryHigh: DuplicatePairSummary = {
  pairId: PAIR_A,
  confidence: "high",
  confidenceRank: 1,
  reasons: ["Same email", "Same name"],
  foundAt: "2026-12-20T12:00:00.000Z",
  left: {
    donorId: LEFT_DONOR,
    partyId: LEFT_PARTY,
    displayName: "Jordan Hale",
    kind: "person",
    orgType: null,
  },
  right: {
    donorId: RIGHT_DONOR,
    partyId: RIGHT_PARTY,
    displayName: "J. Hale",
    kind: "person",
    orgType: null,
  },
};

const sampleSummaryPossible: DuplicatePairSummary = {
  pairId: PAIR_B,
  confidence: "possible",
  confidenceRank: 2,
  reasons: ["Same name and phone"],
  foundAt: "2026-12-19T09:00:00.000Z",
  left: {
    donorId: LEFT_DONOR,
    partyId: LEFT_PARTY,
    displayName: "Casey Brooks",
    kind: "person",
    orgType: null,
  },
  right: {
    donorId: RIGHT_DONOR,
    partyId: RIGHT_PARTY,
    displayName: "Casey J. Brooks",
    kind: null,
    orgType: null,
  },
};

function makePairDetail(
  overrides?: Partial<DuplicatePairDetail>,
): DuplicatePairDetail {
  return {
    pairId: PAIR_A,
    confidence: "possible",
    reasons: ["Import: different first name", "Likely spouses"],
    foundAt: "2026-12-20T12:00:00.000Z",
    canReadGiving: true,
    left: {
      donorId: LEFT_DONOR,
      partyId: LEFT_PARTY,
      displayName: "Jordan Hale",
      kind: "person",
      kindUnknown: false,
      orgType: null,
      lifecycleStatus: "active",
      email: "jordan@example.test",
      phone: "+1-555-0101",
      mobile: "+1-555-0102",
      workPhone: null,
      address: {
        street: "10 Oak St",
        street2: null,
        city: "Austin",
        state: "TX",
        zip: "78701",
        country: null,
      },
      website: "https://hale.example.test",
      household: { partyId: HOME_PARTY, name: "Hale Household" },
      currentRelationshipsCount: 3,
      currentRelationshipsMore: false,
      hasLogin: true,
      origin: "staff",
      createdAt: "2026-01-10T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
      giving: {
        totalsByCurrency: [
          { currency: "CAD", lifetimeCents: 2500 },
          { currency: "USD", lifetimeCents: 5000 },
        ],
        lastGiftOn: "2026-11-20",
      },
    },
    right: {
      donorId: RIGHT_DONOR,
      partyId: RIGHT_PARTY,
      displayName: "J. Hale",
      kind: "person",
      kindUnknown: false,
      orgType: null,
      lifecycleStatus: "active",
      email: "j.hale@example.test",
      phone: "+1-555-0101",
      mobile: null,
      workPhone: null,
      address: null,
      website: null,
      household: null,
      currentRelationshipsCount: 100,
      currentRelationshipsMore: true,
      hasLogin: false,
      origin: "import",
      createdAt: "2026-06-15T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
      giving: {
        totalsByCurrency: [{ currency: "USD", lifetimeCents: 12_000 }],
        lastGiftOn: "2026-12-10",
      },
    },
    ...overrides,
  };
}

function wrap(
  ui: React.ReactNode,
  searchParams = "",
  onUrlUpdate?: (event: {
    queryString: string;
    options: { history: "push" | "replace" };
  }) => void,
) {
  return render(
    <AppRouterContext.Provider value={router}>
      <PathnameContext value={currentPathname}>
        <PathParamsContext value={{ pairId: currentPairId }}>
          <QueryProvider>
            <NuqsTestingAdapter
              hasMemory
              searchParams={searchParams}
              onUrlUpdate={(event) => {
                onUrlUpdate?.(event);
              }}
            >
              {ui}
            </NuqsTestingAdapter>
          </QueryProvider>
        </PathParamsContext>
      </PathnameContext>
    </AppRouterContext.Provider>,
  );
}

beforeEach(() => {
  currentPathname = "/crm/duplicates";
  currentPairId = PAIR_A;
  getQueryClient().clear();
});

afterEach(() => {
  cleanup();
  getQueryClient().setDefaultOptions({
    queries: {
      retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 30_000),
    },
  });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function getComparisonRow(label: RegExp): HTMLElement {
  const row = screen
    .getByRole("rowheader", { name: label })
    .closest('[role="row"]');

  if (!(row instanceof HTMLElement)) {
    throw new TypeError(`Expected row matching ${label.source}.`);
  }

  return row;
}

describe("DuplicatePairComparison shared component", () => {
  it("shows read-only copy, defaults to differences only in one grid with Show all fields, shows unified phone numbers with shared mark, and renders no merge or dismiss controls", () => {
    const pair = makePairDetail({
      left: {
        ...makePairDetail().left,
        displayName: "Maria Lopez",
        phone: "(555) 010-1234",
        mobile: "+1-555-010-9999",
        workPhone: null,
        email: "Jordan@Example.Test",
        website: null,
      },
      right: {
        ...makePairDetail().right,
        displayName: "MARIA   LOPEZ",
        phone: null,
        mobile: null,
        workPhone: "+1 555-010-1234",
        email: "jordan@example.test",
        website: null,
      },
    });

    const { container } = wrap(<DuplicatePairComparison pair={pair} />);

    expect(
      screen.getByText("This page only compares. Nothing is changed here."),
    ).toBeTruthy();

    expect(screen.queryByRole("button", { name: /merge/i })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /not a duplicate/i }),
    ).toBeNull();

    const onlyDiffSwitch = screen.getByRole("switch", {
      name: /only differences/i,
    });

    expect(onlyDiffSwitch.getAttribute("aria-checked")).toBe("true");
    expect(screen.getAllByRole("grid")).toHaveLength(1);

    expect(screen.queryByRole("rowheader", { name: /^Phone$/i })).toBeNull();
    expect(screen.queryByRole("rowheader", { name: /^Mobile$/i })).toBeNull();
    expect(
      screen.queryByRole("rowheader", { name: /^Work phone$/i }),
    ).toBeNull();

    const phoneRow = getComparisonRow(/Phone numbers/i);
    expect(within(phoneRow).getByText("One number in common")).toBeTruthy();
    expect(within(phoneRow).getByText("Phone")).toBeTruthy();
    expect(within(phoneRow).getByText("Mobile")).toBeTruthy();
    expect(within(phoneRow).getByText("Work")).toBeTruthy();
    expect(
      within(phoneRow).getAllByText("also in the other record"),
    ).toHaveLength(2);

    const addrRow = getComparisonRow(/Postal address/i);
    expect(within(addrRow).getByText("Only one has it")).toBeTruthy();
    expect(addrRow.className).not.toContain("bg-warning");

    expect(
      screen.getByText(/\d+ fields? (?:is|are) the same or not filled in\./),
    ).toBeTruthy();

    const showAllBtn = screen.getByRole("button", { name: "Show all fields" });
    showAllBtn.focus();
    fireEvent.click(showAllBtn);
    expect(document.activeElement).toBe(onlyDiffSwitch);

    expect(onlyDiffSwitch.getAttribute("aria-checked")).toBe("false");
    expect(screen.getAllByRole("grid")).toHaveLength(1);

    const nameRow = getComparisonRow(/^Name/i);
    expect(within(nameRow).getByText("Same, written differently")).toBeTruthy();

    const websiteRow = getComparisonRow(/^Website/i);
    expect(within(websiteRow).getByText("Not filled in")).toBeTruthy();

    const fieldHeader = screen.getByRole("columnheader", { name: "Field" });
    expect(fieldHeader.className).toContain("sr-only");
    expect(fieldHeader.className).not.toContain("hidden");

    const gridLinks = [
      ...container.querySelectorAll<HTMLAnchorElement>('[role="gridcell"] a'),
    ];

    expect(gridLinks.length).toBeGreaterThan(0);

    for (const link of gridLinks) {
      expect(link.getAttribute("tabindex")).toBe("-1");
    }

    const headLinks = [
      ...container.querySelectorAll<HTMLAnchorElement>(
        '[role="columnheader"] a',
      ),
    ];

    expect(headLinks.map((link) => link.getAttribute("href"))).toEqual([
      `/crm?donor=${LEFT_DONOR}`,
      `/crm?donor=${RIGHT_DONOR}`,
    ]);
    expect(headLinks[0]?.innerHTML).toContain("wrap-anywhere");
    expect(headLinks[0]?.innerHTML).not.toContain("truncate");
    expect(screen.getByText("100+")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
  });

  it.each([null, "work@example.test"])(
    "explains a shared mailbox when the other email is %s",
    (email) => {
      const pair = makePairDetail();
      const common = { displayName: "Mia Boxwood", phone: null, mobile: null };

      wrap(
        <DuplicatePairComparison
          pair={{
            ...pair,
            confidence: "high",
            reasons: ["Same email", "Same name"],
            left: { ...pair.left, ...common, email: "mia@example.test" },
            right: { ...pair.right, ...common, email },
          }}
        />,
      );

      const row = within(getComparisonRow(/^Email/));
      expect(
        row.getByText(
          "The same email was given for both records. Only one record can hold it.",
        ),
      ).toBeTruthy();
      expect(row.getByText("mia@example.test")).toBeTruthy();

      expect(row.getAllByRole("gridcell")[1]?.textContent).toContain(
        email ?? "Not set",
      );
    },
  );

  it("shows the parts of a matching address that agree even when the country differs", () => {
    const pair = makePairDetail();
    const common = { displayName: "Ada Whitfield", phone: null, mobile: null };

    const address = {
      street: "15 Main St",
      street2: null,
      city: "Dallas",
      state: "TX",
      zip: "75201",
      country: null,
    };

    const detail: DuplicatePairDetail = {
      ...pair,
      confidence: "low",
      reasons: ["Same address", "Same name"],
      left: { ...pair.left, ...common, address: { ...address, country: "US" } },
      right: {
        ...pair.right,
        ...common,
        address: { ...address, street: "15 MAIN  ST" },
      },
    };

    const view = wrap(<DuplicatePairComparison pair={detail} />);
    const row = within(getComparisonRow(/^Postal address/));
    expect(row.getByText("Same street and postal code")).toBeTruthy();
    expect(row.getByText("US")).toBeTruthy();
    view.unmount();

    wrap(
      <DuplicatePairComparison
        pair={{
          ...detail,
          right: { ...detail.right, address: { ...address, zip: "75202" } },
        }}
      />,
    );
    expect(
      within(getComparisonRow(/^Postal address/)).getByText("Differs"),
    ).toBeTruthy();
  });

  it("explains a legal name match while showing both different organization names", () => {
    const pair = makePairDetail();
    const common = { kind: "org", orgType: "church", mobile: null } as const;

    wrap(
      <DuplicatePairComparison
        pair={{
          ...pair,
          reasons: ["Same phone", "Same name"],
          left: {
            ...pair.left,
            ...common,
            displayName: "Grace Chapel",
            phone: "555-300-0040",
          },
          right: {
            ...pair.right,
            ...common,
            displayName: "Grace Fellowship",
            phone: "5553000040",
          },
        }}
      />,
    );

    const row = within(getComparisonRow(/^Name/));
    expect(
      row.getByText("Matched on a legal name or another name on file."),
    ).toBeTruthy();
    expect(row.getByRole("link", { name: "Grace Chapel" })).toBeTruthy();
    expect(row.getByRole("link", { name: "Grace Fellowship" })).toBeTruthy();
  });

  it("reports two numbers in common when one record has an extra number", () => {
    const pair = makePairDetail();

    wrap(
      <DuplicatePairComparison
        pair={{
          ...pair,
          right: {
            ...pair.right,
            mobile: pair.left.mobile,
            workPhone: "555-300-0040",
          },
        }}
      />,
    );

    const phones = within(getComparisonRow(/^Phone numbers/));
    expect(phones.getByText("2 numbers in common")).toBeTruthy();
    expect(phones.getByText("555-300-0040")).toBeTruthy();
  });

  it("renders the unknown-kind row for left only, right only, and both sides from server kindUnknown", () => {
    const base = makePairDetail();

    const leftOnly = makePairDetail({
      left: { ...base.left, kind: null, kindUnknown: true },
      right: { ...base.right, kind: "person", kindUnknown: false },
    });

    const { rerender } = wrap(<DuplicatePairComparison pair={leftOnly} />);
    expect(screen.getAllByText(UNKNOWN_KIND_COPY)).toHaveLength(1);

    const rightOnly = makePairDetail({
      left: { ...base.left, kind: "person", kindUnknown: false },
      right: { ...base.right, kind: null, kindUnknown: true },
    });

    rerender(
      <AppRouterContext.Provider value={router}>
        <QueryProvider>
          <NuqsTestingAdapter hasMemory>
            <DuplicatePairComparison pair={rightOnly} />
          </NuqsTestingAdapter>
        </QueryProvider>
      </AppRouterContext.Provider>,
    );
    expect(screen.getAllByText(UNKNOWN_KIND_COPY)).toHaveLength(1);

    const bothUnknown = makePairDetail({
      left: { ...base.left, kind: null, kindUnknown: true },
      right: { ...base.right, kind: null, kindUnknown: true },
    });

    rerender(
      <AppRouterContext.Provider value={router}>
        <QueryProvider>
          <NuqsTestingAdapter hasMemory>
            <DuplicatePairComparison pair={bothUnknown} />
          </NuqsTestingAdapter>
        </QueryProvider>
      </AppRouterContext.Provider>,
    );
    expect(screen.getAllByText(UNKNOWN_KIND_COPY)).toHaveLength(2);
  });

  it("omits every giving row and mention when canReadGiving is false even after showing all fields", () => {
    const base = makePairDetail();

    const withoutGiving = makePairDetail({
      canReadGiving: false,
      left: { ...base.left, giving: null },
      right: { ...base.right, giving: null },
    });

    const { container } = wrap(
      <DuplicatePairComparison pair={withoutGiving} />,
    );

    const showAll = screen.queryByRole("button", { name: "Show all fields" });

    if (showAll) {
      fireEvent.click(showAll);
    }

    const fullText = container.textContent ?? "";

    expect(fullText).not.toMatch(/number of gifts/i);
    expect(fullText).not.toMatch(/totals by currency/i);
    expect(fullText).not.toMatch(/first gift/i);
    expect(fullText).not.toMatch(/last gift/i);
    expect(fullText).not.toContain("$50.00");
    expect(fullText).not.toContain("$120.00");
  });

  it("renders distinct left and right values in every row, head links, street2, same-currency totals, and portal login", () => {
    const pair = makePairDetail({
      left: {
        donorId: LEFT_DONOR,
        partyId: LEFT_PARTY,
        displayName: "Left Person Alpha",
        kind: "org",
        kindUnknown: false,
        orgType: "church",
        lifecycleStatus: "active",
        email: "left-only@example.test",
        phone: "+1-555-010-1001",
        mobile: "+1-555-010-1002",
        workPhone: "+1-555-010-1003",
        address: {
          street: "100 Left Blvd",
          street2: "Suite 200",
          city: "Austin",
          state: "TX",
          zip: "78701",
          country: "USA",
        },
        website: "https://left.example.test",
        household: { partyId: HOME_PARTY, name: "Left Household" },
        currentRelationshipsCount: 4,
        currentRelationshipsMore: false,
        hasLogin: true,
        origin: "staff",
        createdAt: "2026-01-10T00:00:00.000Z",
        updatedAt: "2026-11-18T00:00:00.000Z",
        giving: {
          totalsByCurrency: [{ currency: "USD", lifetimeCents: 5000 }],
          lastGiftOn: "2026-10-15",
        },
      },
      right: {
        donorId: RIGHT_DONOR,
        partyId: RIGHT_PARTY,
        displayName: "Right Person Beta",
        kind: "person",
        kindUnknown: false,
        orgType: null,
        lifecycleStatus: "inactive",
        email: "right-only@example.test",
        phone: "+1-555-019-2001",
        mobile: "+1-555-019-2002",
        workPhone: "+1-555-019-2003",
        address: {
          street: "200 Right Ave",
          street2: "Apt 4B",
          city: "Dallas",
          state: "TX",
          zip: "75201",
          country: "Canada",
        },
        website: "https://right.example.test",
        household: {
          partyId: "51400000-0000-4000-8000-000000000032",
          name: "Right Household",
        },
        currentRelationshipsCount: 100,
        currentRelationshipsMore: true,
        hasLogin: false,
        origin: "import",
        createdAt: "2026-06-15T00:00:00.000Z",
        updatedAt: "2026-12-19T00:00:00.000Z",
        giving: {
          totalsByCurrency: [{ currency: "USD", lifetimeCents: 12_000 }],
          lastGiftOn: "2026-12-10",
        },
      },
    });

    const { container } = wrap(<DuplicatePairComparison pair={pair} />);

    const headLinks = [
      ...container.querySelectorAll<HTMLAnchorElement>(
        '[role="columnheader"] a',
      ),
    ];

    expect(headLinks.map((link) => link.getAttribute("href"))).toEqual([
      `/crm?donor=${LEFT_DONOR}`,
      `/crm?donor=${RIGHT_DONOR}`,
    ]);
    expect(headLinks.map((link) => link.textContent?.trim())).toEqual([
      "Left Person Alpha",
      "Right Person Beta",
    ]);

    const readCells = (label: RegExp) => {
      const row = getComparisonRow(label);
      const leftCell = row.querySelector<HTMLElement>('[data-compare-col="0"]');

      const rightCell = row.querySelector<HTMLElement>(
        '[data-compare-col="1"]',
      );

      if (!leftCell || !rightCell) {
        throw new TypeError(`Missing cells for ${label.source}.`);
      }

      return { row, left: leftCell.textContent, right: rightCell.textContent };
    };

    const expectations: {
      label: RegExp;
      leftIncludes: string[];
      rightIncludes: string[];
      badge: string;
    }[] = [
      {
        label: /^Name/i,
        leftIncludes: ["Left Person Alpha"],
        rightIncludes: ["Right Person Beta"],
        badge: "Differs",
      },
      {
        label: /^Kind/i,
        leftIncludes: ["Organization"],
        rightIncludes: ["Person"],
        badge: "Differs",
      },
      {
        label: /^Organization type/i,
        leftIncludes: ["Church"],
        rightIncludes: ["Not set"],
        badge: "Only one has it",
      },
      {
        label: /^Lifecycle/i,
        leftIncludes: ["Active"],
        rightIncludes: ["Inactive"],
        badge: "Differs",
      },
      {
        label: /^Email/i,
        leftIncludes: ["left-only@example.test"],
        rightIncludes: ["right-only@example.test"],
        badge: "Differs",
      },
      {
        label: /^Phone numbers/i,
        leftIncludes: ["+1-555-010-1001", "+1-555-010-1002", "+1-555-010-1003"],
        rightIncludes: [
          "+1-555-019-2001",
          "+1-555-019-2002",
          "+1-555-019-2003",
        ],
        badge: "Differs",
      },
      {
        label: /^Postal address/i,
        leftIncludes: ["100 Left Blvd", "Suite 200", "Austin, TX 78701", "USA"],
        rightIncludes: [
          "200 Right Ave",
          "Apt 4B",
          "Dallas, TX 75201",
          "Canada",
        ],
        badge: "Differs",
      },
      {
        label: /^Website/i,
        leftIncludes: ["https://left.example.test"],
        rightIncludes: ["https://right.example.test"],
        badge: "Differs",
      },
      {
        label: /^Household/i,
        leftIncludes: ["Left Household"],
        rightIncludes: ["Right Household"],
        badge: "Differs",
      },
      {
        label: /^Current relationships/i,
        leftIncludes: ["4", "View relationships"],
        rightIncludes: ["100+", "View relationships"],
        badge: "Differs",
      },
      {
        label: /^Portal login/i,
        leftIncludes: ["Yes"],
        rightIncludes: ["No"],
        badge: "Differs",
      },
      {
        label: /^Made by/i,
        leftIncludes: ["Staff"],
        rightIncludes: ["Import"],
        badge: "Differs",
      },
      {
        label: /^Created/i,
        leftIncludes: ["Jan 10, 2026"],
        rightIncludes: ["Jun 15, 2026"],
        badge: "Differs",
      },
      {
        label: /^Last changed/i,
        leftIncludes: ["Nov 18, 2026"],
        rightIncludes: ["Dec 19, 2026"],
        badge: "Differs",
      },
      {
        label: /^Totals by currency/i,
        leftIncludes: ["USD", "$50.00"],
        rightIncludes: ["USD", "$120.00"],
        badge: "Differs",
      },
      {
        label: /^Last gift/i,
        leftIncludes: ["Oct 15, 2026"],
        rightIncludes: ["Dec 10, 2026"],
        badge: "Differs",
      },
    ];

    for (const item of expectations) {
      const { row, left, right } = readCells(item.label);
      expect(within(row).getByText(item.badge)).toBeTruthy();

      for (const expected of item.leftIncludes) {
        expect(left).toContain(expected);
      }

      for (const expected of item.rightIncludes) {
        expect(right).toContain(expected);
      }
    }

    expect(readCells(/^Email/i).right).not.toContain("left-only@example.test");
    expect(readCells(/^Portal login/i).left).not.toContain("No");
    expect(readCells(/^Portal login/i).right).not.toContain("Yes");
  });

  it("compares totals and last gift without gift count or first gift rows and uses plain copy below the grid", () => {
    const { container } = wrap(
      <DuplicatePairComparison pair={makePairDetail()} />,
    );

    const showAll = screen.queryByRole("button", { name: "Show all fields" });

    if (showAll) {
      fireEvent.click(showAll);
    }

    expect(screen.queryByText("Number of gifts")).toBeNull();
    expect(screen.queryByRole("rowheader", { name: /first gift/i })).toBeNull();
    expect(screen.getByText("Totals by currency")).toBeTruthy();
    expect(screen.getByText("Last gift")).toBeTruthy();
    expect(
      screen.getByText("The date of the first gift isn't shown yet."),
    ).toBeTruthy();
    expect(container.textContent).not.toMatch(/giving readers|current reader/i);
  });

  it("shows no raw signal keys anywhere in text or attributes", () => {
    const { container } = wrap(
      <DuplicatePairComparison pair={makePairDetail()} />,
    );

    const html = container.innerHTML;
    expect(html).not.toContain("people_import");
    expect(html).not.toContain("people_search");
    expect(html).not.toContain("first_name_differs");
    expect(html).not.toContain("likely_spouses");
    expect(html).not.toContain("name_phone");
  });

  it.each([
    { position: "static", height: 256, cellTop: 32, scroll: -25 },
    { position: "static", height: 256, cellTop: 222, scroll: 18 },
    { position: "sticky", height: 700, cellTop: 120, scroll: -156 },
  ])(
    "keeps a cell at $cellTop clear of the $position comparison header at height $height",
    ({ position, height, cellTop, scroll }) => {
      const scrollBy = vi.fn();
      vi.stubGlobal("scrollBy", scrollBy);
      vi.stubGlobal("innerHeight", height);

      wrap(
        <>
          <header />
          <main>
            <DuplicatePairComparison pair={makePairDetail()} />
          </main>
        </>,
      );

      const shell = screen.getByRole("banner");
      const [header] = screen.getAllByRole("rowgroup");
      const [cell] = screen.getAllByRole("gridcell");

      if (!header || !cell) {
        throw new Error("Missing comparison header or cell.");
      }

      header.style.position = position;
      vi.spyOn(shell, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 320, 49),
      );
      vi.spyOn(header, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 48, 320, 220),
      );
      vi.spyOn(cell, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, cellTop, 144, 40),
      );

      cell.focus();
      expect(scrollBy).toHaveBeenCalledWith({
        top: scroll,
        behavior: "instant",
      });
    },
  );

  it("supports ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Home, End, and Enter on comparison cells", () => {
    const pair = makePairDetail();
    const { container } = wrap(<DuplicatePairComparison pair={pair} />);

    const cells = [
      ...container.querySelectorAll<HTMLElement>("[data-compare-cell]"),
    ];

    expect(cells.length).toBeGreaterThanOrEqual(4);

    const firstCell = cells[0];

    if (!firstCell) {
      throw new Error("Expected comparison cell.");
    }

    firstCell.focus();
    expect(document.activeElement).toBe(firstCell);

    fireEvent.keyDown(firstCell, { key: "ArrowRight" });
    expect(document.activeElement?.getAttribute("data-compare-col")).toBe("1");
    expect(document.activeElement?.getAttribute("data-compare-row")).toBe("0");

    if (document.activeElement) {
      fireEvent.keyDown(document.activeElement, { key: "ArrowDown" });
    }

    expect(document.activeElement?.getAttribute("data-compare-col")).toBe("1");
    expect(document.activeElement?.getAttribute("data-compare-row")).toBe("1");

    if (document.activeElement) {
      fireEvent.keyDown(document.activeElement, { key: "ArrowLeft" });
    }

    expect(document.activeElement?.getAttribute("data-compare-col")).toBe("0");
    expect(document.activeElement?.getAttribute("data-compare-row")).toBe("1");

    if (document.activeElement) {
      fireEvent.keyDown(document.activeElement, { key: "End" });
    }

    const lastRowIndex =
      document.activeElement?.getAttribute("data-compare-row");

    expect(Number(lastRowIndex)).toBeGreaterThan(1);

    if (document.activeElement) {
      fireEvent.keyDown(document.activeElement, { key: "Home" });
    }

    expect(document.activeElement?.getAttribute("data-compare-row")).toBe("0");

    const altEvent = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      altKey: true,
      bubbles: true,
      cancelable: true,
    });

    document.activeElement?.dispatchEvent(altEvent);
    expect(altEvent.defaultPrevented).toBe(false);
    expect(document.activeElement?.getAttribute("data-compare-col")).toBe("0");

    const ctrlEvent = new KeyboardEvent("keydown", {
      key: "Home",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });

    document.activeElement?.dispatchEvent(ctrlEvent);
    expect(ctrlEvent.defaultPrevented).toBe(false);

    const shiftEvent = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });

    document.activeElement?.dispatchEvent(shiftEvent);
    expect(shiftEvent.defaultPrevented).toBe(false);
    expect(document.activeElement?.getAttribute("data-compare-row")).toBe("0");

    const metaEvent = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });

    document.activeElement?.dispatchEvent(metaEvent);
    expect(metaEvent.defaultPrevented).toBe(false);
    expect(document.activeElement?.getAttribute("data-compare-col")).toBe("0");

    const relCell = cells.find((cell) =>
      cell.querySelector(`a[href="/crm/relationships?party=${LEFT_PARTY}"]`),
    );

    if (!relCell) {
      throw new Error("Expected relationships cell.");
    }

    const relLink = relCell.querySelector("a");

    if (!relLink) {
      throw new Error("Expected relationships link.");
    }

    const clickSpy = vi.fn((event: MouseEvent) => event.preventDefault());
    relLink.addEventListener("click", clickSpy);
    relCell.focus();
    fireEvent.keyDown(relCell, { key: "Enter" });
    expect(clickSpy).toHaveBeenCalledOnce();
  });
});

function PressAtFirstList() {
  const { isLoading } = useCrmDuplicatePairs({
    confidence: ["high"],
    kinds: null,
  });

  const pressed = useRef(false);

  useEffect(() => {
    if (!isLoading && !pressed.current) {
      pressed.current = true;
      screen.getByRole("button", { name: "Possible" }).click();
    }
  }, [isLoading]);

  return null;
}

describe("CrmDuplicatesPageClient list page", () => {
  it("keeps a filter pressed at the moment of the automatic choice", async () => {
    const updates: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          rows: [],
          hasMore: false,
          nextCursor: null,
          limit: 25,
        } satisfies DuplicatePairsPage),
      ),
    );

    wrap(
      <>
        <PressAtFirstList />
        <CrmDuplicatesPageClient />
      </>,
      "",
      (event) => {
        updates.push(`${event.options.history} ${event.queryString}`);
      },
    );

    await waitFor(() => expect(updates.length).toBeGreaterThan(0));
    expect(updates).toEqual(["push ?confidence=possible"]);
    await screen.findByText("No pairs match these filters.");
    expect(
      screen
        .getByRole("button", { name: "Possible" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("opens on High when a high-confidence pair exists, writes ?confidence=high, and lets staff press All", async () => {
    const queryStrings: string[] = [];

    const fetchMock = vi.fn(async (input: string) => {
      const url = new URL(input, "http://localhost");
      const confidence = url.searchParams.get("confidence");

      const page: DuplicatePairsPage =
        confidence === "high"
          ? {
              rows: [sampleSummaryHigh],
              hasMore: false,
              nextCursor: null,
              limit: 25,
            }
          : {
              rows: [sampleSummaryHigh, sampleSummaryPossible],
              hasMore: false,
              nextCursor: null,
              limit: 25,
            };

      return Response.json(page);
    });

    vi.stubGlobal("fetch", fetchMock);
    wrap(<CrmDuplicatesPageClient />, "", (event) => {
      queryStrings.push(event.queryString);
    });

    await waitFor(() => {
      expect(screen.getByText("Jordan Hale")).toBeTruthy();
    });

    await waitFor(() => {
      expect(
        queryStrings.some((value) => value.includes("confidence=high")),
      ).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: /^All$/i }));

    await waitFor(() => {
      expect(screen.getByText("Casey Brooks")).toBeTruthy();
    });
  });

  it("opens on All when no high-confidence pair exists using replace, while filter presses use push and carry filters into Compare links", async () => {
    const updates: { queryString: string; history: "push" | "replace" }[] = [];

    const fetchMock = vi.fn(async (input: string) => {
      const url = new URL(input, "http://localhost");
      const confidence = url.searchParams.get("confidence");

      const page: DuplicatePairsPage =
        confidence === "high"
          ? { rows: [], hasMore: false, nextCursor: null, limit: 25 }
          : {
              rows: [sampleSummaryPossible],
              hasMore: false,
              nextCursor: null,
              limit: 25,
            };

      return Response.json(page);
    });

    vi.stubGlobal("fetch", fetchMock);
    wrap(<CrmDuplicatesPageClient />, "", (event) => {
      updates.push({
        queryString: event.queryString,
        history: event.options.history,
      });
    });

    await waitFor(() => {
      expect(screen.getByText("Casey Brooks")).toBeTruthy();
    });

    expect(screen.getByText("Same name and phone")).toBeTruthy();
    expect(screen.getByText("Casey Brooks").className).toContain(
      "wrap-anywhere",
    );
    expect(screen.getByText("Casey Brooks").className).not.toContain(
      "truncate",
    );

    await waitFor(() => {
      expect(
        updates.some(
          (entry) =>
            entry.queryString.includes("confidence=all") &&
            entry.history === "replace",
        ),
      ).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: /^Possible$/i }));

    await waitFor(() => {
      expect(updates.at(-1)).toEqual({
        queryString: "?confidence=possible",
        history: "push",
      });
    });

    fireEvent.click(screen.getByRole("button", { name: /^Organizations$/i }));

    await waitFor(() => {
      expect(
        updates.some(
          (entry) =>
            entry.queryString.includes("kind=org") && entry.history === "push",
        ),
      ).toBe(true);
    });

    await waitFor(() => {
      const compareLink = screen.getByRole("link", {
        name: /Compare Casey Brooks and Casey J\. Brooks/i,
      });

      expect(compareLink.getAttribute("href")).toBe(
        `/crm/duplicates/${PAIR_B}?confidence=possible&kind=org`,
      );
    });
  });

  it("loads the next page with Show more using the keyset cursor and distinguishes filtered vs unfiltered empty states", async () => {
    const requestedUrls: string[] = [];
    const updates: { queryString: string; history: "push" | "replace" }[] = [];

    const fetchMock = vi.fn(async (input: string) => {
      requestedUrls.push(input);
      const url = new URL(input, "http://localhost");

      if (url.searchParams.get("after") === "cursor-page-2") {
        return Response.json({
          rows: [sampleSummaryPossible],
          hasMore: false,
          nextCursor: null,
          limit: 25,
        } satisfies DuplicatePairsPage);
      }

      if (url.searchParams.get("confidence") === "low") {
        return Response.json({
          rows: [],
          hasMore: false,
          nextCursor: null,
          limit: 25,
        } satisfies DuplicatePairsPage);
      }

      return Response.json({
        rows: [sampleSummaryHigh],
        hasMore: true,
        nextCursor: "cursor-page-2",
        limit: 25,
      } satisfies DuplicatePairsPage);
    });

    vi.stubGlobal("fetch", fetchMock);
    wrap(<CrmDuplicatesPageClient />, "?confidence=all", (event) => {
      updates.push({
        queryString: event.queryString,
        history: event.options.history,
      });
    });

    await waitFor(() => {
      expect(screen.getByText("Jordan Hale")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /show more/i }));

    await waitFor(() => {
      expect(screen.getByText("Casey Brooks")).toBeTruthy();
    });

    expect(
      requestedUrls.some((url) => url.includes("after=cursor-page-2")),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /^Low$/i }));

    await waitFor(() => {
      expect(screen.getByText("No pairs match these filters.")).toBeTruthy();
    });
    expect(screen.queryByText("No possible duplicates.")).toBeNull();

    const clear = screen.getByRole("button", { name: /clear filters/i });
    clear.focus();
    fireEvent.click(clear);

    await waitFor(() => {
      expect(screen.getByText("Jordan Hale")).toBeTruthy();
    });
    expect(updates.at(-1)?.history).toBe("push");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "All" }),
    );
  });

  it("reports Search now outcomes including crowded contact details and Access required on 403", async () => {
    let scanResponse: Response = Response.json({
      filed: { high: 1, possible: 2, low: 0 },
      more: true,
      crowded: 3,
    });

    const scanMethods: (string | undefined)[] = [];

    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes("/api/admin/crm/duplicates/scan")) {
        scanMethods.push(init?.method);

        return scanResponse;
      }

      return Response.json({
        rows: [sampleSummaryHigh],
        hasMore: false,
        nextCursor: null,
        limit: 25,
      } satisfies DuplicatePairsPage);
    });

    vi.stubGlobal("fetch", fetchMock);
    wrap(<CrmDuplicatesPageClient />, "?confidence=all");

    await waitFor(() => {
      expect(screen.getByText("Jordan Hale")).toBeTruthy();
    });

    const searchBtn = screen.getByRole("button", { name: /search now/i });

    fireEvent.click(searchBtn);
    await waitFor(() => {
      expect(
        screen.getByText(
          "Found 3 possible duplicates (1 high, 2 possible, 0 low). More records are still being checked. 3 contact details shared by more than 50 people were left out.",
        ),
      ).toBeTruthy();
    });

    scanResponse = Response.json({
      filed: { high: 0, possible: 0, low: 0 },
      more: false,
      crowded: 1,
    });
    fireEvent.click(searchBtn);
    await waitFor(() => {
      expect(
        screen.getByText(
          "No new possible duplicates found. 1 contact detail shared by more than 50 people was left out.",
        ),
      ).toBeTruthy();
    });

    scanResponse = Response.json({
      filed: { high: 0, possible: 0, low: 0 },
      more: true,
      crowded: 0,
    });
    fireEvent.click(searchBtn);
    await screen.findByText(
      "No new possible duplicates found yet. More records are still being checked.",
    );

    scanResponse = Response.json({ busy: true });
    fireEvent.click(searchBtn);
    await waitFor(() => {
      expect(
        screen.getByText(
          "A duplicate search is already running. Try again in a moment.",
        ),
      ).toBeTruthy();
    });

    scanResponse = Response.json(
      { error: "duplicate_scan_unavailable" },
      { status: 503 },
    );
    fireEvent.click(searchBtn);
    await waitFor(() => {
      expect(
        screen.getByText("Duplicate search is currently turned off."),
      ).toBeTruthy();
    });

    scanResponse = new Response(null, { status: 503 });
    fireEvent.click(searchBtn);
    await waitFor(() => {
      expect(
        screen.getByText("Couldn't run duplicate search. Try again."),
      ).toBeTruthy();
    });
    expect(
      screen.queryByText("Duplicate search is currently turned off."),
    ).toBeNull();

    scanResponse = Response.json({ error: "proxy_error" }, { status: 503 });
    fireEvent.click(searchBtn);
    await waitFor(() => {
      expect(
        screen.getByText("Couldn't run duplicate search. Try again."),
      ).toBeTruthy();
    });

    scanResponse = Response.json({ error: "Internal error" }, { status: 500 });
    fireEvent.click(searchBtn);
    await waitFor(() => {
      expect(
        screen.getByText("Couldn't run duplicate search. Try again."),
      ).toBeTruthy();
    });

    scanResponse = Response.json({ error: "Forbidden" }, { status: 403 });
    fireEvent.click(searchBtn);
    await waitFor(() => {
      expect(screen.getByText("Access required")).toBeTruthy();
      expect(
        screen.getByText(
          "Your account doesn't have staff access to this organization's CRM. Ask an administrator for access.",
        ),
      ).toBeTruthy();
    });
    expect(screen.queryByText(/Try again/i)).toBeNull();

    expect(scanMethods).toHaveLength(9);
  });

  it("refetches the duplicates list after Search now files new pairs", async () => {
    let listRequests = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("/api/admin/crm/duplicates/scan")) {
          return Response.json({
            filed: { high: 1, possible: 0, low: 0 },
            more: false,
            crowded: 0,
          });
        }

        listRequests += 1;

        return Response.json({
          rows:
            listRequests === 1
              ? [sampleSummaryHigh]
              : [sampleSummaryHigh, sampleSummaryPossible],
          hasMore: false,
          nextCursor: null,
          limit: 25,
        } satisfies DuplicatePairsPage);
      }),
    );

    wrap(<CrmDuplicatesPageClient />, "?confidence=all");

    await waitFor(() => {
      expect(screen.getByText("Jordan Hale")).toBeTruthy();
    });
    expect(screen.queryByText("Casey Brooks")).toBeNull();
    expect(listRequests).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: /search now/i }));

    await waitFor(() => {
      expect(listRequests).toBe(2);
      expect(screen.getByText("Casey Brooks")).toBeTruthy();
    });
  });

  it("stays on High when the first answer fails instead of moving to All", async () => {
    getQueryClient().setDefaultOptions({ queries: { retryDelay: 0 } });
    const updates: string[] = [];
    let failFirst = true;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, "http://localhost");
        expect(url.searchParams.get("confidence")).toBe("high");

        if (failFirst) {
          return Response.json({ error: "Internal error" }, { status: 500 });
        }

        return Response.json({
          rows: [sampleSummaryHigh],
          hasMore: false,
          nextCursor: null,
          limit: 25,
        } satisfies DuplicatePairsPage);
      }),
    );

    wrap(<CrmDuplicatesPageClient />, "", (event) => {
      updates.push(event.queryString);
    });

    await waitFor(() => {
      expect(
        screen.getByText("Couldn't load possible duplicates"),
      ).toBeTruthy();
    });

    expect(
      screen
        .getByRole("button", { name: /^High$/i })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(updates.some((qs) => qs.includes("confidence=all"))).toBe(false);

    failFirst = false;
    fireEvent.click(screen.getByRole("button", { name: /^Retry$/i }));

    await waitFor(() => {
      expect(screen.getByText("Jordan Hale")).toBeTruthy();
    });
  });
});

describe("CrmDuplicatePairPageClient detail page and CRM navigation", () => {
  it("keeps the comparison and its field selection when a focus refresh fails, then retries", async () => {
    getQueryClient().setDefaultOptions({ queries: { retryDelay: 0 } });
    let fail = false;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        fail
          ? Response.json({ error: "Server error" }, { status: 500 })
          : Response.json(makePairDetail()),
      ),
    );

    wrap(<CrmDuplicatePairPageClient />);
    const grid = await screen.findByRole("grid");
    fireEvent.click(screen.getByRole("button", { name: "Show all fields" }));

    fail = true;
    window.dispatchEvent(new Event("focus"));

    await screen.findByText("Couldn't refresh comparison");
    expect(screen.getByRole("grid")).toBe(grid);
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe(
      "false",
    );

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(screen.queryByText("Couldn't refresh comparison")).toBeNull(),
    );
    expect(screen.getByRole("grid")).toBe(grid);
  });

  it.each([403, 404])(
    "withdraws the comparison when a focus refresh returns %i",
    async (status) => {
      const fetchPair = vi.fn(async () =>
        Response.json({ error: "Unavailable" }, { status }),
      );

      fetchPair.mockResolvedValueOnce(Response.json(makePairDetail()));
      vi.stubGlobal("fetch", fetchPair);

      wrap(<CrmDuplicatePairPageClient />);
      await screen.findByRole("grid");
      window.dispatchEvent(new Event("focus"));

      await waitFor(() => expect(screen.queryByRole("grid")).toBeNull());
      expect(fetchPair).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(/Jordan Hale/)).toBeNull();
    },
  );

  it("withdraws cached pair data when the duplicates list receives a 403 refusal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes(`/api/admin/crm/duplicates/${PAIR_A}`)) {
          return Response.json(makePairDetail());
        }

        return Response.json({ error: "Forbidden" }, { status: 403 });
      }),
    );

    const pairView = wrap(<CrmDuplicatePairPageClient />);

    await waitFor(() => {
      expect(
        getQueryClient().getQueryData([
          ...ADMIN_CRM_DUPLICATE_PAIR_QUERY_KEY,
          PAIR_A,
        ]),
      ).toBeDefined();
    });

    const listView = wrap(<CrmDuplicatesPageClient />, "?confidence=all");

    await waitFor(() => {
      expect(screen.getByText("Access required")).toBeTruthy();
    });

    await waitFor(() => {
      expect(
        getQueryClient().getQueryData([
          ...ADMIN_CRM_DUPLICATE_PAIR_QUERY_KEY,
          PAIR_A,
        ]),
      ).toBeUndefined();
      expect(screen.queryByText("Jordan Hale")).toBeNull();
    });

    listView.unmount();
    pairView.unmount();
  });

  it("shows a neutral unavailable state on 404, keeps known filter params on Back, and refetches the cached list", async () => {
    let listRequests = 0;
    let pairStatus = 200;

    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes(`/api/admin/crm/duplicates/${PAIR_A}`)) {
        if (pairStatus === 404) {
          return Response.json(
            { error: "Possible duplicate pair not found." },
            { status: 404 },
          );
        }

        return Response.json(makePairDetail());
      }

      listRequests += 1;

      return Response.json({
        rows: [sampleSummaryHigh],
        hasMore: false,
        nextCursor: null,
        limit: 25,
      } satisfies DuplicatePairsPage);
    });

    vi.stubGlobal("fetch", fetchMock);

    const firstList = wrap(<CrmDuplicatesPageClient />, "?confidence=all");
    await waitFor(() => {
      expect(screen.getByText("Jordan Hale")).toBeTruthy();
    });
    expect(listRequests).toBe(1);
    firstList.unmount();

    pairStatus = 404;
    wrap(
      <CrmDuplicatePairPageClient />,
      "?confidence=possible&kind=org&unknown=ignored",
    );

    await waitFor(() => {
      expect(
        screen.getByText("This possible duplicate pair isn't available."),
      ).toBeTruthy();
    });

    const back = screen.getByRole("link", {
      name: /back to possible duplicates/i,
    });

    expect(back.getAttribute("href")).toBe(
      "/crm/duplicates?confidence=possible&kind=org",
    );

    await waitFor(() => {
      expect(listRequests).toBe(2);
    });
  });

  it("drops unknown filter words from Back link and refetches pair on open and window focus", async () => {
    let pairRequests = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        pairRequests += 1;

        return Response.json(makePairDetail());
      }),
    );

    const first = wrap(
      <CrmDuplicatePairPageClient />,
      "?confidence=bogus&kind=invalid",
    );

    await waitFor(() => {
      expect(pairRequests).toBe(1);
    });

    const back = screen.getByRole("link", {
      name: /back to possible duplicates/i,
    });

    expect(back.getAttribute("href")).toBe("/crm/duplicates");

    first.unmount();

    wrap(<CrmDuplicatePairPageClient />);

    await waitFor(() => {
      expect(pairRequests).toBe(2);
    });

    window.dispatchEvent(new Event("focus"));

    await waitFor(() => {
      expect(pairRequests).toBe(3);
    });
  });

  it("lists the CRM pages in the sidebar's order, with Duplicates next to Relationships, and marks it current on both list and detail routes", () => {
    currentPathname = `/crm/duplicates/${PAIR_A}`;
    wrap(<CrmNavigation />);

    const nav = screen.getByRole("navigation", { name: "CRM lists" });
    const links = within(nav).getAllByRole("link");
    const titles = links.map((link) => link.textContent?.trim());

    const sidebar = navigation
      .find((item) => item.id === "crm")
      ?.items?.filter((item) => item.href !== "/crm/imports")
      .map((item) => item.title);

    expect(titles).toStrictEqual(sidebar);

    const relIdx = titles.indexOf("Relationships");
    const dupIdx = titles.indexOf("Duplicates");
    expect(relIdx).toBeGreaterThan(-1);
    expect(dupIdx).toBe(relIdx + 1);

    const dupLink = links[dupIdx];
    expect(dupLink?.getAttribute("href")).toBe("/crm/duplicates");
    expect(dupLink?.getAttribute("aria-current")).toBe("page");
  });
});
