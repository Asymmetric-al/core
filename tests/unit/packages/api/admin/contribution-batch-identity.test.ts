import { describe, expect, it, test } from "vitest";

import {
  contributionBatchIdFromToken,
  executePostedBatchItem,
  isUniqueViolation,
  replayContributionBatch,
} from "../../../../../packages/api/src/admin/contribution-batches/batch-identity";
import { createContributionBatchPreview } from "../../../../../packages/api/src/admin/contribution-batches/preview";
import { ApiHttpError } from "../../../../../packages/api/src/shared/http-errors";

type Row = Record<string, unknown>;

const TENANT = "tenant-1";
const ACTOR = "profile-1";
const BATCH_ID = "0b6f4f2e-6a1d-4c35-9f0e-2a1b3c4d5e6f";
const SEEDED_GIFT = "80000000-0000-0000-0000-000000000001";

/** A batches table filtered by tenant and id, like the route's read. */
function batchesTable(rows: Row[]) {
  return {
    from(table: string) {
      expect(table).toBe("contribution_operation_batches");
      const filters: Record<string, unknown> = {};

      const query = {
        select: () => query,
        eq(column: string, value: unknown) {
          filters[column] = value;

          return query;
        },
        maybeSingle: async () => ({
          data:
            rows.find((row) =>
              Object.entries(filters).every(
                ([key, value]) => row[key] === value,
              ),
            ) ?? null,
          error: null,
        }),
      };

      return query;
    },
  } as never;
}

function storedBatch(overrides: Row = {}): Row {
  return {
    id: BATCH_ID,
    tenant_id: TENANT,
    operation: "resend_receipt",
    status: "running",
    execution_mode: "background",
    created_by_profile_id: ACTOR,
    selection_snapshot: { records: [{ id: SEEDED_GIFT }] },
    processed_count: 3,
    succeeded_count: 2,
    skipped_count: 1,
    failed_count: 0,
    follow_up_task_count: 0,
    ...overrides,
  };
}

const replay = (
  rows: Row[],
  overrides: Partial<{
    actorProfileId: string;
    actionType: string;
    recordIds: string[];
  }> = {},
) =>
  replayContributionBatch({
    supabaseAdmin: batchesTable(rows),
    tenantId: TENANT,
    batchId: BATCH_ID,
    actorProfileId: overrides.actorProfileId ?? ACTOR,
    actionType: (overrides.actionType ?? "resend_receipt") as never,
    recordIds: overrides.recordIds ?? [SEEDED_GIFT],
  });

describe("contribution batch identity", () => {
  it("uses a GUID confirmation token as the batch id, and nothing else", () => {
    expect(contributionBatchIdFromToken(BATCH_ID.toUpperCase())).toBe(BATCH_ID);
    expect(contributionBatchIdFromToken(SEEDED_GIFT)).toBe(SEEDED_GIFT);
    expect(contributionBatchIdFromToken("confirm")).toBeNull();
  });

  it("recognizes a duplicate batch id insert", () => {
    expect(isUniqueViolation({ code: "23505", message: "duplicate key" })).toBe(
      true,
    );
    expect(isUniqueViolation({ code: "23503", message: "fk" })).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });

  it("has nothing to replay for a new batch", async () => {
    await expect(replay([])).resolves.toBeNull();
  });

  it("returns a running background batch with its continuation instead of creating another", async () => {
    await expect(replay([storedBatch()])).resolves.toEqual({
      batch: {
        id: BATCH_ID,
        status: "running",
        executionMode: "background",
        summary: {
          processed: 3,
          succeeded: 2,
          skipped: 1,
          failed: 0,
          followUpTasksCreated: 0,
        },
      },
      nextAction: {
        method: "POST",
        href: `/api/admin/contribution-batches/${BATCH_ID}/process`,
      },
    });
  });

  it("returns a finished immediate batch's outcome without sending again", async () => {
    await expect(
      replay([
        storedBatch({
          execution_mode: "immediate",
          status: "complete",
          processed_count: 1,
          succeeded_count: 1,
          skipped_count: 0,
        }),
      ]),
    ).resolves.toEqual({
      batch: {
        id: BATCH_ID,
        status: "complete",
        executionMode: "immediate",
        results: [],
        summary: {
          processed: 1,
          succeeded: 1,
          skipped: 0,
          failed: 0,
          followUpTasksCreated: 0,
        },
      },
      nextAction: null,
    });
  });

  it("refuses to run an immediate batch again while the first request is still sending", async () => {
    await expect(
      replay([storedBatch({ execution_mode: "immediate" })]),
    ).rejects.toMatchObject({ status: 409 });
  });

  it.each([
    ["another action", { actionType: "refund" }],
    ["other gifts", { recordIds: ["80000000-0000-0000-0000-000000000002"] }],
    ["another person", { actorProfileId: "profile-2" }],
  ])("refuses a reused token for %s", async (_label, overrides) => {
    const attempt = replay([storedBatch()], overrides);
    await expect(attempt).rejects.toBeInstanceOf(ApiHttpError);
    await expect(attempt).rejects.toMatchObject({ status: 409 });
  });

  it("replays a saved uppercase staged gift ID after request normalization, but refuses a different staged gift", async () => {
    const stagedGiftId = "ab000000-0000-4000-8000-000000000001";

    const record = {
      id: SEEDED_GIFT,
      stagedGiftId: stagedGiftId.toUpperCase(),
    };

    const retry = (id: string | null) =>
      replayContributionBatch({
        supabaseAdmin: batchesTable([
          storedBatch({ selection_snapshot: { records: [record] } }),
        ]),
        tenantId: TENANT,
        batchId: BATCH_ID,
        actorProfileId: ACTOR,
        actionType: "resend_receipt",
        recordIds: [SEEDED_GIFT],
        records: [{ id: SEEDED_GIFT, stagedGiftId: id }],
      });

    await expect(retry(stagedGiftId)).resolves.toMatchObject({
      batch: { id: BATCH_ID },
    });
    await expect(
      retry("ab000000-0000-4000-8000-000000000002"),
    ).rejects.toMatchObject({
      status: 409,
    });
    await expect(retry(null)).rejects.toMatchObject({ status: 409 });
  });

  it("never replays another organization's batch", async () => {
    await expect(
      replay([storedBatch({ tenant_id: "tenant-2" })]),
    ).resolves.toBeNull();
  });
});

test("rejects a replay whose posted refund amount or confirmed reason changes", async () => {
  const record = { id: SEEDED_GIFT, payload: { amount: 3500 } };

  const base = {
    supabaseAdmin: batchesTable([
      storedBatch({
        operation: "refund",
        reason: "Verified gift",
        selection_snapshot: { records: [record] },
      }),
    ]),
    tenantId: TENANT,
    batchId: BATCH_ID,
    actorProfileId: ACTOR,
    actionType: "refund",
    recordIds: [SEEDED_GIFT],
    records: [record],
    reason: "Verified gift",
  };

  await expect(replayContributionBatch(base)).resolves.not.toBeNull();
  await expect(
    replayContributionBatch({
      ...base,
      records: [{ ...record, payload: { amount: 3501 } }],
    }),
  ).rejects.toThrow(/different batch/);
  await expect(
    replayContributionBatch({ ...base, reason: "Another reason" }),
  ).rejects.toThrow(/different batch/);
});

test("calls the selected staff session once per posted batch item with the same key on retry", async () => {
  const calls: Record<string, unknown>[] = [];

  const send = async (
    input: Parameters<typeof executePostedBatchItem>[0],
    guess: string | null = BATCH_ID,
  ) =>
    await executePostedBatchItem(
      input,
      BATCH_ID,
      async () => guess,
      async () => ({
        rpc: async (name: string, args: Record<string, unknown>) => {
          expect(name).toBe("apply_posted_gift_item");
          calls.push(args);

          return { data: { id: BATCH_ID, status: "queued" }, error: null };
        },
      }),
    );

  const input = {
    tenantId: TENANT,
    actorProfileId: ACTOR,
    sourceSurface: "bulk_action" as const,
    contributionId: SEEDED_GIFT,
    actionType: "refund" as const,
    confirmationToken: BATCH_ID,
    reason: "Reviewed gift",
    payload: { amount: 5000, revision: 2 },
  };

  await expect(send({ ...input, payload: { amount: 5000 } })).rejects.toThrow(
    /revision/i,
  );
  expect(calls).toHaveLength(0);
  await expect(send(input)).resolves.toBe(true);
  await expect(send(input)).resolves.toBe(true);
  await expect(send({ ...input, contributionId: BATCH_ID })).resolves.toBe(
    true,
  );
  expect(calls[0]).toMatchObject({
    p_action: "refund",
    p_revision: 2,
    p_proposal: { amountCents: 5000 },
    p_confirmed: true,
  });
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[2]!.p_command).not.toBe(calls[0]!.p_command);
  await expect(send(input, null)).resolves.toBe(false);
  expect(calls).toHaveLength(3);
  await expect(
    executePostedBatchItem(
      input,
      BATCH_ID,
      async () => SEEDED_GIFT,
      async () => {
        throw new Error("Select a staff assignment");
      },
    ),
  ).rejects.toThrow("Select a staff assignment");
});

test("executes the previewed fund transfer when the designation is whitespace", async () => {
  const payload = { designation: " \t ", fundId: BATCH_ID, revision: 0 };

  const plan = createContributionBatchPreview({
    actionType: "designation_correction",
    records: [
      { id: SEEDED_GIFT, stagedGiftId: null, receiptStatus: null, payload },
    ],
  });

  expect(plan.affectedRecords).toHaveLength(1);
  const sent: Record<string, unknown>[] = [];
  await executePostedBatchItem(
    {
      tenantId: TENANT,
      actorProfileId: ACTOR,
      sourceSurface: "bulk_action",
      contributionId: SEEDED_GIFT,
      actionType: "designation_correction",
      confirmationToken: BATCH_ID,
      reason: "Reviewed transfer",
      payload: plan.affectedRecords[0]!.payload,
    },
    BATCH_ID,
    async () => SEEDED_GIFT,
    async () => ({
      rpc: async (_name, args) => {
        sent.push(args);

        return { data: { id: BATCH_ID, status: "applied" }, error: null };
      },
    }),
  );
  expect(sent).toMatchObject([
    { p_action: "fund_correction", p_proposal: { fundId: BATCH_ID } },
  ]);
});
