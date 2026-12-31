// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import Layout from "../../../../../apps/admin/app/(app)/crm/layout";
import Drawer from "../../../../../apps/admin/app/(app)/crm/@drawer/default";

test("the shared CRM layout has five lists, Notes, Relationships and a parallel drawer slot", () => {
  render(<Layout drawer={<span>Drawer content</span>}>Page content</Layout>);
  const nav = within(screen.getByRole("navigation", { name: "CRM lists" }));

  for (const path of [
    "",
    "/people",
    "/churches",
    "/organizations",
    "/households",
    "/notes",
    "/relationships",
  ]) {
    expect(
      nav
        .getAllByRole("link")
        .some((link) => link.getAttribute("href") === `/crm${path}`),
    ).toBe(true);
  }

  expect(screen.getByText("Drawer content")).toBeTruthy();
  expect(screen.getByText("Page content")).toBeTruthy();
  expect(Drawer()).toBeNull();
});
