// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { StatsStrip } from "../../../../../../../apps/admin/features/support-hub/components/stats/StatsStrip";
import { SupportNowProvider } from "../../../../../../../apps/admin/features/support-hub/lib/now";
import { getQueryClient } from "../../../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../../../packages/database/providers/query-provider";

const MOUNTED_AT = new Date("2026-12-10T15:00:00.000Z");

function conversationDueAt(firstResponseDueAt: string) {
  return {
    id: "conversation-due",
    tenantId: "tenant-give-hope",
    inboxId: "support-inbox-default",
    subject: "Receipt for my November gift",
    status: "open",
    priority: "normal",
    channel: "email",
    assignee: null,
    team: null,
    externalContactEmail: "donor@example.org",
    externalContactName: "Avery Lopez",
    contact: null,
    labels: [],
    unreadCount: 1,
    messageCount: 1,
    firstMessageAt: "2026-12-10T14:00:00.000Z",
    lastMessageAt: "2026-12-10T14:00:00.000Z",
    lastCustomerMessageAt: "2026-12-10T14:00:00.000Z",
    lastMessageDirection: "inbound",
    firstRespondedAt: null,
    firstResponseDueAt,
    nextResponseDueAt: null,
    resolvedAt: null,
    snoozedUntil: null,
    escalatedAt: null,
    boardOrder: 0,
    slaPolicyId: null,
    createdAt: "2026-12-10T14:00:00.000Z",
    updatedAt: "2026-12-10T14:00:00.000Z",
  };
}

function pastDueCard(container: HTMLElement) {
  const card = [
    ...container.querySelectorAll('[data-slot="metric-card"]'),
  ].find((candidate) => candidate.textContent?.includes("Past due"));

  if (!card) {
    throw new Error("No Past due card");
  }

  return {
    value: card.querySelector('[data-slot="card-title"] > span')?.firstChild
      ?.textContent,
    tone: card.getAttribute("data-tone"),
  };
}

async function settle() {
  for (let step = 0; step < 10; step += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

beforeEach(() => {
  getQueryClient().clear();
  vi.useFakeTimers({ now: MOUNTED_AT });
  const dueAt = new Date(MOUNTED_AT.getTime() + 30_000).toISOString();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url !== "/api/admin/support/conversations") {
        return new Response(null, { status: 404 });
      }

      return Response.json({ conversations: [conversationDueAt(dueAt)] });
    }),
  );
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("moves a conversation into Past due on the inbox clock's next minute", async () => {
  const { container } = render(
    <QueryProvider>
      <SupportNowProvider>
        <StatsStrip />
      </SupportNowProvider>
    </QueryProvider>,
  );

  await settle();
  expect(pastDueCard(container)).toEqual({ value: "0", tone: "default" });

  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });

  expect(pastDueCard(container)).toEqual({ value: "1", tone: "critical" });
});
