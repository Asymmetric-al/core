import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it, vi } from "vitest";

import { NextRequest } from "next/server";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./organization-funds-fixture";
import { processPersistedContributionBatch } from "../../../../../packages/api/src/admin/contribution-batches/process-batch";

const RECORD = "00000000-0000-4000-8000-000000000001";

const STRIPE_REPLAY_RETIRED_REASON =
  "Stored Stripe events can no longer be replayed here, because the old payment webhook that processed them was retired. Record any change with a contribution correction.";

describe("AL-2681 part C-2b fix round F1: a bulk Replay Stripe event is refused before any write", () => {
  it("POST /api/admin/contribution-batches refuses stripe_replay as an unknown action type and writes no batch or item row", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

    vi.resetModules();
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "batch-fixture");

    const caller = {
      ...administrator,
      tenantId: "00000000-0000-4000-8000-000000000101",
      profileId: "profile_1",
    };

    const calls: string[] = [];

    const session = callerFetch(caller, async () => {
      throw new Error("No batch or item may be touched");
    });

    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        calls.push(new URL(request.url).pathname);

        return await session(request);
      },
    );

    const records = [{ id: RECORD, stagedGiftId: null, payload: {} }];

    try {
      const { POST } =
        await import("../../../../../packages/api/src/admin/contribution-batches/route");

      const response = await POST(
        new NextRequest(
          "https://admin.example.test/api/admin/contribution-batches",
          {
            method: "POST",
            headers: {
              ...callerHeaders(caller),
              "content-type": "application/json",
            },
            body: JSON.stringify({
              actionType: "stripe_replay",
              confirmationToken: "confirm",
              reason: "Recover missed webhooks",
              records,
            }),
          },
        ),
      );

      expect(response.status).toBe(400);
      expect(calls).toEqual([
        "/auth/v1/user",
        "/rest/v1/profiles",
        "/rest/v1/rpc/current_user_assignments",
      ]);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  }, 30_000);

  it("a persisted Replay Stripe event batch is retired without claiming items, and opens no provider_failed task", async () => {
    const update = z.looseObject({ status: z.string() });
    const itemUpdates: z.infer<typeof update>[] = [];
    const batchUpdates: z.infer<typeof update>[] = [];
    const touched: string[] = [];
    let openItemsFailed = false;

    const supabaseAdmin = createFakeSupabaseClient(async (input, init) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);
      const table = pathname.slice("/rest/v1/".length);

      touched.push(table);

      if (searchParams.has("limit")) {
        throw new Error("Retired batches must not claim pending items.");
      }

      if (
        table !== "contribution_operation_batch_items" &&
        table !== "contribution_operation_batches"
      ) {
        throw new Error(`Unexpected table ${table}`);
      }

      if (init?.method === "PATCH") {
        const payload = await parsePostgrestJsonBody(init, update);

        if (table === "contribution_operation_batch_items") {
          itemUpdates.push(payload);

          if (payload.status === "failed") {
            openItemsFailed = true;
          }
        } else {
          batchUpdates.push(payload);
        }

        return new Response(null, { status: 204 });
      }

      if (table === "contribution_operation_batches") {
        return Response.json({
          id: "batch_1",
          operation: "stripe_replay",
          source_surface: "bulk_action",
          status: "running",
          reason: "bulk replay",
          confirmation_snapshot: { confirmationToken: "confirm_1" },
          created_at: new Date().toISOString(),
        });
      }

      return Response.json([
        {
          id: "item_1",
          status: openItemsFailed ? "failed" : "pending",
          task_id: null,
          updated_at: new Date().toISOString(),
        },
      ]);
    });

    const executeContributionAction = vi.fn();

    const result = await processPersistedContributionBatch({
      supabaseAdmin,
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
