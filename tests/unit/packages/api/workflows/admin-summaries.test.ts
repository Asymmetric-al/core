import { workflowSummariesAnswerSchema } from "../../../../../packages/api/src/admin/workflows/summaries-answers";
import { describe, expect, it, vi } from "vitest";
import { GET } from "../../../../../packages/api/src/admin/workflows/summaries";

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
}));

describe("workflow summary notification overrides", () => {
  it("rejects failed policy reads without disclosing database details (D-18: AL-2677 WP4b Wave 3: summaries are read on the caller's session)", async () => {
    const eq = vi.fn(() => query);

    const query = {
      select: () => query,
      eq,
      maybeSingle: async () => ({
        data: null,
        error: { message: "private database details" },
      }),
    };

    const rpc = vi.fn();
    const handler = GET as unknown as (context: unknown) => Promise<unknown>;
    await expect(
      handler({
        sessionClient: { from: () => query, rpc },
        auth: { tenantId: "tenant-1" },
      }),
    ).rejects.toThrow(
      "workflow_summaries_failed: workflow_notification_policies",
    );
    expect(eq).toHaveBeenCalledWith("tenant_id", "tenant-1");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("maps admin_workflow_run_summaries rows to run summaries with notification levels", async () => {
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => ({ data: null, error: null }),
    };

    const rpc = vi.fn(async () => ({
      data: [
        {
          dispatch_request_id: "dispatch-1",
          product_area: "giving",
          workflow_name: "receipt",
          subject_type: "donation",
          subject_id: "donation-1",
          state: "failed",
          attempts: 3,
          last_error_code: "provider_down",
          created_at: "2026-12-01T00:00:00.000Z",
          dispatched_at: null,
        },
      ],
      error: null,
    }));

    const handler = GET as unknown as (context: unknown) => Promise<Response>;

    const response = await handler({
      sessionClient: { from: () => query, rpc },
      auth: { tenantId: "tenant-1" },
    });

    expect(rpc).toHaveBeenCalledWith("admin_workflow_run_summaries");

    const body = workflowSummariesAnswerSchema.parse(await response.json());

    expect(body.summaries[0]).toMatchObject({
      dispatchRequestId: "dispatch-1",
      workflowName: "receipt",
      state: "failed",
      lastErrorCode: "provider_down",
    });
  });
});
