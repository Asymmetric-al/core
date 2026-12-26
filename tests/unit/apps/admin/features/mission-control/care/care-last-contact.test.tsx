// @vitest-environment jsdom

import { adaptForAppRouterInstance } from "next/dist/shared/lib/router/adapters";
import pagesRouter from "next/router";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { CarePersonnelGrid } from "../../../../../../../apps/admin/features/mission-control/care/components/care-personnel-grid";
import type { CarePersonnel } from "../../../../../../../apps/admin/features/mission-control/care/types";

function dateOnly(daysAgo: number): string {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);

  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function person(overrides: Partial<CarePersonnel>): CarePersonnel {
  return {
    id: "p-1",
    name: "Grace Mwangi",
    initials: "GM",
    location: "Nairobi, Kenya",
    timezone: "Africa/Nairobi",
    status: "Healthy",
    lastCheckIn: dateOnly(3),
    role: "Field nurse",
    region: "Africa",
    healthSignals: {
      emotional: 80,
      spiritual: 80,
      physical: 80,
      financial: 80,
    },
    careGaps: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("names an empty Last contact as no contact, since any logged contact fills it", () => {
  render(
    <CarePersonnelGrid
      personnel={[
        person({ id: "p-call", name: "Video Only", lastCheckIn: null }),
        person({ id: "p-none", name: "Never Reached", lastCheckIn: null }),
      ]}
      lastContacts={{ "p-call": { "Video Call": dateOnly(5) } }}
    />,
    {
      wrapper: ({ children }) => (
        <AppRouterContext value={adaptForAppRouterInstance(pagesRouter)}>
          {children}
        </AppRouterContext>
      ),
    },
  );

  const reached = screen.getByRole("row", { name: /Video Only/ });
  expect(within(reached).getByText("5 days ago")).toBeTruthy();

  const empty = screen.getByRole("row", { name: /Never Reached/ });
  expect(within(empty).getByText("No contact yet")).toBeTruthy();
  expect(screen.queryByText(/check-in/i)).toBeNull();
});
