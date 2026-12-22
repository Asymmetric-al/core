// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, assert, expect, test } from "vitest";
import { StatsStrip } from "../../../../../../../apps/admin/features/support-hub/components/stats/StatsStrip";

import { supportConversation } from "../support-conversation";
import { pendingSupportResponse, supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

afterEach(cleanup);

test("Open counts new and previously answered conversations, including reopened threads", async () => {
  const { wrapper, fetchSupport } = supportQueries();

  const replied = {
    ...supportConversation,
    id: "replied",
    messageCount: 2,
    firstRespondedAt: "2026-04-15T12:05:00.000Z",
    lastMessageAt: "2026-04-15T12:05:00.000Z",
    lastMessageDirection: "outbound",
  };

  const reopened = {
    ...replied,
    id: "reopened",
    messageCount: 3,
    lastMessageAt: "2026-04-15T12:15:00.000Z",
    lastCustomerMessageAt: "2026-04-15T12:15:00.000Z",
    lastMessageDirection: "inbound",
  };

  fetchSupport.mockResolvedValueOnce(
    Response.json({
      conversations: [
        supportConversation,
        replied,
        reopened,
        { ...replied, id: "pending", status: "pending" },
      ],
    }),
  );

  render(<StatsStrip />, { wrapper });

  const open = screen
    .getByText("Open")
    .closest<HTMLElement>('[data-slot="metric-card"]');

  assert.isNotNull(open);
  await expect(within(open).findByText("3")).resolves.toBeTruthy();
  expect(within(open).getByText("New and ongoing")).toBeTruthy();
});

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
  await expect(screen.findByText("Inbox average")).resolves.toBeTruthy();
  expect(
    [...container.querySelectorAll('[data-slot="metric-card"]')].every(
      (card) => card.getAttribute("data-state") === "ready",
    ),
  ).toBe(true);
});
