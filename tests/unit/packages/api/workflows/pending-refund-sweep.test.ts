import { serverEnv } from "@asym/env";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { InngestTestEngine } from "@inngest/test";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { sweepAgedPendingContributionRefunds } from "../../../../../packages/api/src/admin/contribution-operations/pending-refund-sweep";
import type { ContributionRefundAttempt } from "../../../../../packages/api/src/admin/contribution-operations/store";
import { createDispatchRecoveryScan } from "../../../../../packages/api/src/workflows/functions/dispatch-recovery-scan";

const unexpected = vi.fn<typeof fetch>(async () => {
  throw new Error("The refund sweep uses only the fixture stores");
});

const workflowClient = Object.assign(createFakeSupabaseClient(unexpected), {
  name: "workflow-client",
});

type RefundStore = NonNullable<
  Parameters<typeof sweepAgedPendingContributionRefunds>[1]
>;

function claim(id: string): ContributionRefundAttempt {
  const createdAt = "2026-11-01T00:00:00Z";

  return {
    id,
    tenantId: "tenant-1",
    donationId: "gift-1",
    idempotencyKey: id,
    requestedAmount: 2500,
    state: "claimed",
    providerOutcome: null,
    providerReferenceId: null,
    correctionId: null,
    claimedAt: createdAt,
    finalizedAt: null,
    createdAt,
    updatedAt: createdAt,
  };
}

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "trim-fixture");
});

const state = {
  client: vi.fn(() => workflowClient),
  scan: vi.fn(async () => ({
    retried: 0,
    scanned: 0,
    dispatched: 0,
    failed: 0,
    deadLettered: 0,
    skippedClaimed: 0,
  })),
  page: vi.fn<RefundStore["listLegacyRefundsForReview"]>(),
  adopt: vi.fn<RefundStore["adoptLegacyRefundForReview"]>(),
};

const store = {
  listLegacyRefundsForReview: state.page,
  adoptLegacyRefundForReview: state.adopt,
};

const sweep = (
  input: Parameters<typeof sweepAgedPendingContributionRefunds>[0],
) => sweepAgedPendingContributionRefunds(input, store);

const dispatchRecoveryScan = createDispatchRecoveryScan({
  recoverIdentity: async () => undefined,
  trimCredentials: async () => 0,
  recoverMail: async () => ({
    resumed: 0,
    found: 0,
    originals: 0,
    lookups: 0,
    failed: 0,
    complete: true,
  }),
  requestSweeps: async () => ({ requested: 0, failed: 0 }),
  requireClient: state.client,
  scan: state.scan,
  sweep,
  recoverChunks: async () => ({
    scanned: 0,
    dispatched: 0,
    failed: 0,
    abandoned: 0,
    skipped: 0,
  }),
  requestWaiting: async () => ({ requested: 0, failed: 0 }),
});

const trimRequest = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);

  if (new URL(request.url).origin !== serverEnv.NEXT_PUBLIC_SUPABASE_URL) {
    throw new Error("Unexpected database destination");
  }

  if (
    request.method !== "POST" ||
    new URL(request.url).pathname !== "/rest/v1/rpc/trim_sign_in_windows" ||
    request.headers.get("authorization") !== "Bearer trim-fixture" ||
    (await request.text()) !== "{}"
  ) {
    throw new Error("Unexpected sign-in maintenance request");
  }

  return Response.json(0);
});

async function oneTick() {
  return await new InngestTestEngine({ function: dispatchRecoveryScan })
    .execute()
    .catch((error: unknown) => ({ result: undefined, error }));
}

beforeEach(() => {
  vi.stubGlobal("fetch", trimRequest);
  state.scan.mockReset();
  state.page.mockReset().mockResolvedValue([]);
  state.adopt.mockReset().mockResolvedValue(true);

  vi.spyOn(console, "error").mockReturnValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  if (unexpected.mock.calls.length > 0) {
    throw new Error("The refund sweep attempted a non-fixture request");
  }

  if (trimRequest.mock.calls.length !== state.client.mock.calls.length) {
    throw new Error("Expected one sign-in trim request per tick");
  }

  for (const result of trimRequest.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected maintenance request", {
        cause: result.value,
      });
    }
  }
});

describe("dispatch recovery and retirement of legacy refunds", () => {
  it("gets past a page of stuck claims and adopts an unknown without replaying a send", async () => {
    const reads = vi.spyOn(workflowClient, "from");
    const commands = vi.spyOn(workflowClient, "rpc");

    const stuck = Array.from({ length: 25 }, (_, i) =>
      claim(String(i).padStart(2, "0")),
    );

    const unknown = claim("25");
    state.page
      .mockResolvedValueOnce(stuck)
      .mockResolvedValueOnce([unknown])
      .mockResolvedValue([]);
    state.adopt.mockImplementation(async ({ attempt }) => {
      if (attempt.id !== unknown.id) {
        throw new Error("row unavailable");
      }

      return true;
    });
    const start = "ffffffff-ffff-4fff-bfff-ffffffffffff";

    const uuid = vi
      .spyOn(globalThis.crypto, "randomUUID")
      .mockReturnValue(start);

    const { result } = await oneTick();
    uuid.mockRestore();
    expect(state.scan).toHaveBeenCalledOnce();
    expect(state.page.mock.calls.map(([input]) => input.afterId)).toEqual([
      start,
      "24",
      null,
    ]);
    expect(state.adopt).toHaveBeenCalledWith({
      supabaseAdmin: workflowClient,
      attempt: unknown,
    });
    expect(result).toMatchObject({
      retried: 0,
      refunds: { scanned: 26, adopted: 1, failed: 25 },
    });
    expect(reads).not.toHaveBeenCalled();
    expect(commands).not.toHaveBeenCalled();
    expect(state.client).toHaveBeenCalledExactlyOnceWith("workflow_recovery");
  });

  it("propagates dispatch failure while preserving a completed refund handoff", async () => {
    state.scan.mockRejectedValue(new Error("ledger read failed"));
    state.page.mockResolvedValueOnce([claim("last")]);
    const { error } = await oneTick();
    expect(state.adopt).toHaveBeenCalledOnce();
    expect(error).toHaveProperty(
      "message",
      expect.stringContaining("ledger read failed"),
    );
  });

  it("returns the dispatch result when the refund ledger cannot be read", async () => {
    state.page.mockRejectedValueOnce(new Error("database unavailable"));
    const { result } = await oneTick();
    expect(result).toMatchObject({
      retried: 0,
      refunds: { scanned: 0, adopted: 0, failed: 0, scanFailed: true },
    });
    expect(state.adopt).not.toHaveBeenCalled();
  });

  it("leaves a concurrent refund decision with its current holder", async () => {
    state.page.mockResolvedValueOnce([claim("changed")]);
    state.adopt.mockResolvedValue(false);
    const { result } = await oneTick();
    expect(result).toMatchObject({
      retried: 0,
      refunds: { scanned: 1, adopted: 0, failed: 0 },
    });
  });
});

describe("a bounded legacy refund sweep per tick", () => {
  const backlog = (count: number) => {
    const open = new Set(
      Array.from({ length: count }, (_, i) => String(i).padStart(4, "0")),
    );

    state.page.mockImplementation(async ({ afterId }) =>
      [...open]
        .sort()
        .filter((id) => afterId === null || id > afterId)
        .slice(0, 25)
        .map(claim),
    );
    state.adopt.mockImplementation(
      async ({ attempt }) => attempt.id !== null && open.delete(attempt.id),
    );

    return open;
  };

  it("stops after its page cap and adopts the rest on the next tick", async () => {
    const open = backlog(60);

    const first = await sweep({
      supabaseAdmin: workflowClient,
      maxPages: 1,
      startAfter: null,
    });

    expect(first).toEqual({
      scanned: 25,
      adopted: 25,
      failed: 0,
      capped: true,
    });
    expect(open.size).toBe(35);

    const second = await sweep({
      supabaseAdmin: workflowClient,
      maxPages: 1,
      startAfter: null,
    });

    expect(second).toMatchObject({ adopted: 25, capped: true });

    const third = await sweep({
      supabaseAdmin: workflowClient,
      maxPages: 1,
      startAfter: null,
    });

    expect(third).toEqual({ scanned: 10, adopted: 10, failed: 0 });
    expect(open.size).toBe(0);
  });

  it("caps a tick by default, so a large backlog never holds the step", async () => {
    backlog(1000);

    const result = await sweep({
      supabaseAdmin: workflowClient,
      startAfter: null,
    });

    expect(result).toMatchObject({ capped: true });
    expect(state.page.mock.calls.length).toBeLessThan(40);
  });

  it("checks its time budget before each row", async () => {
    backlog(200);
    let clock = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    state.adopt.mockImplementation(async () => {
      clock += 1000;

      return true;
    });

    const result = await sweep({
      supabaseAdmin: workflowClient,
      budgetMs: 40_000,
      startAfter: null,
    });

    expect(result).toMatchObject({ scanned: 40, adopted: 40, capped: true });
    vi.mocked(Date.now).mockRestore();
  });

  it("stops inside a page once slow rows spend the budget", async () => {
    backlog(10);
    let clock = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    state.adopt.mockImplementation(async () => {
      clock += 15_000;

      return true;
    });

    const result = await sweep({
      supabaseAdmin: workflowClient,
      budgetMs: 40_000,
      startAfter: null,
    });

    vi.mocked(Date.now).mockRestore();
    expect(result).toEqual({
      scanned: 3,
      adopted: 3,
      failed: 0,
      capped: true,
    });
  });

  it("starts each tick at a fresh point, so failing rows cannot starve a later refund", async () => {
    const ids = [
      ...Array.from({ length: 30 }, (_, i) => String(i).padStart(4, "0")),
      "0040",
    ];

    state.page.mockImplementation(async ({ afterId }) =>
      ids
        .filter((id) => afterId === null || id > afterId)
        .slice(0, 25)
        .map(claim),
    );
    state.adopt.mockImplementation(async ({ attempt }) => {
      if (attempt.id !== "0040") {
        throw new Error("row unavailable");
      }

      return true;
    });

    const uuid = vi
      .spyOn(globalThis.crypto, "randomUUID")
      .mockReturnValue("0035");

    const result = await sweep({
      supabaseAdmin: workflowClient,
      maxPages: 1,
    });

    uuid.mockRestore();
    const firstCall = state.page.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0].afterId).toBe("0035");
    expect(result).toMatchObject({ adopted: 1, capped: true });
  });

  it("wraps from the lowest id back to its starting point", async () => {
    const open = backlog(60);

    const result = await sweep({
      supabaseAdmin: workflowClient,
      startAfter: "0029",
    });

    expect(state.page.mock.calls.map(([input]) => input.afterId)).toEqual([
      "0029",
      "0054",
      null,
      "0024",
    ]);
    expect(result).toEqual({ scanned: 60, adopted: 60, failed: 0 });
    expect(open.size).toBe(0);
  });
});
