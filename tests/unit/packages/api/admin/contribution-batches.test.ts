import { afterEach, describe, expect, it, vi } from "vitest";

import { membershipsForRole } from "../../../../fixtures/auth-memberships";

const h = vi.hoisted(() => ({
  options: [] as unknown[],
  after: [] as (() => Promise<void> | void)[],
  send: vi.fn(),
}));

vi.mock("next/server", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  after: (task: () => Promise<void> | void) => {
    h.after.push(task);
  },
}));

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown, options: unknown) => {
    h.options.push(options);

    return handler;
  },
  withPlatformOperation: (handler: unknown) => handler,
}));

vi.mock("../../../../../packages/api/src/workflows/inngest/client", () => ({
  inngest: { send: h.send },
}));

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

const routeAuth = {
  tenantId: ROUTE_TENANT,
  profileId: ROUTE_ACTOR,
  userId: "user_route",
  role: "admin",
  isAuthenticated: true,
  memberships: membershipsForRole("admin", ROUTE_TENANT),
  assignment: { tenantId: ROUTE_TENANT, assignmentId: ROUTE_ASSIGNMENT },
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
  const calls: [string, unknown][] = [];

  return {
    calls,
    client: {
      rpc: vi.fn(async (fn: string, args: unknown) => {
        calls.push([fn, args]);

        return { data: answer.data ?? null, error: answer.error ?? null };
      }),
      from: vi.fn((table: string) => {
        throw new Error(`no table may be read, but ${table} was`);
      }),
    },
  };
}

const serviceRoleTouches: string[] = [];

const serviceRoleTrap = {
  from(table: string) {
    serviceRoleTouches.push(`from:${table}`);
    throw new Error(`the service-role client must not be used (${table})`);
  },
  rpc(fn: string) {
    serviceRoleTouches.push(`rpc:${fn}`);
    throw new Error(`the service-role client must not be used (${fn})`);
  },
};

function records(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: routeGift(i + 1),
    stagedGiftId: routeStaged(i + 1),
    receiptStatus: "sent",
  }));
}

function body(over: Record<string, unknown> = {}) {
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
  auth: Record<string, unknown> = routeAuth,
) {
  const { POST } = await routeModule();

  return await (POST as unknown as (context: unknown) => Promise<Response>)({
    auth,
    requestId: "request_route",
    sessionClient: session.client,
    supabaseAdmin: serviceRoleTrap,
    request: new Request(
      "https://admin.example.test/api/admin/contribution-batches",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      },
    ),
  });
}

async function runAfterTasks() {
  const tasks = h.after.splice(0);

  for (const task of tasks) {
    await task();
  }
}

afterEach(() => {
  h.after.length = 0;
  h.send.mockReset();
  serviceRoleTouches.length = 0;
  vi.restoreAllMocks();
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
    expect(await response.json()).toEqual({
      batch: answer.batch,
      requestId: "request_route",
    });
    expect(h.options).toContainEqual({ capability: "admin.gifts.manage" });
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
    expect(session.client.from).not.toHaveBeenCalled();
  }, 30_000);

  it("passes each confirmed receipt version and reviewed leaf to the batch command", async () => {
    const session = sessionWith({ data: commandAnswer([]) });

    const reviewed = records(2).map((record, index) => ({
      ...record,
      receiptStatus: index === 0 ? "sent" : "pending",
      expectedFactsVersion: index + 2,
      ...(index === 0 ? { resendOf: routeGift(8) } : {}),
    }));

    expect((await post(body({ records: reviewed }), session)).status).toBe(200);
    expect(session.calls[0]?.[1]).toMatchObject({
      p_items: [
        { expected_facts_version: 2, copy: true, resend_of: routeGift(8) },
        { expected_facts_version: 3 },
      ],
    });
  });

  it("refuses a donor before reading or writing a receipt batch", async () => {
    const session = sessionWith({ data: commandAnswer([]) });

    const response = await post(body(), session, {
      ...routeAuth,
      role: "donor",
      memberships: membershipsForRole("donor", ROUTE_TENANT),
    });

    expect(response.status).toBe(403);
    expect(session.calls).toEqual([]);
    expect(session.client.from).not.toHaveBeenCalled();
    expect(serviceRoleTouches).toEqual([]);
    expect(h.after).toHaveLength(0);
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
    expect(await response.json()).toMatchObject({
      batch: { id: BATCH_ID, summary: { processed: 11 } },
    });
    expect(serviceRoleTouches).toEqual([]);
  });

  it("answers 403 without contributions.manage_receipts and makes no call", async () => {
    const session = sessionWith({ data: commandAnswer([]) });

    const response = await post(body(), session, {
      ...routeAuth,
      role: "staff",
      memberships: membershipsForRole("staff", ROUTE_TENANT),
    });

    expect(response.status).toBe(403);
    expect((await response.json()).error).toContain(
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
    expect((await response.json()).error).toBe(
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
      expect((await response.json()).error).toBe(text);
      expect(h.after).toEqual([]);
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
    expect((await invalid.json()).error).toContain(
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

    h.send.mockResolvedValue({ ids: ["evt"] });
    const response = await post(body(), sessionWith({ data: answer }));

    expect(response.status).toBe(200);
    expect((await response.json()).batch.results[1]).toMatchObject({
      status: "skipped",
      skipReason: "unposted_line_based_receipt",
      dispatchRequestId: null,
    });

    await runAfterTasks();

    expect(h.send).toHaveBeenCalledOnce();
    expect(h.send.mock.calls[0]![0]).toEqual([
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
        { status: "skipped", skipReason: "unposted_line_based_receipt" },
        { status: "failed", errorCode: "receipt_email_unavailable" },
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
    h.send.mockResolvedValue({ ids: ["evt"] });

    const response = await post(body({ records: records(3) }), session);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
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
            skipReason: "unposted_line_based_receipt",
            dispatchRequestId: null,
          },
          {
            contributionId: routeGift(2),
            status: "failed",
            errorCode: "receipt_email_unavailable",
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
    expect(h.send).toHaveBeenCalledExactlyOnceWith([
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
    expect(h.send).not.toHaveBeenCalled();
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

    expect(await response.json()).toMatchObject({
      batch: { ...batch, replayed: true },
    });
    await runAfterTasks();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("hands 250 queued receipts of a replay to the worker in sends of 100, 100 and 50, each event keyed by its dispatch request", async () => {
    const answer = commandAnswer(
      Array.from({ length: 250 }, () => ({ status: "succeeded" as const })),
      "replay",
    );

    h.send.mockResolvedValue({ ids: [] });

    const response = await post(
      body({ records: records(250) }),
      sessionWith({ data: answer }),
    );

    expect(response.status).toBe(200);
    expect(h.send).not.toHaveBeenCalled();

    await runAfterTasks();

    const sends = h.send.mock.calls.map(
      ([events]) => events as { id: string }[],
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
    h.send.mockRejectedValue(new Error("provider down for tenant x"));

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

  it("passes a running batch through without nextAction", async () => {
    const answer = commandAnswer(
      [{ status: "succeeded" }, { status: "pending" }],
      "running",
      "running",
    );

    h.send.mockResolvedValue({ ids: [] });
    const response = await post(body(), sessionWith({ data: answer }));
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.batch.status).toBe("running");
    expect(json).not.toHaveProperty("nextAction");
  });
});
