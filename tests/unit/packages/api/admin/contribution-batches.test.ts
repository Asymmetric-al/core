import { withRequestStore } from "../../../../../packages/api/tests/unit/next-request-store";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { inngest } from "../../../../../packages/api/src/workflows/inngest/client";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  afterEach,
  beforeEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { NextRequest } from "next/server";
import { z } from "zod";
import type { JsonObject } from "@asym/database/types";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./organization-funds-fixture";
import type { Caller } from "./organization-funds-fixture";

const afterTasks: (() => Promise<void>)[] = [];
const serviceRoleTouches: string[] = [];
const failures: unknown[] = [];
const REQUEST_ID = "b5000000-0000-4000-8000-000000000001";
const errorAnswer = z.looseObject({ error: z.string() });

function recordSends() {
  return vi.spyOn(inngest, "send").mockResolvedValue({ ids: [] });
}

let send: ReturnType<typeof recordSends>;

const EVENT = "contributions/receipt-resend.requested";
const ROUTE_TENANT = "7e000000-0000-4000-8000-000000000001";
const ROUTE_ACTOR = "profile_route";
const ROUTE_ASSIGNMENT = "a5000000-0000-4000-8000-000000000001";
const ROUTE_TOKEN = "7a000000-0000-4000-8000-000000000001";
const BATCH_ID = "ba000000-0000-4000-8000-000000000001";
const REASON = "Reviewed receipt resend";

const CONFIRMATION_REUSED =
  "This confirmation was already used for a different batch. Close the dialog and start again.";

const NOT_QUEUED =
  "The receipts could not be queued. Send again to continue the same batch.";

const pad = (n: number) => n.toString().padStart(12, "0");
const routeGift = (n: number) => `da000000-0000-4000-8000-${pad(n)}`;
const routeStaged = (n: number) => `5a000000-0000-4000-8000-${pad(n)}`;
const dispatchOf = (n: number) => `d1000000-0000-4000-8000-${pad(n)}`;

const routeAuth: Caller = {
  ...administrator,
  tenantId: ROUTE_TENANT,
  profileId: ROUTE_ACTOR,
  assignmentId: ROUTE_ASSIGNMENT,
  staffRole: "development",
};

type ItemStatus = "succeeded" | "skipped" | "failed" | "pending";

type Item = {
  status: ItemStatus;
  skipReason?: string | null;
  errorCode?: string | null;
  dispatched?: boolean;
};

function commandAnswer(
  items: Item[],
  outcome = "completed",
  status = "complete",
) {
  const count = (wanted: ItemStatus) =>
    items.filter((item) => item.status === wanted).length;

  return {
    outcome,
    batch: {
      id: BATCH_ID,
      status,
      executionMode: "immediate",
      summary: {
        processed: items.length - count("pending"),
        succeeded: count("succeeded"),
        skipped: count("skipped"),
        failed: count("failed"),
        followUpTasksCreated: count("failed"),
      },
      results: items.map((item, index) => ({
        batchItemId: `b1000000-0000-4000-8000-${pad(index + 1)}`,
        contributionId: routeGift(index + 1),
        stagedGiftId: routeStaged(index + 1),
        status: item.status,
        skipReason: item.skipReason ?? null,
        errorCode: item.errorCode ?? null,
        dispatchRequestId:
          item.status === "succeeded" && item.dispatched !== false
            ? dispatchOf(index + 1)
            : null,
        taskId: null,
      })),
    },
  };
}

function sessionWith(answer: {
  data?: unknown;
  error?: { code?: string; message?: string; hint?: string } | null;
}) {
  const calls: [string, JsonObject][] = [];
  const tables: string[] = [];

  async function read(url: URL, request: Request) {
    if (
      !url.pathname.startsWith("/rest/v1/rpc/") ||
      request.method !== "POST"
    ) {
      tables.push(url.pathname);
      throw new Error(`Unexpected table request ${url.pathname}`);
    }

    const args = z.record(z.string(), z.json()).parse(await request.json());
    calls.push([url.pathname.slice("/rest/v1/rpc/".length), args]);

    return Response.json(answer.error ?? answer.data ?? null, {
      status: answer.error ? 400 : 200,
    });
  }

  return { calls, tables, read };
}

function records(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: routeGift(i + 1),
    stagedGiftId: routeStaged(i + 1),
    receiptStatus: "sent",
  }));
}

function body(over: JsonObject = {}) {
  return {
    actionType: "resend_receipt",
    confirmationToken: ROUTE_TOKEN,
    reason: REASON,
    records: records(2),
    ...over,
  };
}

async function routeModule() {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

  return await import("../../../../../packages/api/src/admin/contribution-batches/route");
}

async function post(
  payload: unknown,
  session: ReturnType<typeof sessionWith>,
  auth: Caller = routeAuth,
) {
  const { POST } = await routeModule();
  const caller = callerFetch(auth, session.read);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        return await caller(input, init);
      } catch (error) {
        failures.push(error);
        throw error;
      }
    },
  );

  const request = new NextRequest(
    "https://admin.example.test/api/admin/contribution-batches",
    {
      method: "POST",
      headers: { ...callerHeaders(auth), "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );

  return await runWithOperationResources(
    {
      createAuditLogger,
      getAdminClient: () => {
        serviceRoleTouches.push("getAdminClient");
        throw new Error("Unexpected service-role client");
      },
    },
    () =>
      withRequestStore(request, () => {
        const work = workAsyncStorage.getStore();
        assert.isDefined(work);
        vi.spyOn(work.afterContext, "after").mockImplementation((task) => {
          if (task instanceof Promise) {
            throw new TypeError("Expected a deferred workflow callback");
          }

          afterTasks.push(async () => {
            await task();
          });
        });

        return POST(request);
      }),
  );
}

beforeEach(() => {
  vi.spyOn(crypto, "randomUUID").mockReturnValue(REQUEST_ID);
  send = recordSends();
});

async function runAfterTasks() {
  const tasks = afterTasks.splice(0);

  for (const task of tasks) {
    await task();
  }
}

afterEach(() => {
  afterTasks.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  if (failures.length || serviceRoleTouches.length) {
    throw new AggregateError(
      [...failures.splice(0), ...serviceRoleTouches.splice(0)],
      "Unexpected batch transport",
    );
  }
});

describe("contribution batch request schema", () => {
  it("refuses a refund batch input, because the batch API sends receipts only and a posted refund goes through the posted-gift panel", async () => {
    const { batchRequestSchema } = await routeModule();

    expect(
      batchRequestSchema.safeParse(
        body({
          actionType: "refund",
          previewSnapshot: {
            previewId: "preview_1",
            totalCount: 1,
            selectionHash: "reviewed",
          },
          records: records(1),
        }),
      ).success,
    ).toBe(false);
  }, 30_000);

  it.each(["crm_repost", "allocation_correction", "payment_state_correction"])(
    "rejects retired %s batch inputs",
    async (actionType) => {
      const { batchRequestSchema } = await routeModule();

      expect(batchRequestSchema.safeParse(body({ actionType })).success).toBe(
        false,
      );
    },
  );

  it("accepts seeded gift ids the single-action endpoint accepts", async () => {
    const { batchRequestSchema } = await routeModule();

    const parsed = batchRequestSchema.safeParse(
      body({
        records: [
          {
            id: "80000000-0000-0000-0000-000000000001",
            stagedGiftId: "81000000-0000-0000-0000-000000000001",
          },
        ],
      }),
    );

    expect(parsed.success).toBe(true);
  });

  it("rejects duplicate contribution ids in a batch request (shown on resend_receipt, now the only batch action)", async () => {
    const { batchRequestSchema } = await routeModule();

    expect(() =>
      batchRequestSchema.parse(
        body({
          records: [
            { id: routeGift(1), stagedGiftId: routeStaged(1), payload: {} },
            { id: routeGift(1), stagedGiftId: routeStaged(2), payload: {} },
          ],
        }),
      ),
    ).toThrow("Duplicate contribution id in batch request.");
  });
});

describe("AL-2681: the bulk receipt resend is queued on the caller's session", () => {
  it("makes one call of request_receipt_resends on the caller's session with the builder's arguments, marks only a confirmed copy of a sent receipt as a copy, names only the caller's organization, and never touches the service-role client", async () => {
    const reviewed = records(2).map((record, index) =>
      index === 1 ? { ...record, receiptStatus: "not_sent" } : record,
    );

    const answer = commandAnswer([
      { status: "succeeded" },
      { status: "succeeded" },
    ]);

    const session = sessionWith({ data: answer });

    const previewSnapshot = {
      previewId: "preview_1",
      totalCount: 2,
      selectionHash: "reviewed",
    };

    const response = await post(
      body({
        confirmationToken: `  ${ROUTE_TOKEN}  `,
        reason: `  ${REASON}  `,
        previewSnapshot,
        records: reviewed.map((record) => ({
          ...record,
          id: record.id.toUpperCase(),
        })),
      }),
      session,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      batch: answer.batch,
      requestId: REQUEST_ID,
    });

    const source = readFileSync(
      "packages/api/src/admin/contribution-batches/route.ts",
      "utf-8",
    );

    expect(source).toMatch(
      /export const POST = withOperation\([\s\S]*,\s*\{\s*capability:\s*"admin\.gifts\.manage"\s*\},?\s*\);/,
    );
    expect(session.calls).toEqual([
      [
        "request_receipt_resends",
        {
          p_tenant_id: ROUTE_TENANT,
          p_batch_key: ROUTE_TOKEN,
          p_items: [
            {
              donation_id: routeGift(1),
              staged_gift_id: routeStaged(1),
              copy: true,
            },
            { donation_id: routeGift(2), staged_gift_id: routeStaged(2) },
          ],
          p_reason: REASON,
          p_source_surface: "bulk_action",
          p_selection: {
            records: reviewed.map((record) => ({ ...record, payload: {} })),
          },
          p_preview: previewSnapshot,
          p_confirmation: { confirmationToken: ROUTE_TOKEN },
        },
      ],
    ]);
    expect(serviceRoleTouches).toEqual([]);
    expect(session.tables).toEqual([]);
  }, 30_000);

  it("passes each confirmed receipt version and reviewed leaf to the batch command", async () => {
    const session = sessionWith({ data: commandAnswer([]) });

    const reviewed = records(2).map((record, index) => ({
      ...record,
      receiptStatus: index === 0 ? "sent" : "pending",
      expectedFactsVersion: index + 2,
      resendOf: index === 0 ? routeGift(8) : undefined,
    }));

    await expect(
      post(body({ records: reviewed }), session),
    ).resolves.toMatchObject({ status: 200 });
    expect(session.calls[0]?.[1]).toMatchObject({
      p_items: [
        { expected_facts_version: 2, copy: true, resend_of: routeGift(8) },
        { expected_facts_version: 3 },
      ],
    });
  });

  it.each([
    "refund",
    "donor_relink",
    "amount_correction",
    "designation_correction",
    "fund_correction",
  ])(
    "answers 400 to a %s batch and writes no batch, item, task or audit row",
    async (actionType) => {
      const session = sessionWith({});

      const selection = [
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
        .update(JSON.stringify({ actionType, records: selection }))
        .digest("hex");

      const response = await post(
        body({
          actionType,
          reason: "Reviewed batch",
          previewSnapshot: {
            previewId: "preview_route",
            totalCount: 1,
            selectionHash,
          },
          records: selection,
        }),
        session,
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        error: 'Invalid input: expected "resend_receipt"',
        requestId: REQUEST_ID,
      });
      expect(session.calls).toEqual([]);
      expect(session.tables).toEqual([]);
      expect(afterTasks).toEqual([]);
      expect(send).not.toHaveBeenCalled();
    },
    30_000,
  );

  it.each([1, 11])(
    "returns a confirmation conflict for %i gifts without a second command",
    async (count) => {
      const session = sessionWith({
        error: { code: "23505", message: "contribution_batch_key_reused" },
      });

      const response = await post(body({ records: records(count) }), session);
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toEqual({
        error: CONFIRMATION_REUSED,
        requestId: REQUEST_ID,
      });
      expect(session.calls).toHaveLength(1);
      expect(session.tables).toEqual([]);
      expect(afterTasks).toEqual([]);
    },
  );

  it.each([3, 11])(
    "refuses case-equivalent duplicate ids in a selection of %i before any command",
    async (count) => {
      const session = sessionWith({});
      const selection = records(count);

      const repeated = await post(
        body({
          records: [
            ...selection,
            { id: routeGift(count), stagedGiftId: routeStaged(count) },
          ],
        }),
        session,
      );

      const spelled = await post(
        body({
          records: [
            ...selection,
            {
              id: routeGift(count).toUpperCase(),
              stagedGiftId: routeStaged(count),
            },
          ],
        }),
        session,
      );

      expect(repeated.status).toBe(400);
      expect(spelled.status).toBe(400);
      const refusal: unknown = await repeated.json();
      expect(refusal).toEqual({
        error: "Duplicate contribution id in batch request.",
        requestId: REQUEST_ID,
      });
      await expect(spelled.json()).resolves.toEqual(refusal);
      expect(session.calls).toEqual([]);
      expect(session.tables).toEqual([]);
    },
    30_000,
  );

  it.each([3, 11])(
    "sends only the caller's tenant and keeps every entered gift pair when the command skips an unmatched gift among %i records",
    async (count) => {
      const differentGift = routeGift(1001);
      const differentStage = routeStaged(1001);

      for (const pair of [
        { id: differentGift, stagedGiftId: routeStaged(count) },
        { id: routeGift(count), stagedGiftId: differentStage },
        { id: routeGift(count), stagedGiftId: routeStaged(1) },
      ]) {
        const selection = [...records(count - 1), pair];

        const answer = commandAnswer(
          [
            ...Array.from({ length: count - 1 }, (): Item => ({
              status: "pending",
            })),
            { status: "skipped", skipReason: "contribution_not_found" },
          ],
          "running",
          "running",
        );

        const last = answer.batch.results.at(-1);
        assert.isDefined(last);
        last.contributionId = pair.id;
        last.stagedGiftId = pair.stagedGiftId;

        const session = sessionWith({ data: answer });

        const response = await post(
          body({
            tenantId: "22222222-2222-4222-8222-222222222222",
            confirmationToken: "confirm-without-batch-id",
            records: selection,
          }),
          session,
        );

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({
          batch: answer.batch,
          requestId: REQUEST_ID,
        });
        expect(session.calls).toHaveLength(1);
        expect(session.calls[0]?.[0]).toBe("request_receipt_resends");
        expect(session.calls[0]?.[1]).toMatchObject({
          p_batch_key: "confirm-without-batch-id",
          p_tenant_id: ROUTE_TENANT,
          p_items: selection.map((record) => ({
            donation_id: record.id,
            staged_gift_id: record.stagedGiftId,
          })),
        });
        expect(session.tables).toEqual([]);
        expect(afterTasks).toEqual([]);
      }
    },
    30_000,
  );

  it("sends the largest selection in one ordered caller command and keeps the reviewed payload intact", async () => {
    const selection = records(1000).map((record, index) =>
      index === 0
        ? {
            ...record,
            stagedGiftId: record.stagedGiftId.toUpperCase(),
            payload: { note: "", details: { count: 0, amount: -2 } },
          }
        : record,
    );

    const session = sessionWith({
      data: commandAnswer(
        Array.from({ length: 1000 }, () => ({
          status: "skipped",
          skipReason: "contribution_not_found",
        })),
      ),
    });

    const response = await post(body({ records: selection }), session);
    expect(response.status).toBe(200);
    expect(session.calls).toHaveLength(1);
    expect(session.calls[0]?.[0]).toBe("request_receipt_resends");
    expect(session.calls[0]?.[1]).toMatchObject({
      p_tenant_id: ROUTE_TENANT,
      p_items: records(1000).map((record) => ({
        donation_id: record.id,
        staged_gift_id: record.stagedGiftId,
        copy: true,
      })),
      p_selection: {
        records: records(1000).map((record, index) => ({
          ...record,
          payload:
            index === 0 ? { details: { amount: -2, count: 0 }, note: "" } : {},
        })),
      },
    });
    expect(session.tables).toEqual([]);
    expect(afterTasks).toEqual([]);
  }, 30_000);

  it.each([1000, 2000, 2500, 3000, 3500, 3501, 5000])(
    "refuses a refund of %i even with a valid receipt selection",
    async (amount) => {
      const session = sessionWith({});

      const response = await post(
        body({
          actionType: "refund",
          reason: "Verified gift",
          records: [
            {
              id: routeGift(1),
              stagedGiftId: routeStaged(1),
              payload: { amount },
            },
          ],
        }),
        session,
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        error: 'Invalid input: expected "resend_receipt"',
        requestId: REQUEST_ID,
      });
      expect(session.calls).toEqual([]);
      expect(session.tables).toEqual([]);
      expect(afterTasks).toEqual([]);
    },
  );

  it("refuses a donor before reading or writing a receipt batch", async () => {
    const session = sessionWith({ data: commandAnswer([]) });

    const response = await post(body(), session, {
      ...routeAuth,
      role: "donor",
      staffRole: null,
      isTenantAdmin: false,
    });

    expect(response.status).toBe(403);
    expect(session.calls).toEqual([]);
    expect(session.tables).toEqual([]);
    expect(serviceRoleTouches).toEqual([]);
    expect(afterTasks).toHaveLength(0);
  });

  it("leaves the id to the database for a non-GUID token and preserves preview extras", async () => {
    const previewSnapshot = {
      previewId: "preview",
      totalCount: 11,
      selectionHash: "selection",
      reviewed: { amount: -12, note: "" },
    };

    const confirmationToken = "confirm-reviewed-batch";

    const session = sessionWith({
      data: commandAnswer(
        Array.from({ length: 11 }, () => ({ status: "succeeded" })),
      ),
    });

    const response = await post(
      body({ confirmationToken, previewSnapshot, records: records(11) }),
      session,
    );

    expect(response.status).toBe(200);
    expect(session.calls).toHaveLength(1);
    const parameters = session.calls[0]?.[1];
    expect(parameters).toMatchObject({
      p_batch_key: confirmationToken,
      p_confirmation: { confirmationToken },
      p_preview: previewSnapshot,
    });
    expect(parameters).not.toHaveProperty("p_batch_id");
    await expect(response.json()).resolves.toMatchObject({
      batch: { id: BATCH_ID, summary: { processed: 11 } },
    });
    expect(serviceRoleTouches).toEqual([]);
  });

  it("answers 403 without contributions.manage_receipts and makes no call", async () => {
    const session = sessionWith({ data: commandAnswer([]) });

    const response = await post(body(), session, {
      ...routeAuth,
      role: "staff",
      isTenantAdmin: false,
    });

    expect(response.status).toBe(403);
    expect(errorAnswer.parse(await response.json()).error).toContain(
      "contributions.manage_receipts",
    );
    expect(session.calls).toEqual([]);
    expect(serviceRoleTouches).toEqual([]);
  });

  it.each([
    ["1,001 records", { records: records(1001) }],
    ["no record", { records: [] }],
    [
      "a record without stagedGiftId",
      { records: [{ id: routeGift(1), receiptStatus: "sent" }] },
    ],
    ["no reason", { reason: undefined }],
    ["a reason of two characters", { reason: " ok " }],
    ["a malformed confirmation token", { confirmationToken: "short token" }],
  ])("answers 400 to %s and makes no call", async (_name, over) => {
    const session = sessionWith({ data: commandAnswer([]) });
    const response = await post(body(over), session);

    expect(response.status).toBe(400);
    expect(session.calls).toEqual([]);
    expect(serviceRoleTouches).toEqual([]);
  });

  it.each([
    "refund",
    "donor_relink",
    "amount_correction",
    "designation_correction",
    "fund_correction",
    "stripe_replay",
  ])("answers 400 to a %s batch and makes no call", async (actionType) => {
    const session = sessionWith({ data: commandAnswer([]) });
    const response = await post(body({ actionType }), session);

    expect(response.status).toBe(400);
    expect(errorAnswer.parse(await response.json()).error).toBe(
      'Invalid input: expected "resend_receipt"',
    );
    expect(session.calls).toEqual([]);
  });

  it.each<
    [string, { code: string; message: string; hint?: string }, number, string]
  >([
    [
      "another creator's confirmation",
      { code: "42501", message: "contribution_batch_creator_required" },
      409,
      CONFIRMATION_REUSED,
    ],
    [
      "a confirmation reused for other gifts",
      { code: "23505", message: "contribution_batch_key_reused" },
      409,
      CONFIRMATION_REUSED,
    ],
    [
      "an expired session",
      { code: "42501", message: "staff_session", hint: "SESSION_EXPIRED" },
      401,
      "Sign in again.",
    ],
    [
      "a lock wait",
      { code: "55P03", message: "lock_not_available" },
      503,
      NOT_QUEUED,
    ],
    [
      "a deadlock",
      { code: "40P01", message: "deadlock_detected" },
      503,
      NOT_QUEUED,
    ],
    [
      "a cancelled statement",
      { code: "57014", message: "canceling statement" },
      503,
      NOT_QUEUED,
    ],
  ])(
    "answers %s with its status and text",
    async (_name, error, status, text) => {
      const response = await post(body(), sessionWith({ error }));

      expect(response.status).toBe(status);
      expect(errorAnswer.parse(await response.json()).error).toBe(text);
      expect(afterTasks).toEqual([]);
    },
  );

  it("answers another 42501 with 403, a 22023 with 400 naming the refusal, and anything else with 500", async () => {
    const refused = await post(
      body(),
      sessionWith({ error: { code: "42501", message: "missing_capability" } }),
    );

    expect(refused.status).toBe(403);

    const invalid = await post(
      body(),
      sessionWith({
        error: { code: "22023", message: "contribution_batch_items_invalid" },
      }),
    );

    expect(invalid.status).toBe(400);
    expect(errorAnswer.parse(await invalid.json()).error).toContain(
      "contribution_batch_items_invalid",
    );

    const broken = await post(
      body(),
      sessionWith({ error: { code: "XX000", message: "internal" } }),
    );

    expect(broken.status).toBe(500);
  });

  it("passes a skipped item of an unposted line-based gift through, and hands off only the succeeded one", async () => {
    const answer = commandAnswer(
      [
        { status: "succeeded" },
        { status: "skipped", skipReason: "unposted_line_based_receipt" },
      ],
      "completed",
      "complete",
    );

    send.mockResolvedValue({ ids: ["evt"] });
    const response = await post(body(), sessionWith({ data: answer }));

    expect(response.status).toBe(200);
    expect(
      z
        .looseObject({
          batch: z.looseObject({ results: z.array(z.looseObject({})) }),
        })
        .parse(await response.json()).batch.results[1],
    ).toMatchObject({
      status: "skipped",
      skipReason: "unposted_line_based_receipt",
      dispatchRequestId: null,
    });

    await runAfterTasks();

    expect(send).toHaveBeenCalledExactlyOnceWith([
      {
        id: `${EVENT}:${dispatchOf(1)}`,
        name: EVENT,
        data: {
          tenantId: ROUTE_TENANT,
          workflowName: EVENT,
          schemaVersion: 1,
          subject: { type: "staged_gift", id: routeStaged(1) },
          dispatchRequestId: dispatchOf(1),
          context: {
            donationId: routeGift(1),
            resendOf: null,
            requestedBy: ROUTE_ASSIGNMENT,
          },
        },
      },
    ]);
  });

  it("keeps skipped and failed records with the follow-up and dispatches the next eligible receipt", async () => {
    const answer = commandAnswer(
      [
        { status: "skipped", skipReason: "receipt_email_unavailable" },
        { status: "failed", errorCode: "receipt_delivery_bounced" },
        { status: "succeeded" },
      ],
      "completed",
      "complete_with_issues",
    );

    const taskId = "f1000000-0000-4000-8000-000000000002";

    const batch = {
      ...answer.batch,
      results: answer.batch.results.map((row) =>
        row.status === "failed" ? { ...row, taskId } : row,
      ),
    };

    const session = sessionWith({ data: { ...answer, batch } });
    send.mockResolvedValue({ ids: ["evt"] });

    const response = await post(body({ records: records(3) }), session);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      batch: {
        status: "complete_with_issues",
        summary: {
          processed: 3,
          succeeded: 1,
          failed: 1,
          skipped: 1,
          followUpTasksCreated: 1,
        },
        results: [
          {
            contributionId: routeGift(1),
            status: "skipped",
            skipReason: "receipt_email_unavailable",
            dispatchRequestId: null,
          },
          {
            contributionId: routeGift(2),
            status: "failed",
            errorCode: "receipt_delivery_bounced",
            dispatchRequestId: null,
            taskId,
          },
          {
            contributionId: routeGift(3),
            status: "succeeded",
            dispatchRequestId: dispatchOf(3),
          },
        ],
      },
    });
    await runAfterTasks();
    expect(send).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ id: `${EVENT}:${dispatchOf(3)}` }),
    ]);
    expect(serviceRoleTouches).toEqual([]);
  });

  it("dispatches nothing if the command cannot save the failure follow-up", async () => {
    const session = sessionWith({
      error: { code: "23503", message: "Task failed" },
    });

    const response = await post(body(), session);
    expect(response.status).toBe(500);
    expect(session.calls).toHaveLength(1);
    await runAfterTasks();
    expect(send).not.toHaveBeenCalled();
    expect(serviceRoleTouches).toEqual([]);
  });

  it("returns the original batch and current state on a versioned replay without another handoff", async () => {
    const answer = commandAnswer([{ status: "succeeded" }], "replay");
    const current = { state: "not_due", facts_version: 3 };

    const batch = {
      ...answer.batch,
      results: answer.batch.results.map((row) => ({ ...row, current })),
    };

    const response = await post(
      body(),
      sessionWith({ data: { ...answer, batch } }),
    );

    await expect(response.json()).resolves.toMatchObject({
      batch: { ...batch, replayed: true },
    });
    await runAfterTasks();
    expect(send).not.toHaveBeenCalled();
  });

  it("hands 250 queued receipts of a replay to the worker in sends of 100, 100 and 50, each event keyed by its dispatch request", async () => {
    const answer = commandAnswer(
      Array.from({ length: 250 }, (): Item => ({ status: "succeeded" })),
      "replay",
    );

    send.mockResolvedValue({ ids: [] });

    const response = await post(
      body({ records: records(250) }),
      sessionWith({ data: answer }),
    );

    expect(response.status).toBe(200);
    expect(send).not.toHaveBeenCalled();

    await runAfterTasks();

    const sends = send.mock.calls.map(([events]) =>
      z.array(z.looseObject({ id: z.string() })).parse(events),
    );

    expect(sends.map((events) => events.length)).toEqual([100, 100, 50]);
    expect(sends.flat().map((event) => event.id)).toEqual(
      Array.from({ length: 250 }, (_, i) => `${EVENT}:${dispatchOf(i + 1)}`),
    );
  });

  it("still answers 200 when the hand-off throws, and logs only the count", async () => {
    const answer = commandAnswer([
      { status: "succeeded" },
      { status: "succeeded" },
      { status: "failed", errorCode: "boom" },
    ]);

    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    send.mockRejectedValue(new Error("provider down for tenant x"));

    const response = await post(
      body({ records: records(3) }),
      sessionWith({ data: answer }),
    );

    expect(response.status).toBe(200);
    await expect(runAfterTasks()).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledWith(
      "[contribution-batches] receipt_resend_handoff_failed",
      { count: 2 },
    );
  });

  it.each([[null], [[]], [{ records: [null] }], [{ records: [{ id: 42 }] }]])(
    "rejects a malformed command answer %j without handing off a receipt",
    async (data) => {
      const session = sessionWith({ data });
      const response = await post(body(), session);
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({
        error: NOT_QUEUED,
        requestId: REQUEST_ID,
      });
      expect(session.calls).toHaveLength(1);
      expect(afterTasks).toEqual([]);
    },
  );

  it("passes a running batch through without nextAction", async () => {
    const answer = commandAnswer(
      [{ status: "succeeded" }, { status: "pending" }],
      "running",
      "running",
    );

    send.mockResolvedValue({ ids: [] });
    const response = await post(body(), sessionWith({ data: answer }));

    const json = z
      .looseObject({ batch: z.looseObject({ status: z.string() }) })
      .parse(await response.json());

    expect(response.status).toBe(200);
    expect(json.batch.status).toBe("running");
    expect(json).not.toHaveProperty("nextAction");
  });
});
