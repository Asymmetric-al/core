// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const source = readFileSync(
  "docs/ai/skills/design-taste-frontend/assets/charts.js",
  "utf-8",
);

const element = z.instanceof(HTMLElement);
const format = z.function({ input: [z.number()], output: z.string() });

const planRow = z.object({
  label: z.string(),
  planned: z.number(),
  spent: z.number(),
  committed: z.number().optional(),
});

const chartApi = z.object({
  Charts: z.object({
    line: z.function({
      input: [
        element,
        z.object({
          labels: z.array(z.string()),
          series: z.array(
            z.object({
              name: z.string(),
              values: z.array(z.number().nullable()),
            }),
          ),
          format,
          tickFormat: format,
        }),
      ],
    }),
    ring: z.function({
      input: [
        element,
        z.object({ value: z.number(), label: z.string(), sub: z.string() }),
      ],
    }),
    plan: z.function({
      input: [
        element,
        z.array(planRow),
        z.object({
          format,
          note: z.function({ input: [planRow], output: z.string() }),
          scale: z.enum(["row", "plan"]).optional(),
        }),
      ],
    }),
    bullet: z.function({
      input: [
        element,
        z.array(
          z.object({
            label: z.string(),
            value: z.number(),
            target: z.number(),
          }),
        ),
        z.object({ format, max: z.number().optional() }),
      ],
    }),
  }),
});

function chart() {
  const chartWindow = {};
  // Run only the reviewed asset in a synthetic DOM, without Node or network APIs.
  runInNewContext(source, {
    document,
    window: chartWindow,
    getComputedStyle: window.getComputedStyle.bind(window),
    Intl,
  });

  const api = chartApi.safeParse(chartWindow);

  if (!api.success) {
    throw new Error("Charts public API missing");
  }

  const el = document.createElement("div");
  document.body.append(el);
  Object.defineProperty(el, "clientWidth", { value: 600 });

  return { charts: api.data.Charts, el };
}

function expectLiteralText(el: Element, values: string[]) {
  for (const value of values) {
    expect(el.textContent).toContain(value);
  }

  expect(el.querySelector("img, script, iframe, foreignObject, a")).toBeNull();

  for (const child of el.querySelectorAll("*")) {
    for (const attribute of child.getAttributeNames()) {
      expect(attribute.toLowerCase().startsWith("on")).toBe(false);
    }
  }
}

afterEach(() => {
  document.body.replaceChildren();
  document.head.querySelector("#chart-legend-style")?.remove();
  vi.restoreAllMocks();
});

describe("Taste chart untrusted text rendering", () => {
  const label = '<img src=x onerror="window.chartPwned=1">';
  const value = '<svg onload="window.chartPwned=2">value</svg>';
  const name = "</b><script>window.chartPwned=3</script>";

  it("renders line tooltip labels, series names and formatter results literally", () => {
    const { charts, el } = chart();
    charts.line(el, {
      labels: ["First", label],
      series: [
        { name, values: [null, 20] },
        { name: "Other", values: [10, 30] },
      ],
      format: () => value,
      tickFormat: String,
    });
    const svg = el.querySelector("svg");
    const hit = el.querySelector("svg > rect[fill=transparent]");

    if (!svg || !hit) {
      throw new Error("Line hover target missing");
    }

    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 600,
      bottom: 220,
      width: 600,
      height: 220,
      toJSON: () => ({}),
    });
    hit.dispatchEvent(new MouseEvent("pointermove", { clientX: 600 }));
    const tip = el.querySelector(".chart-tip");

    if (!tip) {
      throw new Error("Line tooltip missing");
    }

    expectLiteralText(tip, [label, value, name]);
    expect(tip.children).toHaveLength(3);
    expect(tip.querySelectorAll("b")).toHaveLength(2);
    expect(tip.querySelector("b")?.style.fontWeight).toBe("600");
    hit.dispatchEvent(new MouseEvent("pointermove", { clientX: 0 }));
    expect(tip.children).toHaveLength(3);
    expect(tip.querySelector("b")?.textContent).toBe("–");
    expectLiteralText(el, [value, name]);
  });

  it("renders ring labels and subtitles literally while preserving the ring", () => {
    const { charts, el } = chart();
    charts.ring(el, { value: 0.72, label, sub: value });
    expectLiteralText(el, [label, value]);
    expect(el.querySelectorAll("circle")).toHaveLength(2);
    const center = el.querySelector("svg")?.nextElementSibling;
    expect(center?.children).toHaveLength(2);
    expect(center?.firstElementChild?.textContent).toBe(label);
    expect(center?.lastElementChild?.textContent).toBe(value);
    expect(el.querySelector("svg")?.getAttribute("aria-label")).toBe(
      `${label} ${value}`,
    );
  });

  it("renders plan labels, formatter values and notes literally with committed and over-plan marks", () => {
    const { charts, el } = chart();
    charts.plan(
      el,
      [
        { label, planned: 100, spent: 40, committed: 20 },
        { label: name, planned: 100, spent: 120 },
      ],
      { format: () => value, note: () => label, scale: "plan" },
    );
    expectLiteralText(el, [label, value, name]);
    const rows = el.querySelectorAll("li");
    expect(rows).toHaveLength(2);
    assert.isDefined(rows[0]);
    assert.isDefined(rows[1]);
    expect(rows[0].querySelector("b")?.textContent).toBe(value);
    const firstTrack = rows[0].querySelector("[role=img]");
    const overTrack = rows[1].querySelector("[role=img]");
    expect(firstTrack?.children).toHaveLength(2);
    expect(firstTrack?.firstElementChild?.getAttribute("style")).toContain(
      "width: 40%",
    );
    expect(overTrack?.children).toHaveLength(3);
    expect(overTrack?.getAttribute("aria-label")).toContain("over plan");
  });

  it("renders bullet labels and all formatter results literally with target marks", () => {
    const { charts, el } = chart();
    charts.bullet(
      el,
      [
        { label, value: 0.4, target: 0.25 },
        { label: name, value: 0.2, target: 0.25 },
      ],
      { format: () => value, max: 1 },
    );
    expectLiteralText(el, [label, value, name]);
    const rows = el.querySelectorAll("li");
    expect(rows).toHaveLength(2);
    assert.isDefined(rows[0]);
    assert.isDefined(rows[1]);
    expect(rows[0].children).toHaveLength(3);
    assert.isDefined(rows[0].children[1]);
    expect(rows[0].children[1].children).toHaveLength(2);
    expect(rows[0].querySelector("b")?.textContent).toBe(value);
    expect(rows[0].lastElementChild?.textContent).toBe(
      `${value} +${value} vs ${value}`,
    );
    expect(rows[1].lastElementChild?.textContent).toBe(
      `${value} −${value} vs ${value}`,
    );
  });
});
