// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { SupportAgentSetupNotice } from "../../../../../../../apps/admin/features/support-hub/components/alerts/SupportAgentSetupNotice";

afterEach(cleanup);

test("directs an admin to collaborators without asking them to find another admin, and can be dismissed", () => {
  render(<SupportAgentSetupNotice visible canManageAll />);
  expect(
    screen
      .getByRole("link", { name: "Review collaborators" })
      .getAttribute("href"),
  ).toBe("/support/settings/collaborators");
  expect(screen.queryByText(/agent settings/i)).toBeNull();
  expect(
    screen.getByText(
      /Review the collaborator list in Support settings\. Adding agents isn’t available in Support Hub yet\./,
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/Ask a support admin/)).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Dismiss support agent setup" }),
  );
  expect(screen.queryByText("Support agent setup")).toBeNull();
});

test("gives non-admins the support-admin handoff without offering administrative setup", () => {
  render(<SupportAgentSetupNotice visible canManageAll={false} />);
  expect(screen.getByText(/Ask a support admin/)).toBeTruthy();
  expect(
    screen.queryByRole("link", { name: "Review collaborators" }),
  ).toBeNull();
});

test("renders no setup prompt when it does not apply", () => {
  render(<SupportAgentSetupNotice visible={false} canManageAll />);
  expect(screen.queryByText("Support agent setup")).toBeNull();
});
