// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, assert, expect, test, vi } from "vitest";

afterEach(cleanup);

test("announces active domain filters while preserving toggle, reset, and search callbacks", async () => {
  const { CrmRelationshipsFilters } =
    await import("../../../../../apps/admin/app/(app)/crm/relationships/page-client");

  const onDomainToggle = vi.fn<() => void>();
  const clearDomains = vi.fn<() => void>();
  const onSearchChange = vi.fn<() => void>();
  render(
    <CrmRelationshipsFilters
      search=""
      domains={[]}
      onDomainToggle={onDomainToggle}
      clearDomains={clearDomains}
      onSearchChange={onSearchChange}
    />,
  );
  const all = screen.getByRole("button", { name: "All" });
  expect(all.getAttribute("aria-pressed")).toBe("true");

  const domain = screen.getAllByRole("button").find((button) => button !== all);
  assert.isDefined(domain);

  expect(domain.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(domain);
  expect(onDomainToggle).toHaveBeenCalledOnce();
  // All is already on, so pressing it resets nothing (the next test resets
  // chosen types).
  fireEvent.click(all);
  expect(clearDomains).not.toHaveBeenCalled();
  // The shared grid search is an <input type="search"> (role "searchbox").
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search CRM relationships" }),
    { target: { value: "household" } },
  );
  expect(onSearchChange).toHaveBeenCalledWith("household");
});

test("is one shared toggle group: a single tab stop, arrow keys, and All clearing the types", async () => {
  const { CrmRelationshipsFilters } =
    await import("../../../../../apps/admin/app/(app)/crm/relationships/page-client");

  const onDomainToggle = vi.fn<() => void>();
  const clearDomains = vi.fn<() => void>();

  const filters = (domains: ("people" | "churches")[]) => (
    <CrmRelationshipsFilters
      search=""
      domains={domains}
      onDomainToggle={onDomainToggle}
      clearDomains={clearDomains}
      onSearchChange={vi.fn<() => void>()}
    />
  );

  const view = render(filters([]));
  const group = screen.getByRole("group", { name: "Relationship types" });
  expect(group.getAttribute("data-slot")).toBe("toggle-group");
  const chips = within(group).getAllByRole("button");
  expect(chips.map((chip) => chip.textContent)).toEqual([
    "All",
    "People",
    "Organizations",
    "Churches",
    "Not known",
    "Households",
    "Commitments",
  ]);
  expect(chips.filter((chip) => chip.tabIndex === 0)).toEqual([chips[0]]);
  const chip1 = chips[0];
  assert.isDefined(chip1);
  chip1.focus();
  const chip2 = chips[0];
  assert.isDefined(chip2);
  fireEvent.keyDown(chip2, { key: "ArrowRight" });
  await waitFor(() => expect(document.activeElement).toBe(chips[1]));

  // Pressing All while it is on keeps it on and changes nothing.
  const chip3 = chips[0];
  assert.isDefined(chip3);
  fireEvent.click(chip3);
  expect(clearDomains).not.toHaveBeenCalled();
  expect(onDomainToggle).not.toHaveBeenCalled();
  const chip4 = chips[1];
  assert.isDefined(chip4);
  fireEvent.click(chip4);
  expect(onDomainToggle).toHaveBeenCalledExactlyOnceWith("people");
  onDomainToggle.mockClear();
  fireEvent.click(within(group).getByRole("button", { name: "Commitments" }));
  expect(onDomainToggle).toHaveBeenCalledExactlyOnceWith("pledges");

  view.rerender(filters(["people", "churches"]));

  const pressed = () =>
    within(group)
      .getAllByRole("button")
      .filter((chip) => chip.getAttribute("aria-pressed") === "true")
      .map((chip) => chip.textContent);

  expect(pressed()).toEqual(["People", "Churches"]);
  onDomainToggle.mockClear();
  fireEvent.click(within(group).getByRole("button", { name: "Churches" }));
  expect(onDomainToggle).toHaveBeenCalledExactlyOnceWith("churches");
  fireEvent.click(within(group).getByRole("button", { name: "All" }));
  expect(clearDomains).toHaveBeenCalledOnce();
});
