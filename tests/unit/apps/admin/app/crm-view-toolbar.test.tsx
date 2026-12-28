// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

afterEach(cleanup);

test("announces the selected CRM view and preserves single selection", async () => {
  const { CrmViewToolbar } =
    await import("../../../../../apps/admin/app/(app)/crm/page-client");

  const setView = vi.fn<() => void>();

  const { rerender } = render(
    <CrmViewToolbar view="table" setView={setView} />,
  );

  const table = screen.getByRole("button", { name: "Show CRM table view" });

  const kanban = screen.getByRole("button", {
    name: "Show CRM kanban board by status",
  });

  expect(table.getAttribute("aria-pressed")).toBe("true");
  expect(kanban.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(kanban);
  expect(setView).toHaveBeenCalledWith("kanban");
  rerender(<CrmViewToolbar view="kanban" setView={setView} />);
  expect(kanban.getAttribute("aria-pressed")).toBe("true");
  setView.mockClear();
  fireEvent.click(kanban);
  expect(setView).not.toHaveBeenCalled();
  expect(
    screen.getByRole("link", { name: "Relationships" }).getAttribute("href"),
  ).toBe("/crm/relationships");
  expect(screen.getByRole("link", { name: "Notes" }).getAttribute("href")).toBe(
    "/crm/notes",
  );
});

test("labels both CRM views before hover or focus", async () => {
  const { CrmViewToolbar } =
    await import("../../../../../apps/admin/app/(app)/crm/page-client");

  render(<CrmViewToolbar view="table" setView={vi.fn<() => void>()} />);
  const views = within(screen.getByRole("group", { name: "CRM view" }));
  expect(views.getByRole("button", { pressed: true }).textContent).toBe(
    "Table",
  );
  expect(views.getByRole("button", { pressed: false }).textContent).toBe(
    "Board by status",
  );
});
