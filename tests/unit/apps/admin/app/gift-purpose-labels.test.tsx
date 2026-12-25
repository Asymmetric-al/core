// @vitest-environment jsdom

import { OPERATION_DEFINITIONS } from "@asym/api/admin/contribution-operations/catalog";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  dataGridFeatures,
  useTable,
} from "@asym/ui/components/data-grid-panel";
import { flexRender } from "@asym/ui/components/shadcn/data-table/tanstack";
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

import { fullContributionDetail } from "./contribution-detail-fixture";
import { makeMobileContribution } from "./contribution-mobile-fixture";
import { getContributionColumns } from "../../../../../apps/admin/app/(app)/contributions/columns";
import { ContributionDetailSheet } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-sheet";
import { ContributionsMainBody } from "../../../../../apps/admin/app/(app)/contributions/main-body";
import { ContributionOperationShell } from "../../../../../apps/admin/app/(app)/contributions/operation-shell";
import { GiftHistoryRows } from "../../../../../apps/admin/app/(app)/crm/gift-history-rows";
import {
  buildContributionDesignationSet,
  summarizeContributionDesignationSet,
} from "../../../../../packages/api/src/admin/contribution-shared/designation-set";
import type { DesignationFundInput } from "../../../../../packages/api/src/admin/contribution-shared/designation-set";
import { buildCrmGiftHistoryRow } from "../../../../../packages/api/src/admin/crm/detail/gift-history";

const fundRow = (
  id: string,
  name: string,
  kind: string,
  restrictionClass = "unrestricted",
): DesignationFundInput => ({
  id,
  name,
  missionary_id: kind === "missionary" ? "worker-kofi" : null,
  goal_amount: null,
  start_date: null,
  end_date: null,
  system_purpose: null,
  fund_kind: kind,
  restriction_class: restrictionClass,
});

const funds = new Map(
  [
    fundRow("fund-general", "General Fund", "organization"),
    fundRow(
      "fund-building",
      "Building Fund",
      "organization",
      "purpose_restricted",
    ),
    fundRow("fund-kofi", "Kofi Mensah Support", "missionary"),
    fundRow("fund-well", "Village Well", "project"),
    fundRow("fund-winter", "Winter Appeal", "campaign"),
  ].map((fund) => [fund.id, fund]),
);

type Target = { fund?: string; worker?: string; amount: number };

function designationsOf(...targets: Target[]) {
  const total = targets.reduce((sum, target) => sum + target.amount, 0);

  return buildContributionDesignationSet({
    donation: {
      id: "donation-1",
      amount: total,
      currency: "usd",
      fund_id: null,
      missionary_id: null,
    },
    effectiveAmountCents: total,
    allocations: targets.map((target, index) => ({
      id: `line-${index + 1}`,
      amount: target.amount,
      fund_id: target.fund ?? null,
      missionary_id: target.worker ?? null,
      memo: null,
    })),
    funds,
    missionaries: new Map([
      ["worker-kofi", "Kofi Mensah"],
      ["worker-unnamed", null],
    ]),
  });
}

function gridGift(index: number, donorName: string, ...targets: Target[]) {
  const base = makeMobileContribution({
    id: `00000000-0000-4000-8000-00000000000${index}`,
    donorName,
    donorEmail: `giver-${index}@example.invalid`,
  });

  const designationSummary = summarizeContributionDesignationSet(
    designationsOf(...targets),
  );

  return {
    ...base,
    fundName: designationSummary.fundName,
    missionaryName: designationSummary.missionaryName,
    shared: { ...base.shared, designationSummary },
  };
}

const gifts = [
  gridGift(1, "General Giver", { fund: "fund-general", amount: 5000 }),
  gridGift(2, "Worker Giver", { worker: "worker-kofi", amount: 5000 }),
  gridGift(
    3,
    "Split Giver",
    { fund: "fund-general", amount: 5000 },
    { worker: "worker-kofi", amount: 5000 },
  ),
  gridGift(4, "Unnamed Giver", { worker: "worker-unnamed", amount: 5000 }),
];

function stubScreen(width: number) {
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: width < 1024 && query.includes("max-width"),
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
}

beforeEach(() => {
  stubScreen(1440);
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
  getQueryClient().clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function renderHub() {
  render(
    <ContributionsMainBody
      data={gifts}
      isLoading={false}
      onSelectContribution={vi.fn<() => void>()}
    />,
  );
}

function Recipient({ donorName }: { donorName: string }) {
  const table = useTable({
    features: dataGridFeatures,
    data: gifts.filter((gift) => gift.donorName === donorName),
    columns: getContributionColumns({
      onViewContribution: vi.fn<() => void>(),
    }),
  });

  const cell = table
    .getRowModel()
    .rows[0]?.getAllCells()
    .find((entry) => entry.column.id === "missionaryName");

  return cell && flexRender(cell.column.columnDef.cell, cell.getContext());
}

function rowOf(donorName: string) {
  const row = screen
    .getByRole("button", { name: new RegExp(`^${donorName}`) })
    .closest("tr, [role='listitem'], li");

  assert.instanceOf(row, HTMLElement);

  return row;
}

describe("the contributions list", () => {
  it("names a gift to a worker by the worker with No fund beneath, apart from a real General Fund", () => {
    renderHub();

    const worker = rowOf("Worker Giver");
    const designation = within(worker).getByText("No fund").parentElement;
    expect(designation?.textContent).toBe("Kofi MensahNo fund");
    expect(worker.textContent).not.toContain("General Fund");

    expect(
      within(rowOf("General Giver")).getByText("General Fund"),
    ).toBeTruthy();
    expect(rowOf("General Giver").textContent).not.toContain("No fund");
    expect(rowOf("Split Giver").textContent).toContain("2 designations");
    expect(rowOf("Unnamed Giver").textContent).toContain(
      "Unnamed missionaryNo fund",
    );
  });

  it.each([
    ["Worker Giver", "Kofi Mensah"],
    ["Unnamed Giver", "Unnamed missionary"],
    ["Split Giver", "2 designations"],
    ["General Giver", "Unassigned"],
  ])("answers the Recipient column for %s with %s", (donorName, recipient) => {
    render(<Recipient donorName={donorName} />);

    expect(document.body.textContent).toBe(recipient);
  });

  it("says the same on a phone's card", async () => {
    stubScreen(390);
    renderHub();
    await screen.findByRole("list");

    const worker = rowOf("Worker Giver");
    expect(within(worker).getByText("Kofi Mensah")).toBeTruthy();
    expect(within(worker).getByText("No fund")).toBeTruthy();
    expect(worker.textContent).not.toContain("General Fund");
    expect(
      within(rowOf("General Giver")).getByText("General Fund"),
    ).toBeTruthy();
  });

  it("finds only the gifts to the real fund when staff search for it", () => {
    renderHub();
    vi.useFakeTimers();
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search contributions" }),
      { target: { value: "general fund" } },
    );
    act(() => {
      vi.advanceTimersByTime(300);
    });

    expect(screen.getByText("General Giver")).toBeTruthy();
    expect(screen.queryByText("Worker Giver")).toBeNull();
  });
});

describe("the contribution detail sheet", () => {
  function renderSheet(...targets: Target[]) {
    const [gift] = gifts;
    assert.isDefined(gift);

    render(
      <QueryProvider>
        <ContributionDetailSheet
          contribution={gift}
          onClose={vi.fn<() => void>()}
          designations={designationsOf(...targets)}
        />
      </QueryProvider>,
    );
  }

  const lineOf = (name: string) => {
    const line = screen.getByText(name).closest("li");
    assert.isNotNull(line);

    return line;
  };

  it("names the worker line by its worker and gives it no fund type", () => {
    renderSheet(
      { fund: "fund-general", amount: 5000 },
      { worker: "worker-kofi", amount: 3000 },
      { worker: "worker-unnamed", amount: 2000 },
    );

    expect(lineOf("General Fund").textContent).toBe(
      "General FundUnrestricted fund$50.00",
    );
    expect(lineOf("Kofi Mensah").textContent).toBe("Kofi Mensah$30.00");
    expect(lineOf("Unnamed missionary").textContent).toBe(
      "Unnamed missionary$20.00",
    );
  });

  it("types an organization fund by its restriction and keeps the other fund types", () => {
    renderSheet(
      { fund: "fund-building", amount: 1000 },
      { fund: "fund-general", amount: 1000 },
      { fund: "fund-kofi", amount: 1000 },
      { fund: "fund-well", amount: 1000 },
      { fund: "fund-winter", amount: 1000 },
    );

    for (const [name, type] of [
      ["Building Fund", "Purpose-restricted fund"],
      ["General Fund", "Unrestricted fund"],
      ["Kofi Mensah Support", "Missionary fund"],
      ["Village Well", "Project fund"],
      ["Winter Appeal", "Campaign"],
    ] as const) {
      expect(within(lineOf(name)).getByText(type)).toBeTruthy();
    }

    expect(screen.queryByText("General fund")).toBeNull();
  });

  it("keeps today's type for an answer that does not state the restriction", () => {
    const [gift] = gifts;
    assert.isDefined(gift);
    const set = designationsOf({ fund: "fund-building", amount: 1000 });

    render(
      <QueryProvider>
        <ContributionDetailSheet
          contribution={gift}
          onClose={vi.fn<() => void>()}
          designations={{
            ...set,
            lines: set.lines.map(
              ({ restrictionClass: _unstated, ...line }) => line,
            ),
          }}
        />
      </QueryProvider>,
    );

    expect(
      within(lineOf("Building Fund")).getByText("General fund"),
    ).toBeTruthy();
  });
});

describe("a contribution action's summary", () => {
  it("names the worker as the designation of a gift to a worker", async () => {
    const donationId = "00000000-0000-4000-8000-0000000000f1";
    const base = fullContributionDetail(donationId);

    const designations = designationsOf({
      worker: "worker-kofi",
      amount: 25_000,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          requestId: "req-purpose",
          contribution: {
            ...base,
            designations,
            shared: {
              ...base.shared,
              designationSummary:
                summarizeContributionDesignationSet(designations),
            },
            actionAvailability: [
              {
                actionType: "refund",
                available: true,
                blockedReason: null,
                nextStep: null,
                riskLevel: "high",
              },
            ],
          },
        }),
      ),
    );

    render(
      <QueryProvider>
        <ContributionOperationShell
          open
          onClose={vi.fn<() => void>()}
          operation={OPERATION_DEFINITIONS.refund}
          donationId={donationId}
          sourceSurface="contribution_hub"
        />
      </QueryProvider>,
    );

    const label = await screen.findByText("Designation");
    expect(label.nextElementSibling?.textContent).toBe("Kofi Mensah");
  });
});

describe("a CRM record's giving history", () => {
  it("names a gift to a worker by the worker, apart from a real General Fund", () => {
    const crmGift = (id: string, amount: number, ...targets: Target[]) =>
      buildCrmGiftHistoryRow({
        donation: {
          id,
          donor_id: "donor-1",
          missionary_id: null,
          fund_id: null,
          amount,
          currency: "usd",
          status: "completed",
          gift_date: "2026-10-25",
          refund_amount: 0,
          refunded_at: null,
          created_at: "2026-10-25T10:31:00.000Z",
          updated_at: "2026-10-25T10:31:00.000Z",
        },
        donor: { id: "donor-1", name: "Ada Giver", email: null },
        fund: null,
        missionary: null,
        stagedGift: null,
        designationSet: designationsOf(...targets),
      });

    render(
      <GiftHistoryRows
        giftRows={[
          crmGift("gift-general", 6000, { fund: "fund-general", amount: 6000 }),
          crmGift("gift-worker", 4000, { worker: "worker-kofi", amount: 4000 }),
        ]}
        onOpenGift={vi.fn<() => void>()}
        onPinRowAction={vi.fn<() => void>()}
        onRunOperation={vi.fn<() => void>()}
        tablePreferences={undefined}
        viewSettings={{
          columns: { designation: true, statusLine: true },
          filtersSort: {
            sortField: "giftDate",
            sortDirection: "desc",
            paymentStatus: "all",
            issue: "all",
          },
        }}
      />,
    );

    const openButtons = screen.getAllByRole("button", {
      name: /^Open gift detail/,
    });

    expect(openButtons.map((button) => button.ariaLabel)).toEqual([
      "Open gift detail for $60.00 to General Fund",
      "Open gift detail for $40.00 to Kofi Mensah",
    ]);
  });
});
