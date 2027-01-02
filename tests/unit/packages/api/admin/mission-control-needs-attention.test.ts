import { describe, expect, it } from "vitest";

import {
  buildNeedsAttentionGroups,
  mapNeedsAttentionRow,
  withoutRetiredNeedsAttention,
} from "../../../../../packages/api/src/admin/mission-control-tasks/read-model";

describe("mission control needs attention read model", () => {
  it("maps attention rows into contribution-facing cards", () => {
    const item = mapNeedsAttentionRow({
      id: "attention_1",
      task_id: "task_1",
      issue_type: "donor_notification_failed",
      urgency: "critical",
      status: "open",
      summary: "Donor correction email failed",
      dedupe_key: "notification:audit_1",
      first_seen_at: "2026-05-26T00:00:00.000Z",
      last_seen_at: "2026-05-26T01:00:00.000Z",
      details: {
        contributionId: "donation_1",
        donorId: "donor_1",
      },
    });

    expect(item).toEqual({
      id: "attention_1",
      taskId: "task_1",
      issueType: "donor_notification_failed",
      issueLabel: "Donor notification",
      urgency: "critical",
      status: "open",
      summary: "Donor correction email failed",
      contributionId: "donation_1",
      donorId: "donor_1",
      destination: null,
      answers: [],
      firstSeenAt: "2026-05-26T00:00:00.000Z",
      lastSeenAt: "2026-05-26T01:00:00.000Z",
    });
  });

  it.each([
    ["payment_account_disconnected", "Payment account disconnected"],
    ["payment_account_restricted", "Payment account restricted"],
  ])("names %s and sends it to payment settings", (issue_type, label) => {
    expect(
      mapNeedsAttentionRow({
        id: "item",
        task_id: "task",
        issue_type,
        urgency: "critical",
        status: "open",
        summary: "Review payment settings.",
        dedupe_key: "task-attention:task",
        first_seen_at: "2026-05-26T00:00:00Z",
        last_seen_at: "2026-05-26T01:00:00Z",
        details: { destination: "payment_settings" },
      }),
    ).toMatchObject({
      issueLabel: label,
      destination: "payment_settings",
      contributionId: null,
      donorId: null,
    });
  });

  it.each([
    "payment_event_deferred",
    "payment_unmatched",
    "payment_refund_review",
    "payment_dispute",
  ])("sends %s to the parked payments unless it names a gift", (issue_type) => {
    const row = {
      id: "item",
      task_id: "task",
      issue_type,
      urgency: "high",
      status: "open",
      summary: "Review the payment.",
      dedupe_key: "task-attention:task",
      first_seen_at: "2026-05-26T00:00:00Z",
      last_seen_at: "2026-05-26T01:00:00Z",
    };

    expect(mapNeedsAttentionRow({ ...row, details: null }).destination).toBe(
      "parked_payments",
    );
    expect(
      mapNeedsAttentionRow({ ...row, details: { contributionId: "gift" } }),
    ).toMatchObject({ destination: null, contributionId: "gift" });
  });

  it.each(["monthly_gifts", "stopping_monthly_gifts"])(
    "names an unconfirmed monthly gift request and keeps its destination %s",
    (destination) => {
      expect(
        mapNeedsAttentionRow({
          id: "item",
          task_id: "task",
          issue_type: "recurring_request_unconfirmed",
          urgency: "high",
          status: "open",
          summary: "Check the subscription.",
          dedupe_key: "recurring-request:op",
          first_seen_at: "2026-05-26T00:00:00Z",
          last_seen_at: "2026-05-26T01:00:00Z",
          details: { destination },
        }),
      ).toMatchObject({
        issueLabel: "Monthly gift request",
        destination,
        contributionId: null,
        donorId: null,
      });
    },
  );

  it.each([
    ["recurring_reconciliation", "Monthly payment review"],
    ["recurring_retry_fired", "Unexpected monthly payment"],
    ["recurring_skip_paid", "Paid on a skipped date"],
    ["recurring_pause_paid", "Paid while paused"],
    ["recurring_subscription_conflict", "Monthly gift status"],
    ["recurring_resume_blocked", "Monthly gift restart"],
    ["recurring_collection_changed", "Monthly gift changed outside Core"],
    ["recurring_pause_overran", "Monthly gift not taken"],
    ["recurring_line_not_ended", "Monthly gift part not ended"],
  ])("names %s and sends it to the monthly gifts", (issue_type, label) => {
    expect(
      mapNeedsAttentionRow({
        id: "item",
        task_id: "task",
        issue_type,
        urgency: "high",
        status: "open",
        summary: "Check the subscription.",
        dedupe_key: "task-attention:task",
        first_seen_at: "2026-05-26T00:00:00Z",
        last_seen_at: "2026-05-26T01:00:00Z",
        details: { destination: "monthly_gifts" },
      }),
    ).toMatchObject({ issueLabel: label, destination: "monthly_gifts" });
  });

  it.each([
    [
      ["in_place", "dismissed"],
      ["in_place", "dismissed"],
    ],
    [["dismissed"], ["dismissed"]],
    [["in_place", "refunded"], []],
    ["dismissed", []],
    [undefined, []],
  ])("hands out the answers %j as %j", (answers, handedOut) => {
    expect(
      mapNeedsAttentionRow({
        id: "item",
        task_id: "task",
        issue_type: "recurring_request_unconfirmed",
        urgency: "high",
        status: "open",
        summary: "Check the subscription.",
        dedupe_key: "recurring-request:op",
        first_seen_at: "2026-05-26T00:00:00Z",
        last_seen_at: "2026-05-26T01:00:00.123456+00:00",
        details: { destination: "monthly_gifts", answers },
      }),
    ).toMatchObject({
      destination: "monthly_gifts",
      answers: handedOut,
      lastSeenAt: "2026-05-26T01:00:00.123456+00:00",
    });
  });

  it("drops an unknown destination but keeps the gift link", () => {
    expect(
      mapNeedsAttentionRow({
        id: "item",
        task_id: null,
        issue_type: "receipt_failed",
        urgency: "critical",
        status: "open",
        summary: "Send the receipt again.",
        dedupe_key: "key",
        first_seen_at: "2026-05-26T00:00:00Z",
        last_seen_at: "2026-05-26T01:00:00Z",
        details: { contributionId: "gift", destination: "somewhere_else" },
      }),
    ).toMatchObject({ contributionId: "gift", destination: null });
  });

  it.each(["future_issue", "constructor", "toString"])(
    "keeps %s as the label for an unknown issue",
    (issue_type) => {
      expect(
        mapNeedsAttentionRow({
          id: "item",
          task_id: null,
          issue_type,
          urgency: "normal",
          status: "open",
          summary: "Review",
          dedupe_key: "key",
          first_seen_at: "2026-05-26T00:00:00Z",
          last_seen_at: "2026-05-26T01:00:00Z",
          details: null,
        }).issueLabel,
      ).toBe(issue_type);
    },
  );

  it("groups by urgency and issue type with critical items first", () => {
    const groups = buildNeedsAttentionGroups([
      {
        id: "attention_2",
        taskId: "task_2",
        issueType: "crm_post_failed",
        issueLabel: "CRM post",
        urgency: "high",
        status: "open",
        summary: "CRM post failed",
        contributionId: "donation_2",
        donorId: null,
        destination: null,
        answers: [],
        firstSeenAt: "2026-05-26T00:00:00.000Z",
        lastSeenAt: "2026-05-26T01:00:00.000Z",
      },
      {
        id: "attention_1",
        taskId: "task_1",
        issueType: "donor_notification_failed",
        issueLabel: "Donor notification",
        urgency: "critical",
        status: "open",
        summary: "Donor correction email failed",
        contributionId: "donation_1",
        donorId: "donor_1",
        destination: null,
        answers: [],
        firstSeenAt: "2026-05-26T00:00:00.000Z",
        lastSeenAt: "2026-05-26T01:00:00.000Z",
      },
    ]);

    expect(groups).toEqual([
      {
        key: "critical:donor_notification_failed",
        title: "Donor notification",
        urgency: "critical",
        count: 1,
        items: [expect.objectContaining({ id: "attention_1" })],
      },
      {
        key: "high:crm_post_failed",
        title: "CRM post",
        urgency: "high",
        count: 1,
        items: [expect.objectContaining({ id: "attention_2" })],
      },
    ]);
  });

  it("drops retired issue kinds: CRM posting is retired, so its failures are not work", () => {
    const rows = [
      { id: "a", issueType: "crm_post_failed" },
      { id: "b", issueType: "receipt_failed" },
    ];

    expect(withoutRetiredNeedsAttention(rows).map((row) => row.id)).toEqual([
      "b",
    ]);
  });
});
