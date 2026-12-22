// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { ReportsCharts } from "../../../../../../apps/admin/app/(app)/reports/reports-charts";

const GIVING = [
  { label: "General Fund", amount: 48_250 },
  { label: "Clean Water Initiative", amount: 19_600 },
];

const DONORS = [
  { label: "General Fund", donors: 141 },
  { label: "Clean Water Initiative", donors: 74 },
];

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }),
  });
});

afterEach(cleanup);

async function renderAt(width: number) {
  window.innerWidth = width;
  await act(async () => {
    render(
      <ReportsCharts
        giving={GIVING}
        donors={DONORS}
        coverage="All 2 funds."
        isEmpty={false}
        period="Nov 1, 2026 – Nov 11, 2026"
      />,
    );
  });
}

describe("Reports charts layout", () => {
  it("describes exact values and the period without depending on the graphic", async () => {
    await renderAt(1440);
    const figures = screen.getAllByRole("figure");
    expect(figures).toHaveLength(2);

    const figure = figures[0];
    assert.isDefined(figure);

    const description = figure.getAttribute("aria-describedby");
    assert.isNotNull(description);
    const [id] = description.split(" ");
    assert.isDefined(id);
    const summary = document.querySelector(`[id="${id}"]`);

    expect(summary?.textContent).toContain("General Fund: $48,250.00");
    expect(summary?.textContent).toContain(
      "Clean Water Initiative: $19,600.00",
    );
    expect(summary?.textContent).toContain("Nov 1, 2026 – Nov 11, 2026");
    const figure1 = figures[1];
    assert.isDefined(figure1);
    expect(figure1.textContent).toContain("General Fund: 141 donors");
  });

  it("uses the shared loading and retry states without showing a chart", () => {
    const onRetry = vi.fn<() => void>();

    const view = render(
      <ReportsCharts
        giving={GIVING}
        donors={DONORS}
        coverage="All 2 funds."
        period="All time"
        isEmpty={false}
        isLoading
        onRetry={onRetry}
      />,
    );

    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
    expect(screen.queryByRole("figure")).toBeNull();
    view.rerender(
      <ReportsCharts
        giving={GIVING}
        donors={DONORS}
        coverage="All 2 funds."
        period="All time"
        isEmpty={false}
        isError
        onRetry={onRetry}
      />,
    );
    expect(screen.queryByRole("figure")).toBeNull();
    const entry = screen.getAllByRole("button", { name: "Try again" })[0];
    assert.isDefined(entry);
    fireEvent.click(entry);
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("does not graph an incomplete report as a complete comparison", () => {
    render(
      <ReportsCharts
        giving={GIVING}
        donors={DONORS}
        coverage="All 2 funds."
        period="All time"
        isEmpty={false}
        isIncomplete
      />,
    );
    expect(screen.queryByRole("figure")).toBeNull();
    expect(
      screen.getAllByText("Charts need a complete report").length,
    ).toBeGreaterThan(0);
  });

  it("omits the meaningless distinct-donor comparison when grouped by individual donor", () => {
    render(
      <ReportsCharts
        giving={GIVING}
        donors={DONORS}
        coverage="All 2 donors."
        period="All time"
        isEmpty={false}
        group={{ singular: "donor", plural: "donors", title: "Donors" }}
      />,
    );
    expect(
      screen.queryByRole("region", { name: "Donors by donor" }),
    ).toBeNull();
    expect(screen.getAllByRole("figure")).toHaveLength(1);
  });

  it("keeps both charts side by side on wide screens", async () => {
    await renderAt(1440);
    expect(screen.getByRole("region", { name: "Giving by fund" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Donors by fund" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Chart" })).toBeNull();
  });

  it("shows one switchable chart below lg, so phones do not scroll past the funds twice", async () => {
    await renderAt(390);
    const region = screen.getByRole("region", { name: "By fund" });
    expect(screen.queryByRole("region", { name: "Donors by fund" })).toBeNull();
    const giving = screen.getByRole("button", { name: "Giving" });
    const donors = screen.getByRole("button", { name: "Donors" });
    expect(giving.getAttribute("aria-pressed")).toBe("true");
    expect(region.textContent).toContain("Net giving, largest first.");
    fireEvent.click(donors);
    expect(donors.getAttribute("aria-pressed")).toBe("true");
    expect(region.textContent).toContain(
      "Different donors giving to each fund",
    );
  });
});

describe("Reports chart keyboard stops", () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function measure(this: HTMLElement) {
        return this.classList.contains("recharts-responsive-container")
          ? new DOMRect(0, 0, 600, 288)
          : new DOMRect();
      },
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names each chart's keyboard stop with its own title on wide screens", async () => {
    await renderAt(1440);

    for (const title of ["Giving by fund", "Donors by fund"]) {
      const chart = await screen.findByRole(
        "application",
        { name: title },
        { timeout: 10_000 },
      );

      expect(chart.tagName.toLowerCase()).toBe("svg");
      expect(chart.getAttribute("tabindex")).toBe("0");
      expect(screen.getByRole("region", { name: title }).contains(chart)).toBe(
        true,
      );
    }

    expect(screen.getAllByRole("application")).toHaveLength(2);
  });

  it("names the switchable chart for the series it shows below lg", async () => {
    await renderAt(390);

    await expect(
      screen.findByRole(
        "application",
        { name: "Giving by fund" },
        { timeout: 10_000 },
      ),
    ).resolves.toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Donors" }));
    await expect(
      screen.findByRole(
        "application",
        { name: "Donors by fund" },
        { timeout: 10_000 },
      ),
    ).resolves.toBeTruthy();
  });
});
