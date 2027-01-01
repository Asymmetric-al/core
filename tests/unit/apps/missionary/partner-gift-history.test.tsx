// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import path from "node:path";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
import type { PartnerGiftRow } from "@asym/database/partner-gift";
import { NO_MONTHLY_SUPPORT } from "../../../../packages/api/tests/fixtures/monthly-support";

interface Row {
  [column: string]: Json | undefined;
}

interface Asked {
  name: string;
  body: unknown;
}

interface Workspace {
  partner?: Row;
  partners?: Row[];
  asked?: Asked[];
  withPostedGift?: string[] | "unavailable";
  older?: Row[] | "unavailable";
  activities?: Row[];
  hidden?: string[];
  listed?: PartnerGiftRow[];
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
  total_given: null,
  first_gift_date: null,
  last_gift_date: null,
  last_gift_amount: null,
  gift_count: 0,
  frequency: "Monthly",
  created_at: "2026-01-01T00:00:00Z",
  donor_is_restricted_party: false,
  named_to_worker: true,
  has_active_pledge: false,
  is_anonymous: false,
  own_partner: true,
  can_edit: true,
};

const givenTwice: Row = {
  ...named,
  total_given: null,
  first_gift_date: "2025-02-03",
  last_gift_date: "2026-12-10T00:00:00+00:00",
  last_gift_amount: null,
};

const hiddenFromWorker: Row = {
  ...named,
  name: null,
  email: null,
  phone: null,
  location: null,
  named_to_worker: false,
};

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
  partners = [partner],
  asked = [],
  withPostedGift = [],
  older = [],
  activities = [],
  hidden = [],
}: Workspace) {
  const tables = new Map<string, Row[]>([
    [
      "rpc/missionary_own_workspace_record",
      [{ id: WORKER, tenant_id: TENANT }],
    ],
    ["rpc/missionary_supporters", partners],
    ["rpc/missionary_own_donor_activities", activities],
    [
      "rpc/missionary_partners_with_gifts",
      withPostedGift === "unavailable"
        ? []
        : withPostedGift.map((donor_id) => ({ donor_id })),
    ],
    ["rpc/missionary_own_legacy_gifts", older === "unavailable" ? [] : older],
    ["rpc/missionary_partner_kinds", []],
    ["rpc/missionary_removed_update_readers", []],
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
    asked.push({ name, body: init?.body });

    if (name === "rpc/missionary_supporter_monthly") {
      return Response.json(NO_MONTHLY_SUPPORT);
    }

    const rows = tables.get(name);
    assert.isDefined(rows, `unexpected read of ${name}`);

    if (
      (name === "rpc/missionary_own_legacy_gifts" && older === "unavailable") ||
      (name === "rpc/missionary_partners_with_gifts" &&
        withPostedGift === "unavailable")
    ) {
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

async function readPartners(workspace: Workspace) {
  const { donors } = await getMissionaryDonorRows({
    sessionClient: workspaceClient(workspace),
    assignmentId: "44444444-4444-4444-8444-444444444444",
    profileId: "33333333-3333-4333-8333-333333333333",
    tenantId: TENANT,
  });

  return donors;
}

async function readPartner(workspace: Workspace) {
  const [row] = await readPartners(workspace);
  assert.isDefined(row);

  return row;
}

async function openPartner(workspace: Workspace) {
  const row = await readPartner(workspace);

  await act(async () => {
    render(
      <QueryClientProvider
        client={servePartners("gift-history-missionary", [row], (request) => {
          if (request === `/api/missionary/donors/${row.id}/gifts`) {
            assert.equal(row.is_anonymous, false, "asked about an unnamed one");

            return Response.json({ gifts: workspace.listed ?? [] });
          }

          return request === "/api/missionary/portal"
            ? new Promise<Response>(() => {})
            : undefined;
        })}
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
  await waitFor(() =>
    expect(
      giving.querySelector('[data-slot="empty-title"], [role="grid"]'),
    ).toBeTruthy(),
  );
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

const LISTED: PartnerGiftRow = {
  gift_id: "e0000000-0000-4000-8000-000000000001",
  gift_date: "2026-12-10",
  currency: "usd",
  amount_cents: 5000,
  is_recurring: false,
};

const NO_GIFTS = { lastGift: "No gifts yet", givingTab: "No gifts yet" };

const NOTHING_TO_SHOW = {
  lastGift: "—",
  givingTab: "No giving history available",
};

describe("what Partners says about a partner's gifts, from the server's own reader (FR-99)", () => {
  it.each<[string, Workspace]>([
    ["a posted gift refunded in full", { withPostedGift: [PARTNER] }],
    [
      "a completed older-format gift with no gift date",
      { older: [olderGift({ gift_date: null })] },
    ],
    [
      "an older-format gift refunded in full",
      { older: [olderGift({ refund_amount: 5000 })] },
    ],
    [
      "an older-format gift marked refunded",
      { older: [olderGift({ status: "refunded" })] },
    ],
    [
      "a completed older-format gift with no money left",
      { older: [olderGift({ amount: 0, refund_amount: null })] },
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
    await expect(openPartner({ withPostedGift: [PARTNER] })).resolves.toEqual(
      NOTHING_TO_SHOW,
    );
  });

  it("gives the date of a posted gift still in effect", async () => {
    await expect(
      openPartner({ partner: givenTwice, listed: [LISTED] }),
    ).resolves.toEqual({ lastGift: "Dec 10, 2026", givingTab: undefined });
  });

  it("shows the last gift day when the only gift is in the older format", async () => {
    await expect(
      openPartner({ older: [olderGift()], listed: [LISTED] }),
    ).resolves.toEqual({ lastGift: "Dec 10, 2026", givingTab: undefined });
  });

  it("dates a partially refunded older gift without reporting money totals", async () => {
    await expect(
      readPartner({
        older: [
          olderGift({
            gift_date: "2026-11-01",
            currency: "cad",
            amount: 7001,
            refund_amount: 1200,
          }),
        ],
      }),
    ).resolves.toMatchObject({
      last_gift_date: "2026-11-01",
      last_gift_amount: null,
      total_given: null,
      has_gift_history: true,
    });
  });

  it("uses each partner's latest eligible day across pages of older gifts", async () => {
    const other = "d0000000-0000-4000-8000-000000000002";

    const older = [
      ...Array.from({ length: 500 }, () => ({ gift_date: "2025-01-01" })),
      { gift_date: "2026-03-12", refund_amount: null },
      { gift_date: "2026-02-28" },
      { gift_date: "2026-04-01", refund_amount: 5000 },
      { gift_date: "2026-04-15", status: "refunded" },
      { gift_date: "2026-04-31" },
      { gift_date: "2026-05-01", donor_id: other },
    ].map((gift, index) =>
      olderGift({
        id: `e0000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        ...gift,
      }),
    );

    await expect(
      readPartners({
        partners: [named, { ...named, id: other, name: "Sam Partner" }],
        older,
      }),
    ).resolves.toMatchObject([
      { id: PARTNER, last_gift_date: "2026-03-12" },
      { id: other, last_gift_date: "2026-05-01" },
    ]);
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

  it("answers the same as for no gifts when a named partner's only older-format gift was given anonymously, so the gift stays hidden", async () => {
    await expect(
      readPartner({ older: [olderGift({ donor_id: null })] }),
    ).resolves.toEqual(await readPartner({}));
  });

  it.each([
    ["", []],
    [", also when the first gift date itself is hidden", ["first_gift_date"]],
  ])("dates a partner from the first posted gift%s", async (_label, hidden) => {
    await expect(
      readPartner({ partner: givenTwice, hidden }),
    ).resolves.toMatchObject({
      joined_date: "2025-02-03",
      last_gift_date: "2026-12-10T00:00:00+00:00",
      has_gift_history: true,
    });
  });

  it("prefers the newer date across posted and older-format gifts, while asking missionary_partners_with_gifts only for partners without a date", async () => {
    const quiet = "d0000000-0000-4000-8000-000000000002";
    const asked: Asked[] = [];

    const partners = await readPartners({
      partners: [givenTwice, { ...named, id: quiet, name: "Quiet Partner" }],
      older: [olderGift({ gift_date: "2026-12-15" })],
      asked,
    });

    expect(partners.find((row) => row.id === PARTNER)?.last_gift_date).toBe(
      "2026-12-15",
    );
    expect(asked.filter(({ name }) => name.endsWith("_with_gifts"))).toEqual([
      {
        name: "rpc/missionary_partners_with_gifts",
        body: JSON.stringify({ p_donor_ids: [quiet] }),
      },
    ]);

    asked.length = 0;

    const modernNewer = await readPartners({
      partners: [
        { ...givenTwice, last_gift_date: "2026-12-20T00:00:00+00:00" },
      ],
      older: [olderGift({ gift_date: "2026-12-15" })],
      asked,
    });

    expect(modernNewer.find((row) => row.id === PARTNER)?.last_gift_date).toBe(
      "2026-12-20T00:00:00+00:00",
    );
    expect(asked.filter(({ name }) => name.endsWith("_with_gifts"))).toEqual(
      [],
    );

    const ineligibleNewer = await readPartners({
      partners: [givenTwice],
      older: [
        olderGift({
          gift_date: "2026-12-18",
          amount: 5000,
          refund_amount: 5000,
        }),
      ],
    });

    expect(
      ineligibleNewer.find((row) => row.id === PARTNER)?.last_gift_date,
    ).toBe(givenTwice.last_gift_date);
  });

  it("keeps a known posted last gift date and logs the error when older-format gifts can't be read", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      readPartner({ partner: givenTwice, older: "unavailable" }),
    ).resolves.toMatchObject({
      last_gift_date: givenTwice.last_gift_date,
      has_gift_history: true,
    });
    expect(logged.mock.calls).toEqual([
      [
        "[missionary.partners.gift-history] Request failed",
        expect.objectContaining({ code: "57014" }),
      ],
    ]);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(PARTNER);
  });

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

  it("still lists the partner when posted gifts can't be read, with the history unknown", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      readPartner({ withPostedGift: "unavailable" }),
    ).resolves.toEqual({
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
  });

  it("still knows of an older-format gift when posted gifts can't be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      readPartner({ withPostedGift: "unavailable", older: [olderGift()] }),
    ).resolves.toMatchObject({
      has_gift_history: true,
      last_gift_date: "2026-12-10",
    });
  });

  it("still knows of a posted gift when older-format gifts can't be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      readPartner({ older: "unavailable", withPostedGift: [PARTNER] }),
    ).resolves.toMatchObject({ has_gift_history: true });
  });

  it("keeps an anonymous partner's wording, and answers the same with and without gifts", async () => {
    const gifts = { withPostedGift: [PARTNER], older: [olderGift()] };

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

  it.each([
    { donor_is_restricted_party: true },
    { donor_is_restricted_party: null },
    { named_to_worker: null },
  ])(
    "does not attach an older gift without explicit visibility (%j)",
    async (flags) => {
      const partner = { ...named, ...flags };

      await expect(
        readPartner({ partner, older: [olderGift()] }),
      ).resolves.toEqual(await readPartner({ partner }));
    },
  );

  it("neither claims nor reveals gifts when the tenant hides the last gift date from missionaries", async () => {
    const hidden = ["last_gift_date"];

    await expect(
      readPartner({ hidden, withPostedGift: [PARTNER], older: [olderGift()] }),
    ).resolves.toEqual(await readPartner({ hidden }));
    await expect(
      openPartner({ hidden, older: [olderGift()] }),
    ).resolves.toEqual(NOTHING_TO_SHOW);
  });
});
