// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TeamsReport } from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/TeamsReport";

import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";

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
  const { client, wrapper, fetchSupport } = supportQueries();

  for (const key of [
    keys.teams,
    keys.agents,
    keys.inboxes,
    keys.labels,
    keys.businessHours,
  ]) {
    client.setQueryData(key, []);
  }

  fetchSupport.mockResolvedValueOnce(
    Response.json({ conversations: [], messages: [] }),
  );
  render(
    <NuqsTestingAdapter
      searchParams={{
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-01-31T00:00:00.000Z",
      }}
    >
      <TeamsReport />
    </NuqsTestingAdapter>,
    { wrapper },
  );

  return { client, fetchSupport };
}

describe("Teams report", () => {
  it("uses the shared team-mix report query for its chart and export", async () => {
    const { client, fetchSupport } = renderTeams();
    await waitFor(() =>
      expect(client.getQueryState(keys.reports("team-mix", null))?.status).toBe(
        "success",
      ),
    );
    await expect(
      screen.findAllByText("Conversations per team"),
    ).resolves.not.toHaveLength(0);
    expect(fetchSupport).toHaveBeenCalledWith(
      "/api/admin/support/reports",
      expect.objectContaining({
        credentials: "same-origin",
        cache: "no-store",
      }),
    );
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
