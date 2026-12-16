// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CareSettingsPage from "../../../../../../apps/admin/app/(app)/care/settings/page-client";
import { CHECK_IN_INTERVAL_DAYS } from "../../../../../../apps/admin/features/mission-control/care/components/care-display";
import {
  RECENT_CHECK_IN_WINDOW_DAYS,
  UPCOMING_BIRTHDAY_WINDOW_DAYS,
} from "../../../../../../apps/admin/features/mission-control/care/member-care.derived";
import { findNavDestination } from "../../../../../../packages/config/navigation";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

function renderSettings() {
  const user = { id: "user-1", email: "staff@example.test" };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url !== "/api/auth/session") {
      throw new Error(`Unexpected request ${url}`);
    }

    return Response.json({ user });
  });

  const initialState = createMCBootstrapState({
    userId: user.id,
    email: user.email,
    tenantId: "tenant-1",
    role: "staff",
    capabilities: ["care.access"],
  });

  return render(
    <MCProvider initialState={initialState}>
      <CareSettingsPage />
    </MCProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Care settings page", () => {
  it("states the rules Member Care applies instead of an unavailable notice", () => {
    renderSettings();

    expect(screen.queryByText(/not available yet/i)).toBeNull();
    expect(screen.queryByText(/coming soon/i)).toBeNull();
    expect(
      screen.getByRole("heading", { level: 1, name: "Care rules" }),
    ).toBeTruthy();
  });

  it("names each rule with the value the overview and directory use", () => {
    renderSettings();

    const followUp = screen.getByRole("region", { name: "Follow-up due" });
    expect(followUp.textContent).toContain(
      `more than ${CHECK_IN_INTERVAL_DAYS} days`,
    );
    expect(followUp.textContent).toMatch(/flagged for attention/i);
    expect(followUp.textContent).toMatch(/crisis or at risk/i);
    expect(followUp.textContent).toMatch(/needs attention status alone/i);

    expect(
      screen.getByRole("region", { name: "Upcoming birthdays" }).textContent,
    ).toContain(`${UPCOMING_BIRTHDAY_WINDOW_DAYS} days`);
    expect(
      screen.getByRole("region", { name: "Recent check-ins" }).textContent,
    ).toContain(`${RECENT_CHECK_IN_WINDOW_DAYS} days`);
  });

  it("does not offer controls that would save nothing", () => {
    renderSettings();

    expect(screen.queryAllByRole("switch")).toHaveLength(0);
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });
});

describe("Care rules navigation", () => {
  it("labels the entry as read-only rules and keeps the /care/settings URL", () => {
    expect(findNavDestination("/care/settings")).toMatchObject({
      item: { id: "care", title: "Member Care" },
      sub: { id: "care-settings", title: "Rules", href: "/care/settings" },
    });
  });
});
