import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { membershipsForRole } from "../../../../fixtures/auth-memberships";

const spies = vi.hoisted(() => ({
  proof: vi.fn(),
  action: vi.fn(),
  task: vi.fn(),
}));

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withPlatformOperation: (handler: unknown) => handler,
}));

vi.mock("../../../../../packages/api/src/identity/require-fresh-proof", () => ({
  requireFreshProof: spies.proof,
}));

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/actions",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    executeContributionAction: spies.action,
  }),
);

vi.mock(
  "../../../../../packages/api/src/admin/mission-control-tasks/store",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createMissionControlTaskInSupabase: spies.task,
  }),
);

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

import {
  StrictTableQuery,
  strictTableClient,
} from "../../../../../packages/api/tests/fixtures/strict-table-client";

type MemoryRow = Record<string, unknown>;

function memoryClient(tables: Record<string, MemoryRow[]>) {
  const calls: string[] = [];
  const writes: { table: string; kind: string; rows: unknown }[] = [];

  const rowsOf = (table: string) => {
    const rows = tables[table];

    if (!rows) {
      throw new Error(`memory client: unknown table "${table}"`);
    }

    return rows;
  };

  return {
    calls,
    writes,
    tables,
    rpc(name: string) {
      writes.push({ table: `rpc:${name}`, kind: "rpc", rows: null });

      return Promise.resolve({ data: null, error: { message: "no rpc" } });
    },
    from(table: string) {
      calls.push(`from:${table}`);
      const rows = rowsOf(table);

      return Object.assign(new StrictTableQuery(table, rows), {
        insert(values: MemoryRow | MemoryRow[]) {
          writes.push({ table, kind: "insert", rows: values });

          const added = [values].flat().map((value) => ({
            id: `${table}_${rows.length + 1}`,
            created_at: new Date().toISOString(),
            ...value,
          }));

          rows.push(...added);

          const settled = Promise.resolve({ data: null, error: null });

          return Object.assign(settled, {
            select: () => ({
              single: async () => ({ data: added[0], error: null }),
            }),
          });
        },
        update(payload: MemoryRow) {
          writes.push({ table, kind: "update", rows: payload });
          const filters: ((row: MemoryRow) => boolean)[] = [];

          const apply = () => {
            const matched = rows.filter((row) =>
              filters.every((keep) => keep(row)),
            );

            for (const row of matched) {
              Object.assign(row, payload);
            }

            return {
              data: matched.map((row) => ({ id: row.id })),
              error: null,
            };
          };

          const chain = {
            eq(column: string, value: unknown) {
              filters.push((row) => row[column] === value);

              return chain;
            },
            in(column: string, values: unknown[]) {
              filters.push((row) => values.includes(row[column]));

              return chain;
            },
            select() {
              return chain;
            },
            then<A>(resolve: (value: ReturnType<typeof apply>) => A) {
              return Promise.resolve(apply()).then(resolve);
            },
          };

          return chain;
        },
      });
    },
  };
}

const ROUTE_TENANT = "tenant_route";
const ROUTE_ACTOR = "profile_route";
const ROUTE_TOKEN = "7a000000-0000-4000-8000-000000000001";

const routeGift = (n: number) =>
  `da000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

const routeStaged = (n: number) =>
  `5a000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

const routeAuth = {
  tenantId: ROUTE_TENANT,
  profileId: ROUTE_ACTOR,
  userId: "user_route",
  role: "admin",
  isAuthenticated: true,
  memberships: membershipsForRole("admin", ROUTE_TENANT),
};

function routeTables(count: number) {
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
  } as Record<string, MemoryRow[]>;
}

async function routeModule() {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

  const route =
    await import("../../../../../packages/api/src/admin/contribution-batches/route");

  return route as unknown as Record<
    "POST" | "POST_PROCESS_BATCH",
    (context: unknown) => Promise<Response>
  >;
}

const RETIRED_REFUND_TEXT =
  "Legacy direct refunds are retired. Use the Posted gift requests panel on the contribution detail screen for posted-gift refunds.";

const RETIRED_CORRECTION_TEXT =
  "Legacy contribution corrections are retired. Use the Posted gift requests panel on the contribution detail screen for posted-gift corrections, or allocation review before posting.";

function unwrittenBatchFixture(operation: string, ageMinutes: number) {
  const batchUpdates: Record<string, unknown>[] = [];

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

  const reads = strictTableClient({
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

  const supabaseAdmin = {
    from(table: string) {
      return Object.assign(reads.from(table), {
        update(payload: Record<string, unknown>) {
          if (table === "contribution_operation_batches") {
            batchUpdates.push(payload);
          }

          const done = Object.assign(Promise.resolve({ error: null }), {
            eq: () => done,
            in: () => done,
          });

          return done;
        },
      });
    },
  };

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
    const itemUpdates: Record<string, unknown>[] = [];
    const batchUpdates: Record<string, unknown>[] = [];

    const supabaseAdmin = {
      from(table: string) {
        let itemSelectMode: "claim" | "claim-update" | "summary" = "summary";
        let activeItemUpdate: Record<string, unknown> | null = null;

        const builder = {
          select(columns?: string) {
            if (
              table === "contribution_operation_batch_items" &&
              columns?.includes("donation_id")
            ) {
              itemSelectMode = "claim";
            }

            if (
              table === "contribution_operation_batch_items" &&
              columns === "id" &&
              activeItemUpdate?.status === "running"
            ) {
              itemSelectMode = "claim-update";
            }

            return builder;
          },
          eq() {
            return builder;
          },
          in() {
            return builder;
          },
          order() {
            return builder;
          },
          single: async () => ({
            data: {
              id: "batch_1",
              operation: "resend_receipt",
              source_surface: "bulk_action",
              status: "running",
              reason: "bulk refund",
              confirmation_snapshot: { confirmationToken: "confirm_1" },
            },
            error: null,
          }),
          update(payload: Record<string, unknown>) {
            if (table === "contribution_operation_batch_items") {
              itemUpdates.push(payload);
              activeItemUpdate = payload;
            } else {
              batchUpdates.push(payload);
            }

            return builder;
          },
          limit() {
            return Promise.resolve({
              data: [
                {
                  id: "item_1",
                  donation_id: "donation_1",
                  staged_gift_id: "staged_1",
                  payload: { amount: 2500 },
                },
              ],
              error: null,
            }) as never;
          },
          then<TResult>(
            onfulfilled: (value: {
              data?: Record<string, unknown>[];
              error: null;
            }) => TResult,
          ): Promise<TResult> {
            const value =
              table === "contribution_operation_batch_items" &&
              itemSelectMode === "summary"
                ? {
                    data: [
                      {
                        id: "item_1",
                        status: "succeeded",
                        task_id: "task_1",
                        updated_at: new Date().toISOString(),
                      },
                    ],
                    error: null,
                  }
                : table === "contribution_operation_batch_items" &&
                    itemSelectMode === "claim-update"
                  ? {
                      data: [{ id: "item_1" }],
                      error: null,
                    }
                  : { error: null };

            return Promise.resolve(value).then(onfulfilled);
          },
        };

        return builder;
      },
    };

    const executeContributionAction = vi.fn().mockResolvedValue({
      auditEventId: "audit_1",
      taskIds: ["task_1"],
    });

    await processPersistedContributionBatch({
      supabaseAdmin: supabaseAdmin as never,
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
    const itemUpdates: Record<string, unknown>[] = [];
    const batchUpdates: Record<string, unknown>[] = [];
    let openItemsFailed = false;

    const supabaseAdmin = {
      from(table: string) {
        const builder = {
          select() {
            return builder;
          },
          eq() {
            return builder;
          },
          in() {
            return builder;
          },
          order() {
            return builder;
          },
          single: async () => ({
            data: {
              id: "batch_1",
              operation: "crm_repost",
              source_surface: "bulk_action",
              status: "running",
              reason: "bulk repost",
              confirmation_snapshot: { confirmationToken: "confirm_1" },
              created_at: new Date().toISOString(),
            },
            error: null,
          }),
          update(payload: Record<string, unknown>) {
            if (table === "contribution_operation_batch_items") {
              itemUpdates.push(payload);

              if (payload.status === "failed") {
                openItemsFailed = true;
              }
            } else {
              batchUpdates.push(payload);
            }

            return builder;
          },
          limit(): never {
            throw new Error("Retired batches must not claim pending items.");
          },
          then<TResult>(
            onfulfilled: (value: {
              data?: Record<string, unknown>[];
              error: null;
            }) => TResult,
          ): Promise<TResult> {
            const value = {
              data: [
                {
                  id: "item_1",
                  status: openItemsFailed ? "failed" : "pending",
                  task_id: null,
                  updated_at: new Date().toISOString(),
                },
              ],
              error: null,
            };

            return Promise.resolve(value).then(onfulfilled);
          },
        };

        return builder;
      },
    };

    const executeContributionAction = vi.fn();

    const result = await processPersistedContributionBatch({
      supabaseAdmin: supabaseAdmin as never,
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
    expect(itemUpdates).toContainEqual(
      expect.objectContaining({
        status: "failed",
        error_message: expect.stringMatching(
          /no longer an active product workflow/i,
        ),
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

    const supabaseAdmin = {
      from(table: string) {
        let itemSelectMode: "claim" | "claim-update" | "summary" = "summary";
        let activeItemUpdate: Record<string, unknown> | null = null;

        const builder = {
          select(columns?: string) {
            if (
              table === "contribution_operation_batch_items" &&
              columns?.includes("donation_id")
            ) {
              itemSelectMode = "claim";
            }

            if (
              table === "contribution_operation_batch_items" &&
              columns === "id" &&
              activeItemUpdate?.status === "running"
            ) {
              itemSelectMode = "claim-update";
            }

            return builder;
          },
          eq() {
            return builder;
          },
          in(column: string, values: string[]) {
            if (
              table === "contribution_operation_batch_items" &&
              column === "id"
            ) {
              claimedIds = [...values];
            }

            return builder;
          },
          order() {
            return builder;
          },
          single: async () => ({
            data: {
              id: "batch_1",
              operation: "resend_receipt",
              source_surface: "bulk_action",
              status: "running",
              reason: "bulk refund",
              confirmation_snapshot: { confirmationToken: "confirm_1" },
            },
            error: null,
          }),
          update(payload: Record<string, unknown>) {
            if (table === "contribution_operation_batch_items") {
              activeItemUpdate = payload;
            }

            return builder;
          },
          limit(limit: number) {
            requestedLimit = limit;

            return Promise.resolve({
              data: pendingRows.slice(0, limit),
              error: null,
            }) as never;
          },
          then<TResult>(
            onfulfilled: (value: {
              data?: Record<string, unknown>[];
              error: null;
            }) => TResult,
          ): Promise<TResult> {
            const value =
              table === "contribution_operation_batch_items" &&
              itemSelectMode === "claim-update"
                ? {
                    data: claimedIds.map((id) => ({ id })),
                    error: null,
                  }
                : table === "contribution_operation_batch_items" &&
                    itemSelectMode === "summary"
                  ? {
                      data: [
                        {
                          id: "item_1",
                          status: "succeeded",
                          task_id: null,
                          updated_at: new Date().toISOString(),
                        },
                        {
                          id: "item_2",
                          status: "succeeded",
                          task_id: null,
                          updated_at: new Date().toISOString(),
                        },
                        {
                          id: "item_3",
                          status: "pending",
                          task_id: null,
                          updated_at: new Date().toISOString(),
                        },
                      ],
                      error: null,
                    }
                  : { error: null };

            return Promise.resolve(value).then(onfulfilled);
          },
        };

        return builder;
      },
    };

    const executeContributionAction = vi.fn().mockResolvedValue({
      auditEventId: "audit_1",
      taskIds: [],
    });

    const result = await processPersistedContributionBatch({
      supabaseAdmin: supabaseAdmin as never,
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
      payload: Record<string, unknown>;
    }[] = [];

    let activeItemUpdate: Record<string, unknown> | null = null;

    const supabaseAdmin = {
      from(table: string) {
        let itemSelectMode: "claim" | "claim-update" | "summary" = "summary";

        const builder = {
          select(columns?: string) {
            if (
              table === "contribution_operation_batch_items" &&
              columns?.includes("donation_id")
            ) {
              itemSelectMode = "claim";
            }

            if (
              table === "contribution_operation_batch_items" &&
              columns === "id" &&
              activeItemUpdate?.status === "running"
            ) {
              itemSelectMode = "claim-update";
            }

            return builder;
          },
          eq(column: string, value: unknown) {
            if (
              table === "contribution_operation_batch_items" &&
              column === "id" &&
              activeItemUpdate
            ) {
              itemUpdates.push({
                id: String(value),
                payload: activeItemUpdate,
              });
            }

            return builder;
          },
          in() {
            return builder;
          },
          order() {
            return builder;
          },
          single: async () => ({
            data: {
              id: "batch_1",
              operation: "resend_receipt",
              source_surface: "bulk_action",
              status: "running",
              reason: "bulk refund",
              confirmation_snapshot: { confirmationToken: "confirm_1" },
            },
            error: null,
          }),
          update(payload: Record<string, unknown>) {
            if (table === "contribution_operation_batch_items") {
              activeItemUpdate = payload;
            }

            return builder;
          },
          limit() {
            return Promise.resolve({
              data: [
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
              error: null,
            }) as never;
          },
          then<TResult>(
            onfulfilled: (value: {
              data?: Record<string, unknown>[];
              error: null;
            }) => TResult,
          ): Promise<TResult> {
            const value =
              table === "contribution_operation_batch_items" &&
              itemSelectMode === "summary"
                ? {
                    data: [
                      {
                        id: "item_1",
                        status: "succeeded",
                        task_id: null,
                        updated_at: new Date().toISOString(),
                      },
                      {
                        id: "item_2",
                        status: "failed",
                        task_id: null,
                        updated_at: new Date().toISOString(),
                      },
                    ],
                    error: null,
                  }
                : table === "contribution_operation_batch_items" &&
                    itemSelectMode === "claim-update"
                  ? {
                      data: [{ id: "item_1" }, { id: "item_2" }],
                      error: null,
                    }
                  : { error: null };

            return Promise.resolve(value).then(onfulfilled);
          },
        };

        return builder;
      },
    };

    const executeContributionAction = vi
      .fn()
      .mockResolvedValueOnce({ auditEventId: "audit_1", taskIds: [] })
      .mockRejectedValueOnce(new Error("second item failed"));

    await processPersistedContributionBatch({
      supabaseAdmin: supabaseAdmin as never,
      tenantId: "tenant_1",
      batchId: "batch_1",
      actorProfileId: "actor_1",
      actorCapabilities: ["contributions.run_refunds"],
      executeContributionAction,
    });

    expect(itemUpdates).toEqual([
      {
        id: "item_1",
        payload: expect.objectContaining({
          status: "succeeded",
          operation_audit_event_id: "audit_1",
        }),
      },
      {
        id: "item_2",
        payload: expect.objectContaining({
          status: "failed",
          error_message: "second item failed",
        }),
      },
    ]);
  });

  it("does not mark successful actions failed when result persistence fails", async () => {
    const itemUpdates: Record<string, unknown>[] = [];
    let activeItemUpdate: Record<string, unknown> | null = null;

    const supabaseAdmin = {
      from(table: string) {
        let itemSelectMode: "claim-update" | "summary" = "summary";

        const builder = {
          select(columns?: string) {
            if (
              table === "contribution_operation_batch_items" &&
              columns === "id" &&
              activeItemUpdate?.status === "running"
            ) {
              itemSelectMode = "claim-update";
            }

            return builder;
          },
          eq() {
            return builder;
          },
          in() {
            return builder;
          },
          order() {
            return builder;
          },
          single: async () => ({
            data: {
              id: "batch_1",
              operation: "resend_receipt",
              source_surface: "bulk_action",
              status: "running",
              reason: "bulk refund",
              confirmation_snapshot: { confirmationToken: "confirm_1" },
            },
            error: null,
          }),
          update(payload: Record<string, unknown>) {
            if (table === "contribution_operation_batch_items") {
              activeItemUpdate = payload;
              itemUpdates.push(payload);
            }

            return builder;
          },
          limit() {
            return Promise.resolve({
              data: [
                {
                  id: "item_1",
                  donation_id: "donation_1",
                  staged_gift_id: "staged_1",
                  payload: { amount: 2500 },
                },
              ],
              error: null,
            }) as never;
          },
          then<TResult>(
            onfulfilled: (value: {
              error: { message: string } | null;
            }) => TResult,
          ): Promise<TResult> {
            const error =
              table === "contribution_operation_batch_items" &&
              activeItemUpdate?.status === "succeeded"
                ? { message: "result persistence failed" }
                : null;

            const value =
              table === "contribution_operation_batch_items" &&
              itemSelectMode === "claim-update"
                ? { data: [{ id: "item_1" }], error: null }
                : { error };

            return Promise.resolve(value).then(onfulfilled);
          },
        };

        return builder;
      },
    };

    const executeContributionAction = vi.fn().mockResolvedValue({
      auditEventId: "audit_1",
      taskIds: [],
    });

    await expect(
      processPersistedContributionBatch({
        supabaseAdmin: supabaseAdmin as never,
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
    const supabaseAdmin = {
      from() {
        const builder = {
          select() {
            return builder;
          },
          eq() {
            return builder;
          },
          single: async () => ({
            data: {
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
            error: null,
          }),
        };

        return builder;
      },
    };

    const executeContributionAction = vi.fn();

    const result = await processPersistedContributionBatch({
      supabaseAdmin: supabaseAdmin as never,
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
    const supabaseAdmin = {
      from() {
        const builder = {
          select() {
            return builder;
          },
          eq() {
            return builder;
          },
          update: vi.fn(() => builder),
          single: async () => ({
            data: {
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
            error: null,
          }),
        };

        return builder;
      },
    };

    const executeContributionAction = vi.fn();

    await expect(
      processPersistedContributionBatch({
        supabaseAdmin: supabaseAdmin as never,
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

    const supabaseAdmin = {
      from() {
        const builder = {
          select() {
            return builder;
          },
          eq() {
            return builder;
          },
          single: async () => ({
            data: {
              id: "batch_1",
              operation: "refund",
              source_surface: "bulk_action",
              status: "running",
              reason: "bulk refund",
              confirmation_snapshot: { confirmationToken: "confirm_1" },
              created_by_profile_id: "actor_2",
            },
            error: null,
          }),
        };

        return builder;
      },
    };

    await expect(
      processPersistedContributionBatch({
        supabaseAdmin: supabaseAdmin as never,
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
    const batchUpdates: Record<string, unknown>[] = [];

    const supabaseAdmin = {
      from(table: string) {
        let itemSelectMode: "claim" | "summary" = "summary";

        const builder = {
          select(columns?: string) {
            if (
              table === "contribution_operation_batch_items" &&
              columns?.includes("donation_id")
            ) {
              itemSelectMode = "claim";
            }

            return builder;
          },
          eq() {
            return builder;
          },
          order() {
            return builder;
          },
          single: async () => ({
            data: {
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
            error: null,
          }),
          update(payload: Record<string, unknown>) {
            if (table === "contribution_operation_batches") {
              batchUpdates.push(payload);
            }

            return builder;
          },
          limit() {
            return Promise.resolve({ data: [], error: null }) as never;
          },
          then<TResult>(
            onfulfilled: (value: {
              data?: Record<string, unknown>[];
              error: null;
            }) => TResult,
          ): Promise<TResult> {
            const value =
              table === "contribution_operation_batch_items" &&
              itemSelectMode === "summary"
                ? {
                    data: [
                      {
                        id: "item_1",
                        status: "succeeded",
                        task_id: null,
                        updated_at: new Date().toISOString(),
                      },
                    ],
                    error: null,
                  }
                : { error: null };

            return Promise.resolve(value).then(onfulfilled);
          },
        };

        return builder;
      },
    };

    const executeContributionAction = vi.fn();

    const result = await processPersistedContributionBatch({
      supabaseAdmin: supabaseAdmin as never,
      tenantId: "tenant_1",
      batchId: "batch_1",
      actorProfileId: "actor_1",
      actorPermissions: ["finance:manage_contributions"],
      executeContributionAction,
    });

    expect(executeContributionAction).not.toHaveBeenCalled();
    expect(result.status).toBe("complete");
    expect(result.summary.succeeded).toBe(1);
    expect(batchUpdates[0]).toEqual(
      expect.objectContaining({
        status: "complete",
        finished_at: expect.any(String),
      }),
    );
  });

  it("uses immediate-mode terminal status semantics for persisted finalization", async () => {
    async function finalizeWithSummaryRows(
      summaryRows: Record<string, unknown>[],
    ) {
      const batchUpdates: Record<string, unknown>[] = [];

      const supabaseAdmin = {
        from(table: string) {
          let itemSelectMode: "claim" | "summary" = "summary";

          const builder = {
            select(columns?: string) {
              if (
                table === "contribution_operation_batch_items" &&
                columns?.includes("donation_id")
              ) {
                itemSelectMode = "claim";
              }

              return builder;
            },
            eq() {
              return builder;
            },
            order() {
              return builder;
            },
            single: async () => ({
              data: {
                id: "batch_1",
                operation: "resend_receipt",
                source_surface: "contribution_hub",
                status: "running",
                reason: "bulk refund",
                confirmation_snapshot: { confirmationToken: "confirm_1" },
              },
              error: null,
            }),
            update(payload: Record<string, unknown>) {
              if (table === "contribution_operation_batches") {
                batchUpdates.push(payload);
              }

              return builder;
            },
            limit() {
              return Promise.resolve({ data: [], error: null }) as never;
            },
            then<TResult>(
              onfulfilled: (value: {
                data?: Record<string, unknown>[];
                error: null;
              }) => TResult,
            ): Promise<TResult> {
              const value =
                table === "contribution_operation_batch_items" &&
                itemSelectMode === "summary"
                  ? { data: summaryRows, error: null }
                  : { error: null };

              return Promise.resolve(value).then(onfulfilled);
            },
          };

          return builder;
        },
      };

      const result = await processPersistedContributionBatch({
        supabaseAdmin: supabaseAdmin as never,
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
    const batchUpdates: Record<string, unknown>[] = [];

    const supabaseAdmin = {
      from(table: string) {
        let itemSelectMode: "claim" | "summary" = "summary";

        const builder = {
          select(columns?: string) {
            if (
              table === "contribution_operation_batch_items" &&
              columns?.includes("donation_id")
            ) {
              itemSelectMode = "claim";
            }

            return builder;
          },
          eq() {
            return builder;
          },
          order() {
            return builder;
          },
          limit() {
            return Promise.resolve({ data: [], error: null }) as never;
          },
          single: async () => ({
            data: {
              id: "batch_1",
              operation: "resend_receipt",
              source_surface: "bulk_action",
              status: "running",
              reason: "bulk refund",
              confirmation_snapshot: { confirmationToken: "confirm_1" },
            },
            error: null,
          }),
          update(payload: Record<string, unknown>) {
            if (table === "contribution_operation_batches") {
              batchUpdates.push(payload);
            }

            return builder;
          },
          then<TResult>(
            onfulfilled: (value: {
              data?: Record<string, unknown>[];
              error: null;
            }) => TResult,
          ): Promise<TResult> {
            const value =
              table === "contribution_operation_batch_items" &&
              itemSelectMode === "summary"
                ? {
                    data: [
                      {
                        id: "item_1",
                        status: "running",
                        task_id: null,
                        updated_at: new Date().toISOString(),
                      },
                    ],
                    error: null,
                  }
                : { error: null };

            return Promise.resolve(value).then(onfulfilled);
          },
        };

        return builder;
      },
    };

    const executeContributionAction = vi.fn();

    const result = await processPersistedContributionBatch({
      supabaseAdmin: supabaseAdmin as never,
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
      supabaseAdmin: supabaseAdmin as never,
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
        supabaseAdmin: supabaseAdmin as never,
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
      expect(batchUpdates.at(-1)).toEqual(
        expect.objectContaining({
          status: "failed",
          processed_count: 2,
          failed_count: 2,
          finished_at: expect.any(String),
        }),
      );
    },
  );

  it("fails stale running rows before finalizing an otherwise empty claim", async () => {
    const batchUpdates: Record<string, unknown>[] = [];
    const itemUpdates: Record<string, unknown>[] = [];
    let summaryReads = 0;
    const staleUpdatedAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();

    const supabaseAdmin = {
      from(table: string) {
        let itemSelectMode: "claim" | "summary" = "summary";
        let updatePayload: Record<string, unknown> | null = null;

        const builder = {
          select(columns?: string) {
            if (
              table === "contribution_operation_batch_items" &&
              columns?.includes("donation_id")
            ) {
              itemSelectMode = "claim";
            }

            return builder;
          },
          eq() {
            return builder;
          },
          in() {
            return builder;
          },
          order() {
            return builder;
          },
          limit() {
            return Promise.resolve({ data: [], error: null }) as never;
          },
          single: async () => ({
            data: {
              id: "batch_1",
              operation: "resend_receipt",
              source_surface: "bulk_action",
              status: "running",
              reason: "bulk refund",
              confirmation_snapshot: { confirmationToken: "confirm_1" },
            },
            error: null,
          }),
          update(payload: Record<string, unknown>) {
            updatePayload = payload;

            if (table === "contribution_operation_batches") {
              batchUpdates.push(payload);
            }

            if (
              table === "contribution_operation_batch_items" &&
              payload.status === "failed"
            ) {
              itemUpdates.push(payload);
            }

            return builder;
          },
          then<TResult>(
            onfulfilled: (value: {
              data?: Record<string, unknown>[];
              error: null;
            }) => TResult,
          ): Promise<TResult> {
            if (
              table !== "contribution_operation_batch_items" ||
              itemSelectMode !== "summary" ||
              updatePayload
            ) {
              return Promise.resolve({ error: null }).then(onfulfilled);
            }

            summaryReads += 1;

            const value =
              summaryReads === 1
                ? {
                    data: [
                      {
                        id: "item_1",
                        status: "running",
                        task_id: null,
                        updated_at: staleUpdatedAt,
                      },
                    ],
                    error: null,
                  }
                : {
                    data: [
                      {
                        id: "item_1",
                        status: "failed",
                        task_id: null,
                        updated_at: new Date().toISOString(),
                      },
                    ],
                    error: null,
                  };

            return Promise.resolve(value).then(onfulfilled);
          },
        };

        return builder;
      },
    };

    const result = await processPersistedContributionBatch({
      supabaseAdmin: supabaseAdmin as never,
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
    expect(batchUpdates.at(-1)).toEqual(
      expect.objectContaining({
        status: "failed",
        finished_at: expect.any(String),
      }),
    );
  });

  it("fails stale open items before processing an abandoned persisted batch", async () => {
    const batchUpdates: Record<string, unknown>[] = [];
    const itemUpdates: Record<string, unknown>[] = [];
    let summaryReads = 0;
    const staleCreatedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    const supabaseAdmin = {
      from(table: string) {
        let updatePayload: Record<string, unknown> | null = null;

        const builder = {
          select() {
            return builder;
          },
          eq() {
            return builder;
          },
          in() {
            return builder;
          },
          single: async () => ({
            data: {
              id: "batch_1",
              operation: "resend_receipt",
              source_surface: "bulk_action",
              status: "running",
              reason: "bulk refund",
              confirmation_snapshot: { confirmationToken: "confirm_1" },
              created_at: staleCreatedAt,
            },
            error: null,
          }),
          update(payload: Record<string, unknown>) {
            updatePayload = payload;

            if (table === "contribution_operation_batches") {
              batchUpdates.push(payload);
            }

            if (table === "contribution_operation_batch_items") {
              itemUpdates.push(payload);
            }

            return builder;
          },
          then<TResult>(
            onfulfilled: (value: {
              data?: Record<string, unknown>[];
              error: null;
            }) => TResult,
          ): Promise<TResult> {
            if (
              table !== "contribution_operation_batch_items" ||
              updatePayload
            ) {
              return Promise.resolve({ error: null }).then(onfulfilled);
            }

            summaryReads += 1;

            const value =
              summaryReads === 1
                ? {
                    data: [
                      {
                        id: "item_1",
                        status: "pending",
                        task_id: null,
                        updated_at: new Date().toISOString(),
                      },
                    ],
                    error: null,
                  }
                : {
                    data: [
                      {
                        id: "item_1",
                        status: "failed",
                        task_id: null,
                        updated_at: new Date().toISOString(),
                      },
                    ],
                    error: null,
                  };

            return Promise.resolve(value).then(onfulfilled);
          },
        };

        return builder;
      },
    };

    const executeContributionAction = vi.fn();

    const result = await processPersistedContributionBatch({
      supabaseAdmin: supabaseAdmin as never,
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
    expect(batchUpdates[0]).toEqual(
      expect.objectContaining({
        status: "failed",
        failed_count: 1,
        finished_at: expect.any(String),
      }),
    );
  });

  it("marks a batch failed so persistence/processing errors never strand it as running", async () => {
    const batchUpdates: Record<string, unknown>[] = [];
    const itemUpdates: Record<string, unknown>[] = [];

    const supabaseAdmin = {
      from(table: string) {
        const builder = {
          update(payload: Record<string, unknown>) {
            if (table === "contribution_operation_batches") {
              batchUpdates.push(payload);
            } else {
              itemUpdates.push(payload);
            }

            return builder;
          },
          eq() {
            return builder;
          },
          in() {
            return builder;
          },
          then<TResult>(
            onfulfilled: (value: { error: null }) => TResult,
          ): Promise<TResult> {
            return Promise.resolve({ error: null }).then(onfulfilled);
          },
        };

        return builder;
      },
    };

    await markContributionBatchFailed({
      supabaseAdmin: supabaseAdmin as never,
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
    expect(batchUpdates[0]).toEqual(
      expect.objectContaining({
        status: "failed",
        finished_at: expect.any(String),
      }),
    );
  });

  it("still marks the batch failed when open item cleanup fails", async () => {
    const batchUpdates: Record<string, unknown>[] = [];

    const consoleError = vi.spyOn(console, "error").mockReturnValue(undefined);

    const supabaseAdmin = {
      from(table: string) {
        const builder = {
          update(payload: Record<string, unknown>) {
            if (table === "contribution_operation_batches") {
              batchUpdates.push(payload);
            }

            return builder;
          },
          eq() {
            return builder;
          },
          in() {
            return builder;
          },
          then<TResult>(
            onfulfilled: (value: {
              error: { message: string } | null;
            }) => TResult,
          ): Promise<TResult> {
            return Promise.resolve({
              error:
                table === "contribution_operation_batch_items"
                  ? { message: "item cleanup failed" }
                  : null,
            }).then(onfulfilled);
          },
        };

        return builder;
      },
    };

    try {
      await markContributionBatchFailed({
        supabaseAdmin: supabaseAdmin as never,
        tenantId: "tenant_1",
        batchId: "batch_1",
      });

      expect(batchUpdates[0]).toEqual(
        expect.objectContaining({
          status: "failed",
          finished_at: expect.any(String),
        }),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("never throws while marking a batch failed (best-effort cleanup)", async () => {
    const consoleError = vi.spyOn(console, "error").mockReturnValue(undefined);

    const supabaseAdmin = {
      from() {
        const builder = {
          update() {
            return builder;
          },
          eq() {
            return builder;
          },
          in() {
            return builder;
          },
          then<TResult>(
            onfulfilled: (value: { error: { message: string } }) => TResult,
          ): Promise<TResult> {
            return Promise.resolve({
              error: { message: "connection lost" },
            }).then(onfulfilled);
          },
        };

        return builder;
      },
    };

    try {
      await expect(
        markContributionBatchFailed({
          supabaseAdmin: supabaseAdmin as never,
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
      const { POST } = await routeModule();
      const client = memoryClient(routeTables(1));
      spies.proof.mockReset().mockResolvedValue(null);
      spies.action.mockReset().mockResolvedValue({ auditEventId: "audit" });
      spies.task.mockReset().mockResolvedValue({ taskId: "task" });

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
        supabaseAdmin: client,
        request: new Request(
          "https://admin.example.test/api/admin/contribution-batches",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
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
      expect(await response.json()).toEqual({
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
    const { POST } = await routeModule();
    const client = memoryClient(routeTables(1));

    const response = await POST({
      auth: {
        ...routeAuth,
        role: "donor",
        memberships: membershipsForRole("donor", ROUTE_TENANT),
      },
      requestId: "request_route",
      supabaseAdmin: client,
      request: new Request(
        "https://admin.example.test/api/admin/contribution-batches",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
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
    const { POST } = await routeModule();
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
      supabaseAdmin: client,
      request: new Request(
        "https://admin.example.test/api/admin/contribution-batches",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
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
      const { POST } = await routeModule();
      const client = memoryClient(routeTables(count));

      const conflict = { data: null, error: { code: "23505" } };

      const supabaseAdmin = {
        from(table: string) {
          const query = client.from(table);

          if (table !== "contribution_operation_batches") {
            return query;
          }

          return Object.assign(query, {
            insert: () =>
              Object.assign(Promise.resolve(conflict), {
                select: () => ({ single: async () => conflict }),
              }),
          });
        },
      };

      await expect(
        POST({
          auth: routeAuth,
          requestId: "request_route",
          supabaseAdmin,
          request: new Request(
            "https://admin.example.test/api/admin/contribution-batches",
            {
              method: "POST",
              headers: { "content-type": "application/json" },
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
      const { POST_PROCESS_BATCH } = await routeModule();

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

      const response = await POST_PROCESS_BATCH({
        auth: routeAuth,
        requestId: "request_route",
        supabaseAdmin: client,
        routeContext: { params: Promise.resolve({ batchId: ROUTE_TOKEN }) },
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
    const { POST_PROCESS_BATCH } = await routeModule();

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

    const response = await POST_PROCESS_BATCH({
      auth: routeAuth,
      requestId: "request_route",
      supabaseAdmin: client,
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
    const { POST } = await routeModule();
    const client = memoryClient(routeTables(3));
    spies.proof.mockReset().mockResolvedValue(null);
    spies.action.mockReset().mockResolvedValue({ auditEventId: "audit" });
    spies.task.mockReset().mockResolvedValue({ taskId: "task" });

    const response = await POST({
      auth: routeAuth,
      requestId: "request_route",
      supabaseAdmin: client,
      request: new Request(
        "https://admin.example.test/api/admin/contribution-batches",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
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
    expect(await response.json()).toEqual({
      batch: {
        results: [1, 2, 3].map((n) => ({
          batchItemId: undefined,
          contributionId: routeGift(n),
          action: "resend_receipt",
          status: "succeeded",
          auditEventId: "audit",
          taskId: null,
          timestamp: expect.any(String),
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
    const { POST } = await routeModule();
    const client = memoryClient(routeTables(11));
    spies.proof.mockReset().mockResolvedValue(null);
    spies.action.mockReset().mockResolvedValue({ auditEventId: "audit" });
    spies.task.mockReset().mockResolvedValue({ taskId: "task" });

    const response = await POST({
      auth: routeAuth,
      requestId: "request_route",
      supabaseAdmin: client,
      request: new Request(
        "https://admin.example.test/api/admin/contribution-batches",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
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
    expect(await response.json()).toEqual({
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

    tables.contribution_operation_batches!.push({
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
      tables.contribution_operation_batch_items!.push({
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

    tables.posted_gifts!.push(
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
      const { POST_PROCESS_BATCH } = await routeModule();
      const client = previousReleaseBatch(operation, payload);
      spies.proof.mockReset().mockResolvedValue(null);
      spies.action.mockReset().mockResolvedValue({ auditEventId: "audit" });
      spies.task.mockReset();

      for (const n of [1, 2, 3]) {
        spies.task.mockResolvedValueOnce({ taskId: `task_${n}` });
      }

      const response = await POST_PROCESS_BATCH({
        auth: routeAuth,
        requestId: "request_route",
        supabaseAdmin: client,
        routeContext: { params: Promise.resolve({ batchId: ROUTE_TOKEN }) },
        request: new Request(
          `https://admin.example.test/api/admin/contribution-batches/${ROUTE_TOKEN}/process`,
          { method: "POST" },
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
      expect(await response.json()).toEqual({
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
      expect(
        client.tables.contribution_operation_batch_items!.map((item) => ({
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
          supabaseAdmin: client,
          tenantId: ROUTE_TENANT,
          title: "Resolve bulk contribution action failure",
          description: text,
          issueType: "provider_failed",
          actorProfileId: ROUTE_ACTOR,
          linkedRecords: [{ type: "contribution", id: routeGift(n) }],
        });
      }

      expect(client.tables.contribution_operation_batches![0]).toMatchObject({
        status: "failed",
        processed_count: 3,
        failed_count: 3,
        follow_up_task_count: 3,
        finished_at: expect.any(String),
      });
    },
    30_000,
  );

  it("skips each item of a running receipt_correction batch with the base's answer and opens no task", async () => {
    const { POST_PROCESS_BATCH } = await routeModule();
    const client = previousReleaseBatch("receipt_correction", {});
    spies.proof.mockReset().mockResolvedValue(null);
    spies.action.mockReset().mockResolvedValue({ auditEventId: "audit" });
    spies.task.mockReset().mockResolvedValue({ taskId: "task" });

    const response = await POST_PROCESS_BATCH({
      auth: routeAuth,
      requestId: "request_route",
      supabaseAdmin: client,
      routeContext: { params: Promise.resolve({ batchId: ROUTE_TOKEN }) },
      request: new Request(
        `https://admin.example.test/api/admin/contribution-batches/${ROUTE_TOKEN}/process`,
        { method: "POST" },
      ),
    });

    expect(response.status).toBe(200);
    expect(spies.action).not.toHaveBeenCalled();
    expect(spies.task).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({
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
    expect(
      client.tables.contribution_operation_batch_items!.map((item) => [
        item.status,
        item.skip_reason,
      ]),
    ).toEqual(
      [1, 2, 3].map(() => [
        "skipped",
        "receipt_correction is not supported for bulk batch execution.",
      ]),
    );
  }, 30_000);
});
