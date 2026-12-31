// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/50000000-0000-4000-8000-000000000001/crm"}
import { DocumentScopeProvider } from "@asym/database/document-scope";
import { clearScopedBrowserStorage } from "@asym/database/document-storage";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { relationshipPageSchema } from "@asym/database/types";
import type {
  DuplicatePairDetail,
  PartyListRow,
  RelationshipEdge,
  RelationshipPage,
} from "@asym/database/types";
import { MCProvider } from "@asym/lib/mission-control/context";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { NuqsTestingAdapter } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { DuplicatePairComparison } from "../../../../../apps/admin/app/(app)/crm/duplicates/duplicate-pair-comparison";
import {
  PartyGrid,
  usePartyList,
} from "../../../../../apps/admin/app/(app)/crm/party-grid";
import {
  crmRecordDestination,
  crmRecordHref,
} from "../../../../../apps/admin/app/(app)/crm/record-destination";
import Graph from "../../../../../apps/admin/app/(app)/crm/relationships/graph";
import { RelationshipTable } from "../../../../../apps/admin/app/(app)/crm/relationships/relationship-table";
import { MissionControlNavigationSearch } from "../../../../../apps/admin/features/mission-control/components/navigation-search";
import { partyRow } from "../../../packages/database/party-list-fixtures";

const TENANT_A = "50000000-0000-4000-8000-000000000001";
const TENANT_B = "50000000-0000-4000-8000-000000000002";
const USER_A = "50000000-0000-4000-8000-000000000011";
const USER_B = "50000000-0000-4000-8000-000000000012";
const ASSIGNMENT_A = "50000000-0000-4000-8000-000000000021";

const PARTY_DONOR = "60000000-0000-4000-8000-000000000001";
const DONOR_ID = "60000000-0000-4000-8000-000000000011";
const PARTY_WORKER_WITH_DONOR = "60000000-0000-4000-8000-000000000002";
const WORKER_DONOR_ID = "60000000-0000-4000-8000-000000000012";
const WORKER_WITH_DONOR_ASSIGNMENT = "60000000-0000-4000-8000-000000000022";
const PARTY_WORKER_ONLY = "60000000-0000-4000-8000-000000000003";
const WORKER_ONLY_ASSIGNMENT = "60000000-0000-4000-8000-000000000023";
const PARTY_HOUSEHOLD = "60000000-0000-4000-8000-000000000004";
const PARTY_ORG = "60000000-0000-4000-8000-000000000005";
const PARTY_UNKNOWN_KIND = "60000000-0000-4000-8000-000000000006";
const PARTY_PROTECTED = "60000000-0000-4000-8000-000000000007";
const PARTY_PROTECTED_WORKER = "60000000-0000-4000-8000-000000000008";
const PROTECTED_WORKER_ASSIGNMENT = "60000000-0000-4000-8000-000000000028";
const PARTY_DUP_LEFT = "60000000-0000-4000-8000-000000000009";
const DONOR_DUP_LEFT = "60000000-0000-4000-8000-000000000019";
const PARTY_DUP_RIGHT = "60000000-0000-4000-8000-00000000000a";
const DONOR_DUP_RIGHT = "60000000-0000-4000-8000-00000000001a";

const RECENT_KEY_A = `asym.crm.recent::${USER_A}::${TENANT_A}`;

const router = {
  push: vi.fn<(href: string) => void>(),
  replace: vi.fn<(href: string) => void>(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  refresh: vi.fn(),
  bfcacheId: "crm-record-destination",
};

const uuidListSchema = z.array(z.guid());

function readStoredRecents(key = RECENT_KEY_A): string[] {
  const raw = localStorage.getItem(key);

  if (raw === null) {
    return [];
  }

  return uuidListSchema.parse(JSON.parse(raw));
}

function expectStorageHasOnlyUuidsAndNoNames(names: readonly string[]) {
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);

    if (!key?.startsWith("asym.crm.recent::")) {
      continue;
    }

    const raw = localStorage.getItem(key) ?? "";
    expect(() => uuidListSchema.parse(JSON.parse(raw))).not.toThrow();

    for (const name of names) {
      expect(raw.toLowerCase()).not.toContain(name.toLowerCase());
    }
  }
}

function makeScopedWrapper(
  children: React.ReactNode,
  {
    searchParams = "",
    tenantId = TENANT_A,
    userId = USER_A,
  }: { searchParams?: string; tenantId?: string; userId?: string } = {},
) {
  return (
    <DocumentScopeProvider
      scope={{
        tenantId,
        userId,
        assignmentId: ASSIGNMENT_A,
        addressPrefix: `/${tenantId}`,
      }}
    >
      <AppRouterContext.Provider value={router}>
        <QueryProvider>
          <NuqsTestingAdapter hasMemory searchParams={searchParams}>
            <MCProvider
              initialState={{
                user: null,
                tenant: null,
                role: "staff",
                capabilities: ["admin.crm.manage"],
              }}
            >
              {children}
            </MCProvider>
          </NuqsTestingAdapter>
        </QueryProvider>
      </AppRouterContext.Provider>
    </DocumentScopeProvider>
  );
}

function ListHarness({ onOpen }: { onOpen: (id: string) => void }) {
  const list = usePartyList("all");

  return <PartyGrid list={list} onOpen={onOpen} />;
}

function stubListFetch(rows: PartyListRow[]) {
  vi.stubGlobal("fetch", (path: string) => {
    if (path.includes("/table-preferences")) {
      return Promise.resolve(Response.json({}, { status: 503 }));
    }

    if (path.includes("/facets?")) {
      return Promise.resolve(
        Response.json({
          tags: [],
          lifecycleStatuses: ["active"],
          kinds: ["person", "household", "org", null],
          orgTypes: [null],
        }),
      );
    }

    if (path === "/api/auth/session") {
      return Promise.resolve(
        Response.json({ user: { id: USER_A, email: null } }),
      );
    }

    return Promise.resolve(
      Response.json({ rows, hasMore: false, nextCursor: null, limit: 50 }),
    );
  });
}

function makeDuplicatePair(): DuplicatePairDetail {
  return {
    pairId: "60000000-0000-4000-8000-000000000099",
    confidence: "possible",
    reasons: ["Same name and phone"],
    foundAt: "2026-12-20T12:00:00.000Z",
    canReadGiving: false,
    left: {
      donorId: DONOR_DUP_LEFT,
      partyId: PARTY_DUP_LEFT,
      displayName: "Left Duplicate",
      kind: "person",
      kindUnknown: false,
      orgType: null,
      lifecycleStatus: "active",
      email: "left@example.test",
      phone: "+1-555-0100",
      mobile: null,
      workPhone: null,
      address: null,
      website: null,
      household: null,
      currentRelationshipsCount: 2,
      currentRelationshipsMore: false,
      hasLogin: false,
      origin: "staff",
      createdAt: "2026-01-10T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
      giving: null,
    },
    right: {
      donorId: DONOR_DUP_RIGHT,
      partyId: PARTY_DUP_RIGHT,
      displayName: "Right Duplicate",
      kind: "person",
      kindUnknown: false,
      orgType: null,
      lifecycleStatus: "active",
      email: "right@example.test",
      phone: "+1-555-0100",
      mobile: null,
      workPhone: null,
      address: null,
      website: null,
      household: null,
      currentRelationshipsCount: 1,
      currentRelationshipsMore: false,
      hasLogin: false,
      origin: "staff",
      createdAt: "2026-01-11T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
      giving: null,
    },
  };
}

let isMobileViewport = false;

beforeEach(() => {
  isMobileViewport = false;
  history.replaceState(null, "", `/${TENANT_A}/crm`);
  localStorage.clear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: isMobileViewport && media.includes("max-width"),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(6000);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("shared CRM record destination rule", () => {
  it.each([
    [
      "donor record",
      { id: PARTY_DONOR, donorId: DONOR_ID, workerId: null },
      {
        kind: "donor",
        donorId: DONOR_ID,
        href: `/crm?donor=${DONOR_ID}`,
      },
    ],
    [
      "worker with donor record",
      {
        id: PARTY_WORKER_WITH_DONOR,
        donorId: WORKER_DONOR_ID,
        workerId: WORKER_WITH_DONOR_ASSIGNMENT,
      },
      {
        kind: "donor",
        donorId: WORKER_DONOR_ID,
        href: `/crm?donor=${WORKER_DONOR_ID}`,
      },
    ],
    [
      "worker without donor record",
      {
        id: PARTY_WORKER_ONLY,
        donorId: null,
        workerId: WORKER_ONLY_ASSIGNMENT,
      },
      {
        kind: "worker",
        workerId: WORKER_ONLY_ASSIGNMENT,
        href: `/workers/${WORKER_ONLY_ASSIGNMENT}`,
      },
    ],
    [
      "household",
      { id: PARTY_HOUSEHOLD, donorId: null, workerId: null },
      {
        kind: "relationships",
        partyId: PARTY_HOUSEHOLD,
        href: `/crm/relationships?party=${PARTY_HOUSEHOLD}`,
      },
    ],
    [
      "organization without donor record",
      { id: PARTY_ORG, donorId: null, workerId: null },
      {
        kind: "relationships",
        partyId: PARTY_ORG,
        href: `/crm/relationships?party=${PARTY_ORG}`,
      },
    ],
    [
      "person without a kind",
      { id: PARTY_UNKNOWN_KIND, donorId: null, workerId: null },
      {
        kind: "relationships",
        partyId: PARTY_UNKNOWN_KIND,
        href: `/crm/relationships?party=${PARTY_UNKNOWN_KIND}`,
      },
    ],
    [
      "protected person with withheld donorId and no workerId",
      { id: PARTY_PROTECTED, donorId: null, workerId: null },
      {
        kind: "relationships",
        partyId: PARTY_PROTECTED,
        href: `/crm/relationships?party=${PARTY_PROTECTED}`,
      },
    ],
    [
      "protected worker with withheld donorId and workerId",
      {
        id: PARTY_PROTECTED_WORKER,
        donorId: null,
        workerId: PROTECTED_WORKER_ASSIGNMENT,
      },
      {
        kind: "worker",
        workerId: PROTECTED_WORKER_ASSIGNMENT,
        href: `/workers/${PROTECTED_WORKER_ASSIGNMENT}`,
      },
    ],
  ] as const)("resolves %s consistently", (_label, input, expected) => {
    expect(crmRecordDestination(input)).toEqual(expected);
    expect(crmRecordHref(input)).toBe(expected.href);
  });
});

describe("five CRM lists use the shared rule and remember opened records once", () => {
  const rows: PartyListRow[] = [
    {
      ...partyRow,
      id: PARTY_DONOR,
      donorId: DONOR_ID,
      displayName: "Ada Donor",
      kind: "person",
      workerId: null,
    },
    {
      ...partyRow,
      id: PARTY_WORKER_WITH_DONOR,
      donorId: WORKER_DONOR_ID,
      displayName: "Ben Both",
      kind: "person",
      isWorker: true,
      workerId: WORKER_WITH_DONOR_ASSIGNMENT,
    },
    {
      ...partyRow,
      id: PARTY_WORKER_ONLY,
      donorId: null,
      displayName: "Cara Worker",
      kind: "person",
      isWorker: true,
      workerId: WORKER_ONLY_ASSIGNMENT,
    },
    {
      ...partyRow,
      id: PARTY_HOUSEHOLD,
      donorId: null,
      displayName: "Oak Household",
      kind: "household",
      workerId: null,
    },
    {
      ...partyRow,
      id: PARTY_ORG,
      donorId: null,
      displayName: "Cedar Foundation",
      kind: "org",
      workerId: null,
    },
    {
      ...partyRow,
      id: PARTY_UNKNOWN_KIND,
      donorId: null,
      displayName: "Mystery Record",
      kind: null,
      workerId: null,
    },
    {
      ...partyRow,
      id: PARTY_PROTECTED,
      donorId: null,
      displayName: "Safe Alias",
      kind: "person",
      tags: null,
      workerId: null,
    },
  ];

  it("opens donors above the list, links non-donors by the shared rule, and remembers each opening once", async () => {
    const onOpen = vi.fn<(id: string) => void>();
    stubListFetch(rows);
    render(makeScopedWrapper(<ListHarness onOpen={onOpen} />));

    const donorButton = await screen.findByRole("button", {
      name: "Ada Donor",
    });

    const setItem = vi.spyOn(window.localStorage, "setItem");

    fireEvent.click(donorButton);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(DONOR_ID);
    expect(router.push).not.toHaveBeenCalled();
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()).toEqual([PARTY_DONOR]);

    setItem.mockClear();
    onOpen.mockClear();

    const workerDonorButton = screen.getByRole("button", { name: "Ben Both" });
    fireEvent.click(workerDonorButton);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(WORKER_DONOR_ID);
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()).toEqual([PARTY_WORKER_WITH_DONOR, PARTY_DONOR]);

    setItem.mockClear();
    onOpen.mockClear();

    const workerLink = screen.getByRole("link", { name: /Cara Worker/ });
    expect(workerLink.getAttribute("href")).toBe(
      `/${TENANT_A}/workers/${WORKER_ONLY_ASSIGNMENT}`,
    );
    fireEvent.click(workerLink);
    expect(onOpen).not.toHaveBeenCalled();
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()[0]).toBe(PARTY_WORKER_ONLY);

    setItem.mockClear();
    fireEvent.click(workerLink, { ctrlKey: true });
    expect(onOpen).not.toHaveBeenCalled();
    expect(setItem).toHaveBeenCalledOnce();

    setItem.mockClear();
    fireEvent.click(workerLink, { metaKey: true });
    expect(onOpen).not.toHaveBeenCalled();
    expect(setItem).toHaveBeenCalledOnce();

    setItem.mockClear();
    fireEvent(
      workerLink,
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    expect(onOpen).not.toHaveBeenCalled();
    expect(setItem).toHaveBeenCalledOnce();

    setItem.mockClear();
    fireEvent(
      workerLink,
      new MouseEvent("auxclick", { bubbles: true, button: 2 }),
    );
    expect(setItem).not.toHaveBeenCalled();

    for (const [name, partyId] of [
      ["Oak Household", PARTY_HOUSEHOLD],
      ["Cedar Foundation", PARTY_ORG],
      ["Mystery Record", PARTY_UNKNOWN_KIND],
      ["Safe Alias", PARTY_PROTECTED],
    ] as const) {
      setItem.mockClear();
      onOpen.mockClear();
      const link = screen.getByRole("link", { name: new RegExp(name) });
      expect(link.getAttribute("href")).toBe(
        `/${TENANT_A}/crm/relationships?party=${partyId}`,
      );
      fireEvent.click(link);
      expect(onOpen).not.toHaveBeenCalled();
      expect(setItem).toHaveBeenCalledOnce();
      expect(readStoredRecents()[0]).toBe(partyId);
    }

    setItem.mockClear();
    onOpen.mockClear();
    router.push.mockClear();

    const protectedRow = screen
      .getByRole("link", { name: /Safe Alias/ })
      .closest("tr");

    assert.isNotNull(protectedRow);
    const kindCell = within(protectedRow).getAllByRole("cell")[1];
    assert.isDefined(kindCell);
    fireEvent.click(kindCell);
    expect(onOpen).not.toHaveBeenCalled();
    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      `/${TENANT_A}/crm/relationships?party=${PARTY_PROTECTED}`,
    );
    expect(setItem).toHaveBeenCalledOnce();

    setItem.mockClear();
    onOpen.mockClear();
    fireEvent.click(
      screen.getByRole("button", { name: "CRM actions for Ada Donor" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Open details" }),
    );
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(DONOR_ID);
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()[0]).toBe(PARTY_DONOR);

    setItem.mockClear();
    onOpen.mockClear();
    fireEvent.click(
      screen.getByRole("button", { name: "CRM actions for Safe Alias" }),
    );

    const relationshipsMenuItem = await screen.findByRole("menuitem", {
      name: "Show relationships",
    });

    expect(relationshipsMenuItem.tagName).toBe("A");
    expect(relationshipsMenuItem.getAttribute("href")).toBe(
      `/${TENANT_A}/crm/relationships?party=${PARTY_PROTECTED}`,
    );
    fireEvent.click(relationshipsMenuItem);
    expect(onOpen).not.toHaveBeenCalled();
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()[0]).toBe(PARTY_PROTECTED);

    setItem.mockClear();
    fireEvent(
      relationshipsMenuItem,
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    expect(setItem).toHaveBeenCalledOnce();

    expectStorageHasOnlyUuidsAndNoNames(rows.map((row) => row.displayName));
  });

  it("remembers records opened from phone cards once and never opens the drawer without a donorId", async () => {
    isMobileViewport = true;
    const onOpen = vi.fn<(id: string) => void>();
    const donorRow = rows[0];
    const protectedRow = rows[6];
    assert.isDefined(donorRow);
    assert.isDefined(protectedRow);
    stubListFetch([donorRow, protectedRow]);
    render(makeScopedWrapper(<ListHarness onOpen={onOpen} />));

    const donorCardOpener = await screen.findByRole("button", {
      name: "Ada Donor",
    });

    const setItem = vi.spyOn(window.localStorage, "setItem");
    fireEvent.click(donorCardOpener);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(DONOR_ID);
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()).toEqual([PARTY_DONOR]);

    setItem.mockClear();
    onOpen.mockClear();
    const aliasCardOpener = screen.getByRole("link", { name: /Safe Alias/ });
    expect(aliasCardOpener.getAttribute("href")).toBe(
      `/${TENANT_A}/crm/relationships?party=${PARTY_PROTECTED}`,
    );
    fireEvent(
      aliasCardOpener,
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    expect(onOpen).not.toHaveBeenCalled();
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()).toEqual([PARTY_PROTECTED, PARTY_DONOR]);
    expectStorageHasOnlyUuidsAndNoNames(["Ada Donor", "Safe Alias"]);
  });
});

describe("search palette uses the shared rule without a list-search fallback", () => {
  it("opens every record kind through the shared rule and remembers each ID once", async () => {
    const navigate = vi.fn<(href: string) => void>();

    vi.stubGlobal("fetch", (url: string) => {
      if (url.includes("?recent=")) {
        return Promise.resolve(Response.json({ groups: [] }));
      }

      return Promise.resolve(
        Response.json({
          groups: [
            {
              kind: "people",
              records: [
                {
                  id: PARTY_DONOR,
                  donorId: DONOR_ID,
                  workerId: null,
                  canOpenList: true,
                  displayName: "Ada Donor",
                  matchedBy: "name",
                  lifecycleStatus: "active",
                  isRecent: false,
                },
                {
                  id: PARTY_WORKER_WITH_DONOR,
                  donorId: WORKER_DONOR_ID,
                  workerId: WORKER_WITH_DONOR_ASSIGNMENT,
                  canOpenList: true,
                  displayName: "Ben Both",
                  matchedBy: "name",
                  lifecycleStatus: "active",
                  isRecent: false,
                },
                {
                  id: PARTY_WORKER_ONLY,
                  donorId: null,
                  workerId: WORKER_ONLY_ASSIGNMENT,
                  canOpenList: false,
                  displayName: "Cara Worker",
                  matchedBy: "name",
                  lifecycleStatus: "active",
                  isRecent: false,
                },
                {
                  id: PARTY_PROTECTED,
                  donorId: null,
                  workerId: null,
                  canOpenList: false,
                  displayName: "Safe Alias",
                  matchedBy: "name",
                  lifecycleStatus: "active",
                  isRecent: false,
                },
              ],
            },
            {
              kind: "households",
              records: [
                {
                  id: PARTY_HOUSEHOLD,
                  donorId: null,
                  workerId: null,
                  canOpenList: true,
                  displayName: "Oak Household",
                  matchedBy: "name",
                  lifecycleStatus: "active",
                  isRecent: false,
                },
              ],
            },
            {
              kind: "organizations",
              records: [
                {
                  id: PARTY_ORG,
                  donorId: null,
                  workerId: null,
                  canOpenList: true,
                  displayName: "Cedar Foundation",
                  matchedBy: "name",
                  lifecycleStatus: "active",
                  isRecent: false,
                },
              ],
            },
            {
              kind: "unknown",
              records: [
                {
                  id: PARTY_UNKNOWN_KIND,
                  donorId: null,
                  workerId: null,
                  canOpenList: true,
                  displayName: "Mystery Record",
                  matchedBy: "name",
                  lifecycleStatus: "active",
                  isRecent: false,
                },
              ],
            },
          ],
        }),
      );
    });

    render(
      makeScopedWrapper(
        <MissionControlNavigationSearch
          role="admin"
          capabilities={["admin.crm.manage"]}
          onNavigate={navigate}
        />,
      ),
    );

    const expectedCases = [
      ["Ada Donor", PARTY_DONOR, `/crm?donor=${DONOR_ID}`],
      ["Ben Both", PARTY_WORKER_WITH_DONOR, `/crm?donor=${WORKER_DONOR_ID}`],
      ["Cara Worker", PARTY_WORKER_ONLY, `/workers/${WORKER_ONLY_ASSIGNMENT}`],
      [
        "Oak Household",
        PARTY_HOUSEHOLD,
        `/crm/relationships?party=${PARTY_HOUSEHOLD}`,
      ],
      ["Cedar Foundation", PARTY_ORG, `/crm/relationships?party=${PARTY_ORG}`],
      [
        "Mystery Record",
        PARTY_UNKNOWN_KIND,
        `/crm/relationships?party=${PARTY_UNKNOWN_KIND}`,
      ],
      [
        "Safe Alias",
        PARTY_PROTECTED,
        `/crm/relationships?party=${PARTY_PROTECTED}`,
      ],
    ] as const;

    const setItem = vi.spyOn(window.localStorage, "setItem");

    for (const [name, partyId, expectedHref] of expectedCases) {
      setItem.mockClear();
      navigate.mockClear();

      const trigger = screen.getAllByRole("button", {
        name: "Search pages and records in Mission Control",
      })[0];

      assert.isDefined(trigger);
      fireEvent.click(trigger);

      const input = await screen.findByRole("combobox", {
        name: "Search Mission Control pages and records",
      });

      fireEvent.change(input, { target: { value: "find" } });
      const option = await screen.findByRole("option", { name });
      fireEvent.click(option);
      expect(navigate).toHaveBeenCalledExactlyOnceWith(expectedHref);
      expect(expectedHref).not.toContain("?q=");
      expect(setItem).toHaveBeenCalledOnce();
      expect(readStoredRecents()[0]).toBe(partyId);
    }

    expectStorageHasOnlyUuidsAndNoNames(expectedCases.map(([name]) => name));
  });
});

describe("relationships page uses the shared rule and remembers opened records once", () => {
  const edge: RelationshipEdge = {
    tenant_id: TENANT_A,
    edge_key: "stored:1",
    from_party_id: PARTY_PROTECTED,
    to_party_id: PARTY_DONOR,
    from_name: "Safe Alias",
    to_name: "Ada Donor",
    from_kind: "person",
    to_kind: "person",
    from_org_type: null,
    to_org_type: null,
    type_key: "reports_to",
    type_label: "Reports to",
    inverse_label: "Leads",
    relationship_role: null,
    started_at: "2024-02-01T12:00:00Z",
    ended_at: null,
    provenance: "stored",
    policy_id: null,
    is_primary: false,
  };

  it("remembers clicks, Ctrl/Cmd clicks, and middle clicks from table and record header once", async () => {
    const tablePage: RelationshipPage = {
      party: null,
      donorLinks: { [PARTY_DONOR]: DONOR_ID },
      rows: [edge],
      supportsIncluded: false,
      nextCursor: null,
    };

    const view = render(
      makeScopedWrapper(
        <RelationshipTable
          page={tablePage}
          label="Relationships"
          sort="startedAt"
          dir="asc"
        />,
      ),
    );

    const setItem = vi.spyOn(window.localStorage, "setItem");

    const donorLink = screen.getByRole("link", { name: "Ada Donor" });
    expect(donorLink.getAttribute("href")).toBe(
      `/${TENANT_A}/crm?donor=${DONOR_ID}`,
    );
    fireEvent.click(donorLink);
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()).toEqual([PARTY_DONOR]);

    setItem.mockClear();
    fireEvent.click(donorLink, { metaKey: true });
    expect(setItem).toHaveBeenCalledOnce();

    setItem.mockClear();
    fireEvent(
      donorLink,
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    expect(setItem).toHaveBeenCalledOnce();

    setItem.mockClear();
    fireEvent(
      donorLink,
      new MouseEvent("auxclick", { bubbles: true, button: 2 }),
    );
    expect(setItem).not.toHaveBeenCalled();

    setItem.mockClear();

    const donorRelationshipsLink = screen.getByRole("link", {
      name: "Show relationships for Ada Donor",
    });

    expect(donorRelationshipsLink.getAttribute("href")).toBe(
      `/${TENANT_A}/crm/relationships?party=${PARTY_DONOR}`,
    );
    fireEvent.click(donorRelationshipsLink);
    expect(setItem).toHaveBeenCalledOnce();

    setItem.mockClear();
    const aliasLink = screen.getByRole("link", { name: "Safe Alias" });
    expect(aliasLink.getAttribute("href")).toBe(
      `/${TENANT_A}/crm/relationships?party=${PARTY_PROTECTED}`,
    );
    fireEvent.click(aliasLink);
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()).toEqual([PARTY_PROTECTED, PARTY_DONOR]);

    view.unmount();
    localStorage.clear();

    const headerPage: RelationshipPage = {
      party: {
        id: PARTY_WORKER_WITH_DONOR,
        displayName: "Ben Both",
        kind: "person",
        orgType: null,
        lifecycleStatus: "active",
        donorId: WORKER_DONOR_ID,
        workerId: WORKER_WITH_DONOR_ASSIGNMENT,
        roles: [],
      },
      donorLinks: {},
      rows: [],
      supportsIncluded: true,
      nextCursor: null,
    };

    vi.stubGlobal("fetch", () => Promise.resolve(Response.json(headerPage)));
    render(
      makeScopedWrapper(<Graph />, {
        searchParams: `party=${PARTY_WORKER_WITH_DONOR}`,
      }),
    );

    const headerDonorLink = await screen.findByRole("link", {
      name: "Donor record",
    });

    const headerWorkerLink = screen.getByRole("link", { name: "Worker page" });
    expect(headerDonorLink.getAttribute("href")).toBe(
      `/${TENANT_A}/crm?donor=${WORKER_DONOR_ID}`,
    );
    expect(headerWorkerLink.getAttribute("href")).toBe(
      `/${TENANT_A}/workers/${WORKER_WITH_DONOR_ASSIGNMENT}`,
    );

    setItem.mockClear();
    fireEvent.click(headerDonorLink);
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()).toEqual([PARTY_WORKER_WITH_DONOR]);

    setItem.mockClear();
    fireEvent(
      headerWorkerLink,
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()).toEqual([PARTY_WORKER_WITH_DONOR]);

    expectStorageHasOnlyUuidsAndNoNames([
      "Ada Donor",
      "Safe Alias",
      "Ben Both",
    ]);
  });

  it("links worker-only rows to the worker page in both directions with an explicit relationships link, keeps donors first, and tolerates omitted workerLinks", () => {
    const forwardWorkerEdge: RelationshipEdge = {
      ...edge,
      edge_key: "stored:worker-forward",
      from_party_id: PARTY_WORKER_ONLY,
      to_party_id: PARTY_WORKER_WITH_DONOR,
      from_name: "Cara Worker",
      to_name: "Ben Both",
    };

    const reverseWorkerEdge: RelationshipEdge = {
      ...edge,
      edge_key: "stored:worker-reverse",
      from_party_id: PARTY_PROTECTED,
      to_party_id: PARTY_PROTECTED_WORKER,
      from_name: "Safe Alias",
      to_name: "Protected Worker",
    };

    const fullPage: RelationshipPage = {
      party: null,
      donorLinks: {
        [PARTY_WORKER_WITH_DONOR]: WORKER_DONOR_ID,
      },
      workerLinks: {
        [PARTY_WORKER_ONLY]: WORKER_ONLY_ASSIGNMENT,
        [PARTY_WORKER_WITH_DONOR]: WORKER_WITH_DONOR_ASSIGNMENT,
        [PARTY_PROTECTED_WORKER]: PROTECTED_WORKER_ASSIGNMENT,
      },
      rows: [forwardWorkerEdge, reverseWorkerEdge],
      supportsIncluded: false,
      nextCursor: null,
    };

    expect(relationshipPageSchema.safeParse(fullPage).success).toBe(true);
    expect(
      relationshipPageSchema.safeParse({
        ...fullPage,
        workerLinks: { [PARTY_WORKER_ONLY]: "not-a-uuid" },
      }).success,
    ).toBe(false);

    const legacyPage: RelationshipPage = {
      party: null,
      donorLinks: {},
      rows: [forwardWorkerEdge],
      supportsIncluded: false,
      nextCursor: null,
    };

    expect(relationshipPageSchema.safeParse(legacyPage).success).toBe(true);

    const view = render(
      makeScopedWrapper(
        <RelationshipTable
          page={fullPage}
          label="Relationships"
          sort="startedAt"
          dir="asc"
        />,
      ),
    );

    const setItem = vi.spyOn(window.localStorage, "setItem");

    const workerOnlyFromLink = screen.getByRole("link", {
      name: "Cara Worker",
    });

    expect(workerOnlyFromLink.getAttribute("href")).toBe(
      `/${TENANT_A}/workers/${WORKER_ONLY_ASSIGNMENT}`,
    );
    fireEvent.click(workerOnlyFromLink);
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()).toEqual([PARTY_WORKER_ONLY]);

    setItem.mockClear();
    fireEvent.click(workerOnlyFromLink, { ctrlKey: true });
    expect(setItem).toHaveBeenCalledOnce();

    setItem.mockClear();
    fireEvent(
      workerOnlyFromLink,
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    expect(setItem).toHaveBeenCalledOnce();

    setItem.mockClear();
    fireEvent(
      workerOnlyFromLink,
      new MouseEvent("auxclick", { bubbles: true, button: 2 }),
    );
    expect(setItem).not.toHaveBeenCalled();

    const workerOnlyRelLink = screen.getByRole("link", {
      name: "Show relationships for Cara Worker",
    });

    expect(workerOnlyRelLink.getAttribute("href")).toBe(
      `/${TENANT_A}/crm/relationships?party=${PARTY_WORKER_ONLY}`,
    );

    setItem.mockClear();
    fireEvent(
      workerOnlyRelLink,
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()[0]).toBe(PARTY_WORKER_ONLY);

    const workerWithDonorLink = screen.getByRole("link", { name: "Ben Both" });
    expect(workerWithDonorLink.getAttribute("href")).toBe(
      `/${TENANT_A}/crm?donor=${WORKER_DONOR_ID}`,
    );
    expect(
      screen
        .getByRole("link", { name: "Show relationships for Ben Both" })
        .getAttribute("href"),
    ).toBe(`/${TENANT_A}/crm/relationships?party=${PARTY_WORKER_WITH_DONOR}`);

    const protectedWorkerToLink = screen.getByRole("link", {
      name: "Protected Worker",
    });

    expect(protectedWorkerToLink.getAttribute("href")).toBe(
      `/${TENANT_A}/workers/${PROTECTED_WORKER_ASSIGNMENT}`,
    );
    expect(
      screen
        .getByRole("link", { name: "Show relationships for Protected Worker" })
        .getAttribute("href"),
    ).toBe(`/${TENANT_A}/crm/relationships?party=${PARTY_PROTECTED_WORKER}`);

    const noWorkerLink = screen.getByRole("link", { name: "Safe Alias" });
    expect(noWorkerLink.getAttribute("href")).toBe(
      `/${TENANT_A}/crm/relationships?party=${PARTY_PROTECTED}`,
    );
    expect(
      screen.queryByRole("link", { name: "Show relationships for Safe Alias" }),
    ).toBeNull();

    setItem.mockClear();
    fireEvent.click(protectedWorkerToLink, { metaKey: true });
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()[0]).toBe(PARTY_PROTECTED_WORKER);

    view.unmount();

    const focusedInversePage: RelationshipPage = {
      party: {
        id: PARTY_WORKER_WITH_DONOR,
        displayName: "Ben Both",
        kind: "person",
        orgType: null,
        lifecycleStatus: "active",
        donorId: WORKER_DONOR_ID,
        workerId: WORKER_WITH_DONOR_ASSIGNMENT,
        roles: [],
      },
      donorLinks: {},
      workerLinks: {
        [PARTY_WORKER_ONLY]: WORKER_ONLY_ASSIGNMENT,
      },
      rows: [forwardWorkerEdge],
      supportsIncluded: true,
      nextCursor: null,
    };

    const focusedView = render(
      makeScopedWrapper(
        <RelationshipTable
          page={focusedInversePage}
          label="Relationships of Ben Both"
          sort="startedAt"
          dir="asc"
        />,
      ),
    );

    const inverseWorkerLink = screen.getByRole("link", { name: "Cara Worker" });
    expect(inverseWorkerLink.getAttribute("href")).toBe(
      `/${TENANT_A}/workers/${WORKER_ONLY_ASSIGNMENT}`,
    );
    expect(
      screen
        .getByRole("link", { name: "Show relationships for Cara Worker" })
        .getAttribute("href"),
    ).toBe(`/${TENANT_A}/crm/relationships?party=${PARTY_WORKER_ONLY}`);

    focusedView.unmount();

    render(
      makeScopedWrapper(
        <RelationshipTable
          page={legacyPage}
          label="Relationships"
          sort="startedAt"
          dir="asc"
        />,
      ),
    );

    expect(
      screen.getByRole("link", { name: "Cara Worker" }).getAttribute("href"),
    ).toBe(`/${TENANT_A}/crm/relationships?party=${PARTY_WORKER_ONLY}`);
    expect(
      screen.queryByRole("link", {
        name: "Show relationships for Cara Worker",
      }),
    ).toBeNull();

    expectStorageHasOnlyUuidsAndNoNames([
      "Cara Worker",
      "Ben Both",
      "Protected Worker",
      "Safe Alias",
    ]);
  });
});

describe("duplicate comparison uses the shared rule and remembers opened records once", () => {
  it("remembers clicks, new-tab opens, and Enter on grid cells for headers, names, and relationships", () => {
    const pair = makeDuplicatePair();

    const { container } = render(
      makeScopedWrapper(<DuplicatePairComparison pair={pair} />),
    );

    const setItem = vi.spyOn(window.localStorage, "setItem");

    const headLinks = [
      ...container.querySelectorAll<HTMLAnchorElement>(
        '[role="columnheader"] a',
      ),
    ];

    expect(headLinks.map((link) => link.getAttribute("href"))).toEqual([
      `/${TENANT_A}/crm?donor=${DONOR_DUP_LEFT}`,
      `/${TENANT_A}/crm?donor=${DONOR_DUP_RIGHT}`,
    ]);

    const [leftHeadLink, rightHeadLink] = headLinks;
    assert.isDefined(leftHeadLink);
    assert.isDefined(rightHeadLink);

    fireEvent.click(leftHeadLink);
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()).toEqual([PARTY_DUP_LEFT]);

    setItem.mockClear();
    fireEvent.click(rightHeadLink, { ctrlKey: true });
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()).toEqual([PARTY_DUP_RIGHT, PARTY_DUP_LEFT]);

    setItem.mockClear();
    fireEvent(
      leftHeadLink,
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()).toEqual([PARTY_DUP_LEFT, PARTY_DUP_RIGHT]);

    setItem.mockClear();
    fireEvent(
      leftHeadLink,
      new MouseEvent("auxclick", { bubbles: true, button: 2 }),
    );
    expect(setItem).not.toHaveBeenCalled();

    const relLink = screen.getByRole("link", {
      name: /View relationships.*Right Duplicate/,
    });

    expect(relLink.getAttribute("href")).toBe(
      `/${TENANT_A}/crm/relationships?party=${PARTY_DUP_RIGHT}`,
    );

    setItem.mockClear();
    fireEvent.click(relLink);
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()[0]).toBe(PARTY_DUP_RIGHT);

    const nameRow = screen
      .getByRole("rowheader", { name: /^Name/i })
      .closest('[role="row"]');

    assert(nameRow instanceof HTMLElement);
    const leftNameCell = within(nameRow).getAllByRole("gridcell")[0];
    assert.isDefined(leftNameCell);
    const leftNameLink = within(leftNameCell).getByRole("link");
    expect(leftNameLink.getAttribute("href")).toBe(
      `/${TENANT_A}/crm?donor=${DONOR_DUP_LEFT}`,
    );

    setItem.mockClear();
    fireEvent.keyDown(leftNameCell, { key: "Enter" });
    expect(setItem).toHaveBeenCalledOnce();
    expect(readStoredRecents()[0]).toBe(PARTY_DUP_LEFT);

    expectStorageHasOnlyUuidsAndNoNames(["Left Duplicate", "Right Duplicate"]);
  });
});

describe("recent records flow into the palette and stay scoped by user and organization", () => {
  it("palette sees a record opened from the list first, and switching organization or user isolates storage", async () => {
    const requests: string[] = [];

    const openFromListAndReadPalette = async (
      tenantId: string,
      userId: string,
      rowToOpen: PartyListRow | null,
    ) => {
      vi.resetModules();
      history.replaceState(null, "", `/${tenantId}/crm`);

      const { DocumentScopeProvider: FreshScope } =
        await import("@asym/database/document-scope");

      const { QueryProvider: FreshQueryProvider, getQueryClient: freshClient } =
        await import("@asym/database/providers");

      const { PartyGrid: FreshPartyGrid, usePartyList: freshUsePartyList } =
        await import("../../../../../apps/admin/app/(app)/crm/party-grid");

      const { MissionControlNavigationSearch: FreshPalette } =
        await import("../../../../../apps/admin/features/mission-control/components/navigation-search");

      const { NuqsTestingAdapter: FreshNuqs } =
        await import("../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js");

      const { MCProvider: FreshMCProvider } =
        await import("@asym/lib/mission-control/context");

      const { AppRouterContext: FreshAppRouterContext } =
        await import("next/dist/shared/lib/app-router-context.shared-runtime");

      vi.stubGlobal("fetch", (url: string) => {
        requests.push(url);

        if (url === "/api/auth/session") {
          return Promise.resolve(
            Response.json({ user: { id: userId, email: null } }),
          );
        }

        if (url.includes("/table-preferences")) {
          return Promise.resolve(Response.json({}, { status: 503 }));
        }

        if (url.includes("/facets?")) {
          return Promise.resolve(
            Response.json({
              tags: [],
              lifecycleStatuses: ["active"],
              kinds: ["person"],
              orgTypes: [],
            }),
          );
        }

        if (url.includes("/api/admin/crm/search")) {
          return Promise.resolve(Response.json({ groups: [] }));
        }

        return Promise.resolve(
          Response.json({
            rows: rowToOpen ? [rowToOpen] : [],
            hasMore: false,
            nextCursor: null,
            limit: 50,
          }),
        );
      });

      function Harness() {
        const list = freshUsePartyList("all");

        return (
          <>
            <FreshPalette
              role="admin"
              capabilities={["admin.crm.manage"]}
              onNavigate={vi.fn<(href: string) => void>()}
            />
            {rowToOpen ? (
              <FreshPartyGrid
                list={list}
                onOpen={vi.fn<(id: string) => void>()}
              />
            ) : null}
          </>
        );
      }

      const view = render(
        <FreshScope
          scope={{
            tenantId,
            userId,
            assignmentId: ASSIGNMENT_A,
            addressPrefix: `/${tenantId}`,
          }}
        >
          <FreshAppRouterContext.Provider value={router}>
            <FreshQueryProvider>
              <FreshNuqs hasMemory>
                <FreshMCProvider
                  initialState={{
                    user: null,
                    tenant: null,
                    role: "staff",
                    capabilities: ["admin.crm.manage"],
                  }}
                >
                  <Harness />
                </FreshMCProvider>
              </FreshNuqs>
            </FreshQueryProvider>
          </FreshAppRouterContext.Provider>
        </FreshScope>,
      );

      if (rowToOpen) {
        const button = await view.findByRole("button", {
          name: rowToOpen.displayName,
        });

        fireEvent.click(button);
      }

      const trigger = view.getAllByRole("button", {
        name: "Search pages and records in Mission Control",
      })[0];

      assert.isDefined(trigger);
      fireEvent.click(trigger);

      await act(async () => {
        await Promise.resolve();
      });

      freshClient().clear();
      view.unmount();
    };

    const rowA: PartyListRow = {
      ...partyRow,
      id: PARTY_DONOR,
      donorId: DONOR_ID,
      displayName: "Ada Donor",
    };

    await openFromListAndReadPalette(TENANT_A, USER_A, rowA);

    await waitFor(() =>
      expect(requests).toContain(`/api/admin/crm/search?recent=${PARTY_DONOR}`),
    );
    expect(
      readStoredRecents(`asym.crm.recent::${USER_A}::${TENANT_A}`),
    ).toEqual([PARTY_DONOR]);

    requests.length = 0;
    await openFromListAndReadPalette(TENANT_B, USER_A, null);
    expect(
      requests.filter((url) => url.includes("/api/admin/crm/search")),
    ).toEqual([]);
    expect(
      localStorage.getItem(`asym.crm.recent::${USER_A}::${TENANT_B}`),
    ).toBeNull();
    expect(
      readStoredRecents(`asym.crm.recent::${USER_A}::${TENANT_A}`),
    ).toEqual([PARTY_DONOR]);

    const rowB: PartyListRow = {
      ...partyRow,
      id: PARTY_WORKER_WITH_DONOR,
      donorId: WORKER_DONOR_ID,
      displayName: "Ben Both",
    };

    requests.length = 0;
    await openFromListAndReadPalette(TENANT_A, USER_B, rowB);
    expect(requests).toContain(
      `/api/admin/crm/search?recent=${PARTY_WORKER_WITH_DONOR}`,
    );
    expect(requests).not.toContain(
      `/api/admin/crm/search?recent=${PARTY_DONOR}`,
    );
    expect(
      readStoredRecents(`asym.crm.recent::${USER_A}::${TENANT_A}`),
    ).toEqual([PARTY_DONOR]);
    expect(
      readStoredRecents(`asym.crm.recent::${USER_B}::${TENANT_A}`),
    ).toEqual([PARTY_WORKER_WITH_DONOR]);

    expectStorageHasOnlyUuidsAndNoNames(["Ada Donor", "Ben Both"]);
    clearScopedBrowserStorage({ explicitSignOut: true });
    expect(
      localStorage.getItem(`asym.crm.recent::${USER_A}::${TENANT_A}`),
    ).toBeNull();
    expect(
      localStorage.getItem(`asym.crm.recent::${USER_B}::${TENANT_A}`),
    ).toBeNull();
  });
});
