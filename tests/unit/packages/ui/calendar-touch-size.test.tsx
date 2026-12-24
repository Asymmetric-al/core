// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it } from "vitest";

import { Calendar } from "@asym/ui/components/shadcn/calendar";

afterEach(cleanup);

describe("Calendar size", () => {
  it.each([
    ["default", "w-fit", true],
    ["touch", "w-full", false],
  ] as const)("lays out the %s size", (size, width, square) => {
    const { container } = render(
      <Calendar mode="single" month={new Date(2026, 0, 1)} size={size} />,
    );

    const root = container.querySelector('[data-slot="calendar"]');
    const cell = screen.getAllByRole("gridcell")[0];

    expect(root?.classList.contains(width)).toBe(true);
    expect(root?.classList.contains("**:data-day:h-11")).toBe(!square);
    expect(cell?.classList.contains("aspect-square")).toBe(square);
  });
});
