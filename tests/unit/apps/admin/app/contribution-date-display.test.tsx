// @vitest-environment jsdom

import {
  dataGridFeatures,
  useTable,
} from "@asym/ui/components/data-grid-panel";
import { QueryProvider } from "@asym/database/providers";
import { flexRender } from "@asym/ui/components/shadcn/data-table/tanstack";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildContributionGridRow } from "../../../../../packages/api/src/admin/contributions/model";
import { shownGiver } from "../../../packages/api/admin/contribution-giver-fixture";

import type { ContributionGridRow as Contribution } from "@asym/api/admin/contributions/types";

// The mobile card is the ReUI grid's real mobile list (DataGridPanel
// renderMobileRow below the md breakpoint); the desktop column is exercised
// separately without responsive shell/viewport concerns.
function stubViewport(width: number) {
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: width < 768 && query.includes("max-width"),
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

const { getContributionColumns } =
  await import("../../../../../apps/admin/app/(app)/contributions/columns");

const { ContributionDetailSheet } =
  await import("../../../../../apps/admin/app/(app)/contributions/contribution-detail-sheet");

const { ContributionsMainBody } =
  await import("../../../../../apps/admin/app/(app)/contributions/main-body");

function contribution(giftDate: string): Contribution {
  return buildContributionGridRow({
    giver: shownGiver(),
    donation: {
      id: "00000000-0000-4000-8000-000000000003",
      donor_id: null,
      missionary_id: null,
      fund_id: null,
      amount: 2500,
      currency: "USD",
      status: "completed",
      donation_type: "one_time",
      payment_method: "cash",
      is_recurring: false,
      recurring_interval: null,
      notes: null,
      stripe_payment_intent_id: null,
      gift_date: giftDate,
      campaign_id: null,
      pledge_id: null,
      processed_at: null,
      completed_at: null,
      failed_at: null,
      error_code: null,
      error_message: null,
      stripe_charge_id: null,
      refunded_at: null,
      refund_amount: 0,
      source: "in_person",
      created_at: "2026-10-03T00:30:00.000Z",
      updated_at: "2026-10-03T00:30:00.000Z",
    },
    donor: null,
    profile: null,
    fund: null,
    missionary: null,
  });
}

function DateColumn({ row }: { row: Contribution }) {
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
    .find((entry) => entry.column.id === "date");

  if (!cell) {
    throw new Error("Actual contribution date column was not found");
  }

  return <>{flexRender(cell.column.columnDef.cell, cell.getContext())}</>;
}

const surfaces = ["detail sheet", "mobile card", "desktop column"] as const;

type Surface = (typeof surfaces)[number];

function show(surface: Surface, row: Contribution) {
  if (surface === "detail sheet") {
    return render(
      <QueryProvider>
        <ContributionDetailSheet
          contribution={row}
          onClose={vi.fn<() => void>()}
        />
      </QueryProvider>,
    );
  }

  if (surface === "mobile card") {
    stubViewport(390);

    return render(
      <ContributionsMainBody
        data={[row]}
        isLoading={false}
        onSelectContribution={vi.fn<() => void>()}
      />,
    );
  }

  return render(<DateColumn row={row} />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each(surfaces)("contribution calendar date in the %s", (surface) => {
  it("displays the actual API gift_date without shifting the calendar day", async () => {
    const row = contribution("2026-10-03");
    show(surface, row);
    await screen.findByText(
      surface === "detail sheet" ? "Sat, Oct 3, 2026" : "Oct 3, 2026",
    );
    expect(row.shared.giftDate).toBe("2026-10-03");
    expect(row.date).toBe("2026-10-03");
  });

  it("a gift without a date says so, and never prints the day its record was created (FR-77)", async () => {
    const row = contribution("");
    show(surface, row);
    const date = await screen.findByText("No gift date yet");
    expect(date.parentElement?.textContent).not.toMatch(/Oct [23], 2026/);
    expect(row.date).toBe("");
  });

  it("preserves the visitor's calendar projection of a gift date stored as an instant", async () => {
    const row = contribution("2026-10-03T00:30:00.000Z");
    // At 00:30 UTC, a zone more than 30 minutes west is still October 2.
    // Select the known calendar texts without calling the formatter under test.
    const previousDay = new Date(row.date).getTimezoneOffset() > 30;
    show(surface, row);

    const longDate = previousDay ? "Fri, Oct 2, 2026" : "Sat, Oct 3, 2026";
    const shortDate = previousDay ? "Oct 2, 2026" : "Oct 3, 2026";
    const text = surface === "detail sheet" ? longDate : shortDate;

    await screen.findByText(text);
    expect(row.date).toBe("2026-10-03T00:30:00.000Z");
  });
});

describe.each(["mobile card", "desktop column"] as const)(
  "contribution instant hydration in the %s",
  (surface) => {
    it("hydrates a stable UTC snapshot before applying the visitor's instant date", async () => {
      const row = contribution("2026-10-03T00:30:00.000Z");
      stubViewport(surface === "desktop column" ? 1024 : 390);

      const element =
        surface === "desktop column" ? (
          <DateColumn row={row} />
        ) : (
          <ContributionsMainBody
            data={[row]}
            isLoading={false}
            onSelectContribution={vi.fn<() => void>()}
          />
        );

      const html = renderToString(element);
      expect(html).toContain("Oct 3, 2026");
      const container = document.createElement("div");
      container.innerHTML = html;
      document.body.append(container);
      const recoverableErrors: string[] = [];
      let root: ReturnType<typeof hydrateRoot> | undefined;

      try {
        await act(async () => {
          root = hydrateRoot(container, element, {
            onRecoverableError: (error) => {
              recoverableErrors.push(String(error));
            },
          });
        });
        await waitFor(() => {
          const previousDay = new Date(row.date).getTimezoneOffset() > 30;
          expect(
            within(container).getByText(
              previousDay ? "Oct 2, 2026" : "Oct 3, 2026",
            ),
          ).toBeTruthy();
        });
        expect(recoverableErrors).toEqual([]);
      } finally {
        await act(async () => root?.unmount());
        container.remove();
      }
    });
  },
);
