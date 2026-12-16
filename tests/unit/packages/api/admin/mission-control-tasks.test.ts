import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it, vi } from "vitest";

import { resolveMissionControlTaskAssignment } from "../../../../../packages/api/src/admin/mission-control-tasks/assignment-policy";
import { createMissionControlTask } from "../../../../../packages/api/src/admin/mission-control-tasks/service";
import {
  getSuggestedAttentionUrgency,
  recordUrgencyOverride,
} from "../../../../../packages/api/src/admin/mission-control-tasks/urgency";
import { upsertNeedsAttentionItem } from "../../../../../packages/api/src/admin/mission-control-tasks/attention";
import {
  createMissionControlTaskInSupabase,
  listContributionNeedsAttention,
} from "../../../../../packages/api/src/admin/mission-control-tasks/store";

import type { Tables, TablesInsert } from "@asym/database/types";

const queueWrite = z.object({
  tenant_id: z.string(),
  key: z.string(),
  name: z.string(),
  updated_at: z.string(),
});

const taskWrite = z.object({
  tenant_id: z.string(),
  source_module: z.string(),
  issue_type: z.string(),
  title: z.string(),
  description: z.string().nullish(),
  urgency: z.string(),
  assignee_profile_id: z.string().nullish(),
  queue_id: z.string().nullish(),
  due_at: z.string().nullish(),
  created_by_profile_id: z.string().nullish(),
  created_by_kind: z.string(),
});

const linkWrite = z.object({
  tenant_id: z.string(),
  task_id: z.string(),
  record_type: z.string(),
  record_id: z.string(),
  relationship: z.string().nullish(),
  metadata: z.record(z.string(), z.json()),
});

const eventWrite = z.object({
  tenant_id: z.string(),
  task_id: z.string(),
  actor_profile_id: z.string().nullish(),
  event_type: z.string(),
  details: z.record(z.string(), z.json()),
});

type AttentionRow = Pick<
  Tables<"mission_control_attention_items">,
  | "id"
  | "task_id"
  | "issue_type"
  | "urgency"
  | "status"
  | "summary"
  | "dedupe_key"
  | "first_seen_at"
  | "last_seen_at"
  | "details"
>;

interface StubState {
  queues: TablesInsert<"mission_control_queues">[];
  tasks: TablesInsert<"mission_control_tasks">[];
  links: TablesInsert<"mission_control_task_links">[];
  events: TablesInsert<"mission_control_task_events">[];
  attentionRows: AttentionRow[];
  excludedIssueTypes?: string[];
}

function createStub(state: StubState) {
  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.slice("/rest/v1/".length);

    if (init?.method === "POST") {
      if (table === "mission_control_queues") {
        const prefer = new Headers(init.headers).get("prefer");

        if (
          prefer?.split(",").includes("resolution=merge-duplicates") !== true ||
          searchParams.get("on_conflict") !== "tenant_id,key"
        ) {
          throw new Error("Expected a queue upsert by tenant and key");
        }

        state.queues.push(await parsePostgrestJsonBody(init, queueWrite));

        return Response.json({ id: "queue_1" });
      }

      if (table === "mission_control_tasks") {
        state.tasks.push(await parsePostgrestJsonBody(init, taskWrite));

        return Response.json({ id: "task_1" });
      }

      if (table === "mission_control_task_links") {
        const links = await parsePostgrestJsonBody(
          init,
          z.union([linkWrite, z.array(linkWrite)]),
        );

        state.links.push(...(Array.isArray(links) ? links : [links]));

        return Response.json(null);
      }

      if (table === "mission_control_task_events") {
        state.events.push(await parsePostgrestJsonBody(init, eventWrite));

        return Response.json(null);
      }
    }

    if (table === "mission_control_attention_items") {
      const status = searchParams.get("status");
      const excluded = searchParams.get("issue_type");

      const types = excluded?.startsWith("not.in.(")
        ? excluded.slice(8, -1).split(",").filter(Boolean)
        : [];

      if (excluded?.startsWith("not.in.(")) {
        state.excludedIssueTypes = types;
      }

      return Response.json(
        state.attentionRows.filter(
          (row) =>
            (!status || status === `eq.${row.status}`) &&
            !types.includes(row.issue_type),
        ),
      );
    }

    return Response.json(null);
  });
}

function stubState(): StubState {
  return {
    queues: [],
    tasks: [],
    links: [],
    events: [],
    attentionRows: [],
  };
}

describe("mission control task assignment", () => {
  it("defaults contribution follow-up tasks to actor plus Finance Operations queue", () => {
    expect(
      resolveMissionControlTaskAssignment({
        actorProfileId: "actor_1",
        defaultQueueId: "finance_queue",
        mode: "actor_and_queue",
      }),
    ).toEqual({
      assigneeProfileId: "actor_1",
      queueId: "finance_queue",
    });
  });

  it("supports actor-only and queue-only assignment settings", () => {
    expect(
      resolveMissionControlTaskAssignment({
        actorProfileId: "actor_1",
        defaultQueueId: "finance_queue",
        mode: "actor_only",
      }),
    ).toEqual({
      assigneeProfileId: "actor_1",
      queueId: null,
    });

    expect(
      resolveMissionControlTaskAssignment({
        actorProfileId: "actor_1",
        defaultQueueId: "finance_queue",
        mode: "queue_only",
      }),
    ).toEqual({
      assigneeProfileId: null,
      queueId: "finance_queue",
    });
  });
});

describe("mission control task urgency", () => {
  it("marks donor trust and money-state risks as critical", () => {
    expect(
      getSuggestedAttentionUrgency({
        issueType: "failed_refund",
        firstSeenAt: "2026-05-26T00:00:00.000Z",
        now: new Date("2026-05-26T01:00:00.000Z"),
      }),
    ).toBe("critical");
  });

  it("ages normal issues into high urgency after tenant threshold", () => {
    expect(
      getSuggestedAttentionUrgency({
        issueType: "missing_designation",
        firstSeenAt: "2026-05-25T00:00:00.000Z",
        now: new Date("2026-05-26T01:00:00.000Z"),
        thresholds: {
          normalToHighHours: 24,
          highToCriticalHours: 48,
        },
      }),
    ).toBe("high");
  });

  it("records audited urgency overrides", () => {
    expect(
      recordUrgencyOverride({
        actorProfileId: "actor_1",
        previousUrgency: "normal",
        newUrgency: "high",
        reason: "Donor called twice.",
        now: new Date("2026-05-26T00:00:00.000Z"),
      }),
    ).toEqual({
      actorProfileId: "actor_1",
      previousUrgency: "normal",
      newUrgency: "high",
      reason: "Donor called twice.",
      changedAt: "2026-05-26T00:00:00.000Z",
    });
  });
});

describe("mission control task creation", () => {
  it("creates tasks with linked contribution context and audit event", async () => {
    const insertTask = vi.fn().mockResolvedValue("task_1");
    const insertLinks = vi.fn().mockResolvedValue(undefined);
    const appendEvent = vi.fn().mockResolvedValue(undefined);

    const result = await createMissionControlTask({
      tenantId: "tenant_1",
      source: "contribution_operations",
      issueType: "donor_notification_failed",
      title: "Follow up donor correction email",
      description: "Email failed after correction.",
      actorProfileId: "actor_1",
      queueId: "finance_queue",
      assignmentMode: "actor_and_queue",
      linkedRecords: [
        { type: "donor", id: "donor_1" },
        { type: "contribution", id: "donation_1" },
        { type: "audit_event", id: "audit_1" },
      ],
      dependencies: {
        insertTask,
        insertLinks,
        appendEvent,
      },
    });

    expect(result.taskId).toBe("task_1");
    expect(insertTask).toHaveBeenCalledWith(
      expect.objectContaining({
        assigneeProfileId: "actor_1",
        queueId: "finance_queue",
        urgency: "critical",
      }),
    );
    expect(insertLinks).toHaveBeenCalledWith(
      "task_1",
      expect.arrayContaining([
        { type: "contribution", id: "donation_1" },
        { type: "audit_event", id: "audit_1" },
      ]),
    );
  });

  it("persists tasks through Supabase with a Finance Operations queue", async () => {
    const state = stubState();

    const result = await createMissionControlTaskInSupabase({
      supabaseAdmin: createStub(state),
      tenantId: "tenant_1",
      title: "Resolve blocked donor correction notification",
      description: "Template is missing required tags.",
      issueType: "donor_notification_failed",
      actorProfileId: "actor_1",
      assignmentMode: "actor_and_queue",
      linkedRecords: [
        { type: "donor", id: "donor_1" },
        { type: "audit_event", id: "audit_1" },
      ],
    });

    expect(result).toEqual({ taskId: "task_1", urgency: "critical" });
    expect(state.queues[0]).toMatchObject({
      tenant_id: "tenant_1",
      key: "finance_operations",
      name: "Finance Operations",
    });
    expect(state.tasks[0]).toMatchObject({
      tenant_id: "tenant_1",
      source_module: "contribution_operations",
      issue_type: "donor_notification_failed",
      assignee_profile_id: "actor_1",
      queue_id: "queue_1",
      created_by_profile_id: "actor_1",
      created_by_kind: "human",
    });
    expect(state.links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          task_id: "task_1",
          record_type: "donor",
          record_id: "donor_1",
        }),
        expect.objectContaining({
          task_id: "task_1",
          record_type: "audit_event",
          record_id: "audit_1",
        }),
      ]),
    );
    expect(state.events[0]).toMatchObject({
      task_id: "task_1",
      actor_profile_id: "actor_1",
      event_type: "created",
    });
  });
});

describe("mission control needs attention", () => {
  it("dedupes contribution attention by tenant and source key", async () => {
    const upsert = vi.fn().mockResolvedValue({
      attentionItemId: "attention_1",
      created: false,
    });

    const result = await upsertNeedsAttentionItem({
      tenantId: "tenant_1",
      dedupeKey: "notification:audit_1",
      issueType: "donor_notification_failed",
      summary: "Donor notification failed",
      linkedRecords: [{ type: "audit_event", id: "audit_1" }],
      dependencies: { upsert },
    });

    expect(result).toEqual({
      attentionItemId: "attention_1",
      created: false,
    });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: "notification:audit_1",
        urgency: "critical",
      }),
    );
  });

  it("leaves retired CRM posting failures out of Needs Attention, keeping the rows as history", async () => {
    const state = stubState();

    const retired = {
      id: "attention_retired",
      task_id: "task_retired",
      issue_type: "crm_post_failed",
      urgency: "high",
      status: "open",
      summary: "CRM posting timed out",
      dedupe_key: "crm:donation_1",
      first_seen_at: "2026-06-01T00:00:00.000Z",
      last_seen_at: "2026-06-01T02:00:00.000Z",
      details: { contributionId: "donation_1" },
    };

    state.attentionRows = [
      retired,
      {
        id: "attention_1",
        task_id: "task_1",
        issue_type: "receipt_failed",
        urgency: "critical",
        status: "open",
        summary: "Receipt bounced",
        dedupe_key: "receipt:donation_2",
        first_seen_at: "2026-06-01T00:00:00.000Z",
        last_seen_at: "2026-06-01T01:00:00.000Z",
        details: { contributionId: "donation_2" },
      },
    ];

    const result = await listContributionNeedsAttention({
      sessionClient: createStub(state),
      tenantId: "tenant_1",
    });

    // Excluded in the query, so retired rows never use up the row limit.
    expect(state.excludedIssueTypes).toEqual(["crm_post_failed"]);
    expect(result.items.map((item) => item.id)).toEqual(["attention_1"]);
    expect(result.groups.map((group) => group.key)).toEqual([
      "critical:receipt_failed",
    ]);
    // Nothing is deleted or resolved: the row stays as history.
    expect(state.attentionRows).toContain(retired);
    expect(retired.status).toBe("open");
  });

  it("loads and groups open Needs Attention rows from Supabase", async () => {
    const state = stubState();
    state.attentionRows = [
      {
        id: "attention_1",
        task_id: "task_1",
        issue_type: "donor_notification_failed",
        urgency: "critical",
        status: "open",
        summary: "Donor notification failed",
        dedupe_key: "notification:audit_1",
        first_seen_at: "2026-06-01T00:00:00.000Z",
        last_seen_at: "2026-06-01T01:00:00.000Z",
        details: { donorId: "donor_1" },
      },
      {
        id: "attention_2",
        task_id: null,
        issue_type: "missing_designation",
        urgency: "high",
        status: "resolved",
        summary: "Resolved item",
        dedupe_key: "resolved:item",
        first_seen_at: "2026-06-01T00:00:00.000Z",
        last_seen_at: "2026-06-01T01:00:00.000Z",
        details: {},
      },
    ];

    const result = await listContributionNeedsAttention({
      sessionClient: createStub(state),
      tenantId: "tenant_1",
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: "attention_1",
      urgency: "critical",
      donorId: "donor_1",
    });
    expect(result.groups).toEqual([
      expect.objectContaining({
        key: "critical:donor_notification_failed",
        title: "Donor notification",
        count: 1,
      }),
    ]);
  });

  it("route GET_NEEDS_ATTENTION uses withOperation without calling getAdminClient", async () => {
    const { readFileSync } = await import("node:fs");

    const routeSrc = readFileSync(
      new URL(
        "../../../../../packages/api/src/admin/mission-control-tasks/route.ts",
        import.meta.url,
      ),
      "utf-8",
    );

    expect(routeSrc).toContain("withOperation");
    expect(routeSrc).not.toContain("withPlatformOperation");
    expect(routeSrc).not.toContain("supabaseAdmin");
  });
});
