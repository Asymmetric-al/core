/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

// eslint-disable-next-line no-restricted-imports -- AL-2675: exercise the donor app's own refusal page.
import NoAccessPage from "../../../../apps/donor/app/no-access/page";

afterEach(() => cleanup());

/**
 * WP2b, AL-2675 (council round 1 on slice B, minor). The donor portal sends a
 * person it refuses here: a non-donor, or a donor with live memberships in two
 * tenants, whom the portal refuses until WP3 resolves its host. A link back to
 * `/donor-dashboard` would send them straight back here. The public home page
 * was the other way out until WP7 part 4a took the sample pages down.
 *
 * Council round 2, BR8: the other way out, "Switch account", was a link to
 * `/login`, which sends a signed-in person straight on and so led back here.
 * It is now a button that signs out first, as in the other two apps
 * (tests/unit/apps/no-access-switch-account.test.tsx proves it signs out).
 */
it("offers a way out that does not lead back to the portal that refused the person", () => {
  render(<NoAccessPage />);

  expect(screen.getByRole("heading", { name: "No access" })).toBeTruthy();
  const hrefs = screen
    .queryAllByRole("link")
    .map((link) => link.getAttribute("href"));
  expect(hrefs).not.toContain("/donor-dashboard");
  expect(hrefs).not.toContain("/login");
  expect(hrefs).not.toContain("/");
  expect(screen.queryByRole("link", { name: "Go to home" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Switch account" }).getAttribute("type"),
  ).toBe("button");
});
