// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import React, { useState } from "react";
import { assert, afterEach, expect, test } from "vitest";

import { FilterBar } from "../../../../packages/ui/components/primitives/filter-bar";

afterEach(cleanup);

function Harness({
  inputRef,
}: {
  inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState(["Type: Call", "Priority: High"]);

  return (
    <FilterBar
      search={{
        value: search,
        onChange: setSearch,
        label: "Search tasks",
        inputRef,
      }}
      activeFilters={filters.map((label) => ({
        label,
        onRemove: () =>
          setFilters((current) => current.filter((item) => item !== label)),
      }))}
      onReset={() => {
        setFilters([]);
        setSearch("");
      }}
    />
  );
}

// Removing a chip removes the focused button; focus must land on the next
// chip's remove control, or on the search field when none remain.
test("keeps keyboard focus in the filter bar when chips are removed", () => {
  render(<Harness />);

  const first = screen.getByRole("button", {
    name: "Remove Type: Call filter",
  });

  act(() => first.focus());
  fireEvent.click(first);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Remove Priority: High filter" }),
  );

  const focused = document.activeElement;
  assert.instanceOf(focused, HTMLElement);
  fireEvent.click(focused);
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Search tasks" }),
  );
});

test("moves focus to the search field after Reset filters", () => {
  const inputRef = React.createRef<HTMLInputElement>();
  render(<Harness inputRef={inputRef} />);
  expect(inputRef.current).toBe(
    screen.getByRole("textbox", { name: "Search tasks" }),
  );
  const reset = screen.getByRole("button", { name: "Reset filters" });
  expect(reset.textContent).toBe("Reset filters");
  act(() => reset.focus());
  fireEvent.click(reset);
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Search tasks" }),
  );
});
