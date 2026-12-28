// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type {
  CrmRelationshipReport,
  CrmRelationshipRow,
} from "@asym/database/types";
import type { ComponentType } from "react";

/**
 * CRM relationships (/crm/relationships): every returned row renders, money
 * is integer cents, and donor-backed rows open their CRM record.
 */

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { toast } from "sonner";

function makeRow(
  index: number,
  overrides: Partial<CrmRelationshipRow> = {},
): CrmRelationshipRow {
  const number = String(index + 1).padStart(2, "0");
  const recordKind = overrides.recordKind ?? "person";
  const recordId = overrides.recordId ?? `donor-${number}`;

  return {
    id: `relationship-${number}`,
    recordKind,
    recordId,
    // As the server fills it: donor-backed kinds open their own record.
    donorId: ["person", "organization", "church", "household"].includes(
      recordKind,
    )
      ? recordId
      : null,
    domain: "people",
    displayName: `Relationship person ${number}`,
    secondaryLabel: null,
    relationshipKind: "person",
    status: "active",
    location: null,
    sourceSystem: "Asym CRM",
    authorityScope: "crm_relationship",
    authorityLabel: "CRM relationship context",
    memberCount: null,
    commitmentAmountCents: null,
    commitmentCurrency: null,
    commitmentFrequency: null,
    lastActivityAt: "2026-10-01T12:00:00.000Z",
    primaryContactName: null,
    tenantId: "tenant-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-10-01T12:00:00.000Z",
    dedupeKey: null,
    ...overrides,
  };
}

function anonymousMonthlyGift(index: number, amountCents: number) {
  return makeRow(index, {
    recordKind: "commitment",
    recordId: `private-group-${index}`,
    domain: "pledges",
    displayName: "Anonymous monthly gift",
    relationshipKind: "monthly",
    secondaryLabel: "monthly",
    primaryContactName: "Anonymous",
    commitmentAmountCents: amountCents,
    commitmentCurrency: "USD",
    commitmentFrequency: "monthly",
    sourceSystem: "Asym finance summary",
    authorityScope: "finance_summary",
  });
}

const emptyDomainCounts: CrmRelationshipReport["domainCounts"] = {
  people: 0,
  organizations: 0,
  churches: 0,
  households: 0,
  pledges: 0,
};

const report: CrmRelationshipReport = {
  sourceSystems: {
    auth: "Asym auth",
    crm: "Asym CRM",
    finance: "Asym finance summary is a local read-only overlay.",
    care: "Member Care records stay in Member Care and are never listed or counted here.",
  },
  totalRows: 78,
  domainCounts: {
    people: 46,
    organizations: 8,
    churches: 4,
    households: 6,
    pledges: 14,
  },
  activeCommitments: {
    monthlyByCurrency: [
      { currency: "USD", monthlyCents: 632_000, pledgeCount: 8 },
    ],
    pledgeCount: 8,
    unknownFrequencyCount: 0,
  },
  householdCount: 6,
  duplicateCompanyCandidates: 0,
  duplicatePersonCandidates: 0,
};

const FIFTY_ROWS = Array.from({ length: 50 }, (_, index) => makeRow(index));

function relationshipsState(
  overrides: {
    relationships?: CrmRelationshipRow[];
    totalCount?: number;
    report?: Partial<CrmRelationshipReport> | null;
    sorting?: { id: string; desc: boolean }[];
    tableError?: Error;
    isLoading?: boolean;
    hasMore?: boolean;
    search?: string;
    domains?: string[];
  } = {},
) {
  return {
    configured: true,
    domains: [],
    hasMore: false,
    isLoading: false,
    missing: [],
    mode: "local",
    relationships: FIFTY_ROWS,
    report,
    rollback: { existingCrmPath: "/crm" },
    search: "",
    sorting: [{ id: "lastActivityAt", desc: true }],
    tableError: null,
    totalCount: undefined,
    ...overrides,
  };
}

const client = getQueryClient();
let response: Response;

const transport = vi.fn(async (path: string, init: RequestInit) => {
  if (
    (init.method ?? "GET") === "GET" &&
    path.startsWith("/api/admin/crm/relationships?")
  ) {
    return response.clone();
  }

  throw new Error(`Unexpected CRM request: ${path}`);
});

function seed(
  state: Omit<
    ReturnType<typeof relationshipsState>,
    "relationships" | "report"
  > & {
    relationships: { id: string }[];
    report: Partial<CrmRelationshipReport> | null;
  },
) {
  const {
    relationships: rows,
    isLoading,
    tableError,
    sorting,
    search,
    ...rest
  } = state;

  const queryKey = [
    "admin",
    "crm",
    "relationships",
    { domains: [], search, sorting },
  ];

  const page = {
    ...rest,
    rows,
    nextCursor: state.hasMore ? "next-page" : null,
  };

  response = Response.json(page);

  const query = client
    .getQueryCache()
    .build(client, client.defaultQueryOptions({ queryKey }));

  if (isLoading) {
    query.reset();

    return;
  }

  client.setQueryData(queryKey, { pages: [page], pageParams: [null] });

  if (tableError) {
    query.setState({
      status: "error",
      error: tableError,
      errorUpdatedAt: Date.now(),
      errorUpdateCount: 1,
    });
  }
}

async function sortBy(label: string) {
  const sort = screen.getByRole("combobox", { name: "Sort relationships" });
  fireEvent.click(sort);
  const option = await screen.findByRole("option", { name: label });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
}

let RelationshipsPage: ComponentType;
let formatCrmCommitment: (row: CrmRelationshipRow) => string | null;

describe("CRM relationships workspace", () => {
  // jsdom has no layout: give the virtualized grid body a tall viewport so
  // every loaded row is inside the rendered window (as the records test).
  const clientHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientHeight",
  );

  beforeAll(async () => {
    RelationshipsPage = (
      await import("../../../../../apps/admin/app/(app)/crm/relationships/page-client")
    ).default;
    ({ formatCrmCommitment } =
      await import("../../../../../apps/admin/app/(app)/crm/relationships/columns"));
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get: () => 6000,
    });
  }, 120_000);

  beforeEach(() => {
    vi.stubGlobal("fetch", transport);
    seed(relationshipsState());
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    if (!("getAnimations" in Element.prototype)) {
      Object.defineProperty(Element.prototype, "getAnimations", {
        configurable: true,
        writable: true,
        value: () => [],
      });
    }
  });

  afterEach(() => {
    cleanup();
    client.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    toast.dismiss();

    for (const result of transport.mock.settledResults) {
      if (result.type === "rejected") {
        throw result.value;
      }
    }
  });

  afterAll(() => {
    if (clientHeight) {
      Object.defineProperty(
        HTMLElement.prototype,
        "clientHeight",
        clientHeight,
      );
    }
  });

  it("describes the search as limited to relationships", () => {
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    expect(
      screen.getByRole("searchbox", { name: "Search CRM relationships" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Search relationships and review households, monthly gifts and pledges.",
      ),
    ).toBeTruthy();
  });

  it("says in plain words that a relationship's type is not known, and counts it apart from people (AL-3544)", () => {
    seed(
      relationshipsState({
        relationships: [
          makeRow(0, {
            displayName: "Imported Giver",
            domain: "unknown",
            recordKind: "unknown",
          }),
        ],
        report: {
          ...report,
          domainCounts: { ...emptyDomainCounts, people: 46, unknown: 2 },
        },
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });

    expect(screen.getByText("Imported Giver")).toBeTruthy();
    expect(screen.getByText("Type not known")).toBeTruthy();
    expect(screen.queryByText("Person")).toBeNull();
    expect(
      screen.getByRole("region", { name: "Relationship summary" }).textContent,
    ).toContain("46\u00A0people, 2\u00A0not\u00A0known");
  });

  it("reports an incomplete CRM relationship and shows only the supplied summary figure", () => {
    seed({
      ...relationshipsState(),
      relationships: [{ id: "r1" }],
      report: { totalRows: 91 },
    });
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    expect(screen.getByText("Couldn't load CRM relationships")).toBeTruthy();

    const summary = screen.getByRole("region", {
      name: "Relationship summary",
    });

    expect(within(summary).getByText("91")).toBeTruthy();
    expect(within(summary).getAllByText("Not available")).toHaveLength(2);
  });

  it("renders every loaded relationship and says how many remain (D-18, AL-2678 WP5 rest r6: the footer counts against the listing's own total, the domain and search filter, which the page reads from Postgres; the report still covers every authorized row)", () => {
    seed(relationshipsState({ hasMore: true, totalCount: 72 }));
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    expect(
      screen.getAllByRole("link", { name: /^Relationship person \d+/ }),
    ).toHaveLength(50);
    expect(screen.getByText("50 of 72 relationships loaded")).toBeTruthy();
    expect(report.totalRows).not.toBe(72);
    expect(screen.queryByText(/showing the first/i)).toBeNull();
  });

  it("accounts for every authorized relationship even when the selected type has no matches", async () => {
    response = Response.json({
      configured: true,
      missing: [],
      mode: "local",
      rows: [],
      totalCount: 0,
      report: {
        totalRows: 44,
        domainCounts: {
          ...emptyDomainCounts,
          people: 19,
          churches: 5,
          households: 2,
          pledges: 18,
        },
      },
    });
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    const types = screen.getByRole("group", { name: "Relationship types" });
    fireEvent.click(
      within(types).getByRole("button", { name: "Organizations" }),
    );
    await screen.findByText(
      "No relationship records match this search or type.",
    );

    const summary = screen.getByRole("region", {
      name: "Relationship summary",
    });

    expect(within(summary).getByText("44")).toBeTruthy();
    expect(
      within(summary).getByText(
        "19 people, 5 churches, 2 households, 18 commitments",
      ),
    ).toBeTruthy();
  });

  it("keeps 60% of the window for the list, not a five-row slot at 1024", () => {
    seed(relationshipsState({ hasMore: true }));

    const { container } = render(<RelationshipsPage />, {
      wrapper: QueryProvider,
    });

    const viewport = container.querySelector<HTMLElement>(
      '[data-slot="data-grid-table-viewport"]',
    );

    expect(viewport?.getAttribute("style") ?? "").toContain("60dvh");
  });

  it("keeps the desktop grid viewport in place when its first page arrives", () => {
    seed(
      relationshipsState({ isLoading: true, relationships: [], report: null }),
    );

    const { container, rerender } = render(<RelationshipsPage />, {
      wrapper: QueryProvider,
    });

    const viewport = container.querySelector<HTMLElement>(
      '[data-slot="data-grid-table-viewport"]',
    );

    expect(viewport?.style.height).toContain("60dvh");
    expect(screen.getByText("Loading relationships…")).toBeTruthy();

    seed(relationshipsState());
    rerender(<RelationshipsPage />);
    expect(
      container.querySelector('[data-slot="data-grid-table-viewport"]'),
    ).toBe(viewport);
    expect(viewport?.style.height).toContain("60dvh");
    expect(screen.getByText("50 relationships")).toBeTruthy();
  });

  it("counts a monthly gift as a commitment and keeps its projected name in the table and details", async () => {
    seed(
      relationshipsState({
        relationships: [anonymousMonthlyGift(0, 2000)],
        report: {
          totalRows: 1,
          domainCounts: { ...emptyDomainCounts, pledges: 1 },
        },
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    const table = screen.getByRole("table");
    expect(within(table).queryByText("Pledge")).toBeNull();
    expect(
      within(table).getByRole("cell", {
        name: /Anonymous monthly gift.*Commitment/,
      }),
    ).toBeTruthy();
    expect(screen.getByText("1 commitment")).toBeTruthy();
    fireEvent.click(
      within(table).getByRole("button", { name: /^Anonymous monthly gift/ }),
    );
    await expect(
      screen.findByRole("dialog", {
        name: "Anonymous monthly gift",
        description: "Commitment · Summary from Contributions",
      }),
    ).resolves.toBeTruthy();
  });

  it.each([
    ["table", 1024],
    ["list", 390],
  ] as const)(
    "distinguishes anonymous gift actions in the %s without identifiers",
    async (role, width) => {
      vi.stubGlobal("innerWidth", width);
      seed(
        relationshipsState({
          relationships: [
            anonymousMonthlyGift(0, 2000),
            anonymousMonthlyGift(1, 2000),
            anonymousMonthlyGift(2, 3000),
          ],
        }),
      );
      render(<RelationshipsPage />, { wrapper: QueryProvider });
      const results = within(screen.getByRole(role));
      expect(results.queryByRole("link")).toBeNull();
      expect(results.queryByText("Pledge")).toBeNull();
      expect(results.getAllByText("Commitment").length).toBeGreaterThanOrEqual(
        3,
      );

      for (const name of [
        "Anonymous monthly gift, $20.00 monthly, result 1",
        "Anonymous monthly gift, $20.00 monthly, result 2",
      ]) {
        expect(results.getByRole("button", { name })).toBeTruthy();
      }

      fireEvent.click(
        results.getByRole("button", {
          name: "Anonymous monthly gift, $30.00 monthly, result 3",
        }),
      );

      const dialog = await screen.findByRole("dialog", {
        name: "Anonymous monthly gift",
      });

      expect(within(dialog).getByText("$30.00 monthly")).toBeTruthy();
    },
  );

  it("formats commitments from integer cents", () => {
    seed(
      relationshipsState({
        relationships: [
          makeRow(0, {
            recordKind: "commitment",
            recordId: "pledge-1",
            donorId: null,
            domain: "pledges",
            displayName: "Okonjo Family Trust pledge",
            commitmentAmountCents: 500_000,
            commitmentCurrency: "USD",
            commitmentFrequency: "quarterly",
            sourceSystem: "Asym finance summary",
            authorityScope: "finance_summary",
          }),
        ],
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    const table = screen.getByRole("table");
    // In its own column on a wide panel, or under the name on a narrow one.
    expect(within(table).getAllByText(/\$5,000\.00/).length).toBeGreaterThan(0);
    expect(within(table).queryByText(/\$500,000\.00/)).toBeNull();
    // The commitments figure is in cents too: 632,000 cents is $6,320.00.
    expect(screen.getByText("$6,320.00")).toBeTruthy();
    expect(screen.queryByText("$632,000.00")).toBeNull();
    // A commitment without a known donor has no CRM record to open.
    expect(
      screen.queryByRole("link", { name: /Okonjo Family Trust pledge/ }),
    ).toBeNull();
  });

  it("labels a commitment's frequency under the name instead of its raw value", () => {
    expect(
      formatCrmCommitment(
        makeRow(0, {
          recordKind: "commitment",
          commitmentAmountCents: 500_000,
          commitmentCurrency: "USD",
          commitmentFrequency: "semi_annual",
        }),
      ),
    ).toBe("$5,000.00 semi annual");
    expect(
      formatCrmCommitment(
        makeRow(0, {
          recordKind: "commitment",
          commitmentAmountCents: 1234,
          commitmentCurrency: "USD",
          commitmentFrequency: "Quarterly",
        }),
      ),
    ).toBe("$12.34 quarterly");
  });

  it("opens donor-backed relationships in the CRM record drawer", () => {
    seed(
      relationshipsState({
        relationships: [
          makeRow(0, {
            displayName: "Northfield Community Bank",
            recordKind: "organization",
            recordId: "donor-bank",
            domain: "organizations",
          }),
        ],
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });

    const link = screen.getByRole("link", {
      name: /^Northfield Community Bank/,
    });

    expect(link.getAttribute("href")).toBe("/crm?donor=donor-bank");
    // A name that leaves for the CRM record says so with an arrow, unlike
    // names that open a details dialog in place.
    expect(link.querySelector('[data-slot="opens-record"]')).not.toBeNull();
  });

  it("opens a pledge's donor record", () => {
    seed(
      relationshipsState({
        relationships: [
          makeRow(0, {
            displayName: "Okonjo Family Trust pledge",
            recordKind: "commitment",
            recordId: "pledge-1",
            donorId: "donor-okonjo",
            domain: "pledges",
            commitmentAmountCents: 500_000,
            commitmentCurrency: "USD",
            sourceSystem: "Asym finance summary",
            authorityScope: "finance_summary",
          }),
        ],
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });

    const link = screen.getByRole("link", {
      name: /^Okonjo Family Trust pledge/,
    });

    expect(link.getAttribute("href")).toBe("/crm?donor=donor-okonjo");
  });

  it("keeps the type on the name's line, so rows stay one line when there is no detail", () => {
    seed(relationshipsState({ relationships: [makeRow(0)] }));
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    const table = screen.getByRole("table");
    const badge = within(table).getByText("Person");
    const nameLine = badge.parentElement;
    assert.isNotNull(nameLine);
    expect(nameLine.textContent).toContain(makeRow(0).displayName);
  });

  it("keeps Commitment visible on desktop after sorting by it on a phone", async () => {
    seed(
      relationshipsState({
        sorting: [{ id: "lastActivityAt", desc: true }],
      }),
    );
    const desktop = window.innerWidth;
    const changes = document.createElement("div");
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener: changes.addEventListener.bind(changes),
      removeEventListener: changes.removeEventListener.bind(changes),
    }));

    try {
      window.innerWidth = 390;
      render(<RelationshipsPage />, { wrapper: QueryProvider });
      await sortBy("Commitment: highest");
    } finally {
      window.innerWidth = desktop;
      fireEvent(changes, new Event("change"));
    }

    expect(transport).toHaveBeenCalledWith(
      "/api/admin/crm/relationships?limit=50&sort=commitmentAmountCents&dir=desc",
      expect.anything(),
    );
    expect(
      within(screen.getByRole("table")).getByRole("columnheader", {
        name: /^Commitment/,
      }),
    ).toBeTruthy();
  });

  it("labels each row with a singular type and offers Source under Columns", async () => {
    seed(relationshipsState({ relationships: [makeRow(0)] }));
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    const table = screen.getByRole("table");
    expect(within(table).getByText("Person")).toBeTruthy();
    expect(within(table).queryByText("People")).toBeNull();
    expect(
      within(table).queryByRole("columnheader", { name: /^Source/ }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    await expect(
      screen.findByRole("menuitemcheckbox", { name: "Source", checked: false }),
    ).resolves.toBeTruthy();
  });

  it("does not repeat a household's contact, and counts its members in the row", () => {
    seed(
      relationshipsState({
        relationships: [
          makeRow(0, {
            recordKind: "household",
            recordId: "donor-margaret",
            domain: "households",
            displayName: "Margaret Okonkwo-Hale Household",
            secondaryLabel: "Richard Hale",
            primaryContactName: "Richard Hale",
            memberCount: 2,
          }),
        ],
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    const table = screen.getByRole("table");
    // The contact is said once, not again as the household's label.
    expect(table.textContent?.split("Richard Hale")).toHaveLength(2);
    expect(within(table).getByText(/2 members/)).toBeTruthy();
    // Members is not a mostly-empty column of its own.
    expect(
      within(table).queryByRole("columnheader", { name: /^Members/ }),
    ).toBeNull();
  });

  it("opens rows without a CRM record in a details dialog from their primary", async () => {
    seed(
      relationshipsState({
        relationships: [
          makeRow(1, {
            recordKind: "commitment",
            recordId: "pledge-1",
            domain: "pledges",
            displayName: "Okonjo Family Trust pledge",
            secondaryLabel: "quarterly",
            commitmentAmountCents: 500_000,
            commitmentCurrency: "USD",
            commitmentFrequency: "quarterly",
            primaryContactName: "Okonjo Family Trust",
            status: null,
            sourceSystem: "Asym finance summary",
            authorityScope: "finance_summary",
            authorityLabel: "Asym finance summary",
          }),
        ],
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    expect(
      screen.queryByRole("link", { name: /Okonjo Family Trust pledge/ }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Okonjo Family Trust pledge, $5,000.00 quarterly, result 1",
      }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "Okonjo Family Trust pledge",
    });

    expect(dialog.textContent).toContain("$5,000.00 quarterly");
    expect(dialog.textContent).toContain("Summary from Contributions");
    expect(within(dialog).getByText("Asym finance summary")).toBeTruthy();
    expect(dialog.textContent).toContain("Okonjo Family Trust");
  });

  it("opens long relationship details with focus on the dialog and both Close controls available", async () => {
    const missionary = makeRow(0, {
      recordKind: "missionary",
      relationshipKind: "missionary",
      displayName: "Maya Chen",
      secondaryLabel: "Missionary",
      status: null,
      location: "Northern Thailand and the surrounding districts ".repeat(12),
    });

    seed(relationshipsState({ relationships: [missionary] }));
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    const name = missionary.displayName;
    fireEvent.click(screen.getByRole("button", { name }));
    const dialog = await screen.findByRole("dialog", { name });

    await waitFor(() => expect(document.activeElement).toBe(dialog));
    expect(
      within(dialog).getAllByRole("button", { name: "Close" }),
    ).toHaveLength(2);
  });

  describe("on a 1440px-wide viewport", () => {
    beforeEach(() => {
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 1180, 0),
      );
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("keeps the actions beside the search when the type filters need their own row (AL-3544)", () => {
      seed(relationshipsState({ relationships: [makeRow(0)] }));
      render(<RelationshipsPage />, { wrapper: QueryProvider });

      const searchRow = screen
        .getByRole("searchbox", { name: "Search CRM relationships" })
        .closest<HTMLElement>('[data-slot="crm-search-row"]');

      assert.isNotNull(searchRow);
      expect(
        within(searchRow).getByRole("button", { name: /refresh/i }),
      ).toBeTruthy();
    });

    it("shows contact and commitment as columns when the panel has room", () => {
      seed(
        relationshipsState({
          sorting: [{ id: "lastActivityAt", desc: true }],
          relationships: [
            makeRow(0, { displayName: "Theodore Lindqvist" }),
            makeRow(1, {
              recordKind: "commitment",
              recordId: "pledge-1",
              domain: "pledges",
              displayName: "Okonjo Family Trust pledge",
              secondaryLabel: "quarterly",
              commitmentAmountCents: 500_000,
              commitmentCurrency: "USD",
              commitmentFrequency: "quarterly",
              primaryContactName: "Okonjo Family Trust",
              status: null,
              sourceSystem: "Asym finance summary",
              authorityScope: "finance_summary",
              authorityLabel: "Asym finance summary",
            }),
          ],
        }),
      );
      render(<RelationshipsPage />, { wrapper: QueryProvider });
      const table = screen.getByRole("table");

      const headers = within(table)
        .getAllByRole("columnheader")
        .map((header) => header.textContent?.trim());

      // A wide panel fills its width with the contact and commitment instead
      // of leaving a long empty stretch beside each name.
      expect(headers).toEqual(
        expect.arrayContaining([
          "Contact",
          "Location",
          "Commitment",
          "Last activity",
        ]),
      );
      // Shown in their columns, they are not repeated under the name.
      expect(within(table).queryByText(/Contact:/)).toBeNull();
      expect(within(table).getByText("$5,000.00")).toBeTruthy();
      expect(within(table).queryByText(/\$5,000\.00 quarterly/)).toBeNull();
    });
  });

  describe("on a 1440px-wide viewport with mostly people", () => {
    beforeEach(() => {
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 1180, 0),
      );
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("folds contact and commitment under the name when few rows have them", () => {
      seed(
        relationshipsState({
          sorting: [{ id: "lastActivityAt", desc: true }],
          relationships: [
            ...FIFTY_ROWS.slice(0, 9),
            makeRow(20, {
              recordKind: "commitment",
              recordId: "pledge-1",
              domain: "pledges",
              displayName: "Okonjo Family Trust pledge",
              commitmentAmountCents: 500_000,
              commitmentCurrency: "USD",
              commitmentFrequency: "quarterly",
              primaryContactName: "Okonjo Family Trust",
              status: null,
              sourceSystem: "Asym finance summary",
              authorityScope: "finance_summary",
              authorityLabel: "Asym finance summary",
            }),
          ],
        }),
      );
      render(<RelationshipsPage />, { wrapper: QueryProvider });
      const table = screen.getByRole("table");

      const headers = within(table)
        .getAllByRole("columnheader")
        .map((header) => header.textContent?.trim());

      // Columns that would read "—" on nine rows in ten stay folded.
      expect(headers).not.toContain("Contact");
      expect(headers).not.toContain("Commitment");
      expect(headers).toContain("Location");
      expect(
        within(table).getByText(
          "$5,000.00 quarterly · Contact: Okonjo Family Trust",
        ),
      ).toBeTruthy();
    });

    it("shows only the column most rows fill", () => {
      const household = (index: number) =>
        makeRow(index, {
          recordKind: "household",
          domain: "households",
          displayName: `Household ${index}`,
          primaryContactName: `Contact ${index}`,
          memberCount: 2,
        });

      seed(
        relationshipsState({
          sorting: [{ id: "lastActivityAt", desc: true }],
          relationships: [household(0), household(1), makeRow(2)],
        }),
      );
      render(<RelationshipsPage />, { wrapper: QueryProvider });

      const headers = within(screen.getByRole("table"))
        .getAllByRole("columnheader")
        .map((header) => header.textContent?.trim());

      expect(headers).toContain("Contact");
      expect(headers).not.toContain("Commitment");
    });
  });

  it("offers a skip link that lands on the first relationship", () => {
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    const link = screen.getByRole("link", { name: "Skip to relationships" });
    // Invisible until focused, so it never moves the layout.
    expect(link.className.split(" ")).toEqual(
      expect.arrayContaining(["opacity-0", "focus:opacity-100"]),
    );
    fireEvent.click(link);

    const first = document.querySelector<HTMLElement>(
      "[data-grid-row-primary]",
    );

    expect(first).toBeTruthy();
    expect(document.activeElement).toBe(first);
  });

  it("lands the skip link inside the list when there are no relationships", () => {
    seed(relationshipsState({ relationships: [] }));
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    fireEvent.click(
      screen.getByRole("link", { name: "Skip to relationships" }),
    );
    const list = document.querySelector("#crm-relationships-list");
    expect(list?.contains(document.activeElement)).toBe(true);
  });

  describe("just under a 1280px-wide viewport", () => {
    beforeEach(() => {
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 960, 0),
      );
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("keeps the name readable, folding contact and commitment under it", () => {
      seed(
        relationshipsState({
          sorting: [{ id: "lastActivityAt", desc: true }],
        }),
      );
      render(<RelationshipsPage />, { wrapper: QueryProvider });

      const headers = within(screen.getByRole("table"))
        .getAllByRole("columnheader")
        .map((header) => header.textContent?.trim());

      expect(headers).toContain("Location");
      expect(headers).not.toContain("Contact");
      expect(headers).not.toContain("Commitment");
    });
  });

  describe("on a 1024px-wide viewport", () => {
    beforeEach(() => {
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 760, 0),
      );
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("keeps Refresh and Columns on the search row", () => {
      render(<RelationshipsPage />, { wrapper: QueryProvider });

      const search = screen.getByRole("searchbox", {
        name: "Search CRM relationships",
      });

      const row = search.closest('[data-slot="crm-search-row"]');
      assert.instanceOf(row, HTMLElement);
      expect(row).toBeTruthy();
      expect(within(row).getByRole("button", { name: "Refresh" })).toBeTruthy();
      expect(within(row).getByRole("button", { name: "Columns" })).toBeTruthy();
      expect(
        within(row).queryByRole("group", {
          name: "Relationship types",
        }),
      ).toBeNull();
    });

    it("keeps location and last activity, folding sparse columns into the row", () => {
      seed(
        relationshipsState({
          relationships: [
            makeRow(0, { displayName: "Theodore Lindqvist" }),
            makeRow(1, {
              recordKind: "commitment",
              recordId: "pledge-1",
              domain: "pledges",
              displayName: "Okonjo Family Trust pledge",
              secondaryLabel: "quarterly",
              commitmentAmountCents: 500_000,
              commitmentCurrency: "USD",
              commitmentFrequency: "quarterly",
              primaryContactName: "Okonjo Family Trust",
              status: null,
              sourceSystem: "Asym finance summary",
              authorityScope: "finance_summary",
              authorityLabel: "Asym finance summary",
            }),
          ],
        }),
      );
      render(<RelationshipsPage />, { wrapper: QueryProvider });
      const table = screen.getByRole("table");

      const headers = within(table)
        .getAllByRole("columnheader")
        .map((header) => header.textContent?.trim());

      expect(headers).toContain("Location");
      expect(headers).toContain("Last activity");
      expect(headers).not.toContain("Commitment");
      expect(headers).not.toContain("Contact");
      // The pledge keeps its amount and contact under its name.
      expect(
        within(table).getByText(
          "$5,000.00 quarterly · Contact: Okonjo Family Trust",
        ),
      ).toBeTruthy();
    });
  });

  describe("below the md breakpoint", () => {
    function openSummary() {
      fireEvent.click(
        screen.getByRole("button", { name: "Relationship summary" }),
      );

      return screen.getByRole("region", { name: "Relationship summary" });
    }

    const innerWidth = window.innerWidth;
    beforeEach(() => {
      window.innerWidth = 390;
    });
    afterEach(() => {
      window.innerWidth = innerWidth;
    });

    it("keeps the three summary figures compact in the shared metric cards", () => {
      render(<RelationshipsPage />, { wrapper: QueryProvider });

      const summary = openSummary();

      // The shared MetricCard, so the totals read like every other module's.
      const cards = summary.querySelectorAll('[data-slot="metric-card"]');
      expect(
        Array.from(
          cards,
          (card) =>
            card.querySelector('[data-slot="card-description"]')?.textContent,
        ),
      ).toEqual(["Relationships", "Monthly commitments", "Households"]);
      expect(summary.className.split(" ")).toContain("sm:grid-cols-3");

      for (const figure of ["78", "$6,320.00", "6"]) {
        expect(within(summary).getByText(figure)).toBeTruthy();
      }

      expect(
        within(summary).getByText("8 active pledges").className,
      ).not.toMatch(/sr-only|(^|\s)hidden/);
      expect(summary.textContent).not.toMatch(/care|activit/i);

      // Generic description lines are gone: they pushed the list down.
      expect(
        within(summary).queryByText(
          "People and organizations connected in the CRM",
        ),
      ).toBeNull();
    });

    it("gives every summary card a line from the data, compact on phones", () => {
      render(<RelationshipsPage />, { wrapper: QueryProvider });

      const summary = openSummary();

      const cards = [
        ...summary.querySelectorAll<HTMLElement>('[data-slot="metric-card"]'),
      ];

      // Even cards: each says what its figure counts.
      for (const card of cards) {
        expect(card.querySelector('[data-slot="card-content"]')).not.toBeNull();
        expect(card.dataset.compact).toBe("phone");
      }

      expect(
        within(summary).getByText(
          "46 people, 8 organizations, 4 churches, 6 households, 14 commitments",
        ),
      ).toBeTruthy();
      expect(
        within(summary).getByText("Donors with a spouse on record"),
      ).toBeTruthy();
    });

    it("wraps the relationship type filters so every type is visible", () => {
      render(<RelationshipsPage />, { wrapper: QueryProvider });
      const group = screen.getByRole("group", { name: "Relationship types" });
      expect(group.className).toContain("flex-wrap");
      expect(group.className).not.toContain("overflow-x-auto");
      expect(
        within(group)
          .getAllByRole("button")
          .map((button) => button.textContent),
      ).toEqual([
        "All",
        "People",
        "Organizations",
        "Churches",
        "Not known",
        "Households",
        "Commitments",
      ]);
    });

    it("shows each card's useful detail instead of a repeated source line", () => {
      seed(
        relationshipsState({
          relationships: [
            makeRow(0, { displayName: "Theodore Lindqvist" }),
            makeRow(1, {
              recordKind: "commitment",
              recordId: "pledge-1",
              domain: "pledges",
              displayName: "Okonjo Family Trust pledge",
              secondaryLabel: "quarterly",
              commitmentAmountCents: 500_000,
              commitmentCurrency: "USD",
              commitmentFrequency: "quarterly",
              primaryContactName: "Okonjo Family Trust",
              status: null,
              sourceSystem: "Asym finance summary",
              authorityScope: "finance_summary",
              authorityLabel: "Asym finance summary",
            }),
            makeRow(2, {
              recordKind: "household",
              recordId: "donor-margaret",
              domain: "households",
              displayName: "Margaret Okonkwo-Hale Household",
              secondaryLabel: "Richard Hale",
              primaryContactName: "Richard Hale",
              memberCount: 2,
            }),
          ],
        }),
      );
      render(<RelationshipsPage />, { wrapper: QueryProvider });
      const list = screen.getByRole("list", { name: "CRM relationships" });
      const [person, pledge, household] = within(list).getAllByRole("listitem");

      assert.isDefined(person);
      assert.isDefined(pledge);
      assert.isDefined(household);

      for (const card of [person, pledge, household]) {
        expect(card.textContent).not.toContain("Asym CRM");
        expect(card.textContent).not.toContain("CRM context");
      }

      expect(person.textContent).toContain("Person");
      expect(
        within(person)
          .getByRole("link", { name: /^Theodore Lindqvist/ })
          .getAttribute("href"),
      ).toBe("/crm?donor=donor-01");
      expect(within(pledge).getByText("Commitment")).toBeTruthy();
      expect(pledge.textContent).toContain("$5,000.00 quarterly");
      expect(within(pledge).queryByRole("link")).toBeNull();
      expect(
        within(pledge).getByRole("button", {
          name: "Okonjo Family Trust pledge, $5,000.00 quarterly, result 2",
        }),
      ).toBeTruthy();
      expect(household.textContent).toContain("2 members");
      // The household's contact says what it is.
      expect(household.textContent).toContain("Contact: Richard Hale");
    });

    it("says when each card was updated, or last active when sorted so", async () => {
      const rows = [
        makeRow(0, {
          displayName: "Zhang ministry",
          lastActivityAt: "2026-10-20T12:00:00.000Z",
          updatedAt: "2026-10-28T12:00:00.000Z",
        }),
      ];

      seed(relationshipsState({ relationships: rows }));
      const view = render(<RelationshipsPage />, { wrapper: QueryProvider });

      await sortBy("Updated: newest");

      let card = within(
        screen.getByRole("list", { name: "CRM relationships" }),
      ).getAllByRole("listitem")[0];

      assert.isDefined(card);

      expect(card.textContent).toContain("Updated Oct 28, 2026");

      seed(
        relationshipsState({
          relationships: rows,
          sorting: [{ id: "lastActivityAt", desc: true }],
        }),
      );
      await sortBy("Last activity: newest");
      view.rerender(<RelationshipsPage />);
      card = within(
        screen.getByRole("list", { name: "CRM relationships" }),
      ).getAllByRole("listitem")[0];
      assert.isDefined(card);
      expect(card.textContent).toContain("Last activity Oct 20, 2026");
    });

    it("offers server sorting on phones, where the table headers are gone", async () => {
      const state = relationshipsState();
      seed(state);
      render(<RelationshipsPage />, { wrapper: QueryProvider });

      await sortBy("Updated: newest");

      const sort = screen.getByRole("combobox", {
        name: "Sort relationships",
      });

      expect(sort.textContent).toContain("Updated: newest");
      fireEvent.click(sort);

      const option = await screen.findByRole("option", {
        name: "Last activity: newest",
      });

      fireEvent.pointerDown(option, { pointerType: "mouse" });
      fireEvent.click(option);
      expect(sort.textContent).toContain("Last activity: newest");
      await waitFor(() => expect(client.isFetching()).toBe(0));
      const beforeRefresh = transport.mock.calls.length;
      // Refresh stays on phones as a named icon button beside the search.
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      expect(transport).toHaveBeenCalledTimes(beforeRefresh + 1);
      expect(transport).toHaveBeenLastCalledWith(
        "/api/admin/crm/relationships?limit=50&sort=lastActivityAt&dir=desc",
        expect.anything(),
      );
    });
  });

  it("shows summary skeletons, never zero totals, before the report loads", () => {
    seed(
      relationshipsState({ isLoading: true, relationships: [], report: null }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });

    const summary = screen.getByRole("region", {
      name: "Relationship summary",
    });

    expect(summary.textContent).not.toContain("$0.00");
    expect(summary.textContent).not.toMatch(/\b0\b/);
    expect(summary.getAttribute("aria-busy")).toBe("true");
    // The shared metric card owns the loading state.
    const cards = summary.querySelectorAll('[data-slot="metric-card"]');
    expect(cards).toHaveLength(3);

    for (const card of cards) {
      expect(card.getAttribute("data-state")).toBe("loading");
      expect(card.querySelector('[data-slot="card-content"]')).not.toBeNull();
    }
  });

  it("marks summary totals unavailable, not zero, when the report fails", () => {
    seed(
      relationshipsState({
        relationships: [],
        report: null,
        tableError: new Error("Failed to load CRM relationships (500)"),
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });

    const summary = screen.getByRole("region", {
      name: "Relationship summary",
    });

    expect(summary.textContent).not.toContain("$0.00");
    expect(summary.textContent).not.toMatch(/\b0\b/);
    const cards = summary.querySelectorAll('[data-slot="metric-card"]');
    expect(cards).toHaveLength(3);

    for (const card of cards) {
      expect(card.getAttribute("data-state")).toBe("unavailable");
    }

    expect(within(summary).getAllByText("Not available")).toHaveLength(3);
  });

  it("marks commitments unavailable, not $0.00, when the report lacks them", () => {
    // A report from a mismatched API contract: the other figures are real,
    // but there is no commitments summary to show.
    const { activeCommitments: _omitted, ...withoutCommitments } = report;
    seed(
      relationshipsState({
        report: withoutCommitments,
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });

    const summary = screen.getByRole("region", {
      name: "Relationship summary",
    });

    expect(summary.textContent).not.toContain("$0.00");

    const card = within(summary)
      .getByText("Monthly commitments")
      .closest('[data-slot="metric-card"]');

    expect(card?.getAttribute("data-state")).toBe("unavailable");

    const ready = summary.querySelectorAll(
      '[data-slot="metric-card"][data-state="ready"]',
    );

    expect(ready).toHaveLength(2);
  });

  it("shows a real $0.00 when the report counts no active pledges", () => {
    seed(
      relationshipsState({
        report: {
          ...report,
          activeCommitments: {
            monthlyByCurrency: [],
            pledgeCount: 0,
            unknownFrequencyCount: 0,
          },
        },
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });

    const card = within(
      screen.getByRole("region", { name: "Relationship summary" }),
    )
      .getByText("Monthly commitments")
      .closest('[data-slot="metric-card"]');

    expect(card?.getAttribute("data-state")).toBe("ready");
    expect(card?.textContent).toContain("$0.00");
    expect(card?.textContent).toContain("0 active pledges");
  });

  it("does not show the API's rollback path as a data source", () => {
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    const sources = screen.getByRole("group", { name: "Data sources" });
    expect(sources.textContent).not.toMatch(/rollback/i);
  });

  it("explains a staff-access denial once, without a Retry that cannot help", () => {
    seed(
      relationshipsState({
        relationships: [],
        tableError: new Error("Unauthorized"),
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    const alert = alerts[0];
    assert.isDefined(alert);
    expect(alert.textContent).toContain("Access required");
    const alert1 = alerts[0];
    assert.isDefined(alert1);
    expect(alert1.textContent).toContain(
      "Your account doesn't have staff access to this organization's CRM. Ask an administrator for access.",
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("says the commitments figure is active pledges per month, per currency", () => {
    seed(
      relationshipsState({
        report: {
          ...report,
          activeCommitments: {
            monthlyByCurrency: [
              { currency: "USD", monthlyCents: 10_000, pledgeCount: 2 },
              { currency: "CAD", monthlyCents: 5000, pledgeCount: 1 },
            ],
            pledgeCount: 4,
            unknownFrequencyCount: 1,
          },
        },
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });

    const summary = screen.getByRole("region", {
      name: "Relationship summary",
    });

    expect(within(summary).getByText(/\$100\.00 \+ CA\$50\.00/)).toBeTruthy();
    expect(
      within(summary).getByText(
        "4 active pledges, 1 with no monthly schedule left out",
      ),
    ).toBeTruthy();
  });

  it.each([
    [{ pledgeCount: 3, monthlyGiftCount: 3 }, "3 active monthly gifts"],
    [
      { pledgeCount: 2, monthlyGiftCount: 1 },
      "1 active monthly gift and 1 active pledge",
    ],
    [{ pledgeCount: 2, monthlyGiftCount: 0 }, "2 active pledges"],
    [{ pledgeCount: 0, monthlyGiftCount: 0 }, "0 active pledges"],
  ])("names monthly gifts apart from old pledges: %o", (counts, detail) => {
    seed(
      relationshipsState({
        report: {
          ...report,
          activeCommitments: {
            monthlyByCurrency: [
              { currency: "USD", monthlyCents: 10_000, pledgeCount: 2 },
            ],
            unknownFrequencyCount: 0,
            ...counts,
          },
        },
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });

    expect(
      within(
        screen.getByRole("region", { name: "Relationship summary" }),
      ).getByText(detail),
    ).toBeTruthy();
  });

  it("counts a lone missionary as one person", () => {
    seed(
      relationshipsState({
        relationships: [makeRow(0, { recordKind: "missionary" })],
        report: {
          totalRows: 1,
          domainCounts: { ...emptyDomainCounts, people: 1 },
        },
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });

    const summary = screen.getByRole("region", {
      name: "Relationship summary",
    });

    expect(within(summary).getByText("1 person")).toBeTruthy();
  });

  it("keeps the empty-state copy and the source-system context", () => {
    seed(
      relationshipsState({
        relationships: [],
        report: { totalRows: 0, domainCounts: emptyDomainCounts },
      }),
    );
    render(<RelationshipsPage />, { wrapper: QueryProvider });

    const summary = screen.getByRole("region", {
      name: "Relationship summary",
    });

    expect(within(summary).getByText("0")).toBeTruthy();
    expect(summary.textContent).not.toMatch(/0 people/);
    expect(screen.getByText("No CRM relationships")).toBeTruthy();
    const sources = screen.getByRole("group", { name: "Data sources" });
    expect(within(sources).getByText("Mission Control")).toBeTruthy();

    const details = screen.getByRole("button", {
      name: "About this report",
      expanded: false,
    });

    expect(screen.queryByText(/read-only summary/)).toBeNull();
    fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/filters only affect the list/i)).toBeTruthy();
    // Plain-language boundary notes, not the API's engineering copy.
    expect(
      screen.getByText(/Commitments are a read-only summary/),
    ).toBeTruthy();
    expect(screen.getByText(/Contributions.*gift records/i)).toBeTruthy();
    expect(
      screen.getByText(/only active pledges.*monthly.*currency/i),
    ).toBeTruthy();
    expect(screen.queryByText(/local read-only overlay/)).toBeNull();
    expect(
      screen.getByText(
        "Member Care records stay in Member Care and are never listed or counted here.",
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(
      /care activity|care entries|unless you have care access/i,
    );
  });

  describe("while new filters load over the previous rows (ISM-05)", () => {
    let held: ReturnType<typeof Promise.withResolvers<Response>>;

    beforeEach(() => {
      held = Promise.withResolvers<Response>();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => (await held.promise).clone()),
      );
    });

    afterEach(() => {
      vi.useRealTimers();
      held.resolve(response.clone());
    });

    it("does not count the previous rows against the new type filter", async () => {
      seed(relationshipsState({ hasMore: true, totalCount: 72 }));
      render(<RelationshipsPage />, { wrapper: QueryProvider });
      expect(screen.getByText("50 of 72 relationships loaded")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Commitments" }));

      await screen.findByText("Updating relationships…");
      expect(screen.queryByText("50 of 72 relationships loaded")).toBeNull();
      expect(
        screen.getAllByRole("link", { name: /^Relationship person \d+/ }),
      ).toHaveLength(50);
      expect(
        screen
          .getByRole("button", { name: /Refresh$/ })
          .hasAttribute("disabled"),
      ).toBe(true);
    });

    it("does not say there are no relationships while clearing a search that found none", () => {
      vi.useFakeTimers();
      seed(relationshipsState({ relationships: [], search: "zzz" }));
      render(<RelationshipsPage />, { wrapper: QueryProvider });

      const searchBox = screen.getByRole("searchbox", {
        name: "Search CRM relationships",
      });

      function changeSearch(value: string) {
        fireEvent.change(searchBox, { target: { value } });
        expect(screen.queryByText("No CRM relationships")).toBeNull();
        act(() => {
          vi.advanceTimersByTime(250);
        });
      }

      changeSearch("zzz");
      expect(
        screen.getByText("No relationship records match this search or type."),
      ).toBeTruthy();

      const unfiltered = {
        queryKey: ["admin", "crm", "relationships", { search: "" }],
      };

      client.removeQueries(unfiltered);
      changeSearch("");

      expect(client.isFetching(unfiltered)).toBe(1);
      expect(screen.getByText("Updating relationships…")).toBeTruthy();
      expect(screen.queryByText(/match this search or type/)).toBeNull();
      expect(
        screen.queryByText(
          "Relationships appear as donors, households and pledges are recorded.",
        ),
      ).toBeNull();
      expect(screen.queryByText("No CRM relationships")).toBeNull();
    });
  });

  it("starts at the first relationship and can load more after a sort returns the same rows mid-load", async () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    transport.mockReturnValueOnce(Promise.withResolvers<Response>().promise);
    seed(relationshipsState({ hasMore: true }));
    render(<RelationshipsPage />, { wrapper: QueryProvider });

    const table = screen.getByRole("table");
    const scroller = table.closest('div[style*="overflow: auto"]');
    assert.isNotNull(scroller);

    const nextPages = () =>
      transport.mock.calls.filter(([path]) => path.includes("after="));

    const scrollToEnd = () =>
      fireEvent.scroll(scroller, { target: { scrollTop: 100_000 } });

    scrollToEnd();
    expect(nextPages()).toHaveLength(1);

    const header = within(table).getByRole("button", { name: /^Relationship/ });
    header.focus();
    fireEvent.click(header);
    await waitFor(() => expect(scroller.scrollTop).toBe(0));
    expect(document.activeElement).toBe(header);
    expect(nextPages()).toHaveLength(1);

    scrollToEnd();
    expect(nextPages()).toHaveLength(2);
  });
});
