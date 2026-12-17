// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import OrgUpdates from "../../../../../apps/admin/app/(app)/feed/org-updates/page-client";

afterEach(cleanup);

test("explains publishing once with working alternatives and no dead Publish action (D-18: WP6 part 2b retires the website ministry-updates collection and its link)", () => {
  render(<OrgUpdates />);
  expect(screen.queryByRole("button", { name: "Publish update" })).toBeNull();
  expect(screen.getByText(/publishing is not connected yet/i)).toBeTruthy();
  expect(screen.queryByText("Organization publishing unavailable")).toBeNull();
  expect(screen.queryByText(/real publishing path/)).toBeNull();
  expect(screen.queryByText("Year-End Giving Reminder")).toBeNull();
  expect(
    screen.getByRole("link", { name: "Open Moderation" }).getAttribute("href"),
  ).toBe("/feed");
  expect(
    screen.queryByRole("link", { name: "Open website ministry updates" }),
  ).toBeNull();
  expect(document.body.innerHTML).not.toContain("ministry-updates");
});
