import { describe, expect, it, vi } from "vitest";

import { membershipsForRole } from "../../../../fixtures/auth-memberships";

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withPlatformOperation: (handler: unknown) => handler,
}));

import {
  processContributionBatch,
  processPersistedContributionBatch,
} from "../../../../../packages/api/src/admin/contribution-batches/process-batch";
import { STRIPE_REPLAY_RETIRED_REASON } from "../../../../../packages/api/src/admin/contribution-operations/viewer-action-availability";

const RECORD = "00000000-0000-4000-8000-000000000001";

describe("AL-2681 part C-2b fix round F1: a bulk Replay Stripe event is refused before any write", () => {
  it("POST /api/admin/contribution-batches answers 410 in the retirement words and writes no batch or item row", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
    const { POST, createContributionBatchSelectionHash } =
      await import("../../../../../packages/api/src/admin/contribution-batches/route");
    const records = [{ id: RECORD, stagedGiftId: null, payload: {} }];
    const tables: string[] = [];
    const supabaseAdmin = {
      from(table: string) {
        tables.push(table);
        throw new Error(`no table may be touched, but ${table} was`);
      },
    };

    const response = await (
      POST as unknown as (context: unknown) => Promise<Response>
    )({
      auth: {
        tenantId: "tenant_1",
        profileId: "profile_1",
        role: "admin",
        isAuthenticated: true,
        memberships: membershipsForRole("admin", "tenant_1"),
      },
      requestId: "request_1",
      supabaseAdmin,
      request: new Request(
        "https://admin.example.test/api/admin/contribution-batches",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            actionType: "stripe_replay",
            confirmationToken: "confirm",
            reason: "Recover missed webhooks",
            previewSnapshot: {
              previewId: "preview_1",
              totalCount: 1,
              selectionHash: createContributionBatchSelectionHash({
                actionType: "stripe_replay",
                records,
              }),
            },
            records,
          }),
        },
      ),
    });

    expect(response.status).toBe(410);
    expect(await response.json()).toMatchObject({
      error: STRIPE_REPLAY_RETIRED_REASON,
    });
    expect(tables).toEqual([]);
  }, 30_000);

  it("an immediate batch of Replay Stripe event runs nothing and opens no follow-up task", async () => {
    const executeContributionAction = vi.fn();
    const createFollowUpTask = vi.fn();

    const result = await processContributionBatch({
      tenantId: "tenant_1",
      actorProfileId: "actor_1",
      actionType: "stripe_replay",
      sourceSurface: "bulk_action",
      records: [{ id: RECORD, payload: {} }],
      executeContributionAction,
      createFollowUpTask,
    });

    expect(executeContributionAction).not.toHaveBeenCalled();
    expect(createFollowUpTask).not.toHaveBeenCalled();
    expect(result.results).toEqual([
      expect.objectContaining({
        contributionId: RECORD,
        status: "failed",
        failureReason: STRIPE_REPLAY_RETIRED_REASON,
        taskId: null,
      }),
    ]);
    expect(result.summary).toMatchObject({ followUpTasksCreated: 0 });
  });

  it("a persisted Replay Stripe event batch is retired without claiming items, and opens no provider_failed task", async () => {
    const itemUpdates: Array<Record<string, unknown>> = [];
    const batchUpdates: Array<Record<string, unknown>> = [];
    const touched: string[] = [];
    let openItemsFailed = false;
    const supabaseAdmin = {
      from(table: string) {
        touched.push(table);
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
              operation: "stripe_replay",
              source_surface: "bulk_action",
              status: "running",
              reason: "bulk replay",
              confirmation_snapshot: { confirmationToken: "confirm_1" },
              created_at: new Date().toISOString(),
            },
            error: null,
          }),
          update(payload: Record<string, unknown>) {
            if (table === "contribution_operation_batch_items") {
              itemUpdates.push(payload);
              if (payload.status === "failed") openItemsFailed = true;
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
              data?: Array<Record<string, unknown>>;
              error: null;
            }) => TResult,
          ): Promise<TResult> {
            return Promise.resolve({
              data: [
                {
                  id: "item_1",
                  status: openItemsFailed ? "failed" : "pending",
                  task_id: null,
                  updated_at: new Date().toISOString(),
                },
              ],
              error: null,
            }).then(onfulfilled);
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
      actorCapabilities: ["contributions.use_provider_actions"],
      executeContributionAction,
    });

    expect(executeContributionAction).not.toHaveBeenCalled();
    expect(touched).not.toContain("mission_control_tasks");
    expect(itemUpdates).toContainEqual(
      expect.objectContaining({
        status: "failed",
        error_message: STRIPE_REPLAY_RETIRED_REASON,
      }),
    );
    expect(batchUpdates[0]).toEqual(
      expect.objectContaining({ status: "failed", follow_up_task_count: 0 }),
    );
    expect(result.summary).toEqual(
      expect.objectContaining({ failed: 1, followUpTasksCreated: 0 }),
    );
  });
});
