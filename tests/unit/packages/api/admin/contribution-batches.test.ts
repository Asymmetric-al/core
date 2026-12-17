import { NextRequest } from "next/server";
import type { JsonObject } from "@asym/database/types";
import { z } from "zod";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { AuthenticatedContext } from "../../../../../packages/auth/context";
import {
  createBatchHandler,
  createProcessBatchHandler,
} from "../../../../../packages/api/src/admin/contribution-batches/route";
import { createHash } from "node:crypto";

import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { membershipsForRole } from "../../../../fixtures/auth-memberships";

import {
  getBulkContributionActionPolicy,
  isBulkPreviewSkippable,
} from "../../../../../packages/api/src/admin/contribution-batches/action-catalog";
import {
  chooseContributionBatchExecutionMode,
  createContributionBatchPreview,
} from "../../../../../packages/api/src/admin/contribution-batches/preview";
import { summarizeContributionBatchResults } from "../../../../../packages/api/src/admin/contribution-batches/results";
import {
  markContributionBatchFailed,
  processContributionBatch,
  processPersistedContributionBatch,
} from "../../../../../packages/api/src/admin/contribution-batches/process-batch";

import { strictReadFetch } from "./organization-funds-fixture";

type BatchEffects = Parameters<typeof createBatchHandler>[0];

const spies = {
  proof: vi.fn<() => void>(),
  action: vi.fn<BatchEffects["executeAction"]>(),
  task: vi.fn<BatchEffects["createTask"]>(),
};

const effects = { executeAction: spies.action, createTask: spies.task };
const POST = createBatchHandler(effects);
const runStoredBatch = createProcessBatchHandler(effects);

const transportFailures: unknown[] = [];

function checkedFetch(fetcher: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await fetcher(input, init);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    checkedFetch(async (input) => {
      const { pathname } = postgrestRequestUrl(input);

      if (pathname === "/rest/v1/rpc/check_staff_session") {
        spies.proof();
      }

      throw new Error(`Unexpected batch request ${pathname}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

type MemoryRow = JsonObject;

const batchTable = "contribution_operation_batches";
const itemTable = "contribution_operation_batch_items";
const change = z.record(z.string(), z.json());

function persistedClient(options: {
  batch?: MemoryRow;
  candidates?: (limit: number) => MemoryRow[];
  summary?: () => MemoryRow[];
  onBatch?: (patch: MemoryRow) => void;
  onItem?: (patch: MemoryRow, params: URLSearchParams) => string | null;
  onClaim?: (ids: string[]) => void;
  failure?: string;
}) {
  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.split("/").at(-1);

    if (table !== batchTable && table !== itemTable) {
      throw new Error(`Unexpected batch table ${table}`);
    }

    if (options.failure) {
      return Response.json({ message: options.failure }, { status: 400 });
    }

    if (searchParams.get("tenant_id") !== "eq.tenant_1") {
      throw new Error("Missing batch tenant filter");
    }

    if (init?.method === "PATCH") {
      const patch = await parsePostgrestJsonBody(init, change);

      if (table === batchTable) {
        options.onBatch?.(patch);
      } else {
        const failure = options.onItem?.(patch, searchParams);

        if (failure) {
          return Response.json({ message: failure }, { status: 400 });
        }

        if (patch.status === "running" && searchParams.get("select") === "id") {
          const ids = z
            .string()
            .regex(/^in\.\(.+\)$/)
            .parse(searchParams.get("id"))
            .slice(4, -1)
            .split(",");

          options.onClaim?.(ids);

          return Response.json(ids.map((id) => ({ id })));
        }
      }

      return new Response(null, { status: 204 });
    }

    if (table === batchTable && options.batch) {
      return Response.json(options.batch);
    }

    if (
      table === itemTable &&
      searchParams.has("limit") &&
      options.candidates
    ) {
      const limit = z.coerce
        .number()
        .int()
        .positive()
        .parse(searchParams.get("limit"));

      return Response.json(options.candidates(limit));
    }

    if (table === itemTable && !searchParams.has("limit") && options.summary) {
      return Response.json(options.summary());
    }

    throw new Error(`Unexpected batch read: ${pathname}?${searchParams}`);
  });
}

function summaryItem(
  id: string,
  status: string,
  taskId: string | null = null,
  updatedAt = new Date().toISOString(),
) {
  return { id, status, task_id: taskId, updated_at: updatedAt };
}

function memoryClient(tables: Record<string, MemoryRow[]>, conflict = false) {
  const calls: string[] = [];
  const writes: { table: string; kind: string; rows: unknown }[] = [];
  const read = strictReadFetch(tables);

  const client = createFakeSupabaseClient(
    checkedFetch(async (input, init) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);
      const table = z.string().parse(pathname.split("/").at(-1));

      if (pathname.includes("/rpc/")) {
        writes.push({ table: `rpc:${table}`, kind: "rpc", rows: null });

        if (table === "check_staff_session") {
          spies.proof();
        }

        throw new Error(`Unexpected batch RPC ${table}`);
      }

      calls.push(`from:${table}`);

      if (init?.method === "GET") {
        return await read(input, init);
      }

      const rows = tables[table];

      if (!rows || (table !== batchTable && table !== itemTable)) {
        throw new Error(`Unexpected write to ${table}`);
      }

      if (init?.method === "POST") {
        if (conflict && table === batchTable) {
          return Response.json({ code: "23505" }, { status: 409 });
        }

        const values = await parsePostgrestJsonBody(
          init,
          z.union([change, z.array(change)]),
        );

        writes.push({ table, kind: "insert", rows: values });

        const added = [values].flat().map((value, index) => ({
          id: `${table}_${rows.length + index + 1}`,
          created_at: new Date().toISOString(),
          ...value,
        }));

        rows.push(...added);

        return searchParams.has("select")
          ? Response.json(added[0])
          : new Response(null, { status: 201 });
      }

      if (
        init?.method !== "PATCH" ||
        searchParams.get("tenant_id") !== `eq.${ROUTE_TENANT}`
      ) {
        throw new Error("Unexpected or unscoped batch write");
      }

      const payload = await parsePostgrestJsonBody(init, change);
      writes.push({ table, kind: "update", rows: payload });
      const filters = [...searchParams].filter(([key]) => key !== "select");

      const matched = rows.filter((row) =>
        filters.every(([key, filter]) => {
          if (filter.startsWith("eq.")) {
            return row[key] === filter.slice(3);
          }

          const members = z
            .string()
            .regex(/^in\.\(.+\)$/)
            .parse(filter)
            .slice(4, -1)
            .split(",");

          return members.includes(z.string().parse(row[key]));
        }),
      );

      for (const row of matched) {
        Object.assign(row, payload);
      }

      return searchParams.has("select")
        ? Response.json(matched.map(({ id }) => ({ id })))
        : new Response(null, { status: 204 });
    }),
  );

  return { supabaseAdmin: client, calls, writes, tables };
}

const ROUTE_TENANT = "tenant_route";
const ROUTE_ACTOR = "profile_route";
const ROUTE_TOKEN = "7a000000-0000-4000-8000-000000000001";

const routeGift = (n: number) =>
  `da000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

const routeStaged = (n: number) =>
  `5a000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

const routeAuth: AuthenticatedContext = {
  email: null,
  tenantId: ROUTE_TENANT,
  profileId: ROUTE_ACTOR,
  userId: "user_route",
  role: "admin",
  isAuthenticated: true,
  memberships: membershipsForRole("admin", ROUTE_TENANT),
};

function routeTables(
  count: number,
): Record<
  | "donations"
  | "staged_gifts"
  | "posted_gifts"
  | "contribution_operation_batches"
  | "contribution_operation_batch_items",
  MemoryRow[]
> {
  return {
    donations: Array.from({ length: count }, (_, i) => ({
      id: routeGift(i + 1),
      tenant_id: ROUTE_TENANT,
    })),
    staged_gifts: Array.from({ length: count }, (_, i) => ({
      id: routeStaged(i + 1),
      tenant_id: ROUTE_TENANT,
      donation_id: routeGift(i + 1),
    })),
    posted_gifts: [],
    contribution_operation_batches: [],
    contribution_operation_batch_items: [],
  };
}

const RETIRED_REFUND_TEXT =
  "Legacy direct refunds are retired. Use the Posted gift requests panel on the contribution detail screen for posted-gift refunds.";

const RETIRED_CORRECTION_TEXT =
  "Legacy contribution corrections are retired. Use the Posted gift requests panel on the contribution detail screen for posted-gift corrections, or allocation review before posting.";

function unwrittenBatchFixture(operation: string, ageMinutes: number) {
  const batchUpdates: MemoryRow[] = [];

  const batch = {
    id: "batch_1",
    tenant_id: "tenant_1",
    operation,
    source_surface: "bulk_action",
    status: "running",
    execution_mode: "background",
    total_count: 2,
    reason: "Bulk receipt resend requested from Contribution Hub.",
    confirmation_snapshot: { confirmationToken: "confirm_1" },
    created_at: new Date(Date.now() - ageMinutes * 60_000).toISOString(),
  };

  const read = strictReadFetch({
    contribution_operation_batches: [
      batch,
      { ...batch, tenant_id: "tenant_2", total_count: 9 },
    ],
    contribution_operation_batch_items: [
      {
        id: "foreign_item",
        tenant_id: "tenant_2",
        batch_id: "batch_1",
        status: "pending",
      },
    ],
  });

  const supabaseAdmin = createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);

    const table = z
      .enum([batchTable, itemTable])
      .parse(pathname.split("/").at(-1));

    if (init?.method === "PATCH") {
      if (table === batchTable) {
        batchUpdates.push(await parsePostgrestJsonBody(init, change));
      }

      return new Response(null, { status: 204 });
    }

    return await read(input, init);
  });

  return { batchUpdates, supabaseAdmin };
}

describe("bulk contribution action catalog", () => {
  it("allows preview skipping only for configured low-risk actions", () => {
    expect(isBulkPreviewSkippable("resend_receipt")).toBe(true);
    expect(isBulkPreviewSkippable("refund")).toBe(false);
    expect(isBulkPreviewSkippable("amount_correction")).toBe(false);
  });

  it("requires preview and background execution for high-risk actions", () => {
    expect(getBulkContributionActionPolicy("refund")).toEqual(
      expect.objectContaining({
        riskLevel: "high",
        requiresConfirmation: true,
        requiresPreview: true,
        backgroundRequired: true,
      }),
    );
    expect(getBulkContributionActionPolicy("allocation_correction")).toEqual(
      expect.objectContaining({
        riskLevel: "high",
        requiresPreview: true,
        backgroundRequired: true,
      }),
    );
  });
});

describe("bulk contribution preview and execution", () => {
  it("runs small low-risk batches immediately and large batches in background", () => {
    expect(
      chooseContributionBatchExecutionMode({
        actionType: "resend_receipt",
        selectedCount: 10,
      }),
    ).toBe("immediate");

    expect(
      chooseContributionBatchExecutionMode({
        actionType: "resend_receipt",
        selectedCount: 11,
      }),
    ).toBe("background");

    expect(
      chooseContributionBatchExecutionMode({
        actionType: "refund",
        selectedCount: 2,
      }),
    ).toBe("background");
  });

  it("includes a reviewed line designation in the batch preview", () => {
    const payload = {
      designation: "Support",
      lineId: "12345678-0000-4000-8000-123456789abc",
      revision: 0,
    };

    const planned = createContributionBatchPreview({
      actionType: "designation_correction",
      records: [
        { id: "gift", stagedGiftId: null, receiptStatus: null, payload },
      ],
    });

    expect(planned.affectedRecords).toMatchObject([
      { contributionId: "gift", payload },
    ]);
    expect(planned.skippedRecords).toEqual([]);
  });

  it("uses the same planner for affected and skipped records", () => {
    const preview = createContributionBatchPreview({
      actionType: "resend_receipt",
      records: [
        {
          id: "donation_1",
          stagedGiftId: "staged_1",
          receiptStatus: "pending",
        },
        { id: "donation_2", stagedGiftId: null, receiptStatus: "pending" },
      ],
    });

    expect(preview.affectedRecords).toEqual([
      expect.objectContaining({ contributionId: "donation_1" }),
    ]);
    expect(preview.skippedRecords).toEqual([
      {
        contributionId: "donation_2",
        reason: "Missing staged gift id.",
      },
    ]);
    expect(preview.totalCount).toBe(2);
  });

  it("calls the shared contribution action executor for each executable item", async () => {
    const executeContributionAction = vi
      .fn()
      .mockResolvedValueOnce({ auditEventId: "audit_1", taskIds: [] })
      .mockRejectedValueOnce(new Error("Receipt failed"));

    const result = await processContributionBatch({
      tenantId: "tenant_1",
      actorProfileId: "actor_1",
      actionType: "resend_receipt",
      sourceSurface: "contribution_hub",
      records: [
        {
          id: "donation_1",
          stagedGiftId: "staged_1",
          receiptStatus: "pending",
        },
        {
          id: "donation_2",
          stagedGiftId: "staged_2",
          receiptStatus: "pending",
        },
      ],
      executeContributionAction,
    });

    expect(executeContributionAction).toHaveBeenCalledTimes(2);
    expect(result.status).toBe("complete_with_issues");
    expect(result.summary).toEqual({
      processed: 2,
      succeeded: 1,
      skipped: 0,
      failed: 1,
      followUpTasksCreated: 0,
    });
  });

  it("passes per-record payload through for immediate high-risk records", async () => {
    const executeContributionAction = vi
      .fn()
      .mockResolvedValue({ auditEventId: "audit_1", taskIds: [] });

    const result = await processContributionBatch({
      tenantId: "tenant_1",
      actorProfileId: "actor_1",
      actionType: "refund",
      sourceSurface: "contribution_hub",
      reason: "Bulk refund review",
      confirmationToken: "confirm",
      actorPermissions: ["finance:manage_contributions"],
      actorCapabilities: ["contributions.run_refunds"],
      records: [
        {
          id: "donation_1",
          stagedGiftId: null,
          payload: { amount: 2500 },
        },
      ],
      executeContributionAction,
    });

    expect(executeContributionAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "refund",
        contributionId: "donation_1",
        reason: "Bulk refund review",
        confirmationToken: "confirm",
        actorPermissions: ["finance:manage_contributions"],
        actorCapabilities: ["contributions.run_refunds"],
        payload: { amount: 2500 },
      }),
    );
    expect(result.status).toBe("complete");
  });

  it("preserves explicit correction payload for executable records", async () => {
    const executeContributionAction = vi
      .fn()
      .mockResolvedValue({ auditEventId: "audit_1", taskIds: [] });

    await processContributionBatch({
      tenantId: "tenant_1",
      actorProfileId: "actor_1",
      actionType: "fund_correction",
      sourceSurface: "contribution_hub",
      reason: "Correct designation",
      confirmationToken: "confirm",
      actorPermissions: ["finance:manage_contributions"],
      records: [
        {
          id: "donation_1",
          stagedGiftId: null,
          payload: { fundId: "fund_1" },
        },
      ],
      executeContributionAction,
    });

    expect(executeContributionAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "fund_correction",
        contributionId: "donation_1",
        payload: { fundId: "fund_1" },
      }),
    );
  });

  it("creates follow-up tasks for important failed records", async () => {
    const executeContributionAction = vi
      .fn()
      .mockRejectedValueOnce(new Error("Stripe failed"));

    const createFollowUpTask = vi.fn().mockResolvedValue("task_1");

    const result = await processContributionBatch({
      tenantId: "tenant_1",
      actorProfileId: "actor_1",
      actionType: "refund",
      sourceSurface: "contribution_hub",
      records: [
        {
          id: "donation_1",
          stagedGiftId: "staged_1",
          receiptStatus: "sent",
          payload: { amount: 2500 },
        },
      ],
      executeContributionAction,
      createFollowUpTask,
    });

    expect(createFollowUpTask).toHaveBeenCalledWith(
      expect.objectContaining({
        contributionId: "donation_1",
        reason: "Stripe failed",
      }),
    );
    expect(result.summary.followUpTasksCreated).toBe(1);
    expect(result.results[0]?.taskId).toBe("task_1");
  });

  it("refuses a refund batch input, because the batch API sends receipts only and a posted refund goes through the posted-gift panel", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

    const { batchRequestSchema } =
      await import("../../../../../packages/api/src/admin/contribution-batches/route");

    const records = [
      {
        id: "00000000-0000-4000-8000-000000000001",
        stagedGiftId: null,
        payload: { amount: 2500 },
      },
    ];

    expect(
      batchRequestSchema.safeParse({
        actionType: "refund",
        confirmationToken: "12345678-0000-4000-8000-123456789abc",
        reason: "Bulk refund review",
        previewSnapshot: {
          previewId: "preview_1",
          totalCount: records.length,
          selectionHash: "reviewed",
        },
        records,
      }).success,
    ).toBe(false);
  }, 30_000);

  it("rejects retired CRM repost batch inputs", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

    const { batchRequestSchema } =
      await import("../../../../../packages/api/src/admin/contribution-batches/route");

    const parsed = batchRequestSchema.safeParse({
      actionType: "crm_repost",
      confirmationToken: "confirm",
      records: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          stagedGiftId: "00000000-0000-4000-8000-000000000002",
          payload: {},
        },
      ],
    });

    expect(parsed.success).toBe(false);
  });

  it.each(["allocation_correction", "payment_state_correction"] as const)(
    "rejects retired %s batch inputs (the process step, not the preview, now answers a stored batch of this kind)",
    async (actionType) => {
      process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

      const { batchRequestSchema } =
        await import("../../../../../packages/api/src/admin/contribution-batches/route");

      const parsed = batchRequestSchema.safeParse({
        actionType,
        confirmationToken: "12345678-0000-4000-8000-123456789abc",
        reason: "Bulk retired correction attempt",
        records: [
          {
            id: "00000000-0000-4000-8000-000000000001",
            stagedGiftId: null,
            payload: {},
          },
        ],
      });

      expect(parsed.success).toBe(false);
    },
  );

  it("accepts seeded gift ids the single-action endpoint accepts", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

    const { batchRequestSchema } =
      await import("../../../../../packages/api/src/admin/contribution-batches/route");

    const parsed = batchRequestSchema.safeParse({
      actionType: "resend_receipt",
      confirmationToken: "0b6f4f2e-6a1d-4c35-9f0e-2a1b3c4d5e6f",
      records: [
        {
          id: "80000000-0000-0000-0000-000000000001",
          stagedGiftId: "81000000-0000-0000-0000-000000000001",
        },
      ],
    });

    expect(parsed.success).toBe(true);
  });

  it("rejects duplicate contribution ids in a batch request (shown on resend_receipt, now the only batch action)", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

    const { batchRequestSchema } =
      await import("../../../../../packages/api/src/admin/contribution-batches/route");

    const records = [
      {
        id: "00000000-0000-4000-8000-000000000001",
        stagedGiftId: "00000000-0000-4000-8000-000000000002",
        payload: {},
      },
      {
        id: "00000000-0000-4000-8000-000000000001",
        stagedGiftId: "00000000-0000-4000-8000-000000000003",
        payload: {},
      },
    ];

    expect(() =>
      batchRequestSchema.parse({
        actionType: "resend_receipt",
        confirmationToken: "confirm",
        records,
      }),
    ).toThrow("Duplicate contribution id in batch request.");
  });

  it("executes persisted batches with stored reason and confirmation", async () => {
    const itemUpdates: MemoryRow[] = [];
    const batchUpdates: MemoryRow[] = [];

    const supabaseAdmin = persistedClient({
      batch: {
        id: "batch_1",
        operation: "resend_receipt",
        source_surface: "bulk_action",
        status: "running",
        reason: "bulk refund",
        confirmation_snapshot: { confirmationToken: "confirm_1" },
      },
      onBatch: (patch) => {
        batchUpdates.push(patch);
      },
      onItem: (patch) => {
        itemUpdates.push(patch);

        return null;
      },
      candidates: () => [
        {
          id: "item_1",
          donation_id: "donation_1",
          staged_gift_id: "staged_1",
          payload: { amount: 2500 },
        },
      ],
      summary: () => [summaryItem("item_1", "succeeded", "task_1")],
    });

    const executeContributionAction = vi.fn().mockResolvedValue({
      auditEventId: "audit_1",
      taskIds: ["task_1"],
    });

    await processPersistedContributionBatch({
      supabaseAdmin,
      tenantId: "tenant_1",
      batchId: "batch_1",
      actorProfileId: "actor_1",
      actorPermissions: ["finance:manage_contributions"],
      actorCapabilities: ["contributions.run_refunds"],
      executeContributionAction,
    });

    expect(executeContributionAction).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "bulk refund",
        confirmationToken: "confirm_1",
        actorPermissions: ["finance:manage_contributions"],
        actorCapabilities: ["contributions.run_refunds"],
        sourceSurface: "bulk_action",
        payload: { amount: 2500 },
      }),
    );
    expect(itemUpdates).toContainEqual(
      expect.objectContaining({
        status: "succeeded",
        operation_audit_event_id: "audit_1",
        task_id: "task_1",
      }),
    );
    expect(batchUpdates[0]).toEqual(
      expect.objectContaining({
        status: "complete",
        processed_count: 1,
        succeeded_count: 1,
      }),
    );
  });

  it("retires persisted crm_repost batches without claiming items into the executor", async () => {
    const itemUpdates: MemoryRow[] = [];
    const batchUpdates: MemoryRow[] = [];
    let openItemsFailed = false;

    const supabaseAdmin = persistedClient({
      batch: {
        id: "batch_1",
        operation: "crm_repost",
        source_surface: "bulk_action",
        status: "running",
        reason: "bulk repost",
        confirmation_snapshot: { confirmationToken: "confirm_1" },
        created_at: new Date().toISOString(),
      },
      onBatch: (patch) => {
        batchUpdates.push(patch);
      },
      onItem: (patch) => {
        itemUpdates.push(patch);

        if (patch.status === "failed") {
          openItemsFailed = true;
        }

        return null;
      },
      candidates: () => {
        throw new Error("Retired batches must not claim pending items.");
      },
      summary: () => [
        summaryItem("item_1", openItemsFailed ? "failed" : "pending"),
      ],
    });

    const executeContributionAction = vi.fn();

    const result = await processPersistedContributionBatch({
      supabaseAdmin,
      tenantId: "tenant_1",
      batchId: "batch_1",
      actorProfileId: "actor_1",
      actorPermissions: ["finance:manage_contributions"],
      actorCapabilities: ["contributions.apply_corrections"],
      executeContributionAction,
    });

    // Legacy rows retire cleanly: no executor call means no per-item
    // missing-dependency failures and no provider-failed follow-up tasks.
    expect(executeContributionAction).not.toHaveBeenCalled();

    const retiredMessage: unknown = expect.stringMatching(
      /no longer an active product workflow/i,
    );

    expect(itemUpdates).toContainEqual(
      expect.objectContaining({
        status: "failed",
        error_message: retiredMessage,
      }),
    );
    expect(batchUpdates[0]).toEqual(
      expect.objectContaining({
        status: "failed",
        processed_count: 1,
        failed_count: 1,
        follow_up_task_count: 0,
      }),
    );
    expect(result.status).toBe("failed");
    expect(result.summary).toEqual(
      expect.objectContaining({ failed: 1, followUpTasksCreated: 0 }),
    );
  });

  it("selects a bounded candidate set before claiming persisted batch items", async () => {
    const pendingRows = [
      {
        id: "item_1",
        donation_id: "donation_1",
        staged_gift_id: "staged_1",
        payload: { amount: 1000 },
      },
      {
        id: "item_2",
        donation_id: "donation_2",
        staged_gift_id: "staged_2",
        payload: { amount: 2000 },
      },
      {
        id: "item_3",
        donation_id: "donation_3",
        staged_gift_id: "staged_3",
        payload: { amount: 3000 },
      },
    ];

    let requestedLimit: number | null = null;
    let claimedIds: string[] = [];

    const supabaseAdmin = persistedClient({
      batch: {
        id: "batch_1",
        operation: "resend_receipt",
        source_surface: "bulk_action",
        status: "running",
        reason: "bulk refund",
        confirmation_snapshot: { confirmationToken: "confirm_1" },
      },
      candidates: (limit) => {
        requestedLimit = limit;

        return pendingRows.slice(0, limit);
      },
      onClaim: (ids) => {
        claimedIds = ids;
      },
      summary: () => [
        summaryItem("item_1", "succeeded"),
        summaryItem("item_2", "succeeded"),
        summaryItem("item_3", "pending"),
      ],
    });

    const executeContributionAction = vi.fn().mockResolvedValue({
      auditEventId: "audit_1",
      taskIds: [],
    });

    const result = await processPersistedContributionBatch({
      supabaseAdmin,
      tenantId: "tenant_1",
      batchId: "batch_1",
      actorProfileId: "actor_1",
      actorCapabilities: ["contributions.run_refunds"],
      chunkSize: 2,
      executeContributionAction,
    });

    expect(requestedLimit).toBe(2);
    expect(claimedIds).toEqual(["item_1", "item_2"]);
    expect(executeContributionAction).toHaveBeenCalledTimes(2);
    expect(result.status).toBe("running");
    expect(result.summary).toEqual(
      expect.objectContaining({
        processed: 2,
        succeeded: 2,
      }),
    );
  });

  it("updates persisted duplicate contribution rows by batch item id", async () => {
    const itemUpdates: {
      id: string;
      payload: MemoryRow;
    }[] = [];

    const supabaseAdmin = persistedClient({
      batch: {
        id: "batch_1",
        operation: "resend_receipt",
        source_surface: "bulk_action",
        status: "running",
        reason: "bulk refund",
        confirmation_snapshot: { confirmationToken: "confirm_1" },
      },
      candidates: () => [
        {
          id: "item_1",
          donation_id: "donation_1",
          staged_gift_id: "staged_1",
          payload: { amount: 2500 },
        },
        {
          id: "item_2",
          donation_id: "donation_1",
          staged_gift_id: "staged_2",
          payload: { amount: 5000 },
        },
      ],
      onItem: (payload, params) => {
        const id = params.get("id");

        if (id?.startsWith("eq.")) {
          itemUpdates.push({ id: id.slice(3), payload });
        }

        return null;
      },
      summary: () => [
        summaryItem("item_1", "succeeded"),
        summaryItem("item_2", "failed"),
      ],
    });

    const executeContributionAction = vi
      .fn()
      .mockResolvedValueOnce({ auditEventId: "audit_1", taskIds: [] })
      .mockRejectedValueOnce(new Error("second item failed"));

    await processPersistedContributionBatch({
      supabaseAdmin,
      tenantId: "tenant_1",
      batchId: "batch_1",
      actorProfileId: "actor_1",
      actorCapabilities: ["contributions.run_refunds"],
      executeContributionAction,
    });

    const succeeded: unknown = expect.objectContaining({
      status: "succeeded",
      operation_audit_event_id: "audit_1",
    });

    const failed: unknown = expect.objectContaining({
      status: "failed",
      error_message: "second item failed",
    });

    expect(itemUpdates).toEqual([
      { id: "item_1", payload: succeeded },
      { id: "item_2", payload: failed },
    ]);
  });

  it("does not mark successful actions failed when result persistence fails", async () => {
    const itemUpdates: MemoryRow[] = [];

    const supabaseAdmin = persistedClient({
      batch: {
        id: "batch_1",
        operation: "resend_receipt",
        source_surface: "bulk_action",
        status: "running",
        reason: "bulk refund",
        confirmation_snapshot: { confirmationToken: "confirm_1" },
      },
      candidates: () => [
        {
          id: "item_1",
          donation_id: "donation_1",
          staged_gift_id: "staged_1",
          payload: { amount: 2500 },
        },
      ],
      onItem: (patch) => {
        itemUpdates.push(patch);

        return patch.status === "succeeded"
          ? "result persistence failed"
          : null;
      },
    });

    const executeContributionAction = vi.fn().mockResolvedValue({
      auditEventId: "audit_1",
      taskIds: [],
    });

    await expect(
      processPersistedContributionBatch({
        supabaseAdmin,
        tenantId: "tenant_1",
        batchId: "batch_1",
        actorProfileId: "actor_1",
        actorCapabilities: ["contributions.run_refunds"],
        executeContributionAction,
      }),
    ).rejects.toThrow("result persistence failed");

    expect(executeContributionAction).toHaveBeenCalledOnce();
    expect(itemUpdates.map((update) => update.status)).toEqual([
      "running",
      "succeeded",
    ]);
  });

  it("does not rerun already finished persisted batches", async () => {
    const supabaseAdmin = persistedClient({
      batch: {
        id: "batch_1",
        operation: "refund",
        source_surface: "contribution_hub",
        status: "complete",
        processed_count: 3,
        succeeded_count: 2,
        skipped_count: 0,
        failed_count: 1,
        follow_up_task_count: 1,
      },
    });

    const executeContributionAction = vi.fn();

    const result = await processPersistedContributionBatch({
      supabaseAdmin,
      tenantId: "tenant_1",
      batchId: "batch_1",
      actorProfileId: "actor_1",
      actorPermissions: ["finance:manage_contributions"],
      executeContributionAction,
    });

    expect(executeContributionAction).not.toHaveBeenCalled();
    expect(result.summary).toEqual({
      processed: 3,
      succeeded: 2,
      skipped: 0,
      failed: 1,
      followUpTasksCreated: 1,
    });
  });

  it("refuses to process an immediate batch its creating request is still sending", async () => {
    const supabaseAdmin = persistedClient({
      batch: {
        id: "batch_1",
        operation: "resend_receipt",
        source_surface: "bulk_action",
        status: "running",
        execution_mode: "immediate",
        created_by_profile_id: "actor_1",
        processed_count: 0,
        succeeded_count: 0,
        skipped_count: 0,
        failed_count: 0,
        follow_up_task_count: 0,
      },
    });

    const executeContributionAction = vi.fn();

    await expect(
      processPersistedContributionBatch({
        supabaseAdmin,
        tenantId: "tenant_1",
        batchId: "batch_1",
        actorProfileId: "actor_1",
        actorPermissions: ["finance:manage_contributions"],
        executeContributionAction,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(executeContributionAction).not.toHaveBeenCalled();
  });

  it("requires the batch creator to process a persisted background batch", async () => {
    const executeContributionAction = vi.fn();

    const supabaseAdmin = persistedClient({
      batch: {
        id: "batch_1",
        operation: "refund",
        source_surface: "bulk_action",
        status: "running",
        reason: "bulk refund",
        confirmation_snapshot: { confirmationToken: "confirm_1" },
        created_by_profile_id: "actor_2",
      },
    });

    await expect(
      processPersistedContributionBatch({
        supabaseAdmin,
        tenantId: "tenant_1",
        batchId: "batch_1",
        actorProfileId: "actor_1",
        executeContributionAction,
      }),
    ).rejects.toThrow(
      "Only the batch creator can process this contribution batch.",
    );
    expect(executeContributionAction).not.toHaveBeenCalled();
  });

  it("finalizes the batch when no pending rows are claimed", async () => {
    const batchUpdates: MemoryRow[] = [];

    const supabaseAdmin = persistedClient({
      batch: {
        id: "batch_1",
        operation: "resend_receipt",
        source_surface: "contribution_hub",
        status: "running",
        processed_count: 1,
        succeeded_count: 1,
        skipped_count: 0,
        failed_count: 0,
        follow_up_task_count: 0,
        reason: "bulk refund",
        confirmation_snapshot: { confirmationToken: "confirm_1" },
      },
      onBatch: (patch) => {
        batchUpdates.push(patch);
      },
      candidates: () => [],
      summary: () => [summaryItem("item_1", "succeeded")],
    });

    const executeContributionAction = vi.fn();

    const result = await processPersistedContributionBatch({
      supabaseAdmin,
      tenantId: "tenant_1",
      batchId: "batch_1",
      actorProfileId: "actor_1",
      actorPermissions: ["finance:manage_contributions"],
      executeContributionAction,
    });

    expect(executeContributionAction).not.toHaveBeenCalled();
    expect(result.status).toBe("complete");
    expect(result.summary.succeeded).toBe(1);
    const [firstBatchUpdate] = batchUpdates;

    assert.isDefined(firstBatchUpdate);
    expect(firstBatchUpdate).toMatchObject({
      status: "complete",
    });
    expect(firstBatchUpdate.finished_at).toBeTypeOf("string");
  });

  it("uses immediate-mode terminal status semantics for persisted finalization", async () => {
    async function finalizeWithSummaryRows(summaryRows: MemoryRow[]) {
      const batchUpdates: MemoryRow[] = [];

      const supabaseAdmin = persistedClient({
        batch: {
          id: "batch_1",
          operation: "resend_receipt",
          source_surface: "contribution_hub",
          status: "running",
          reason: "bulk refund",
          confirmation_snapshot: { confirmationToken: "confirm_1" },
        },
        onBatch: (patch) => {
          batchUpdates.push(patch);
        },
        candidates: () => [],
        summary: () => summaryRows,
      });

      const result = await processPersistedContributionBatch({
        supabaseAdmin,
        tenantId: "tenant_1",
        batchId: "batch_1",
        actorProfileId: "actor_1",
        executeContributionAction: vi.fn(),
      });

      return { batchUpdates, result };
    }

    const skipped = await finalizeWithSummaryRows([
      {
        id: "item_1",
        status: "skipped",
        task_id: null,
        updated_at: new Date().toISOString(),
      },
    ]);

    expect(skipped.result.status).toBe("complete_with_issues");
    expect(skipped.batchUpdates[0]).toEqual(
      expect.objectContaining({
        status: "complete_with_issues",
        skipped_count: 1,
      }),
    );

    const failed = await finalizeWithSummaryRows([
      {
        id: "item_1",
        status: "failed",
        task_id: null,
        updated_at: new Date().toISOString(),
      },
    ]);

    expect(failed.result.status).toBe("failed");
    expect(failed.batchUpdates[0]).toEqual(
      expect.objectContaining({
        status: "failed",
        failed_count: 1,
      }),
    );
  });

  it("does not complete the batch while claimed rows are still running", async () => {
    const batchUpdates: MemoryRow[] = [];

    const supabaseAdmin = persistedClient({
      batch: {
        id: "batch_1",
        operation: "resend_receipt",
        source_surface: "bulk_action",
        status: "running",
        reason: "bulk refund",
        confirmation_snapshot: { confirmationToken: "confirm_1" },
      },
      onBatch: (patch) => {
        batchUpdates.push(patch);
      },
      candidates: () => [],
      summary: () => [summaryItem("item_1", "running")],
    });

    const executeContributionAction = vi.fn();

    const result = await processPersistedContributionBatch({
      supabaseAdmin,
      tenantId: "tenant_1",
      batchId: "batch_1",
      actorProfileId: "actor_1",
      executeContributionAction,
    });

    expect(executeContributionAction).not.toHaveBeenCalled();
    expect(result.status).toBe("running");
    expect(batchUpdates[0]).toEqual(
      expect.objectContaining({
        status: "running",
        processed_count: 0,
      }),
    );
    expect(batchUpdates[0]).not.toHaveProperty("finished_at");
  });

  it("does not finalize a running batch whose items its first request is still writing, as when a replay of the same token reaches the process step first (red: finalized as complete with nothing sent)", async () => {
    const { batchUpdates, supabaseAdmin } = unwrittenBatchFixture(
      "resend_receipt",
      0,
    );

    const executeContributionAction = vi.fn();

    const result = await processPersistedContributionBatch({
      supabaseAdmin,
      tenantId: "tenant_1",
      batchId: "batch_1",
      actorProfileId: "actor_1",
      executeContributionAction,
    });

    expect(executeContributionAction).not.toHaveBeenCalled();
    expect(result.status).toBe("running");
    expect(result.summary.processed).toBe(0);
    expect(batchUpdates.every((update) => update.status === "running")).toBe(
      true,
    );
    expect(
      batchUpdates.some((update) => Object.hasOwn(update, "finished_at")),
    ).toBe(false);
  });

  it.each([
    ["a batch over 30 minutes old", "resend_receipt", 60],
    ["a batch whose action is retired", "stripe_replay", 0],
  ])(
    "finalizes %s whose items were never written as failed, counting every gift, as when its first request stopped before the items and a replay of the same token reaches the process step (red: complete with nothing sent, which released the retry hold)",
    async (_, operation, ageMinutes) => {
      const { batchUpdates, supabaseAdmin } = unwrittenBatchFixture(
        operation,
        ageMinutes,
      );

      const executeContributionAction = vi.fn();

      const result = await processPersistedContributionBatch({
        supabaseAdmin,
        tenantId: "tenant_1",
        batchId: "batch_1",
        actorProfileId: "actor_1",
        executeContributionAction,
      });

      expect(executeContributionAction).not.toHaveBeenCalled();
      expect(result.status).toBe("failed");
      expect(result.summary).toEqual(
        expect.objectContaining({ processed: 2, succeeded: 0, failed: 2 }),
      );
      const lastBatchUpdate = batchUpdates.at(-1);

      assert.isDefined(lastBatchUpdate);
      expect(lastBatchUpdate).toMatchObject({
        status: "failed",
        processed_count: 2,
        failed_count: 2,
      });
      expect(lastBatchUpdate.finished_at).toBeTypeOf("string");
    },
  );

  it("fails stale running rows before finalizing an otherwise empty claim", async () => {
    const batchUpdates: MemoryRow[] = [];
    const itemUpdates: MemoryRow[] = [];
    let summaryReads = 0;
    const staleUpdatedAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();

    const supabaseAdmin = persistedClient({
      batch: {
        id: "batch_1",
        operation: "resend_receipt",
        source_surface: "bulk_action",
        status: "running",
        reason: "bulk refund",
        confirmation_snapshot: { confirmationToken: "confirm_1" },
      },
      onBatch: (patch) => {
        batchUpdates.push(patch);
      },
      candidates: () => [],
      onItem: (patch) => {
        if (patch.status === "failed") {
          itemUpdates.push(patch);
        }

        return null;
      },
      summary: () => {
        summaryReads += 1;

        return [
          summaryReads === 1
            ? summaryItem("item_1", "running", null, staleUpdatedAt)
            : summaryItem("item_1", "failed"),
        ];
      },
    });

    const result = await processPersistedContributionBatch({
      supabaseAdmin,
      tenantId: "tenant_1",
      batchId: "batch_1",
      actorProfileId: "actor_1",
      executeContributionAction: vi.fn(),
    });

    expect(itemUpdates[0]).toEqual(
      expect.objectContaining({
        status: "failed",
        error_message:
          "Batch item processing timed out before a result was recorded.",
      }),
    );
    expect(result.status).toBe("failed");
    expect(result.summary.failed).toBe(1);
    const lastBatchUpdate = batchUpdates.at(-1);

    assert.isDefined(lastBatchUpdate);
    expect(lastBatchUpdate).toMatchObject({
      status: "failed",
    });
    expect(lastBatchUpdate.finished_at).toBeTypeOf("string");
  });

  it("fails stale open items before processing an abandoned persisted batch", async () => {
    const batchUpdates: MemoryRow[] = [];
    const itemUpdates: MemoryRow[] = [];
    let summaryReads = 0;
    const staleCreatedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    const supabaseAdmin = persistedClient({
      batch: {
        id: "batch_1",
        operation: "resend_receipt",
        source_surface: "bulk_action",
        status: "running",
        reason: "bulk refund",
        confirmation_snapshot: { confirmationToken: "confirm_1" },
        created_at: staleCreatedAt,
      },
      onBatch: (patch) => {
        batchUpdates.push(patch);
      },
      onItem: (patch) => {
        itemUpdates.push(patch);

        return null;
      },
      summary: () => {
        summaryReads += 1;

        return [
          summaryItem("item_1", summaryReads === 1 ? "pending" : "failed"),
        ];
      },
    });

    const executeContributionAction = vi.fn();

    const result = await processPersistedContributionBatch({
      supabaseAdmin,
      tenantId: "tenant_1",
      batchId: "batch_1",
      actorProfileId: "actor_1",
      executeContributionAction,
    });

    expect(executeContributionAction).not.toHaveBeenCalled();
    expect(itemUpdates[0]).toEqual(
      expect.objectContaining({
        status: "failed",
        error_message:
          "Batch processing timed out before all items recorded a result.",
      }),
    );
    expect(result.status).toBe("failed");
    const [firstBatchUpdate] = batchUpdates;

    assert.isDefined(firstBatchUpdate);
    expect(firstBatchUpdate).toMatchObject({
      status: "failed",
      failed_count: 1,
    });
    expect(firstBatchUpdate.finished_at).toBeTypeOf("string");
  });

  it("marks a batch failed so persistence/processing errors never strand it as running", async () => {
    const batchUpdates: MemoryRow[] = [];
    const itemUpdates: MemoryRow[] = [];

    const supabaseAdmin = persistedClient({
      onBatch: (patch) => {
        batchUpdates.push(patch);
      },
      onItem: (patch) => {
        itemUpdates.push(patch);

        return null;
      },
    });

    await markContributionBatchFailed({
      supabaseAdmin,
      tenantId: "tenant_1",
      batchId: "batch_1",
    });

    expect(itemUpdates[0]).toEqual(
      expect.objectContaining({
        status: "failed",
        error_message:
          "Batch processing failed before this item recorded a result.",
      }),
    );
    const [firstBatchUpdate] = batchUpdates;

    assert.isDefined(firstBatchUpdate);
    expect(firstBatchUpdate).toMatchObject({
      status: "failed",
    });
    expect(firstBatchUpdate.finished_at).toBeTypeOf("string");
  });

  it("still marks the batch failed when open item cleanup fails", async () => {
    const batchUpdates: MemoryRow[] = [];

    const consoleError = vi.spyOn(console, "error").mockReturnValue(undefined);

    const supabaseAdmin = persistedClient({
      onBatch: (patch) => {
        batchUpdates.push(patch);
      },
      onItem: () => "item cleanup failed",
    });

    try {
      await markContributionBatchFailed({
        supabaseAdmin,
        tenantId: "tenant_1",
        batchId: "batch_1",
      });

      const [firstBatchUpdate] = batchUpdates;

      assert.isDefined(firstBatchUpdate);
      expect(firstBatchUpdate).toMatchObject({
        status: "failed",
      });
      expect(firstBatchUpdate.finished_at).toBeTypeOf("string");
    } finally {
      consoleError.mockRestore();
    }
  });

  it("never throws while marking a batch failed (best-effort cleanup)", async () => {
    const consoleError = vi.spyOn(console, "error").mockReturnValue(undefined);

    const supabaseAdmin = persistedClient({ failure: "connection lost" });

    try {
      await expect(
        markContributionBatchFailed({
          supabaseAdmin,
          tenantId: "tenant_1",
          batchId: "batch_1",
        }),
      ).resolves.toBeUndefined();
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("bulk contribution results", () => {
  it("summarizes mixed results as complete with issues", () => {
    expect(
      summarizeContributionBatchResults([
        { status: "succeeded" },
        { status: "skipped" },
        { status: "failed" },
      ]),
    ).toEqual({
      status: "complete_with_issues",
      processed: 3,
      succeeded: 1,
      skipped: 1,
      failed: 1,
      followUpTasksCreated: 0,
    });
  });
});

describe("AL-2681: the contribution batch API sends receipts only", () => {
  it.each([
    "refund",
    "donor_relink",
    "amount_correction",
    "designation_correction",
    "fund_correction",
  ])(
    "answers 400 to a %s batch and writes no batch, item, task or audit row",
    async (actionType) => {
      const client = memoryClient(routeTables(1));
      spies.proof.mockClear();
      spies.action
        .mockReset()
        .mockResolvedValue({ auditEventId: "audit", taskIds: [] });
      spies.task
        .mockReset()
        .mockResolvedValue({ taskId: "task", urgency: "normal" });

      const records = [
        {
          id: routeGift(1),
          stagedGiftId: null,
          payload: {
            amount: 2500,
            donorId: routeGift(9),
            fundId: routeGift(8),
            revision: 0,
          },
        },
      ];

      const selectionHash = createHash("sha256")
        .update(JSON.stringify({ actionType, records }))
        .digest("hex");

      const response = await POST({
        auth: routeAuth,
        requestId: "request_route",
        supabaseAdmin: client.supabaseAdmin,
        request: new NextRequest(
          "https://admin.example.test/api/admin/contribution-batches",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: "Bearer fixture",
            },
            body: JSON.stringify({
              actionType,
              confirmationToken: ROUTE_TOKEN,
              reason: "Reviewed batch",
              previewSnapshot: {
                previewId: "preview_route",
                totalCount: 1,
                selectionHash,
              },
              records,
            }),
          },
        ),
      });

      expect(response.status, "only resend_receipt is a batch action").toBe(
        400,
      );
      await expect(response.json()).resolves.toEqual({
        error: 'Invalid input: expected "resend_receipt"',
        requestId: "request_route",
      });
      expect(client.writes, "no batch, item, task or audit row").toEqual([]);
      expect(spies.action).not.toHaveBeenCalled();
      expect(spies.task).not.toHaveBeenCalled();
    },
    30_000,
  );

  it("refuses a donor before reading or writing a receipt batch", async () => {
    const client = memoryClient(routeTables(1));

    const response = await POST({
      auth: {
        ...routeAuth,
        role: "donor",
        memberships: membershipsForRole("donor", ROUTE_TENANT),
      },
      requestId: "request_route",
      supabaseAdmin: client.supabaseAdmin,
      request: new NextRequest(
        "https://admin.example.test/api/admin/contribution-batches",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer fixture",
          },
          body: JSON.stringify({
            actionType: "resend_receipt",
            confirmationToken: ROUTE_TOKEN,
            records: [{ id: routeGift(1), stagedGiftId: routeStaged(1) }],
          }),
        },
      ),
    });

    expect(response.status).toBe(403);
    expect(client.calls).toEqual([]);
    expect(client.writes).toEqual([]);
    expect(spies.action).not.toHaveBeenCalled();
  });

  it("leaves the id to the database for a non-GUID token and preserves preview extras", async () => {
    const client = memoryClient(routeTables(11));

    const previewSnapshot = {
      previewId: "preview",
      totalCount: 11,
      selectionHash: "selection",
      reviewed: { amount: -12, note: "" },
    };

    const response = await POST({
      auth: routeAuth,
      requestId: "request_route",
      supabaseAdmin: client.supabaseAdmin,
      request: new NextRequest(
        "https://admin.example.test/api/admin/contribution-batches",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer fixture",
          },
          body: JSON.stringify({
            actionType: "resend_receipt",
            confirmationToken: "confirm",
            previewSnapshot,
            records: Array.from({ length: 11 }, (_, i) => ({
              id: routeGift(i + 1),
            })),
          }),
        },
      ),
    });

    expect(response.status).toBe(200);
    expect(client.writes[0]?.rows).not.toHaveProperty("id");
    expect(client.writes[0]?.rows).toMatchObject({
      confirmation_snapshot: { confirmationToken: "confirm" },
      preview_snapshot: previewSnapshot,
      total_count: 11,
    });
    expect(client.writes[1]?.rows).toHaveLength(11);
  });

  it.each([1, 11])(
    "propagates a competing insert conflict for %i gifts to the operation handler",
    async (count) => {
      const client = memoryClient(routeTables(count), true);
      const supabaseAdmin = client.supabaseAdmin;

      await expect(
        POST({
          auth: routeAuth,
          requestId: "request_route",
          supabaseAdmin,
          request: new NextRequest(
            "https://admin.example.test/api/admin/contribution-batches",
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: "Bearer fixture",
              },
              body: JSON.stringify({
                actionType: "resend_receipt",
                confirmationToken: ROUTE_TOKEN,
                records: Array.from({ length: count }, (_, i) => ({
                  id: routeGift(i + 1),
                })),
              }),
            },
          ),
        }),
      ).rejects.toMatchObject({
        status: 409,
        message:
          "This confirmation was already used. Close the dialog and start again.",
      });
      expect(
        client.calls.filter(
          (call) => call === "from:contribution_operation_batches",
        ),
      ).toHaveLength(3);
      expect(spies.action).not.toHaveBeenCalled();
      expect(client.writes).toEqual([]);
    },
  );

  it.each([
    {
      column: "operation",
      operation: "not_an_operation",
      source: "bulk_action",
    },
    { column: "source", operation: "resend_receipt", source: "not_a_source" },
  ])(
    "rejects a malformed stored $column as a server error before claiming work",
    async ({ operation, source }) => {
      const client = memoryClient({
        ...routeTables(1),
        contribution_operation_batches: [
          {
            id: ROUTE_TOKEN,
            tenant_id: ROUTE_TENANT,
            created_by_profile_id: ROUTE_ACTOR,
            operation,
            source_surface: source,
            execution_mode: "background",
            status: "running",
            total_count: 1,
          },
        ],
        contribution_operation_batch_items: [
          {
            id: "pending",
            tenant_id: ROUTE_TENANT,
            batch_id: ROUTE_TOKEN,
            donation_id: routeGift(1),
            status: "pending",
          },
        ],
      });

      const response = await runStoredBatch({
        auth: routeAuth,
        requestId: "request_route",
        supabaseAdmin: client.supabaseAdmin,
        routeContext: { params: Promise.resolve({ batchId: ROUTE_TOKEN }) },
        request: new NextRequest(
          `https://admin.example.test/api/admin/contribution-batches/${ROUTE_TOKEN}/process`,
          { method: "POST", headers: { authorization: "Bearer fixture" } },
        ),
      });

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toEqual({
        error: "Internal error",
        requestId: "request_route",
      });
      expect(client.writes).toEqual([]);
      expect(client.calls).toEqual(["from:contribution_operation_batches"]);
    },
  );

  it("returns zero, missing and signed counts for a closed batch without writing", async () => {
    const client = memoryClient({
      ...routeTables(0),
      contribution_operation_batches: [
        {
          id: ROUTE_TOKEN,
          tenant_id: ROUTE_TENANT,
          created_by_profile_id: ROUTE_ACTOR,
          operation: "resend_receipt",
          status: "complete_with_issues",
          processed_count: -3,
          succeeded_count: 0,
          skipped_count: 2,
          failed_count: null,
        },
      ],
    });

    const response = await runStoredBatch({
      auth: routeAuth,
      requestId: "request_route",
      supabaseAdmin: client.supabaseAdmin,
      request: new NextRequest(
        `https://admin.example.test/api/admin/contribution-batches/${ROUTE_TOKEN}/process`,
        { method: "POST", headers: { authorization: "Bearer fixture" } },
      ),
      routeContext: {
        params: Promise.resolve({ batchId: [ROUTE_TOKEN, "other"] }),
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      batch: {
        results: [],
        status: "complete_with_issues",
        summary: {
          processed: -3,
          succeeded: 0,
          skipped: 2,
          failed: 0,
          followUpTasksCreated: 0,
        },
      },
      requestId: "request_route",
    });
    expect(client.writes).toEqual([]);
    expect(spies.action).not.toHaveBeenCalled();
  });

  it("answers a resend_receipt batch of 3 gifts at once, as before", async () => {
    const client = memoryClient(routeTables(3));
    spies.proof.mockClear();
    spies.action
      .mockReset()
      .mockResolvedValue({ auditEventId: "audit", taskIds: [] });
    spies.task
      .mockReset()
      .mockResolvedValue({ taskId: "task", urgency: "normal" });

    const response = await POST({
      auth: routeAuth,
      requestId: "request_route",
      supabaseAdmin: client.supabaseAdmin,
      request: new NextRequest(
        "https://admin.example.test/api/admin/contribution-batches",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer fixture",
          },
          body: JSON.stringify({
            actionType: "resend_receipt",
            confirmationToken: ROUTE_TOKEN,
            records: [1, 2, 3].map((n) => ({
              id: routeGift(n),
              stagedGiftId: routeStaged(n),
              payload: {},
            })),
          }),
        },
      ),
    });

    expect(response.status).toBe(200);
    const timestamp: unknown = expect.any(String);
    await expect(response.json()).resolves.toEqual({
      batch: {
        results: [1, 2, 3].map((n) => ({
          batchItemId: undefined,
          contributionId: routeGift(n),
          action: "resend_receipt",
          status: "succeeded",
          auditEventId: "audit",
          taskId: null,
          timestamp,
        })),
        summary: {
          processed: 3,
          succeeded: 3,
          skipped: 0,
          failed: 0,
          followUpTasksCreated: 0,
        },
        status: "complete",
      },
      requestId: "request_route",
    });
    expect(spies.action).toHaveBeenCalledTimes(3);
    expect(spies.proof).not.toHaveBeenCalled();
    expect(client.writes.map(({ table, kind }) => `${kind}:${table}`)).toEqual([
      "insert:contribution_operation_batches",
      "update:contribution_operation_batches",
    ]);
    expect(client.tables.contribution_operation_batches).toEqual([
      expect.objectContaining({
        id: ROUTE_TOKEN,
        operation: "resend_receipt",
        risk_level: "low",
        execution_mode: "immediate",
        status: "complete",
        succeeded_count: 3,
      }),
    ]);
  }, 30_000);

  it("answers a resend_receipt batch of 11 gifts with a background batch and its next step, as before", async () => {
    const client = memoryClient(routeTables(11));
    spies.proof.mockClear();
    spies.action
      .mockReset()
      .mockResolvedValue({ auditEventId: "audit", taskIds: [] });
    spies.task
      .mockReset()
      .mockResolvedValue({ taskId: "task", urgency: "normal" });

    const response = await POST({
      auth: routeAuth,
      requestId: "request_route",
      supabaseAdmin: client.supabaseAdmin,
      request: new NextRequest(
        "https://admin.example.test/api/admin/contribution-batches",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer fixture",
          },
          body: JSON.stringify({
            actionType: "resend_receipt",
            confirmationToken: ROUTE_TOKEN,
            records: Array.from({ length: 11 }, (_, i) => ({
              id: routeGift(i + 1),
              stagedGiftId: routeStaged(i + 1),
              payload: {},
            })),
          }),
        },
      ),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      batch: {
        id: ROUTE_TOKEN,
        status: "running",
        executionMode: "background",
        summary: {
          processed: 0,
          succeeded: 0,
          skipped: 0,
          failed: 0,
          followUpTasksCreated: 0,
        },
      },
      nextAction: {
        method: "POST",
        href: `/api/admin/contribution-batches/${ROUTE_TOKEN}/process`,
      },
      requestId: "request_route",
    });
    expect(spies.action).not.toHaveBeenCalled();
    expect(client.writes.map(({ table, kind }) => `${kind}:${table}`)).toEqual([
      "insert:contribution_operation_batches",
      "insert:contribution_operation_batch_items",
    ]);
    expect(client.tables.contribution_operation_batch_items).toHaveLength(11);
  }, 30_000);
});

describe("AL-2681: /process closes a batch of another kind without acting", () => {
  function previousReleaseBatch(operation: string, payload: MemoryRow) {
    const tables = routeTables(3);
    const createdAt = new Date().toISOString();

    tables.contribution_operation_batches.push({
      id: ROUTE_TOKEN,
      tenant_id: ROUTE_TENANT,
      operation,
      risk_level: "high",
      source_surface: "bulk_action",
      status: "running",
      execution_mode: "background",
      total_count: 3,
      processed_count: 0,
      succeeded_count: 0,
      skipped_count: 0,
      failed_count: 0,
      follow_up_task_count: 0,
      reason: "Reviewed batch",
      selection_snapshot: { records: [] },
      preview_snapshot: { previewId: "preview_route" },
      confirmation_snapshot: { confirmationToken: ROUTE_TOKEN },
      created_by_profile_id: ROUTE_ACTOR,
      started_at: createdAt,
      created_at: createdAt,
      finished_at: null,
    });

    for (const n of [1, 2, 3]) {
      tables.contribution_operation_batch_items.push({
        id: `item_${n}`,
        batch_id: ROUTE_TOKEN,
        tenant_id: ROUTE_TENANT,
        record_index: n - 1,
        resource_type: "donation",
        resource_id: routeGift(n),
        donation_id: routeGift(n),
        staged_gift_id: null,
        payload,
        status: "pending",
        skip_reason: null,
        error_message: null,
        task_id: null,
        result: {},
        updated_at: createdAt,
      });
    }

    tables.posted_gifts.push(
      ...[1, 2, 3].map((n) => ({
        id: routeStaged(n),
        tenant_id: ROUTE_TENANT,
        donation_id: routeGift(n),
      })),
    );

    return memoryClient(tables);
  }

  it.each([
    ["refund", { amount: 2500, revision: 0 }, RETIRED_REFUND_TEXT],
    [
      "amount_correction",
      { amount: 1000, revision: 0 },
      RETIRED_CORRECTION_TEXT,
    ],
    [
      "donor_relink",
      { donorId: routeGift(9) },
      "Contribution operation dependency missing: relinkDonor",
    ],
  ])(
    "fails each item of a running %s batch with the base's answer and one task, calls no action, reads no gift, and finalizes the batch",
    async (operation, payload, text) => {
      const client = previousReleaseBatch(operation, payload);
      spies.proof.mockClear();
      spies.action
        .mockReset()
        .mockResolvedValue({ auditEventId: "audit", taskIds: [] });
      spies.task.mockReset();

      for (const n of [1, 2, 3]) {
        spies.task.mockResolvedValueOnce({
          taskId: `task_${n}`,
          urgency: "high",
        });
      }

      const response = await runStoredBatch({
        auth: routeAuth,
        requestId: "request_route",
        supabaseAdmin: client.supabaseAdmin,
        routeContext: { params: Promise.resolve({ batchId: ROUTE_TOKEN }) },
        request: new NextRequest(
          `https://admin.example.test/api/admin/contribution-batches/${ROUTE_TOKEN}/process`,
          { method: "POST", headers: { authorization: "Bearer fixture" } },
        ),
      });

      expect(response.status).toBe(200);
      expect(
        spies.action,
        "no action runs for a closed batch",
      ).not.toHaveBeenCalled();
      expect(client.writes.filter(({ kind }) => kind === "rpc")).toEqual([]);
      expect(
        spies.proof,
        "closing a batch needs no refund proof",
      ).not.toHaveBeenCalled();
      expect(client.calls, "no gift is read").not.toContain(
        "from:posted_gifts",
      );
      await expect(response.json()).resolves.toEqual({
        batch: {
          results: [],
          status: "failed",
          summary: {
            processed: 3,
            succeeded: 0,
            skipped: 0,
            failed: 3,
            followUpTasksCreated: 3,
          },
        },
        requestId: "request_route",
      });

      const items = client.tables.contribution_operation_batch_items;

      assert.isDefined(items);
      expect(
        items.map((item) => ({
          status: item.status,
          error_message: item.error_message,
          task_id: item.task_id,
        })),
      ).toEqual(
        [1, 2, 3].map((n) => ({
          status: "failed",
          error_message: text,
          task_id: `task_${n}`,
        })),
      );
      expect(spies.task).toHaveBeenCalledTimes(3);

      for (const n of [1, 2, 3]) {
        expect(spies.task).toHaveBeenCalledWith({
          supabaseAdmin: client.supabaseAdmin,
          tenantId: ROUTE_TENANT,
          title: "Resolve bulk contribution action failure",
          description: text,
          issueType: "provider_failed",
          actorProfileId: ROUTE_ACTOR,
          linkedRecords: [{ type: "contribution", id: routeGift(n) }],
        });
      }

      const batches = client.tables.contribution_operation_batches;

      assert.isDefined(batches);

      const [closedBatch] = batches;

      assert.isDefined(closedBatch);
      expect(closedBatch).toMatchObject({
        status: "failed",
        processed_count: 3,
        failed_count: 3,
        follow_up_task_count: 3,
      });
      expect(closedBatch.finished_at).toBeTypeOf("string");
    },
    30_000,
  );

  it("skips each item of a running receipt_correction batch with the base's answer and opens no task", async () => {
    const client = previousReleaseBatch("receipt_correction", {});
    spies.proof.mockClear();
    spies.action
      .mockReset()
      .mockResolvedValue({ auditEventId: "audit", taskIds: [] });
    spies.task
      .mockReset()
      .mockResolvedValue({ taskId: "task", urgency: "normal" });

    const response = await runStoredBatch({
      auth: routeAuth,
      requestId: "request_route",
      supabaseAdmin: client.supabaseAdmin,
      routeContext: { params: Promise.resolve({ batchId: ROUTE_TOKEN }) },
      request: new NextRequest(
        `https://admin.example.test/api/admin/contribution-batches/${ROUTE_TOKEN}/process`,
        { method: "POST", headers: { authorization: "Bearer fixture" } },
      ),
    });

    expect(response.status).toBe(200);
    expect(spies.action).not.toHaveBeenCalled();
    expect(spies.task).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({
      batch: {
        status: "complete_with_issues",
        summary: {
          processed: 3,
          skipped: 3,
          failed: 0,
          followUpTasksCreated: 0,
        },
      },
    });

    const items = client.tables.contribution_operation_batch_items;

    assert.isDefined(items);
    expect(items.map((item) => [item.status, item.skip_reason])).toEqual(
      [1, 2, 3].map(() => [
        "skipped",
        "receipt_correction is not supported for bulk batch execution.",
      ]),
    );
  }, 30_000);
});
