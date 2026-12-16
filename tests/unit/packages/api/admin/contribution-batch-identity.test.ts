import type { Json } from "@asym/database/types";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it, test } from "vitest";

import {
  contributionBatchIdFromToken,
  isUniqueViolation,
  replayContributionBatch,
} from "../../../../../packages/api/src/admin/contribution-batches/batch-identity";
import { ApiHttpError } from "../../../../../packages/api/src/shared/http-errors";

type Row = {
  id: string;
  tenant_id: string;
  operation: string;
  status: string;
  execution_mode: string;
  created_by_profile_id: string;
  selection_snapshot: Json;
  processed_count: number;
  succeeded_count: number;
  skipped_count: number;
  failed_count: number;
  follow_up_task_count: number;
  reason?: string;
};

const TENANT = "tenant-1";
const ACTOR = "profile-1";
const BATCH_ID = "0b6f4f2e-6a1d-4c35-9f0e-2a1b3c4d5e6f";
const SEEDED_GIFT = "80000000-0000-0000-0000-000000000001";

/** A batches table filtered by tenant and id, like the route's read. */
function batchesTable(rows: Row[]) {
  return createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    expect(pathname).toBe("/rest/v1/contribution_operation_batches");

    const matches = rows.filter(
      (row) =>
        searchParams.get("tenant_id") === `eq.${row.tenant_id}` &&
        searchParams.get("id") === `eq.${row.id}`,
    );

    return Response.json(matches);
  });
}

function storedBatch(overrides: Partial<Row> = {}) {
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
    actionType: overrides.actionType ?? "resend_receipt",
    recordIds: overrides.recordIds ?? [SEEDED_GIFT],
  });

describe("contribution batch identity", () => {
  it("uses a GUID confirmation token as the batch id, and nothing else", () => {
    expect(contributionBatchIdFromToken(BATCH_ID.toUpperCase())).toBe(BATCH_ID);
    expect(contributionBatchIdFromToken(SEEDED_GIFT)).toBe(SEEDED_GIFT);
    expect(contributionBatchIdFromToken("confirm")).toBeNull();
  });

  it("recognizes a duplicate batch id insert", () => {
    const duplicate = { code: "23505", message: "duplicate key" };
    const foreignKey = { code: "23503", message: "fk" };
    expect(isUniqueViolation(duplicate)).toBe(true);
    expect(isUniqueViolation(foreignKey)).toBe(false);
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

  it("compares ordered ids and complete nested payloads independently of object key order", async () => {
    const rows = [
      storedBatch({
        selection_snapshot: {
          extra: true,
          records: [
            {
              payload: { note: "", details: { amount: -2, count: 0 } },
              id: SEEDED_GIFT,
            },
            { id: BATCH_ID.toUpperCase() },
          ],
        },
      }),
    ];

    const input = {
      supabaseAdmin: batchesTable(rows),
      tenantId: TENANT,
      batchId: BATCH_ID,
      actorProfileId: ACTOR,
      actionType: "resend_receipt",
      recordIds: [SEEDED_GIFT, BATCH_ID],
      records: [
        {
          id: SEEDED_GIFT,
          payload: { details: { count: 0, amount: -2 }, note: "" },
        },
        { id: BATCH_ID, payload: {} },
      ],
    };

    await expect(replayContributionBatch(input)).resolves.toMatchObject({
      batch: { id: BATCH_ID },
    });
    await expect(
      replayContributionBatch({
        ...input,
        recordIds: [BATCH_ID, SEEDED_GIFT],
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      replayContributionBatch({
        ...input,
        records: [
          { id: SEEDED_GIFT, payload: { details: { count: 0, amount: -2 } } },
          { id: BATCH_ID },
        ],
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it.each([[null], [[]], [{ records: [null] }], [{ records: [{ id: 42 }] }]])(
    "refuses a malformed saved selection %j",
    async (selection) => {
      await expect(
        replay([storedBatch({ selection_snapshot: selection })]),
      ).rejects.toMatchObject({ status: 409 });
    },
  );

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
