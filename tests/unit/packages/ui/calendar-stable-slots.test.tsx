// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Calendar } from "@asym/ui/components/shadcn/calendar";

afterEach(cleanup);

function calendarParts(container: HTMLElement) {
  return {
    root: container.querySelector('[data-slot="calendar"]'),
    chevron: container.querySelector("svg"),
    weekNumber: container.querySelector("td"),
  };
}

describe("Calendar slots", () => {
  it("keeps the same calendar, chevron and week-number elements when its owner renders again", () => {
    const month = new Date(2026, 0, 1);

    const { container, rerender } = render(
      <Calendar mode="single" month={month} showWeekNumber className="a" />,
    );

    const before = calendarParts(container);

    expect(before.root).not.toBeNull();
    expect(before.chevron).not.toBeNull();
    expect(before.weekNumber).not.toBeNull();

    rerender(
      <Calendar mode="single" month={month} showWeekNumber className="b" />,
    );

    const after = calendarParts(container);

    expect(after.root).toBe(before.root);
    expect(after.chevron).toBe(before.chevron);
    expect(after.weekNumber).toBe(before.weekNumber);
  });

  it("draws the week number inside its own cell", () => {
    const { container } = render(
      <Calendar mode="single" month={new Date(2026, 0, 1)} showWeekNumber />,
    );

    const cell = container.querySelector("td");

    expect(cell?.firstElementChild?.className).toContain("size-(--cell-size)");
  });
});
