// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TeamsReport } from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/TeamsReport";
import {
  SUPPORT_CONVERSATIONS_FIXTURE,
  SUPPORT_TEAMS_FIXTURE,
} from "../../../../../../../packages/api/src/admin/support-hub/adapter/fixtures";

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

function renderTeams(conversations: typeof SUPPORT_CONVERSATIONS_FIXTURE = []) {
  const { client, wrapper, fetchSupport } = supportQueries();

  for (const key of [
    keys.agents,
    keys.inboxes,
    keys.labels,
    keys.businessHours,
  ]) {
    client.setQueryData(key, []);
  }

  client.setQueryData(keys.teams, SUPPORT_TEAMS_FIXTURE);
  fetchSupport.mockResolvedValueOnce(
    Response.json({ conversations, messages: [] }),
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
  it.each([
    [[], "No conversations in this range are assigned to a team."],
    [[0, 0], "1 team has conversations that started in this range."],
    [[0, 1], "2 teams have conversations that started in this range."],
  ] as const)(
    "counts distinct teams in range, excluding No team, for assignments %j",
    async (indexes, description) => {
      const [conversation] = SUPPORT_CONVERSATIONS_FIXTURE;

      if (!conversation) {
        throw new Error("Expected a support conversation");
      }

      const row = { ...conversation, createdAt: "2026-01-15T12:00:00.000Z" };
      renderTeams([
        { ...row, id: "unassigned", team: null },
        {
          ...row,
          id: "old",
          team: SUPPORT_TEAMS_FIXTURE[1] ?? null,
          createdAt: "2025-12-10T12:00:00.000Z",
        },
        ...indexes.map((index, i) => ({
          ...row,
          id: `row-${i}`,
          team: SUPPORT_TEAMS_FIXTURE[index] ?? null,
        })),
      ]);

      await expect(screen.findByText(description)).resolves.toBeTruthy();
      expect(
        screen.getByRole("figure", { name: "Conversations per team" })
          .textContent,
      ).toContain("No team");
    },
  );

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
    expect(screen.getByText("No activity in this range")).toBeTruthy();
    expect(screen.queryByText(/\d+ teams?\b/)).toBeNull();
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
