// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { StatsStrip } from "../../../../../../../apps/admin/features/support-hub/components/stats/StatsStrip";

import { pendingSupportResponse, supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

afterEach(cleanup);

test("delegates loading and unavailable figures to shared MetricCard state", async () => {
  const { client, wrapper, fetchSupport } = supportQueries();
  const response = pendingSupportResponse();
  fetchSupport
    .mockReturnValueOnce(response.promise)
    .mockResolvedValueOnce(Response.json({ conversations: [] }));
  const { container } = render(<StatsStrip />, { wrapper });
  expect(container.querySelectorAll('[data-slot="metric-card"]')).toHaveLength(
    4,
  );
  expect(
    [...container.querySelectorAll('[data-slot="metric-card"]')].every(
      (card) => card.getAttribute("data-state") === "loading",
    ),
  ).toBe(true);
  response.resolve(Response.json({ error: "Unavailable" }, { status: 500 }));
  await expect(
    screen.findAllByText("Couldn't load the inbox totals."),
  ).resolves.toHaveLength(4);
  expect(
    [...container.querySelectorAll('[data-slot="metric-card"]')].every(
      (card) => card.getAttribute("data-state") === "unavailable",
    ),
  ).toBe(true);
  await act(async () => {
    await client.invalidateQueries({ queryKey: keys.conversations });
  });
  await expect(screen.findByText("Awaiting first reply")).resolves.toBeTruthy();
  expect(
    [...container.querySelectorAll('[data-slot="metric-card"]')].every(
      (card) => card.getAttribute("data-state") === "ready",
    ),
  ).toBe(true);
});
