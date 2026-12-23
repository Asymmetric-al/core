// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { makeMobileContribution } from "./contribution-mobile-fixture";
import { ContributionsMainBody } from "../../../../../apps/admin/app/(app)/contributions/main-body";

// Real ReUI DataGridPanel mobile list, installed TanStack v9 engine, shared Checkbox,
// in-flow selection bar and confirmation dialog. Only browser/network seams adapted.
const rows = [
  makeMobileContribution({ isLineBasedGift: true, stagedGiftStatus: "posted" }),
  makeMobileContribution({
    isLineBasedGift: true,
    stagedGiftStatus: "posted",
    id: "00000000-0000-4000-8000-000000000002",
    donorName: "Fixture Beta",
    donorEmail: "beta@example.invalid",
    stagedGiftId: "00000000-0000-4000-8000-000000000102",
  }),
];

const fetchBatch = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));

beforeEach(() => {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches:
      query.includes("max-width") || query.includes("prefers-reduced-motion"),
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
  vi.stubGlobal("fetch", fetchBatch);
  fetchBatch.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function checkboxLabel(index: number) {
  const row = rows[index];
  assert.isDefined(row);

  return `Select contribution ${row.id} from ${row.donorName}`;
}

describe("Contribution mobile card selection", () => {
  it("selects actual rows without opening detail and sends their exact receipt identities after confirmation", async () => {
    const onOpen = vi.fn<() => void>();
    render(
      <ContributionsMainBody
        data={rows}
        isLoading={false}
        onSelectContribution={onOpen}
      />,
    );

    const first = await screen.findByRole("checkbox", {
      name: checkboxLabel(0),
    });

    const second = screen.getByRole("checkbox", {
      name: checkboxLabel(1),
    });

    expect(first.closest("button")).toBeNull();
    fireEvent.click(first);
    fireEvent.click(second);
    await waitFor(() =>
      expect(first.getAttribute("aria-checked")).toBe("true"),
    );
    expect(second.getAttribute("aria-checked")).toBe("true");
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Send receipts…",
      }),
    );

    const dialog = await screen.findByRole("alertdialog", {
      name: "Send receipts?",
    });

    expect(within(dialog).getByText(/2 selected contributions/)).toBeTruthy();
    expect(fetchBatch).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "Send receipts",
      }),
    );
    await waitFor(() => expect(fetchBatch).toHaveBeenCalledOnce());
    const call = fetchBatch.mock.calls[0];
    assert.isDefined(call);
    const [path, init] = call;
    expect(path).toBe("/api/admin/contribution-batches");
    expect(JSON.parse(z.string().parse(init?.body))).toMatchObject({
      actionType: "resend_receipt",
      records: rows.map((row) => ({
        id: row.id,
        receiptStatus: row.receiptStatus,
        stagedGiftId: row.stagedGiftId,
      })),
    });
  });

  it("keeps selection tied to the stable record ID after reordered input and leaves detail navigation independent", async () => {
    const onOpen = vi.fn<() => void>();

    const view = render(
      <ContributionsMainBody
        data={rows}
        isLoading={false}
        onSelectContribution={onOpen}
      />,
    );

    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: checkboxLabel(0),
      }),
    );
    view.rerender(
      <ContributionsMainBody
        data={[...rows].reverse()}
        isLoading={false}
        onSelectContribution={onOpen}
      />,
    );

    const first = screen.getByRole("checkbox", {
      name: checkboxLabel(0),
    });

    expect(first.getAttribute("aria-checked")).toBe("true");
    expect(
      screen
        .getByRole("checkbox", { name: checkboxLabel(1) })
        .getAttribute("aria-checked"),
    ).toBe("false");
    fireEvent.click(
      screen.getByRole("button", { name: /Fixture Alpha.*General Fund/ }),
    );
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(rows[0]);
    fireEvent.click(first);
    await waitFor(() =>
      expect(
        screen.queryByRole("toolbar", { name: "Selected record actions" }),
      ).toBeNull(),
    );
  });

  it("lines each card's status row up under the donor name", async () => {
    render(
      <ContributionsMainBody
        data={rows}
        isLoading={false}
        onSelectContribution={vi.fn<() => void>()}
      />,
    );

    const primary = await screen.findByRole("button", {
      name: /Fixture Alpha.*General Fund/,
    });

    // The donor name, fund and status row share one content column, so the
    // badge starts on the same edge as the name instead of a guessed offset.
    const column = primary.closest<HTMLElement>('[data-slot="item-content"]');
    assert.instanceOf(column, HTMLElement);
    expect(within(column).getByText("Completed")).toBeTruthy();
    expect(within(column).getByText(/One-time · Credit card/)).toBeTruthy();
    expect(column.querySelector('[data-slot="avatar"]')).toBeNull();
  });
});

describe("FR-75 (c): a gift card says what the grid's row says", () => {
  function workerGift(
    receiptState: ReturnType<typeof makeMobileContribution>["receiptState"],
  ) {
    const gift = makeMobileContribution({ receiptState });

    gift.shared.designationSummary.missionaryName = "Kofi Mensah";

    return gift;
  }

  const queued = {
    state: "queued",
    factsVersion: 2,
    receiptNumber: 41,
    reason: null,
    attemptedAt: null,
    nextAttemptAt: null,
  } as const;

  async function card(gift: ReturnType<typeof makeMobileContribution>) {
    render(
      <ContributionsMainBody
        data={[gift]}
        isLoading={false}
        onSelectContribution={vi.fn<() => void>()}
      />,
    );

    const list = await screen.findByRole("list");

    return within(list).getByRole("listitem");
  }

  it("names the worker a gift is for under its fund, so a gift to a worker does not read as a gift to the fund alone", async () => {
    const gift = await card(workerGift(queued));

    expect(within(gift).getByText("General Fund")).toBeTruthy();
    expect(within(gift).getByText("Kofi Mensah")).toBeTruthy();
  });

  it("shows the receipt's own state and version, not the coarse status", async () => {
    const gift = await card(workerGift(queued));

    expect(within(gift).getByText("Queued · v2")).toBeTruthy();
  });

  it("falls back to the coarse receipt status when the receipt's state is not known", async () => {
    const gift = await card(workerGift(null));

    expect(within(gift).getByText("Queued")).toBeTruthy();
  });

  it("gives each summary total the full row on the narrowest phones, so an amount never breaks inside the number", async () => {
    await card(workerGift(queued));

    const summary = screen.getByRole("region", { name: "Summary" });

    const columns = within(summary)
      .getByText("Received")
      .closest("[data-slot=metric-card]")?.parentElement;

    expect(summary.className).toContain("@container/gift-summary");
    expect(columns?.classList).toContain("@max-xs/gift-summary:grid-cols-1");
  });
});
