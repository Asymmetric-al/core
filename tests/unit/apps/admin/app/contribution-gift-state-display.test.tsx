// @vitest-environment jsdom

import { QueryProvider } from "@asym/database/providers";
import {
  dataGridFeatures,
  useTable,
} from "@asym/ui/components/data-grid-panel";
import { flexRender } from "@asym/ui/components/shadcn/data-table/tanstack";
import { cleanup, render, within } from "@testing-library/react";
import { Fragment } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  giftWithState,
  IMPORTED,
  POSTED,
  READY,
  WAITING,
} from "./gift-state-fixture";
import type { GiftStateFacts } from "./gift-state-fixture";
import { getContributionColumns } from "../../../../../apps/admin/app/(app)/contributions/columns";
import { ContributionDetailSheet } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-sheet";
import { contributionStatusOptions } from "../../../../../apps/admin/app/(app)/contributions/data";
import { summarizeContributions } from "../../../../../apps/admin/app/(app)/contributions/hub-model";
import { ContributionsMainBody } from "../../../../../apps/admin/app/(app)/contributions/main-body";
import {
  getHubPaymentStatusFacetValues,
  matchesHubPaymentStatusSelection,
} from "../../../../../apps/admin/app/(app)/contributions/shared-filters";

import type { ContributionGridRow } from "@asym/api/admin/contributions/types";

function stubPhone() {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: query.includes("max-width"),
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}

const LIST_COLUMNS = new Set([
  "donorName",
  "amount",
  "date",
  "status",
  "receiptStatus",
]);

function ListRow({ row }: { row: ContributionGridRow }) {
  const table = useTable({
    features: dataGridFeatures,
    data: [row],
    columns: getContributionColumns({
      onViewContribution: vi.fn<() => void>(),
    }),
  });

  return (
    <div>
      {table
        .getRowModel()
        .rows[0]?.getAllCells()
        .filter((cell) => LIST_COLUMNS.has(cell.column.id))
        .map((cell) => (
          <Fragment key={cell.id}>
            {flexRender(cell.column.columnDef.cell, cell.getContext())}
          </Fragment>
        ))}
    </div>
  );
}

function RowMenu({ row }: { row: ContributionGridRow }) {
  const table = useTable({
    features: dataGridFeatures,
    data: [row],
    columns: getContributionColumns({
      onViewContribution: vi.fn<() => void>(),
    }),
  });

  const cell = table
    .getRowModel()
    .rows[0]?.getAllCells()
    .find((entry) => entry.column.id === "actions");

  return cell ? (
    <>{flexRender(cell.column.columnDef.cell, cell.getContext())}</>
  ) : null;
}

const SURFACES = ["list row", "phone card", "gift sheet"] as const;

type Surface = (typeof SURFACES)[number];

function show(surface: Surface, facts: GiftStateFacts) {
  const row = giftWithState(facts);

  if (surface === "list row") {
    return render(<ListRow row={row} />).container;
  }

  if (surface === "phone card") {
    stubPhone();

    const view = render(
      <ContributionsMainBody
        data={[row]}
        isLoading={false}
        onSelectContribution={vi.fn<() => void>()}
      />,
    );

    const card = view
      .getAllByText("General Fund")
      .map((node) => node.closest<HTMLElement>("[data-slot=item]"))
      .find(Boolean);

    if (!card) {
      throw new Error("The phone card was not rendered");
    }

    return card;
  }

  render(
    <QueryProvider>
      <ContributionDetailSheet
        contribution={row}
        onClose={vi.fn<() => void>()}
      />
    </QueryProvider>,
  );

  return document.body;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each(SURFACES)("a gift's state on the %s (FR-68)", (surface) => {
  it.each([
    ["Needs review", WAITING],
    ["Ready to post", READY],
  ])("a paid gift says %s, never Completed", (label, facts) => {
    const view = within(show(surface, facts));

    expect(view.getAllByText(label).length).toBeGreaterThan(0);
    expect(view.queryByText("Completed")).toBeNull();
  });

  it.each([
    ["Completed", POSTED],
    ["Refunded", { ...WAITING, refunded: 5000 }],
    ["Reversed", { staged: "voided" }],
    ["Reversed", { ...POSTED, amount: 0 }],
    ["Completed", { ...WAITING, intakeFormat: null }],
  ])("%s wins where it is the truth", (label, facts) => {
    const view = within(show(surface, facts));

    expect(view.getAllByText(label).length).toBeGreaterThan(0);
  });

  it.each([
    ["Not yet", WAITING],
    ["Not due", { staged: "voided" }],
    ["Not due", { staged: "refunded", refunded: 5000 }],
  ])("the receipt reads %s, never Queued", (label, facts) => {
    const view = within(show(surface, facts));

    expect(view.getByText(label)).toBeTruthy();
    expect(view.queryByText("Queued")).toBeNull();
  });

  it("a posted gift with no answer about its receipt says Unavailable, never Queued, Not yet or Not due", () => {
    const view = within(show(surface, POSTED));

    expect(view.getAllByText("Unavailable").length).toBeGreaterThan(0);
    expect(view.queryByText(/^(?:Queued|Not yet|Not due|Sent)$/)).toBeNull();
  });

  it("a date nobody established is not printed as the gift's date (FR-77)", () => {
    const view = within(show(surface, WAITING));

    expect(view.getByText("No gift date yet")).toBeTruthy();
    expect(view.getByText(/^Started .*Dec 22, 2026$/)).toBeTruthy();
    expect(view.queryByText(/^(?:\w+, )?Dec 22, 2026$/)).toBeNull();
  });

  it("an established date is printed as before (FR-77)", () => {
    const view = within(show(surface, POSTED));

    expect(view.getByText(/^(?:\w+, )?Dec 22, 2026$/)).toBeTruthy();
    expect(view.queryByText("No gift date yet")).toBeNull();
  });

  it.each([
    [
      "Dispute open · $40.00 held",
      { state: "open" as const, amountCents: 4000, currencyCode: "USD" },
    ],
    [
      "Dispute lost · $40.00",
      { state: "lost" as const, amountCents: 4000, currencyCode: "USD" },
    ],
  ])("names a dispute beside the state: %s (FR-116)", (label, dispute) => {
    const view = within(show(surface, { ...POSTED, dispute }));

    expect(view.getByText(label)).toBeTruthy();
    expect(view.getByText("Completed")).toBeTruthy();
  });

  it("says how much of a dispute is above the gift", () => {
    const view = within(
      show(surface, {
        ...POSTED,
        dispute: {
          state: "open",
          amountCents: 6300,
          disputedCents: 10_300,
          currencyCode: "USD",
        },
      }),
    );

    expect(view.getByText("Dispute open · $63.00 held")).toBeTruthy();
    expect(
      view.getByText(
        "$103.00 disputed, $63.00 of it from this gift. The remaining $40.00 exceeded the gift balance when each dispute opened.",
      ),
    ).toBeTruthy();
  });

  it("says nothing about disputes when the server sent none", () => {
    const view = within(show(surface, POSTED));

    expect(view.queryByText(/dispute/i)).toBeNull();
  });

  it("says that an imported gift was recorded outside Asym, once", () => {
    const view = within(show(surface, IMPORTED));

    expect(view.getAllByText("Recorded outside Asym")).toHaveLength(1);
    expect(view.getByText("No receipt from Asym")).toBeTruthy();
    expect(view.getByText("Completed")).toBeTruthy();
    expect(view.queryByText("Not yet")).toBeNull();
  });

  it.each([POSTED, WAITING])(
    "says nothing of the kind for a gift that came through Asym",
    (facts) => {
      const view = within(show(surface, facts));

      expect(view.queryByText(/outside Asym|receipt from Asym/)).toBeNull();
    },
  );

  it("keeps an anonymous giver withheld beside the new facts", () => {
    const shown = show(surface, {
      ...WAITING,
      dispute: { state: "open", amountCents: 4000, currencyCode: "USD" },
      giver: { isAnonymous: true, withheld: true },
    });

    expect(shown.textContent).toMatch(/Anonymous/);
    expect(shown.textContent).toMatch(/Dispute open/);
    expect(shown.textContent).not.toMatch(/Ada|ada@/);
  });
});

describe("the gift sheet's posting facts (FR-68)", () => {
  it("names the field Posting, not Import review", () => {
    const view = within(show("gift sheet", WAITING));

    expect(view.getByText("Posting")).toBeTruthy();
    expect(view.queryByText("Import review")).toBeNull();
  });

  it.each([
    ["awaiting_review", "Waiting for a finance review"],
    ["held", "Held for a check"],
    ["brand_new_code", "Needs a review"],
    ["Ask the donor about the memo", "Ask the donor about the memo"],
  ])("prints the reason %s as words", (reason, label) => {
    const view = within(show("gift sheet", { ...WAITING, reason }));

    expect(view.getByText("Review reason")).toBeTruthy();
    expect(view.getByText(label)).toBeTruthy();
    expect(view.queryByText(/_/)).toBeNull();
  });

  it.each([
    ["posted", { ...POSTED, reason: "awaiting_review" }],
    [
      "closed by a lost dispute",
      {
        staged: "voided",
        reason:
          "Full amount reversed by a lost payment dispute before posting.",
      },
    ],
  ])("shows no review reason once the gift is %s", (_state, facts) => {
    const view = within(show("gift sheet", facts));

    expect(view.queryByText("Review reason")).toBeNull();
    expect(view.queryByText(/dispute|awaiting/i)).toBeNull();
  });
});

const EVERY_STATE: [string, GiftStateFacts][] = [
  ["Needs review", WAITING],
  ["Needs review", { staged: "received" }],
  ["Ready to post", READY],
  ["Completed", POSTED],
  ["Completed", { intakeFormat: null }],
  ["Completed", { ...WAITING, intakeFormat: null }],
  ["Pending", { payment: "pending", intakeFormat: null }],
  ["Processing", { payment: "processing" }],
  ["Failed", { payment: "failed" }],
  ["Refunded", { ...POSTED, amount: 0, refunded: 5000 }],
  ["Refunded", { staged: "refunded", refunded: 5000 }],
  ["Reversed", { staged: "voided" }],
  ["Reversed", { ...POSTED, amount: 0 }],
];

describe("the Status filter (FR-68)", () => {
  it.each(EVERY_STATE)(
    "a gift matches exactly one option: %s %o",
    (label, facts) => {
      const row = giftWithState(facts);

      expect(
        contributionStatusOptions
          .filter((option) =>
            matchesHubPaymentStatusSelection(row, [option.value]),
          )
          .map((option) => option.label),
      ).toEqual([label]);

      const facets = getHubPaymentStatusFacetValues(row);

      expect(
        contributionStatusOptions
          .filter((option) => facets.includes(option.value))
          .map((option) => option.label),
      ).toEqual([label]);
    },
  );
});

describe("the hub totals say what the organization's books say (FR-68)", () => {
  it("a paid gift that waits for review is pending money (red: Received $100)", () => {
    const summary = summarizeContributions([
      giftWithState(POSTED),
      giftWithState(WAITING),
    ]);

    expect(summary.received).toEqual([{ currencyCode: "USD", cents: 5000 }]);
    expect(summary.receivedCount).toBe(1);
    expect(summary.pending).toEqual([{ currencyCode: "USD", cents: 5000 }]);
    expect(summary.pendingCount).toBe(1);
    expect(summary.average).toEqual([{ currencyCode: "USD", cents: 5000 }]);
  });

  it("a gift closed before posting, a failed one and one lost after posting count nowhere", () => {
    const summary = summarizeContributions([
      giftWithState({ staged: "voided" }),
      giftWithState({ staged: "refunded", refunded: 5000 }),
      giftWithState({ staged: "refunded" }),
      giftWithState({ payment: "failed" }),
      giftWithState({ ...POSTED, amount: 0 }),
    ]);

    expect(summary.received).toEqual([]);
    expect(summary.pending).toEqual([]);
  });

  it("the Pending card says what it counts", () => {
    stubPhone();

    const view = render(
      <ContributionsMainBody
        data={[giftWithState(WAITING)]}
        isLoading={false}
        onSelectContribution={vi.fn<() => void>()}
      />,
    );

    expect(
      view.getByText("1 gift pending, processing or waiting for review"),
    ).toBeTruthy();
    expect(view.getByText("0 completed")).toBeTruthy();
  });
});

describe("the row menu names its gift by the same date", () => {
  it.each([
    [WAITING, "No gift date yet, started Dec 22, 2026"],
    [POSTED, "on Dec 22, 2026"],
  ])("%o", (facts, words) => {
    const table = render(<RowMenu row={giftWithState(facts)} />);

    expect(
      table.getByRole("button").getAttribute("aria-label")?.toLowerCase(),
    ).toContain(words.toLowerCase());
  });
});
