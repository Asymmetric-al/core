import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

import { describe, expect, it } from "vitest";

import {
  countWorkflowNotifications,
  evaluateWorkflowNotification,
} from "../../../../../packages/api/src/workflows/notification-policy";
import { loadInboundEmailOutcomes } from "../../../../../packages/api/src/workflows/summaries";
import { strictReadFetch } from "../admin/organization-funds-fixture";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT_ID = "22222222-2222-4222-8222-222222222222";

describe("inbound email outcomes", () => {
  it("holds only the organization's own emails that still wait for its own routing review", async () => {
    const email = (tenantId: string, id: string) => ({
      tenant_id: tenantId,
      id,
      body_retrieval_status: "available",
      support_message_id: null,
      routing_failure_dispatch_id: null,
    });

    const review = (tenantId: string, id: string, status: string) => ({
      tenant_id: tenantId,
      inbound_email_id: id,
      status,
      created_at: "2026-12-01T00:00:00.000Z",
    });

    const client = createFakeSupabaseClient(
      strictReadFetch({
        email_inbound_messages: [
          email(TENANT_ID, "waiting"),
          email(TENANT_ID, "resolved"),
          email(TENANT_ID, "waiting-elsewhere"),
          email(OTHER_TENANT_ID, "not-ours"),
        ],
        support_inbound_routing_reviews: [
          review(TENANT_ID, "waiting", "pending"),
          review(TENANT_ID, "resolved", "resolved"),
          review(OTHER_TENANT_ID, "waiting-elsewhere", "pending"),
        ],
        support_messages: [],
      }),
    );

    const { outcomes } = await loadInboundEmailOutcomes(client, TENANT_ID, [
      "waiting",
      "resolved",
      "waiting-elsewhere",
      "not-ours",
    ]);

    expect(Object.fromEntries(outcomes)).toEqual({
      waiting: "action_required",
      resolved: "processing",
      "waiting-elsewhere": "processing",
    });
  });
});

describe("workflow notification policy (#298)", () => {
  it("treats dead-letter work as urgent everywhere (stuck infrastructure)", () => {
    const decision = evaluateWorkflowNotification({
      productArea: "email",
      state: "dead_letter",
    });

    expect(decision.level).toBe("urgent");
  });

  it("keeps review-held email visible, not urgent: staff can't route it", () => {
    // No staff screen routes a held email; only an administrator can, so
    // counting it as urgent staff work would ask staff for the impossible.
    const decision = evaluateWorkflowNotification({
      productArea: "email",
      state: "action_required",
    });

    expect(decision.level).toBe("visible");
    expect(decision.reason).toMatch(/administrator/i);
    expect(decision.reason).not.toMatch(/staff action/i);
  });

  it("leaves review-held email out of the urgent count", () => {
    const counts = countWorkflowNotifications(
      (
        [
          { productArea: "email", state: "action_required" },
          { productArea: "email", state: "dead_letter" },
        ] as const
      ).map((input) => evaluateWorkflowNotification(input)),
    );

    expect(counts).toEqual({ urgent: 1, visible: 1 });
  });

  it("treats failed money workflows as urgent (donor trust, money integrity)", () => {
    expect(
      evaluateWorkflowNotification({
        productArea: "donations",
        state: "failed",
      }).level,
    ).toBe("urgent");
    expect(
      evaluateWorkflowNotification({
        productArea: "giving",
        state: "failed",
      }).level,
    ).toBe("urgent");
  });

  it("keeps routine retryable failures visible, not urgent", () => {
    const decision = evaluateWorkflowNotification({
      productArea: "donations",
      state: "retrying",
    });

    expect(decision.level).toBe("visible");
  });

  it("lets tenant overrides adjust behavior without making defaults noisy", () => {
    const escalated = evaluateWorkflowNotification(
      { productArea: "email", state: "retrying" },
      { urgentOnRetry: ["email"] },
    );

    expect(escalated.level).toBe("urgent");

    const muted = evaluateWorkflowNotification(
      { productArea: "donations", state: "failed" },
      { muteFailed: ["donations"] },
    );

    expect(muted.level).toBe("visible");

    // Untouched areas keep the quiet defaults.
    const untouched = evaluateWorkflowNotification(
      { productArea: "email", state: "retrying" },
      { muteFailed: ["donations"] },
    );

    expect(untouched.level).toBe("visible");
  });

  it("counts urgent and visible items for the Mission Control header", () => {
    const counts = countWorkflowNotifications(
      (
        [
          { productArea: "donations", state: "failed" },
          { productArea: "email", state: "retrying" },
          { productArea: "email", state: "completed" },
        ] as const
      ).map((input) => evaluateWorkflowNotification(input)),
    );

    expect(counts).toEqual({ urgent: 1, visible: 2 });
  });
});
