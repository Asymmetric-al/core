// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveAsyncElement } from "../../helpers/resolve-async-element";

import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  getTenantShell: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({
      host: "localhost:3030",
      "x-asym-pathname": "/reports",
    }),
}));

vi.mock("@asym/auth/tenant-navigation", () => ({
  TenantDocument: ({ children }: { children: ReactNode }) => children,
  useTenantRouter: () => ({ refresh: mocks.refresh }),
}));

vi.mock("@asym/ui/components/staff-idle-limit-from-request", () => ({
  StaffIdleLimitFromRequest: () => null,
}));

vi.mock("../../../../apps/admin/app/mc-shell", () => ({
  MCShell: ({ children }: { children: ReactNode }) => (
    <div data-testid="mc-shell">{children}</div>
  ),
}));

vi.mock("../../../../apps/admin/app/staff-proof-prompt", () => ({
  StaffProofPrompt: () => null,
}));

vi.mock("../../../../apps/admin/lib/admin-access", () => ({
  getTenantShell: mocks.getTenantShell,
}));

import AppLayout from "../../../../apps/admin/app/(app)/layout";

describe("Mission Control layout outage handling", () => {
  beforeEach(() => {
    mocks.getTenantShell.mockReset();
    mocks.refresh.mockReset();
  });

  afterEach(cleanup);

  it("fails closed with a retryable unavailable screen and never renders protected content on transient shell outages", async () => {
    const unavailable = Object.assign(
      new Error(
        "Mission Control is temporarily unavailable. Try again shortly.",
      ),
      { name: "AdminShellUnavailableError", retryable: true },
    );

    mocks.getTenantShell.mockRejectedValue(unavailable);

    const tree = await resolveAsyncElement(
      AppLayout({ children: <p>Protected financial ledger</p> }),
    );

    render(tree as ReactNode);

    expect(screen.queryByTestId("mc-shell")).toBeNull();
    expect(screen.queryByText("Protected financial ledger")).toBeNull();
    expect(screen.queryByText(/does not have permission/i)).toBeNull();

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/temporarily unavailable/i);

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("rethrows redirects such as /no-access without converting them to an unavailable screen", async () => {
    mocks.getTenantShell.mockRejectedValue(
      new Error("NEXT_REDIRECT:/no-access"),
    );

    await expect(
      resolveAsyncElement(AppLayout({ children: <p>Protected</p> })),
    ).rejects.toThrow("NEXT_REDIRECT:/no-access");
  });
});
