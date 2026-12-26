// @vitest-environment jsdom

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
    expect(
      screen.getByText(
        /Different donors giving to each fund.*highest net giving first.*Nov 1, 2026 – Nov 11, 2026/,
      ),
    ).toBeTruthy();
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

describe("FR-75 (c): a long fund name stays inside its own band of the chart", () => {
  const LONG_NAME =
    "The Very Long Named Fund for Rural Community Health, Clean Water, Schooling and Emergency Relief in the Northern Highlands (2026 appeal)";

  const LINE_HEIGHT = 12;
  const CHART_HEIGHT = 288;

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function measure(this: HTMLElement) {
        if (this.classList.contains("recharts-responsive-container")) {
          return new DOMRect(0, 0, 320, CHART_HEIGHT);
        }

        return this.id === "recharts_measurement_span"
          ? new DOMRect(0, 0, (this.textContent ?? "").length * 6, LINE_HEIGHT)
          : new DOMRect();
      },
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.querySelector("#recharts_measurement_span")?.remove();
  });

  async function axisLabels(count: number) {
    window.innerWidth = 390;
    render(
      <ReportsCharts
        giving={Array.from({ length: count }, (_, index) => ({
          label: `${index + 1}. ${LONG_NAME}`,
          amount: 1000 - index,
        }))}
        donors={Array.from({ length: count }, (_, index) => ({
          label: `${index + 1}. ${LONG_NAME}`,
          donors: 100 - index,
        }))}
        coverage={`All ${count} funds.`}
        isEmpty={false}
        period="All time"
      />,
    );

    const labels = async (title: string) => {
      const chart = await screen.findByRole(
        "application",
        { name: title },
        { timeout: 10_000 },
      );

      return [
        ...chart.querySelectorAll(
          ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value",
        ),
      ].map((label) =>
        [...label.querySelectorAll("tspan")].map((line) => line.textContent),
      );
    };

    const giving = await labels("Giving by fund");

    fireEvent.click(screen.getByRole("button", { name: "Donors" }));

    return [giving, await labels("Donors by fund")];
  }

  it.each([1, 3, 8])(
    "shortens each of %i long names to fit its bar, with an ellipsis, so none is cut off at the top or runs into the next",
    async (count) => {
      for (const labels of await axisLabels(count)) {
        expect(labels.length).toBeGreaterThan(0);

        for (const [index, lines] of labels.entries()) {
          expect(lines.length * LINE_HEIGHT).toBeLessThanOrEqual(
            (CHART_HEIGHT - 40) / count,
          );
          expect(lines.join(" ")).toMatch(
            new RegExp(`^${index + 1}\\. The Very Long.*…$`),
          );
        }
      }
    },
  );

  it("titles each label with its full name, whether it is 60 characters long or too long to show", async () => {
    const name = "Rural Community Health and Clean Water in the North Highland";
    expect(name).toHaveLength(60);
    window.innerWidth = 390;
    render(
      <ReportsCharts
        giving={[
          { label: name, amount: 1000 },
          { label: LONG_NAME, amount: 500 },
        ]}
        donors={[
          { label: name, donors: 12 },
          { label: LONG_NAME, donors: 5 },
        ]}
        coverage="All 2 funds."
        isEmpty={false}
        period="All time"
      />,
    );

    const expectFullNames = async (chartTitle: string) => {
      const chart = await screen.findByRole(
        "application",
        { name: chartTitle },
        { timeout: 10_000 },
      );

      const shownBeside = (fullName: string) => {
        const image = within(chart).getByText(fullName, {
          selector: "title",
        }).parentElement;

        expect(image?.getAttribute("role")).toBe("img");

        return image?.querySelector("text")?.textContent;
      };

      expect(shownBeside(name)).toMatch(/^Rural Community/);
      expect(shownBeside(LONG_NAME)).toMatch(/^The Very Long.*…$/);
    };

    await expectFullNames("Giving by fund");
    fireEvent.click(screen.getByRole("button", { name: "Donors" }));
    await expectFullNames("Donors by fund");
  });

  it("keeps a name that fits whole", async () => {
    await renderAt(390);

    const chart = await screen.findByRole(
      "application",
      { name: "Giving by fund" },
      { timeout: 10_000 },
    );

    expect(chart.textContent).toContain("General Fund");
    expect(chart.textContent).not.toContain("…");
  });
});
