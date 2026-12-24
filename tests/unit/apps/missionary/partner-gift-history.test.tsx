// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import path from "node:path";

import {
  act,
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
import { z } from "zod";

import { servePartners } from "./layout-shell";
import { DonorsPageDetail } from "../../../../apps/missionary/app/donors/donors-page-detail";
import { DonorsPageRoster } from "../../../../apps/missionary/app/donors/donors-page-roster";
import { DonorsPageViewProvider } from "../../../../apps/missionary/app/donors/use-donors-page-view";
import { QueryClientProvider } from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import { getMissionaryDonorRows } from "../../../../packages/api/src/missionary-portal/donors";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { StrictTableQuery } from "../../../../packages/api/tests/fixtures/strict-table-client";

import type { Json } from "@asym/database/types";
import { NO_MONTHLY_SUPPORT } from "../../../../packages/api/tests/fixtures/monthly-support";

interface Row {
  [column: string]: Json | undefined;
}

interface Workspace {
  partner?: Row;
  posted?: Row[];
  older?: Row[] | "unavailable";
  activities?: Row[];
  hidden?: string[];
}

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "11111111-1111-4111-8111-222222222222";
const WORKER = "22222222-2222-4222-8222-222222222222";
const PARTNER = "d0000000-0000-4000-8000-000000000001";

const donorFields = z
  .object({
    record_types: z.object({
      donors: z.record(
        z.string(),
        z.object({ category: z.string(), missionary: z.string() }),
      ),
    }),
  })
  .parse(
    JSON.parse(
      readFileSync(
        path.resolve("docs/security/field-policies/manifest.json"),
        "utf-8",
      ),
    ),
  ).record_types.donors;

const named: Row = {
  id: PARTNER,
  tenant_id: TENANT,
  name: "Rita Partner",
  email: "rita@example.test",
  phone: "555-0100",
  location: "Fixture City",
  total_given: 0,
  first_gift_date: null,
  last_gift_date: null,
  last_gift_amount: null,
  gift_count: 0,
  frequency: "Monthly",
  created_at: "2026-01-01T00:00:00Z",
  donor_is_restricted_party: false,
  named_to_worker: true,
  has_active_pledge: false,
};

const hiddenFromWorker: Row = {
  ...named,
  name: null,
  email: null,
  phone: null,
  location: null,
  named_to_worker: false,
};

function postedLine(cents: number, overrides: Row = {}): Row {
  return {
    tenant_id: TENANT,
    posted_gift_id: "a0000000-0000-4000-8000-000000000001",
    donation_id: "b0000000-0000-4000-8000-000000000001",
    fund_id: null,
    missionary_id: WORKER,
    legal_entity_id: "c0000000-0000-4000-8000-000000000001",
    donor_id: PARTNER,
    is_anonymous: false,
    gift_date: "2026-12-10",
    currency: "usd",
    effective_amount_cents: cents,
    fee_cover_amount_cents: 0,
    recorded_outside_asym: false,
    posted_at: "2026-12-10T00:00:00Z",
    ...overrides,
  };
}

function olderGift(overrides: Row = {}): Row {
  return {
    id: "e0000000-0000-4000-8000-000000000001",
    tenant_id: TENANT,
    donor_id: PARTNER,
    amount: 5000,
    refund_amount: 0,
    fund_id: null,
    missionary_id: WORKER,
    currency: "usd",
    status: "completed",
    donation_type: "one_time",
    is_recurring: false,
    gift_date: "2026-12-10",
    created_at: "2026-12-10T00:00:00Z",
    ...overrides,
  };
}

function workspaceClient({
  partner = named,
  posted = [],
  older = [],
  activities = [],
  hidden = [],
}: Workspace) {
  const tables = new Map<string, Row[]>([
    [
      "rpc/missionary_own_workspace_record",
      [{ id: WORKER, tenant_id: TENANT }],
    ],
    ["rpc/missionary_own_partners", [partner]],
    ["rpc/missionary_own_donor_activities", activities],
    ["rpc/missionary_posted_effective_lines", posted],
    ["rpc/missionary_own_legacy_gifts", older === "unavailable" ? [] : older],
    ["rpc/missionary_own_pledge_rows", []],
    [
      "field_policies",
      Object.entries(donorFields).map(([field, entry]) => ({
        record_type: "donors",
        field_key: field,
        surface: "missionary",
        tenant_id: null,
        visible: entry.missionary.includes("v") && !hidden.includes(field),
        editable: entry.missionary.includes("e"),
        exportable: entry.missionary.includes("x"),
        sensitivity_category: entry.category,
      })),
    ],
  ]);

  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const name = pathname.replace("/rest/v1/", "");

    if (name === "rpc/missionary_monthly_support") {
      return Response.json(NO_MONTHLY_SUPPORT);
    }

    const rows = tables.get(name);
    assert.isDefined(rows, `unexpected read of ${name}`);

    if (name === "rpc/missionary_own_legacy_gifts" && older === "unavailable") {
      return Response.json(
        { code: "57014", message: `statement timeout for ${PARTNER}` },
        { status: 500 },
      );
    }

    const query = new StrictTableQuery(name, rows, {
      functionCall: name.startsWith("rpc/"),
    });

    for (const [key, value] of searchParams) {
      if (key === "select") {
        query.select(value);
      } else if (key === "order") {
        for (const term of value.split(",")) {
          const [column, direction] = term.split(".");
          assert.isDefined(column);
          query.order(column, { ascending: direction !== "desc" });
        }
      } else if (key === "limit") {
        const from = Number(searchParams.get("offset"));
        query.range(from, from + Number(value) - 1);
      } else if (value.startsWith("eq.")) {
        query.eq(key, value.slice(3));
      } else if (value === "is.null") {
        query.is(key, null);
      } else if (value.startsWith("in.(")) {
        query.in(key, value.slice(4, -1).split(","));
      } else {
        assert.equal(key, "offset", `unexpected filter ${key}=${value}`);
      }
    }

    const accept = new Headers(init?.headers).get("accept");

    if (accept === "application/vnd.pgrst.object+json") {
      query.single();
    }

    const { data, error } = await query;

    return error ? Response.json(error, { status: 400 }) : Response.json(data);
  });
}

async function readPartner(workspace: Workspace) {
  const { donors } = await getMissionaryDonorRows({
    sessionClient: workspaceClient(workspace),
    assignmentId: "44444444-4444-4444-8444-444444444444",
    profileId: "33333333-3333-4333-8333-333333333333",
    tenantId: TENANT,
  });

  const [row] = donors;
  assert.isDefined(row);

  return row;
}

async function openPartner(workspace: Workspace) {
  const row = await readPartner(workspace);

  await act(async () => {
    render(
      <QueryClientProvider
        client={servePartners("gift-history-missionary", [row], (request) =>
          request === "/api/missionary/portal"
            ? new Promise<Response>(() => {})
            : undefined,
        )}
      >
        <DonorsPageViewProvider>
          <DonorsPageRoster />
          <DonorsPageDetail />
        </DonorsPageViewProvider>
      </QueryClientProvider>,
    );
  });

  fireEvent.click(
    await screen.findByRole("button", { name: new RegExp(row.name, "u") }),
  );
  await screen.findByRole("heading", { name: row.name });

  const lastGift = screen.getByText("Last gift", { selector: "p" })
    .nextElementSibling?.textContent;

  fireEvent.click(screen.getByRole("tab", { name: "Giving" }));
  const giving = screen.getByRole("tabpanel", { name: "Giving" });
  await within(giving).findByText(/^Checks and bank transfers/u);
  expect(within(giving).queryByText(/recorded/iu)).toBeNull();

  return {
    lastGift,
    givingTab: giving.querySelector('[data-slot="empty-title"]')?.textContent,
  };
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: /min-width/u.test(media),
    media,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(640);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(560);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const NO_GIFTS = { lastGift: "No gifts yet", givingTab: "No gifts yet" };

const NOTHING_TO_SHOW = {
  lastGift: "—",
  givingTab: "No giving history available",
};

describe("what Partners says about a partner's gifts, from the server's own reader (FR-99)", () => {
  it.each<[string, Workspace]>([
    ["a posted gift refunded in full", { posted: [postedLine(0)] }],
    ["a completed gift in the older format", { older: [olderGift()] }],
    [
      "an older-format gift refunded in full",
      { older: [olderGift({ refund_amount: 5000 })] },
    ],
    [
      "an older-format gift marked refunded",
      { older: [olderGift({ status: "refunded" })] },
    ],
    [
      "a gift in the activity list only",
      {
        activities: [
          {
            id: "f0000000-0000-4000-8000-000000000001",
            donor_id: PARTNER,
            type: "gift",
            title: "Gift",
            date: "2026-12-10",
            created_at: "2026-12-10T00:00:00Z",
          },
        ],
      },
    ],
  ])("never says there are no gifts after %s", async (_label, workspace) => {
    const shown = await openPartner(workspace);

    expect(shown.lastGift).toBe(NOTHING_TO_SHOW.lastGift);
    expect(shown.givingTab).not.toBe(NO_GIFTS.givingTab);
  });

  it("names the empty Giving tab without claiming there were no gifts", async () => {
    await expect(openPartner({ posted: [postedLine(0)] })).resolves.toEqual(
      NOTHING_TO_SHOW,
    );
  });

  it("gives the date of a posted gift still in effect", async () => {
    await expect(openPartner({ posted: [postedLine(5000)] })).resolves.toEqual({
      ...NOTHING_TO_SHOW,
      lastGift: "Dec 10, 2026",
    });
  });

  it.each<[string, Workspace]>([
    ["no gift at all", {}],
    [
      "only a note in the activity list",
      {
        activities: [
          {
            id: "f0000000-0000-4000-8000-000000000002",
            donor_id: PARTNER,
            type: "note",
            title: "Called",
            date: "2026-12-10",
            created_at: "2026-12-10T00:00:00Z",
          },
        ],
      },
    ],
    [
      "only older-format gifts that never completed",
      {
        older: [
          olderGift({ status: "failed" }),
          olderGift({
            id: "e0000000-0000-4000-8000-000000000002",
            status: "pending",
          }),
        ],
      },
    ],
    [
      "only a gift another tenant holds",
      { older: [olderGift({ tenant_id: OTHER_TENANT })] },
    ],
  ])("says there are no gifts yet with %s", async (_label, workspace) => {
    await expect(openPartner(workspace)).resolves.toEqual(NO_GIFTS);
  });

  it.each<[string, Workspace]>([
    [
      "posted",
      { posted: [postedLine(5000, { donor_id: null, is_anonymous: true })] },
    ],
    [
      "posted, with one line still naming them",
      {
        posted: [
          postedLine(0),
          postedLine(0, { donor_id: null, is_anonymous: true }),
        ],
      },
    ],
    ["older-format", { older: [olderGift({ donor_id: null })] }],
  ])(
    "answers the same as for no gifts when a named partner's only gift was given anonymously (%s), so the gift stays hidden",
    async (_label, workspace) => {
      await expect(readPartner(workspace)).resolves.toEqual(
        await readPartner({}),
      );
    },
  );

  it("still lists the partner when older-format gifts can't be read, with the history unknown", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(readPartner({ older: "unavailable" })).resolves.toEqual({
      ...(await readPartner({})),
      has_gift_history: null,
    });
    expect(logged.mock.calls).toEqual([
      [
        "[missionary.partners.gift-history] Request failed",
        expect.objectContaining({ code: "57014" }),
      ],
    ]);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(PARTNER);
    await expect(openPartner({ older: "unavailable" })).resolves.toEqual(
      NOTHING_TO_SHOW,
    );
  });

  it("still knows of a posted gift when older-format gifts can't be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      readPartner({ older: "unavailable", posted: [postedLine(0)] }),
    ).resolves.toMatchObject({ has_gift_history: true });
  });

  it("keeps an anonymous partner's wording, and answers the same with and without gifts", async () => {
    const gifts = { posted: [postedLine(0)], older: [olderGift()] };

    await expect(
      readPartner({ partner: hiddenFromWorker, ...gifts }),
    ).resolves.toEqual(await readPartner({ partner: hiddenFromWorker }));
    await expect(
      openPartner({ partner: hiddenFromWorker, ...gifts }),
    ).resolves.toEqual({
      lastGift: "—",
      givingTab: "Gifts aren’t shown for anonymous partners",
    });
  });

  it("neither claims nor reveals gifts when the tenant hides the last gift date from missionaries", async () => {
    const hidden = ["last_gift_date"];

    await expect(
      readPartner({ hidden, posted: [postedLine(0)] }),
    ).resolves.toEqual(await readPartner({ hidden }));
    await expect(openPartner({ hidden })).resolves.toEqual(NOTHING_TO_SHOW);
  });
});
