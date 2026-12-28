// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CareSettingsPage from "../../../../../../apps/admin/app/(app)/care/settings/page-client";
import { CHECK_IN_INTERVAL_DAYS } from "../../../../../../apps/admin/features/mission-control/care/components/care-display";
import {
  RECENT_CHECK_IN_WINDOW_DAYS,
  UPCOMING_BIRTHDAY_WINDOW_DAYS,
} from "../../../../../../apps/admin/features/mission-control/care/member-care.derived";
import { findNavDestination } from "../../../../../../packages/config/navigation";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

function renderSettings() {
  const user = { id: "user-1", email: "staff@example.test" };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/admin/member-care/receiving") {
      return Response.json({
        people: [
          {
            user_id: "00000000-0000-4000-8000-0000000000e1",
            name: "Cam Carer",
            is_you: true,
            has_access: true,
            receives: true,
            named_at: "2026-12-24T10:00:00.000Z",
            named_by_name: "Cam Carer",
          },
        ],
      });
    }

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
    <QueryClientProvider client={new QueryClient()}>
      <MCProvider initialState={initialState}>
        <CareSettingsPage />
      </MCProvider>
    </QueryClientProvider>,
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

  it("offers one control, who receives conversations from Support, and none that would save nothing", async () => {
    renderSettings();

    const receiving = screen.getByRole("region", {
      name: "Who receives conversations from Support",
    });

    await expect(
      within(receiving).findByRole("switch", { name: "Cam Carer (you)" }),
    ).resolves.toBeTruthy();
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });
});

describe("Care rules navigation", () => {
  it("labels the entry as rules and keeps the /care/settings URL", () => {
    expect(findNavDestination("/care/settings")).toMatchObject({
      item: { id: "care", title: "Member Care" },
      sub: { id: "care-settings", title: "Rules", href: "/care/settings" },
    });
  });
});
