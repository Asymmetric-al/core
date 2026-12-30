import type { Page } from "@playwright/test";

import { buildEmptyBodies } from "../../../docs/qa/admin-workspaces-hillclimb/fixtures/crm-contrib-fixtures";
import type { ParkedProviderWorkItem } from "../../../packages/database/types";

const stopped = {
  id: "00000000-0000-4000-8000-000000003702",
  kind: "event",
  state: "deferred",
  generation: 2,
  createdAt: "2026-03-06T12:00:00Z",
  message: {
    what: "refund_total",
    told: "succeeded",
    toldAt: "2026-03-06T12:00:00Z",
    testMode: true,
    cause: "total_incomplete",
    settle: "refunds_fit",
    canRetry: true,
    canIdentify: false,
    amount: 4027,
    currency: "usd",
    giftAmount: 10_050,
    giftCurrency: "usd",
    core: { state: "confirmed", amount: 2513, currency: "usd" },
    returnedBy: { amount: 4027, failedAt: "2026-03-05T12:00:00Z" },
    countedRefunds: [
      { amount: 4027, on: "2026-03-03T12:00:00Z", state: "failed" },
    ],
    otherRefunds: [
      { amount: 2513, on: "2026-03-08T12:00:00Z", state: "confirmed" },
    ],
    seen: "a".repeat(64),
  },
} satisfies ParkedProviderWorkItem;

export async function serveParkedRefundTotal(page: Page) {
  const decisions: unknown[] = [];

  await page.route(
    (url) => url.pathname === "/api/admin/contributions",
    (route) =>
      route.fulfill({
        json: buildEmptyBodies()["GET /api/admin/contributions"],
      }),
  );
  await page.route("**/api/admin/mission-control/needs-attention**", (route) =>
    route.fulfill({ json: { items: [], groups: [] } }),
  );
  await page.route(
    (url) => url.pathname === "/api/admin/contribution-operations/parked",
    (route) => {
      const request = route.request();

      if (request.method() === "POST") {
        decisions.push(request.postDataJSON());

        return route.fulfill({
          json: { outcome: "abandoned", replayed: false },
        });
      }

      return route.fulfill({
        json: { items: decisions.length === 0 ? [stopped] : [], next: null },
      });
    },
  );

  return { decisions, stopped };
}
