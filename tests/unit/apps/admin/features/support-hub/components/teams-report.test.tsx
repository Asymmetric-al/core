// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TeamsReport } from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/TeamsReport";

import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

const requestReport = vi.hoisted(() => vi.fn());

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/hooks/use-support-reports",
  () => ({
    useSupportReport: (request: unknown) => {
      requestReport(request);

      return {
        data: { total: 0, buckets: [], unit: "count" },
        isLoading: false,
        isReady: true,
        isError: false,
      };
    },
  }),
);

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/lib/report-state",
  () => ({
    useSupportReportRouteState: () => ({
      request: (slice: string) => ({ slice }),
      state: {
        scopeKind: "all",
        scopeId: "",
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-01-31T00:00:00.000Z",
      },
    }),
  }),
);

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

function renderTeams() {
  const { client, wrapper } = supportQueries();

  for (const key of [keys.teams, keys.agents, keys.inboxes, keys.labels]) {
    client.setQueryData(key, []);
  }

  return render(<TeamsReport />, { wrapper });
}

describe("Teams report", () => {
  it("uses the shared team-mix report query for its chart and export", () => {
    renderTeams();
    expect(requestReport).toHaveBeenCalledWith({ slice: "team-mix" });
  });

  it("offers only the filters the team counts apply: scope, no Group by, no Business hours", () => {
    renderTeams();
    expect(screen.getByRole("combobox", { name: /Scope/ })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: /Group by/ })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Business hours/ })).toBeNull();
    expect(screen.queryByText("Group by")).toBeNull();
    expect(screen.queryByText("Business hours only")).toBeNull();
  });
});
