// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import KnowledgeLoading from "../../../../../../apps/admin/app/(app)/support/knowledge/loading";
import KnowledgePage from "../../../../../../apps/admin/app/(app)/support/knowledge/page";

afterEach(cleanup);

test("knowledge reserves the same centered notice and action without suggesting a search", () => {
  const { rerender } = render(<KnowledgeLoading />);
  const status = screen.getByRole("status", { name: "Loading knowledge" });

  expect(status.closest('[data-slot="empty"]')).toBeTruthy();
  expect(status.querySelector('[data-slot="empty-header"]')).toBeTruthy();
  expect(status.querySelector('[data-slot="empty-content"]')).toBeTruthy();
  expect(status.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(3);

  rerender(<KnowledgePage />);
  expect(
    screen
      .getByText("Knowledge library isn’t available yet")
      .closest('[data-slot="empty-header"]'),
  ).toBeTruthy();
  expect(
    screen
      .getByRole("link", { name: "Manage canned responses" })
      .closest('[data-slot="empty-content"]'),
  ).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
});
