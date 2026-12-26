// @vitest-environment jsdom

import { renderHook, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";

import { useSupportTeams } from "../../../../../../apps/admin/features/support-hub/hooks/use-support-agents";
import { useSupportReport } from "../../../../../../apps/admin/features/support-hub/hooks/use-support-reports";
import {
  SUPPORT_AGENTS_FIXTURE,
  SUPPORT_INBOXES_FIXTURE,
  SUPPORT_LABELS_FIXTURE,
  SUPPORT_TEAMS_FIXTURE,
} from "../../../../../../packages/api/src/admin/support-hub/adapter/fixtures";
import { supportQueries } from "./support-fixture";

const teamsPath = "/api/admin/support/teams";

const answers = new Map<string, object>([
  [teamsPath, { teams: SUPPORT_TEAMS_FIXTURE }],
  ["/api/admin/support/agents", { agents: SUPPORT_AGENTS_FIXTURE }],
  ["/api/admin/support/inboxes", { inboxes: SUPPORT_INBOXES_FIXTURE }],
  ["/api/admin/support/labels", { labels: SUPPORT_LABELS_FIXTURE }],
  ["/api/admin/support/business-hours", { businessHours: [] }],
  ["/api/admin/support/reports", { conversations: [], messages: [] }],
]);

test.each([
  ["all", null, 0],
  ["agent", "agent-emily-thompson", 0],
  ["inbox", "support-inbox-default", 0],
  ["label", "label-finance", 0],
  ["team", "team-finance", 1],
] as const)(
  "cold report with %s scope (%s) makes %i GET requests for teams",
  async (kind, id, expectedReads) => {
    const { wrapper, fetchSupport } = supportQueries();
    fetchSupport.mockImplementation(async (path) =>
      Response.json(answers.get(path)),
    );

    const { result } = renderHook(
      () =>
        useSupportReport({
          slice: "volume",
          scope: { kind, id },
          range: { from: "2026-04-01", to: "2026-05-01" },
          groupBy: "day",
          businessHoursOnly: false,
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.isReady).toBe(true));

    const teamReads = fetchSupport.mock.calls.filter(
      ([path, init]) => path === teamsPath && (init.method ?? "GET") === "GET",
    );

    expect(teamReads).toHaveLength(expectedReads);
  },
);

test("loads teams by default outside reports", async () => {
  const { wrapper, fetchSupport } = supportQueries();
  fetchSupport.mockResolvedValueOnce(
    Response.json({ teams: SUPPORT_TEAMS_FIXTURE }),
  );

  const { result } = renderHook(() => useSupportTeams(), { wrapper });

  await waitFor(() =>
    expect(result.current.data).toEqual(SUPPORT_TEAMS_FIXTURE),
  );
  expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
    teamsPath,
    expect.anything(),
  );
});
