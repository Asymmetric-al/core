// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

// eslint-disable-next-line no-restricted-imports -- TODO(admin-ui-boundary-regression) App regression test for the setup notice.
import { SupportAgentSetupNotice } from "../../../../../../../apps/admin/features/support-hub/components/alerts/SupportAgentSetupNotice";

afterEach(cleanup);

it("directs an admin to collaborators without asking them to find another admin, and can be dismissed", () => {
  render(<SupportAgentSetupNotice visible canManageAll />);
  expect(
    screen
      .getByRole("link", { name: "Review agent settings" })
      .getAttribute("href"),
  ).toBe("/support/settings/collaborators");
  expect(screen.queryByText(/Ask a support admin/)).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Dismiss support agent setup" }),
  );
  expect(screen.queryByText("Support agent setup")).toBeNull();
});

it("gives non-admins the support-admin handoff without offering administrative setup", () => {
  render(<SupportAgentSetupNotice visible canManageAll={false} />);
  expect(screen.getByText(/Ask a support admin/)).toBeTruthy();
  expect(
    screen.queryByRole("link", { name: "Review agent settings" }),
  ).toBeNull();
});

it("renders no setup prompt when it does not apply", () => {
  render(<SupportAgentSetupNotice visible={false} canManageAll />);
  expect(screen.queryByText("Support agent setup")).toBeNull();
});
