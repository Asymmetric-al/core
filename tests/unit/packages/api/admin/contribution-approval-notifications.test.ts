import { describe, expect, it, vi } from "vitest";

import {
  buildApprovalEmailContent,
  deliverApprovalEmailNotifications,
} from "../../../../../packages/api/src/admin/contribution-operations/approval-notification-email";
import {
  ensureCorrectionApprovalWorkflow,
  evaluatePendingApprovalSla,
  planApprovalNotifications,
  processCorrectionApprovalSla,
  recordCorrectionApprovalOutcome,
  resolveApprovalNotificationSettings,
  resolveApproverNotificationPreference,
} from "../../../../../packages/api/src/admin/contribution-operations/approval-notifications";
import { memberRow } from "../../../../fixtures/fake-service-client";
import { mailRpc } from "../email/mail-gateway-emulation";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const TENANT_ID = "tenant-1";
const REQUEST_ID = "request-1";

const allowedConsent = {
  allowed: true,
  reason: null,
  suppression_type: null,
  flags: { donor_found: false, do_not_contact: false, do_not_email: false },
  suppressions: [],
  message_type: "transactional" as const,
  rule_version: "test",
};

interface StubState {
  request: Record<string, unknown>;
  requests: Record<string, unknown>[];
  failingRequestUpdateIds: Set<string>;
  failingSlaNotificationRequestIds: Set<string>;
  lostApprovalTaskUpdateTo: string | null;
  statusBeforeApprovalTaskUpdate: string | null;
  statusBeforeSlaUpdateIds: Map<string, string>;
  approvalPolicy: Record<string, unknown> | null;
  approvalSettings: Record<string, unknown> | null;
  failingSettingsRead?: boolean;
  approvers: Record<string, unknown>[];
  preferences: Record<string, unknown>[];
  approvalNotifications: Record<string, unknown>[];
  queues: Record<string, unknown>[];
  tasks: Record<string, unknown>[];
  taskLinks: Record<string, unknown>[];
  taskEvents: Record<string, unknown>[];
  auditEvents: Record<string, unknown>[];
  mailLogs: Record<string, unknown>[];
}

function pendingRequest(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: REQUEST_ID,
    tenant_id: TENANT_ID,
    donation_id: "donation-1",
    action_type: "amount_correction",
    payload: { amount: 20_000 },
    reason: "Donor reported the wrong amount",
    requested_by_profile_id: "requester-1",
    source_surface: "donor_crm_record",
    status: "pending",
    expected_revision: null,
    idempotency_key: "request-key",
    receipt_delivery_proposal: {},
    decided_by_profile_id: null,
    decided_at: null,
    decision_reason: null,
    applied_adjustment_id: null,
    approval_task_id: null,
    follow_up_task_id: null,
    last_reminder_at: null,
    escalated_at: null,
    created_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function stubState(): StubState {
  const request = pendingRequest();

  return {
    request,
    requests: [request],
    failingRequestUpdateIds: new Set(),
    failingSlaNotificationRequestIds: new Set(),
    lostApprovalTaskUpdateTo: null,
    statusBeforeApprovalTaskUpdate: null,
    statusBeforeSlaUpdateIds: new Map(),
    approvalPolicy: null,
    approvalSettings: null,
    approvers: [{ id: "approver-1" }, { id: "approver-2" }],
    preferences: [],
    approvalNotifications: [],
    queues: [],
    tasks: [],
    taskLinks: [],
    taskEvents: [],
    auditEvents: [],
    mailLogs: [],
  };
}

class QueryBuilder {
  private operation: "select" | "insert" | "upsert" | "update" = "select";
  private payload: unknown = null;
  private maybeSingleResult = false;
  private statusFilter: string | null = null;
  private idFilter: string | null = null;
  private bounds: [number, number] | null = null;

  constructor(
    private readonly table: string,
    private readonly state: StubState,
  ) {}

  select() {
    return this;
  }

  insert(payload: unknown) {
    this.operation = "insert";
    this.payload = payload;

    return this;
  }

  upsert(payload: unknown) {
    this.operation = "upsert";
    this.payload = payload;

    return this;
  }

  update(payload: unknown) {
    this.operation = "update";
    this.payload = payload;

    return this;
  }

  eq(column: string, value: unknown) {
    if (column === "status" && typeof value === "string") {
      this.statusFilter = value;
    }

    if (column === "id" && typeof value === "string") {
      this.idFilter = value;
    }

    return this;
  }

  in() {
    return this;
  }

  order() {
    return this;
  }

  /** The preferences read is paged to the end (round 2 on WP2a, R2). */
  range(from: number, to: number) {
    this.bounds = [from, to];

    return this;
  }

  is() {
    return this;
  }

  single() {
    this.maybeSingleResult = true;

    return this;
  }

  maybeSingle() {
    this.maybeSingleResult = true;

    return this;
  }

  private resolve(): {
    data: unknown;
    error: { message: string } | null;
  } {
    if (this.table === "contribution_correction_requests") {
      if (this.operation === "update") {
        const payload =
          typeof this.payload === "object" &&
          this.payload !== null &&
          !Array.isArray(this.payload)
            ? (this.payload as Record<string, unknown>)
            : {};

        const targetRequest =
          this.state.requests.find((row) => row.id === this.idFilter) ??
          this.state.request;

        const targetRequestId =
          typeof targetRequest.id === "string" ? targetRequest.id : "";

        if (this.state.failingRequestUpdateIds.has(targetRequestId)) {
          return {
            data: null,
            error: { message: `failed to update ${targetRequestId}` },
          };
        }

        if (
          "approval_task_id" in payload &&
          this.state.statusBeforeApprovalTaskUpdate
        ) {
          targetRequest.status = this.state.statusBeforeApprovalTaskUpdate;
          this.state.statusBeforeApprovalTaskUpdate = null;
        }

        if (
          ("last_reminder_at" in payload || "escalated_at" in payload) &&
          this.state.statusBeforeSlaUpdateIds.has(targetRequestId)
        ) {
          targetRequest.status =
            this.state.statusBeforeSlaUpdateIds.get(targetRequestId);
          this.state.statusBeforeSlaUpdateIds.delete(targetRequestId);
        }

        if (
          this.statusFilter !== null &&
          targetRequest.status !== this.statusFilter
        ) {
          return { data: [], error: null };
        }

        if (
          "approval_task_id" in payload &&
          this.state.lostApprovalTaskUpdateTo
        ) {
          targetRequest.approval_task_id = this.state.lostApprovalTaskUpdateTo;

          return { data: [], error: null };
        }

        Object.assign(targetRequest, this.payload);

        return {
          data: [
            {
              id: targetRequest.id,
              approval_task_id: targetRequest.approval_task_id,
            },
          ],
          error: null,
        };
      }

      if (this.idFilter) {
        const row =
          this.state.requests.find((request) => request.id === this.idFilter) ??
          this.state.request;

        return { data: { ...row }, error: null };
      }

      if (this.maybeSingleResult) {
        return { data: { ...this.state.request }, error: null };
      }

      const rows =
        this.statusFilter === "pending"
          ? this.state.requests.filter((row) => row.status === "pending")
          : this.state.requests;

      return { data: rows.map((row) => ({ ...row })), error: null };
    }

    if (this.table === "contribution_approval_notification_settings") {
      if (this.state.failingSettingsRead) {
        return { data: null, error: { message: "settings read failed" } };
      }

      return { data: this.state.approvalSettings, error: null };
    }

    if (this.table === "contribution_approval_policies") {
      return { data: this.state.approvalPolicy, error: null };
    }

    if (this.table === "profiles") {
      return { data: this.state.approvers, error: null };
    }

    if (this.table === "contribution_approval_notification_preferences") {
      if (this.maybeSingleResult) {
        return { data: this.state.preferences[0] ?? null, error: null };
      }

      const rows = this.state.preferences;

      return {
        data: this.bounds
          ? rows.slice(this.bounds[0], this.bounds[1] + 1)
          : rows,
        error: null,
      };
    }

    if (this.table === "contribution_approval_notifications") {
      if (this.operation === "upsert") {
        const rows = (
          Array.isArray(this.payload) ? this.payload : [this.payload]
        ) as Record<string, unknown>[];

        const inserted: Record<string, unknown>[] = [];

        for (const row of rows) {
          const existing = this.state.approvalNotifications.some(
            (notification) => notification.dedupe_key === row.dedupe_key,
          );

          if (existing) {
            continue;
          }

          const stored = {
            id: `notification-${this.state.approvalNotifications.length + 1}`,
            ...row,
          };

          this.state.approvalNotifications.push(stored);
          inserted.push({ id: stored.id, dedupe_key: stored.dedupe_key });
        }

        return { data: inserted, error: null };
      }
    }

    if (this.table === "mission_control_queues") {
      if (this.operation === "upsert") {
        this.state.queues.push(this.payload as Record<string, unknown>);
      }

      return { data: { id: "queue-1" }, error: null };
    }

    if (this.table === "mission_control_tasks") {
      if (this.operation === "insert") {
        this.state.tasks.push({
          id: "task-1",
          ...(this.payload as Record<string, unknown>),
        });

        return { data: { id: "task-1" }, error: null };
      }

      if (this.operation === "update") {
        const task = this.state.tasks.find((row) => row.id === this.idFilter);

        if (task) {
          Object.assign(task, this.payload);
        }
      }

      return { data: null, error: null };
    }

    if (this.table === "mission_control_task_links") {
      if (this.operation === "insert") {
        this.state.taskLinks.push(
          ...((Array.isArray(this.payload)
            ? this.payload
            : [this.payload]) as Record<string, unknown>[]),
        );
      }

      return { data: null, error: null };
    }

    if (this.table === "mission_control_task_events") {
      if (this.operation === "insert") {
        this.state.taskEvents.push(this.payload as Record<string, unknown>);
      }

      return { data: null, error: null };
    }

    if (this.table === "contribution_operation_audit_events") {
      if (this.operation === "insert") {
        this.state.auditEvents.push({
          id: "audit-1",
          ...(this.payload as Record<string, unknown>),
        });
      }

      return { data: { id: "audit-1" }, error: null };
    }

    return { data: null, error: null };
  }

  then<TResult>(
    onfulfilled: (value: {
      data: unknown;
      error: { message: string } | null;
    }) => TResult,
  ): Promise<TResult> {
    return Promise.resolve(this.resolve()).then(onfulfilled);
  }
}

function resolveApprovalSlaNotificationsRpc(
  state: StubState,
  params: Record<string, unknown>,
): { data: unknown; error: { message: string } | null } {
  const requestId =
    typeof params.p_correction_request_id === "string"
      ? params.p_correction_request_id
      : REQUEST_ID;

  const targetRequest =
    state.requests.find((row) => row.id === requestId) ?? state.request;

  if (state.statusBeforeSlaUpdateIds.has(requestId)) {
    targetRequest.status = state.statusBeforeSlaUpdateIds.get(requestId);
    state.statusBeforeSlaUpdateIds.delete(requestId);
  }

  if (targetRequest.status !== "pending") {
    return {
      data: [{ notifications_created: 0, stamped: false }],
      error: null,
    };
  }

  if (state.failingRequestUpdateIds.has(requestId)) {
    return {
      data: null,
      error: { message: `failed to update ${requestId}` },
    };
  }

  if (state.failingSlaNotificationRequestIds.has(requestId)) {
    return {
      data: null,
      error: { message: `failed to persist SLA notifications ${requestId}` },
    };
  }

  const notifications = Array.isArray(params.p_notifications)
    ? (params.p_notifications as Record<string, unknown>[])
    : [];

  let notificationsCreated = 0;

  for (const notification of notifications) {
    const existing = state.approvalNotifications.some(
      (stored) => stored.dedupe_key === notification.dedupe_key,
    );

    if (existing) {
      continue;
    }

    state.approvalNotifications.push({
      id: `notification-${state.approvalNotifications.length + 1}`,
      tenant_id: params.p_tenant_id,
      correction_request_id: requestId,
      recipient_profile_id: notification.recipient_profile_id,
      channel: notification.channel,
      kind: notification.kind,
      dedupe_key: notification.dedupe_key,
      payload: params.p_payload,
    });
    notificationsCreated += 1;
  }

  if (params.p_sla_field === "last_reminder_at") {
    targetRequest.last_reminder_at = params.p_sla_timestamp;
  }

  if (params.p_sla_field === "escalated_at") {
    targetRequest.escalated_at = params.p_sla_timestamp;
  }

  targetRequest.updated_at = params.p_sla_timestamp;

  return {
    data: [{ notifications_created: notificationsCreated, stamped: true }],
    error: null,
  };
}

function createStub(state: StubState): AdminSupabaseClient {
  return {
    from(table: string) {
      return new QueryBuilder(table, state);
    },
    rpc(name: string, params: Record<string, unknown>) {
      if (name.startsWith("mail_delivery_")) {
        return mailRpc(
          { logs: state.mailLogs, gift: () => undefined },
          name,
          params,
        );
      }

      // AL-2675 (WP2a sweep; NR-68): approvers and email recipients are
      // members of the tenant, read through tenant_member_profiles. The
      // stub's approvers are live tenant administrators there, the holders of
      // contributions.approve_corrections; profiles are read by id.
      if (name === "tenant_member_profiles") {
        // The reader goes on until a page comes back empty (round 2, R2).
        if (params.p_after_membership_id) {
          return Promise.resolve({ data: [], error: null });
        }

        const ids = params.p_profile_ids as string[] | null;

        return Promise.resolve({
          data: state.approvers
            .map((row) => String(row.id))
            .filter((id) => !ids || ids.includes(id))
            .map((id) => memberRow({ profileId: id, isTenantAdmin: true })),
          error: null,
        });
      }

      if (name === "ensure_contribution_approval_sla_notifications") {
        return Promise.resolve(
          resolveApprovalSlaNotificationsRpc(state, params),
        );
      }

      return Promise.resolve({
        data: null,
        error: { message: `Unhandled RPC ${name}` },
      });
    },
  } as unknown as AdminSupabaseClient;
}

describe("admin/contribution-operations/approval-notifications", () => {
  it("uses conservative defaults: task and in-app on, email off", () => {
    const settings = resolveApprovalNotificationSettings(null);
    expect(settings).toEqual({
      createApprovalTask: true,
      inAppEnabled: true,
      emailEnabled: false,
    });

    const preference = resolveApproverNotificationPreference(null);
    expect(preference).toEqual({ inAppEnabled: true, emailEnabled: false });
  });

  it("plans at most one approval task per correction request", () => {
    const settings = resolveApprovalNotificationSettings(null);

    const fresh = planApprovalNotifications({
      requestId: "request-1",
      settings,
      eligibleApprovers: [
        {
          profileId: "approver-1",
          preference: { inAppEnabled: true, emailEnabled: false },
        },
      ],
      existingTaskId: null,
    });

    expect(fresh.createTask).toBe(true);

    const replay = planApprovalNotifications({
      requestId: "request-1",
      settings,
      eligibleApprovers: [
        {
          profileId: "approver-1",
          preference: { inAppEnabled: true, emailEnabled: false },
        },
      ],
      existingTaskId: "task-1",
    });

    expect(replay.createTask).toBe(false);
  });

  it("does not plan an approval task when no approver is eligible", () => {
    const settings = resolveApprovalNotificationSettings(null);

    const plan = planApprovalNotifications({
      requestId: "request-1",
      settings,
      eligibleApprovers: [],
      existingTaskId: null,
    });

    expect(plan).toEqual({
      createTask: false,
      notifications: [],
    });
  });

  it("delivers per preferences without letting preferences widen who is notified", () => {
    const settings = resolveApprovalNotificationSettings({
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: true,
    });

    const plan = planApprovalNotifications({
      requestId: "request-1",
      settings,
      eligibleApprovers: [
        {
          profileId: "approver-in-app",
          preference: { inAppEnabled: true, emailEnabled: false },
        },
        {
          profileId: "approver-both",
          preference: { inAppEnabled: true, emailEnabled: true },
        },
        {
          profileId: "approver-quiet",
          preference: { inAppEnabled: false, emailEnabled: false },
        },
      ],
      existingTaskId: null,
    });

    const byRecipient = new Map<string, string[]>();

    for (const notification of plan.notifications) {
      const channels = byRecipient.get(notification.recipientProfileId) ?? [];
      channels.push(notification.channel);
      byRecipient.set(notification.recipientProfileId, channels);
    }

    expect(byRecipient.get("approver-in-app")).toEqual(["in_app"]);
    expect(byRecipient.get("approver-both")).toEqual(["in_app", "email"]);
    expect(byRecipient.has("approver-quiet")).toBe(false);
    // Only eligible approvers can ever appear in the plan; a preference row
    // for anyone else has no input path, so it cannot grant approval reach.
    expect(byRecipient.size).toBe(2);
  });

  it("suppresses email when the tenant has it disabled even if the user opted in", () => {
    const plan = planApprovalNotifications({
      requestId: "request-1",
      settings: resolveApprovalNotificationSettings({
        email_enabled: false,
      }),
      eligibleApprovers: [
        {
          profileId: "approver-1",
          preference: { inAppEnabled: true, emailEnabled: true },
        },
      ],
      existingTaskId: null,
    });

    expect(
      plan.notifications.filter((entry) => entry.channel === "email"),
    ).toHaveLength(0);
  });

  it("produces stable dedupe keys so retried deliveries are idempotent", () => {
    const settings = resolveApprovalNotificationSettings(null);

    const planA = planApprovalNotifications({
      requestId: "request-1",
      settings,
      eligibleApprovers: [
        {
          profileId: "approver-1",
          preference: { inAppEnabled: true, emailEnabled: false },
        },
      ],
      existingTaskId: null,
    });

    const planB = planApprovalNotifications({
      requestId: "request-1",
      settings,
      eligibleApprovers: [
        {
          profileId: "approver-1",
          preference: { inAppEnabled: true, emailEnabled: false },
        },
      ],
      existingTaskId: null,
    });

    expect(planA.notifications[0]!.dedupeKey).toBe(
      planB.notifications[0]!.dedupeKey,
    );
  });

  it("derives reminder, escalation, and pending-too-long state from tenant timing", () => {
    const base = {
      status: "pending",
      createdAt: "2026-06-01T00:00:00.000Z",
      lastReminderAt: null,
      escalatedAt: null,
      reminderHours: 24,
      escalationHours: 72,
    };

    expect(
      evaluatePendingApprovalSla({ ...base, now: "2026-06-01T12:00:00.000Z" }),
    ).toEqual({
      reminderDue: false,
      escalationDue: false,
      pendingTooLong: false,
    });

    expect(
      evaluatePendingApprovalSla({ ...base, now: "2026-06-02T01:00:00.000Z" }),
    ).toEqual({
      reminderDue: true,
      escalationDue: false,
      pendingTooLong: true,
    });

    // A recent reminder keeps things quiet until the next interval.
    expect(
      evaluatePendingApprovalSla({
        ...base,
        lastReminderAt: "2026-06-02T01:00:00.000Z",
        now: "2026-06-02T12:00:00.000Z",
      }).reminderDue,
    ).toBe(false);

    // Escalation fires once after the configured interval.
    const escalated = evaluatePendingApprovalSla({
      ...base,
      lastReminderAt: "2026-06-03T00:00:00.000Z",
      now: "2026-06-04T01:00:00.000Z",
    });

    expect(escalated.escalationDue).toBe(true);
    expect(
      evaluatePendingApprovalSla({
        ...base,
        escalatedAt: "2026-06-04T01:00:00.000Z",
        now: "2026-06-05T00:00:00.000Z",
      }).escalationDue,
    ).toBe(false);

    // Escalation disabled when not configured.
    expect(
      evaluatePendingApprovalSla({
        ...base,
        escalationHours: null,
        now: "2026-06-10T00:00:00.000Z",
      }).escalationDue,
    ).toBe(false);

    // Decided requests never remind or escalate (and nothing auto-approves).
    expect(
      evaluatePendingApprovalSla({
        ...base,
        status: "approved",
        now: "2026-06-10T00:00:00.000Z",
      }),
    ).toEqual({
      reminderDue: false,
      escalationDue: false,
      pendingTooLong: false,
    });
  });

  it("creates one approval task, approver notifications, and an audit event", async () => {
    const state = stubState();
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: true,
    };
    state.preferences = [
      {
        profile_id: "approver-2",
        in_app_enabled: true,
        email_enabled: true,
      },
    ];

    const outcome = await ensureCorrectionApprovalWorkflow({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
    });

    expect(outcome).toEqual({
      approvalTaskId: "task-1",
      notificationsCreated: 3,
    });
    expect(state.request.approval_task_id).toBe("task-1");
    expect(state.tasks[0]).toMatchObject({
      source_module: "contribution_operations",
      issue_type: "correction_review",
      queue_id: "queue-1",
    });
    expect(state.approvalNotifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          recipient_profile_id: "approver-1",
          channel: "in_app",
          kind: "approval_requested",
        }),
        expect.objectContaining({
          recipient_profile_id: "approver-2",
          channel: "email",
          kind: "approval_requested",
        }),
      ]),
    );
    expect(state.auditEvents[0]).toMatchObject({
      tenant_id: TENANT_ID,
      donation_id: "donation-1",
      operation: "amount_correction",
      downstream_effects: expect.objectContaining({
        correctionRequestId: REQUEST_ID,
        approvalTaskId: "task-1",
        approverNotifications: 3,
      }),
    });
  });

  it("does not notify the requester as an approver under separation of duties", async () => {
    const state = stubState();
    state.approvers = [{ id: "requester-1" }, { id: "approver-1" }];
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: false,
    };

    const outcome = await ensureCorrectionApprovalWorkflow({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
    });

    expect(outcome).toEqual({
      approvalTaskId: "task-1",
      notificationsCreated: 1,
    });
    expect(state.approvalNotifications).toEqual([
      expect.objectContaining({
        recipient_profile_id: "approver-1",
        channel: "in_app",
        kind: "approval_requested",
      }),
    ]);
  });

  it("does not create an approval task when requester filtering leaves no approvers", async () => {
    const state = stubState();
    state.approvers = [{ id: "requester-1" }];
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: false,
    };

    const outcome = await ensureCorrectionApprovalWorkflow({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
    });

    expect(outcome).toEqual({
      approvalTaskId: null,
      notificationsCreated: 0,
    });
    expect(state.request.approval_task_id).toBeNull();
    expect(state.tasks).toHaveLength(0);
    expect(state.approvalNotifications).toHaveLength(0);
    expect(state.auditEvents).toHaveLength(0);
  });

  it("allows requester notifications when the ownership policy permits one approver", async () => {
    const state = stubState();
    state.approvers = [{ id: "requester-1" }];
    state.approvalPolicy = {
      ownership_mode: "one_approver",
    };
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: false,
    };

    const outcome = await ensureCorrectionApprovalWorkflow({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
    });

    expect(outcome.notificationsCreated).toBe(1);
    expect(state.approvalNotifications).toEqual([
      expect.objectContaining({
        recipient_profile_id: "requester-1",
        channel: "in_app",
        kind: "approval_requested",
      }),
    ]);
  });

  it("uses the persisted approval task when a concurrent caller wins the link update", async () => {
    const state = stubState();
    state.lostApprovalTaskUpdateTo = "task-winner";

    const outcome = await ensureCorrectionApprovalWorkflow({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
    });

    expect(outcome.approvalTaskId).toBe("task-winner");
    expect(state.request.approval_task_id).toBe("task-winner");
    expect(state.tasks[0]).toMatchObject({
      id: "task-1",
      status: "dismissed",
      dismissed_reason:
        "Duplicate approval task superseded by concurrent workflow setup.",
    });
    expect(state.auditEvents[0]).toMatchObject({
      downstream_effects: expect.objectContaining({
        approvalTaskId: "task-winner",
      }),
    });
  });

  it("dismisses a created task and skips notifications when the request is decided during workflow setup", async () => {
    const state = stubState();
    state.statusBeforeApprovalTaskUpdate = "approved";

    const outcome = await ensureCorrectionApprovalWorkflow({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
    });

    expect(outcome).toEqual({
      approvalTaskId: null,
      notificationsCreated: 0,
    });
    expect(state.request.status).toBe("approved");
    expect(state.request.approval_task_id).toBeNull();
    expect(state.tasks[0]).toMatchObject({
      id: "task-1",
      status: "dismissed",
      dismissed_reason:
        "Duplicate approval task superseded by concurrent workflow setup.",
    });
    expect(state.approvalNotifications).toHaveLength(0);
    expect(state.auditEvents).toHaveLength(0);
  });

  it("does not duplicate audit events on a pure workflow replay", async () => {
    const state = stubState();
    state.request.approval_task_id = "task-existing";
    state.approvalNotifications.push(
      {
        dedupe_key:
          "correction-request/request-1/approval_requested/in_app/approver-1",
      },
      {
        dedupe_key:
          "correction-request/request-1/approval_requested/in_app/approver-2",
      },
    );

    const outcome = await ensureCorrectionApprovalWorkflow({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
    });

    expect(outcome).toEqual({
      approvalTaskId: "task-existing",
      notificationsCreated: 0,
    });
    expect(state.tasks).toHaveLength(0);
    expect(state.auditEvents).toHaveLength(0);
  });

  it("records approval outcomes by completing tasks and notifying the requester", async () => {
    const state = stubState();
    state.request.approval_task_id = "task-1";
    state.tasks.push({
      id: "task-1",
      tenant_id: TENANT_ID,
      status: "open",
    });

    await recordCorrectionApprovalOutcome({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      request: {
        id: REQUEST_ID,
        tenantId: TENANT_ID,
        donationId: "donation-1",
        actionType: "amount_correction",
        payload: {},
        reason: "Donor reported the wrong amount",
        requestedByProfileId: "requester-1",
        sourceSurface: "donor_crm_record",
        status: "approved",
        expectedRevision: null,
        receiptDeliveryProposal: {},
        decidedByProfileId: "approver-1",
        decidedAt: "2026-06-02T00:00:00.000Z",
        decisionReason: null,
        appliedAdjustmentId: "adjustment-1",
        approvalTaskId: "task-1",
        followUpTaskId: null,
        lastReminderAt: null,
        escalatedAt: null,
        createdAt: "2026-06-01T00:00:00.000Z",
      },
      decision: "approved",
      decisionReason: null,
    });

    expect(state.tasks[0]).toMatchObject({
      status: "completed",
      completed_at: expect.any(String),
      updated_at: expect.any(String),
    });
    expect(state.approvalNotifications).toEqual([
      expect.objectContaining({
        recipient_profile_id: "requester-1",
        kind: "outcome",
        dedupe_key: "correction-request/request-1/outcome/approved/requester",
      }),
    ]);
  });

  it("processes pending approval SLA reminders and escalations without approving", async () => {
    const state = stubState();
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: false,
    };

    const outcome = await processCorrectionApprovalSla({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      policy: { reminderHours: 24, escalationHours: 72 },
      now: "2026-06-04T01:00:00.000Z",
    });

    expect(outcome).toEqual({ remindersSent: 2, escalationsSent: 2 });
    expect(state.request.status).toBe("pending");
    expect(state.request.last_reminder_at).toBe("2026-06-04T01:00:00.000Z");
    expect(state.request.escalated_at).toBe("2026-06-04T01:00:00.000Z");
    expect(
      state.approvalNotifications.map((notification) => notification.kind),
    ).toEqual(["reminder", "reminder", "escalation", "escalation"]);
  });

  it("excludes the requester from SLA reminder and escalation notifications", async () => {
    const state = stubState();
    state.approvers = [{ id: "requester-1" }, { id: "approver-1" }];
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: false,
    };

    const outcome = await processCorrectionApprovalSla({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      policy: { reminderHours: 24, escalationHours: 72 },
      now: "2026-06-04T01:00:00.000Z",
    });

    expect(outcome).toEqual({ remindersSent: 1, escalationsSent: 1 });
    expect(state.approvalNotifications).toEqual([
      expect.objectContaining({
        recipient_profile_id: "approver-1",
        kind: "reminder",
      }),
      expect.objectContaining({
        recipient_profile_id: "approver-1",
        kind: "escalation",
      }),
    ]);
  });

  it("skips SLA notifications when the request is decided before atomic delivery", async () => {
    const state = stubState();
    state.statusBeforeSlaUpdateIds.set(REQUEST_ID, "approved");
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: false,
    };

    const outcome = await processCorrectionApprovalSla({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      policy: { reminderHours: 24, escalationHours: 72 },
      now: "2026-06-04T01:00:00.000Z",
    });

    expect(outcome).toEqual({ remindersSent: 0, escalationsSent: 0 });
    expect(state.request.status).toBe("approved");
    expect(state.request.last_reminder_at).toBeNull();
    expect(state.request.escalated_at).toBeNull();
    expect(state.approvalNotifications).toHaveLength(0);
  });

  it("does not stamp reminder state when notification delivery fails", async () => {
    const state = stubState();
    state.failingSlaNotificationRequestIds.add(REQUEST_ID);
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: false,
    };

    await expect(
      processCorrectionApprovalSla({
        supabaseAdmin: createStub(state),
        tenantId: TENANT_ID,
        policy: { reminderHours: 24, escalationHours: null },
        now: "2026-06-02T01:00:00.000Z",
      }),
    ).rejects.toThrow(
      "Failed to process 1 correction approval SLA request(s): request-1: failed to persist SLA notifications request-1",
    );

    expect(state.request.last_reminder_at).toBeNull();
    expect(state.request.escalated_at).toBeNull();
    expect(state.approvalNotifications).toHaveLength(0);
  });

  it("does not stamp escalation state when notification delivery fails", async () => {
    const state = stubState();
    state.request.last_reminder_at = "2026-06-04T00:30:00.000Z";
    state.failingSlaNotificationRequestIds.add(REQUEST_ID);
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: false,
    };

    await expect(
      processCorrectionApprovalSla({
        supabaseAdmin: createStub(state),
        tenantId: TENANT_ID,
        policy: { reminderHours: 24, escalationHours: 72 },
        now: "2026-06-04T01:00:00.000Z",
      }),
    ).rejects.toThrow(
      "Failed to process 1 correction approval SLA request(s): request-1: failed to persist SLA notifications request-1",
    );

    expect(state.request.last_reminder_at).toBe("2026-06-04T00:30:00.000Z");
    expect(state.request.escalated_at).toBeNull();
    expect(state.approvalNotifications).toHaveLength(0);
  });

  it("marks reminder and escalation handled even when no notifications are deliverable", async () => {
    const state = stubState();
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: false,
      email_enabled: false,
    };

    const outcome = await processCorrectionApprovalSla({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      policy: { reminderHours: 24, escalationHours: 72 },
      now: "2026-06-04T01:00:00.000Z",
    });

    expect(outcome).toEqual({ remindersSent: 0, escalationsSent: 0 });
    expect(state.approvalNotifications).toHaveLength(0);
    expect(state.request.last_reminder_at).toBe("2026-06-04T01:00:00.000Z");
    expect(state.request.escalated_at).toBe("2026-06-04T01:00:00.000Z");
  });

  it("does not immediately reprocess an undeliverable reminder cycle", async () => {
    const state = stubState();
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: false,
      email_enabled: false,
    };

    const firstOutcome = await processCorrectionApprovalSla({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      policy: { reminderHours: 24, escalationHours: 72 },
      now: "2026-06-02T01:00:00.000Z",
    });

    const lastReminderAt = state.request.last_reminder_at;

    const secondOutcome = await processCorrectionApprovalSla({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      policy: { reminderHours: 24, escalationHours: 72 },
      now: "2026-06-02T02:00:00.000Z",
    });

    expect(firstOutcome).toEqual({ remindersSent: 0, escalationsSent: 0 });
    expect(secondOutcome).toEqual({ remindersSent: 0, escalationsSent: 0 });
    expect(state.approvalNotifications).toHaveLength(0);
    expect(lastReminderAt).toBe("2026-06-02T01:00:00.000Z");
    expect(state.request.last_reminder_at).toBe(lastReminderAt);
    expect(state.request.escalated_at).toBeNull();
  });

  it("stamps reminder SLA state when a retry dedupes existing notifications", async () => {
    const state = stubState();
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: false,
    };
    state.approvalNotifications.push(
      {
        dedupe_key:
          "correction-request/request-1/reminder/in_app/approver-1/round-1",
      },
      {
        dedupe_key:
          "correction-request/request-1/reminder/in_app/approver-2/round-1",
      },
    );

    const outcome = await processCorrectionApprovalSla({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      policy: { reminderHours: 24, escalationHours: 72 },
      now: "2026-06-02T01:00:00.000Z",
    });

    expect(outcome).toEqual({ remindersSent: 0, escalationsSent: 0 });
    expect(state.approvalNotifications).toHaveLength(2);
    expect(state.request.last_reminder_at).toBe("2026-06-02T01:00:00.000Z");
    expect(state.request.escalated_at).toBeNull();
  });

  it("stamps escalation SLA state when a retry dedupes existing notifications", async () => {
    const state = stubState();
    state.request.last_reminder_at = "2026-06-04T00:30:00.000Z";
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: false,
    };
    state.approvalNotifications.push(
      {
        dedupe_key: "correction-request/request-1/escalation/in_app/approver-1",
      },
      {
        dedupe_key: "correction-request/request-1/escalation/in_app/approver-2",
      },
    );

    const outcome = await processCorrectionApprovalSla({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      policy: { reminderHours: 24, escalationHours: 72 },
      now: "2026-06-04T01:00:00.000Z",
    });

    expect(outcome).toEqual({ remindersSent: 0, escalationsSent: 0 });
    expect(state.approvalNotifications).toHaveLength(2);
    expect(state.request.last_reminder_at).toBe("2026-06-04T00:30:00.000Z");
    expect(state.request.escalated_at).toBe("2026-06-04T01:00:00.000Z");
  });

  it("continues processing later SLA rows when one request update fails", async () => {
    const state = stubState();

    const secondRequest = pendingRequest({
      id: "request-2",
      donation_id: "donation-2",
    });

    state.requests.push(secondRequest);
    state.failingRequestUpdateIds.add(REQUEST_ID);
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: false,
    };

    await expect(
      processCorrectionApprovalSla({
        supabaseAdmin: createStub(state),
        tenantId: TENANT_ID,
        policy: { reminderHours: 24, escalationHours: 72 },
        now: "2026-06-02T01:00:00.000Z",
      }),
    ).rejects.toThrow(
      "Failed to process 1 correction approval SLA request(s): request-1: failed to update request-1",
    );

    expect(state.request.last_reminder_at).toBeNull();
    expect(secondRequest.last_reminder_at).toBe("2026-06-02T01:00:00.000Z");
    expect(
      state.approvalNotifications.filter(
        (notification) => notification.correction_request_id === "request-2",
      ),
    ).toHaveLength(2);
  });
});

describe("approval notification email delivery (#262)", () => {
  const emailSendingSettings = {
    apiKey: "resend-key",
    fromEmail: "mc@example.test",
    fromName: "Mission Control",
    replyToEmail: null,
  };

  function emailEnabledState() {
    const state = stubState();
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: true,
    };
    state.approvers = [
      {
        id: "approver-1",
        email: "approver-one@example.test",
        display_name: "Approver One",
        first_name: null,
        last_name: null,
      },
    ];
    state.preferences = [
      {
        profile_id: "approver-1",
        in_app_enabled: true,
        email_enabled: true,
      },
    ];

    return state;
  }

  it("sends approval-request emails through the tenant sender keyed by the dedupe key", async () => {
    const state = emailEnabledState();

    const sendEmail = vi
      .fn()
      .mockResolvedValue({ success: true, messageId: "email-1" });

    const result = await ensureCorrectionApprovalWorkflow({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      dependencies: {
        sendEmail,
        resolveSendingSettings: vi.fn().mockResolvedValue(emailSendingSettings),
        evaluateConsent: vi.fn().mockResolvedValue(allowedConsent),
      },
    });

    expect(result.notificationsCreated).toBeGreaterThan(0);
    expect(sendEmail).toHaveBeenCalledOnce();
    const [apiKey, options] = sendEmail.mock.calls[0]!;
    expect(apiKey).toBe("resend-key");
    expect(options.to).toEqual({
      email: "approver-one@example.test",
      name: "Approver One",
    });
    expect(options.subject).toMatch(/approval needed/i);
    expect(options.idempotencyKey).toBe(
      `approval-notification/${TENANT_ID}/correction-request/${REQUEST_ID}/approval_requested/email/approver-1`,
    );
    expect(options.tags).toEqual([{ name: "asym_record", value: "1" }]);
    expect(options.customArgs).toBeUndefined();
    expect(state.mailLogs).toHaveLength(1);
    expect(state.mailLogs[0]).toMatchObject({
      status: "sent",
      purpose: "approval_notice",
      source_kind: "correction_request",
      source_id: REQUEST_ID,
      staged_gift_id: null,
      recipient_kind: "profile",
      recipient_id: "approver-1",
      idempotency_key: options.idempotencyKey,
    });
    expect(JSON.stringify(state.mailLogs[0])).not.toContain("@");
  });

  it("AL-2681 P3: an approver whose address is suppressed gets no call; the record reads suppressed and the workflow goes on", async () => {
    const state = emailEnabledState();
    const sendEmail = vi.fn();

    const evaluateConsent = vi.fn().mockResolvedValue({
      ...allowedConsent,
      allowed: false,
      reason: "suppressed",
      suppression_type: "bounce",
      suppressions: [{ id: "suppression-1", type: "bounce" }],
    });

    const result = await ensureCorrectionApprovalWorkflow({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      dependencies: {
        sendEmail,
        resolveSendingSettings: vi.fn().mockResolvedValue(emailSendingSettings),
        evaluateConsent,
      },
    });

    expect(result.notificationsCreated).toBeGreaterThan(0);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(evaluateConsent).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      email: "approver-one@example.test",
      donorId: null,
    });
    expect(state.mailLogs).toHaveLength(1);
    expect(state.mailLogs[0]).toMatchObject({
      status: "suppressed",
      purpose: "approval_notice",
      recipient_kind: "profile",
      recipient_id: "approver-1",
    });
  });

  it("does not resend approval emails on a pure workflow replay", async () => {
    const state = emailEnabledState();

    const sendEmail = vi
      .fn()
      .mockResolvedValue({ success: true, messageId: "email-1" });

    const dependencies = {
      sendEmail,
      resolveSendingSettings: vi.fn().mockResolvedValue(emailSendingSettings),
      evaluateConsent: vi.fn().mockResolvedValue(allowedConsent),
    };

    await ensureCorrectionApprovalWorkflow({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      dependencies,
    });
    await ensureCorrectionApprovalWorkflow({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      dependencies,
    });

    expect(sendEmail).toHaveBeenCalledOnce();
  });

  it("keeps the durable workflow intact when the email provider fails", async () => {
    const state = emailEnabledState();
    const sendEmail = vi.fn().mockRejectedValue(new Error("provider down"));

    const result = await ensureCorrectionApprovalWorkflow({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      dependencies: {
        sendEmail,
        resolveSendingSettings: vi.fn().mockResolvedValue(emailSendingSettings),
        evaluateConsent: vi.fn().mockResolvedValue(allowedConsent),
      },
    });

    expect(result.notificationsCreated).toBeGreaterThan(0);
    expect(state.approvalNotifications.length).toBeGreaterThan(0);
    expect(sendEmail).toHaveBeenCalledWith(
      "resend-key",
      expect.objectContaining({
        to: { email: "approver-one@example.test", name: "Approver One" },
      }),
    );
  });

  function outcomeRequest() {
    return {
      id: REQUEST_ID,
      tenantId: TENANT_ID,
      donationId: "donation-1",
      actionType: "amount_correction" as const,
      payload: {},
      reason: "Donor reported the wrong amount",
      requestedByProfileId: "requester-1",
      sourceSurface: "donor_crm_record" as const,
      status: "approved" as const,
      expectedRevision: null,
      receiptDeliveryProposal: {},
      decidedByProfileId: "approver-1",
      decidedAt: "2026-06-02T00:00:00.000Z",
      decisionReason: "Verified with the donor.",
      appliedAdjustmentId: "adjustment-1",
      approvalTaskId: null,
      followUpTaskId: null,
      lastReminderAt: null,
      escalatedAt: null,
      createdAt: "2026-06-01T00:00:00.000Z",
    };
  }

  it("emails the requester the outcome only with tenant and requester opt-in", async () => {
    const state = stubState();
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: true,
    };
    state.approvers = [
      {
        id: "requester-1",
        email: "requester@example.test",
        display_name: "Requester",
        first_name: null,
        last_name: null,
      },
    ];
    state.preferences = [
      { profile_id: "requester-1", in_app_enabled: true, email_enabled: true },
    ];

    const sendEmail = vi
      .fn()
      .mockResolvedValue({ success: true, messageId: "email-1" });

    await recordCorrectionApprovalOutcome({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      request: outcomeRequest(),
      decision: "approved",
      decisionReason: "Verified with the donor.",
      dependencies: {
        sendEmail,
        resolveSendingSettings: vi.fn().mockResolvedValue(emailSendingSettings),
        evaluateConsent: vi.fn().mockResolvedValue(allowedConsent),
      },
    });

    const channels = state.approvalNotifications.map((row) => row.channel);
    expect(channels).toContain("in_app");
    expect(channels).toContain("email");
    expect(sendEmail).toHaveBeenCalledOnce();
    const [, options] = sendEmail.mock.calls[0]!;
    expect(options.subject).toMatch(/approved/i);
    expect(options.text).toContain("Verified with the donor.");
  });

  it("does not resend an outcome email already recorded by a partial earlier attempt", async () => {
    const state = stubState();
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: true,
    };
    state.approvers = [
      {
        id: "requester-1",
        email: "requester@example.test",
        display_name: "Requester",
        first_name: null,
        last_name: null,
      },
    ];
    state.preferences = [
      { profile_id: "requester-1", in_app_enabled: true, email_enabled: true },
    ];
    // Simulate an earlier attempt that recorded (and sent) the email row but
    // died before the in-app row landed. The retry must create the in-app
    // notification without re-sending the already-recorded email.
    state.approvalNotifications = [
      {
        id: "notification-existing",
        channel: "email",
        dedupe_key: `correction-request/${REQUEST_ID}/outcome/approved/email/requester`,
      },
    ];

    const sendEmail = vi
      .fn()
      .mockResolvedValue({ success: true, messageId: "email-1" });

    await recordCorrectionApprovalOutcome({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      request: outcomeRequest(),
      decision: "approved",
      decisionReason: "Verified with the donor.",
      dependencies: {
        sendEmail,
        resolveSendingSettings: vi.fn().mockResolvedValue(emailSendingSettings),
        evaluateConsent: vi.fn().mockResolvedValue(allowedConsent),
      },
    });

    const channels = state.approvalNotifications.map((row) => row.channel);
    expect(channels).toContain("in_app");
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("counts a resolved failure result as failed, not sent", async () => {
    const state = stubState();
    state.approvers = [
      {
        id: "approver-1",
        email: "approver-one@example.test",
        display_name: "Approver One",
        first_name: null,
        last_name: null,
      },
      {
        id: "approver-2",
        email: "approver-two@example.test",
        display_name: "Approver Two",
        first_name: null,
        last_name: null,
      },
    ];

    // sendEmail resolves { success: false } for provider/validation failures
    // instead of throwing; the delivery counters must reflect that honestly.
    const sendEmail = vi
      .fn()
      .mockResolvedValueOnce({ success: true, messageId: "email-1" })
      .mockResolvedValueOnce({
        success: false,
        error: "Invalid sender",
        errorCode: "VALIDATION_ERROR",
      });

    const result = await deliverApprovalEmailNotifications({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      notifications: [
        {
          recipientProfileId: "approver-1",
          channel: "email",
          kind: "approval_requested",
          dedupeKey: `correction-request/${REQUEST_ID}/approval_requested/email/approver-1`,
        },
        {
          recipientProfileId: "approver-2",
          channel: "email",
          kind: "approval_requested",
          dedupeKey: `correction-request/${REQUEST_ID}/approval_requested/email/approver-2`,
        },
      ],
      context: {
        requestId: REQUEST_ID,
        donationId: "donation-1",
        actionType: "amount_correction",
      },
      dependencies: {
        sendEmail,
        resolveSendingSettings: vi.fn().mockResolvedValue(emailSendingSettings),
        evaluateConsent: vi.fn().mockResolvedValue(allowedConsent),
      },
    });

    expect(result).toEqual({ attempted: 2, sent: 1, failed: 1, skipped: 0 });
  });

  it("keeps requester outcomes in-app only when tenant email is disabled", async () => {
    const state = stubState();
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: false,
    };
    state.preferences = [
      { profile_id: "requester-1", in_app_enabled: true, email_enabled: true },
    ];
    const sendEmail = vi.fn();

    await recordCorrectionApprovalOutcome({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      request: outcomeRequest(),
      decision: "rejected",
      decisionReason: "Amount did not match the deposit.",
      dependencies: {
        sendEmail,
        resolveSendingSettings: vi.fn().mockResolvedValue(emailSendingSettings),
        evaluateConsent: vi.fn().mockResolvedValue(allowedConsent),
      },
    });

    expect(state.approvalNotifications.map((row) => row.channel)).toEqual([
      "in_app",
    ]);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("escapes staff-authored decision reasons in the email html body", async () => {
    const state = stubState();
    state.approvalSettings = {
      create_approval_task: true,
      in_app_enabled: true,
      email_enabled: true,
    };
    state.approvers = [
      {
        id: "requester-1",
        email: "requester@example.test",
        display_name: "Requester",
        first_name: null,
        last_name: null,
      },
    ];
    state.preferences = [
      { profile_id: "requester-1", in_app_enabled: true, email_enabled: true },
    ];

    const sendEmail = vi
      .fn()
      .mockResolvedValue({ success: true, messageId: "email-1" });

    await recordCorrectionApprovalOutcome({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      request: outcomeRequest(),
      decision: "rejected",
      decisionReason: 'a < b & "c" <img src=x onerror=alert(1)>',
      dependencies: {
        sendEmail,
        resolveSendingSettings: vi.fn().mockResolvedValue(emailSendingSettings),
        evaluateConsent: vi.fn().mockResolvedValue(allowedConsent),
      },
    });

    expect(sendEmail).toHaveBeenCalledOnce();
    const [, options] = sendEmail.mock.calls[0]!;
    // Text keeps the verbatim reason; html escapes it.
    expect(options.text).toContain('a < b & "c" <img src=x onerror=alert(1)>');
    expect(options.html).not.toContain("<img");
    expect(options.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(options.html).toContain("a &lt; b &amp; &quot;c&quot;");
  });

  it("falls back to email-off when the gating reads fail instead of failing the decision", async () => {
    const state = stubState();
    state.failingSettingsRead = true;
    state.preferences = [
      { profile_id: "requester-1", in_app_enabled: true, email_enabled: true },
    ];
    const sendEmail = vi.fn();

    await expect(
      recordCorrectionApprovalOutcome({
        supabaseAdmin: createStub(state),
        tenantId: TENANT_ID,
        request: outcomeRequest(),
        decision: "approved",
        decisionReason: null,
        dependencies: {
          sendEmail,
          resolveSendingSettings: vi
            .fn()
            .mockResolvedValue(emailSendingSettings),
        },
      }),
    ).resolves.toBeUndefined();

    // The durable in-app outcome still records; email quietly stays off.
    expect(state.approvalNotifications.map((row) => row.channel)).toEqual([
      "in_app",
    ]);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("builds product email copy without leaking financial detail", () => {
    const requested = buildApprovalEmailContent("approval_requested", {
      requestId: "request-1",
      donationId: "donation-1",
      actionType: "amount_correction",
    });

    expect(requested.subject).toBe(
      "Correction approval needed: amount correction",
    );
    expect(requested.text).not.toMatch(/\$|amount of/i);

    const outcome = buildApprovalEmailContent("outcome", {
      requestId: "request-1",
      donationId: "donation-1",
      actionType: "amount_correction",
      decision: "rejected",
      decisionReason: "Amount did not match the deposit.",
    });

    expect(outcome.subject).toMatch(/rejected/);
    expect(outcome.text).toContain("Amount did not match the deposit.");
  });
});
