// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EveNotificationsPanel } from "../../../../../apps/admin/app/(app)/settings/eve/notifications-panel";
import { getQueryClient } from "../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../packages/database/providers/query-provider";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");

function record(
  id: string,
  status: string,
  deliveryExpiresAt: string,
  eventType = "ci_failure",
) {
  return {
    id,
    tenantId: "tenant-1",
    channel: "email",
    destinationClass: "platform_owner",
    envelope: {
      version: "eve-notification-v1",
      eventId: `event-${id}`,
      eventType,
      severity: "high",
      sourceKind: "engineering_monitor",
      sourceId: "monitor-1",
      targetId: "target-1",
      occurredAt: "2026-12-20T10:00:00.000Z",
      decisionSummary: "Summary",
      allowedDetails: {},
      policyVersion: 1,
      redactionVersion: "eve-notification-redaction-v1",
      expiresAt: deliveryExpiresAt,
    },
    dedupeKey: `dedupe-${id}`,
    idempotencyKey: `idem-${id}`,
    status,
    attemptCount: status === "pending" ? 0 : 1,
    nextAttemptAt: "2026-12-20T11:00:00.000Z",
    deliveryExpiresAt,
  };
}

function answering(recentNotifications: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        {
          channels: [],
          recipients: [],
          recentNotifications,
          requestId: "request-1",
        },
        { headers: { "content-type": "application/json" } },
      ),
    ),
  );
}

async function historyBadges() {
  const heading = await screen.findByRole("heading", {
    name: "Recent delivery records",
  });

  const list = heading.parentElement?.querySelector("ul");

  if (!list) {
    throw new Error("history list missing");
  }

  await within(list).findAllByRole("listitem");

  return within(list)
    .getAllByRole("listitem")
    .map((item) => item.textContent ?? "");
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  getQueryClient().clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

describe("Eve notification history: a pending or retryable record past delivery_expires_at is never claimed again, so it must not read as on its way (ISM-22)", () => {
  it("says an undelivered record whose window ended will not be sent, and keeps its stored status visible", async () => {
    answering([
      record("pending-old", "pending", "2026-12-20T11:59:00.000Z"),
      record(
        "retry-old",
        "retryable_failed",
        "2026-12-20T11:30:00.000Z",
        "failing_eval",
      ),
    ]);

    render(
      <QueryProvider>
        <EveNotificationsPanel />
      </QueryProvider>,
    );

    const [pending, retry] = await historyBadges();

    expect(pending).toContain("Expired before delivery");
    expect(pending).toContain("stored as Pending");
    expect(retry).toContain("Expired before delivery");
    expect(retry).toContain("stored as Retryable failed");
  });

  it("leaves open-window and finished records as stored", async () => {
    answering([
      record("pending-open", "pending", "2026-12-20T13:00:00.000Z"),
      record(
        "retry-open",
        "retryable_failed",
        "2026-12-20T13:00:00.000Z",
        "failing_eval",
      ),
      record("delivered-old", "delivered", "2026-12-20T11:00:00.000Z"),
      record("failed-old", "terminal_failed", "2026-12-20T11:00:00.000Z"),
    ]);

    render(
      <QueryProvider>
        <EveNotificationsPanel />
      </QueryProvider>,
    );

    const badges = await historyBadges();

    expect(badges.map((text) => text.split(" · email")[1])).toEqual([
      "Pending",
      "Retryable failed",
      "Delivered",
      "Terminal failed",
    ]);
    expect(badges.join(" ")).not.toContain("Expired before delivery");
  });

  it("changes the label when the window ends while the page is open", async () => {
    answering([record("pending-soon", "pending", "2026-12-20T12:00:10.000Z")]);

    render(
      <QueryProvider>
        <EveNotificationsPanel />
      </QueryProvider>,
    );

    const [before] = await historyBadges();

    expect(before).not.toContain("Expired before delivery");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });

    const [after] = await historyBadges();

    expect(after).toContain("Expired before delivery");
  });
});
