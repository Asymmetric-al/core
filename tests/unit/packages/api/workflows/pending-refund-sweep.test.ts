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
import { dispatchRecoveryScan } from "../../../../../packages/api/src/workflows/functions/dispatch-recovery-scan";

const unexpected = vi.fn<typeof fetch>(async () => {
  throw new Error("The refund sweep uses only the fixture stores");
});

const workflowClient = Object.assign(createFakeSupabaseClient(unexpected), {
  name: "workflow-client",
});

type RefundRow = { id: string; state?: string; providerOutcome?: null };

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "trim-fixture");
});

const state = vi.hoisted(() => ({
  clients: 0,
  scan: vi.fn(),
  page: vi.fn<(input: { afterId: string | null }) => Promise<RefundRow[]>>(),
  adopt: vi.fn<(input: { attempt: RefundRow }) => Promise<boolean>>(),
  reconcile: vi.fn(),
  reconcileClaimed: vi.fn(),
}));

vi.mock("../../../../../packages/api/src/workflows/admin-client", () => ({
  requireWorkflowAdminClient: () => {
    state.clients += 1;

    return workflowClient;
  },
}));

vi.mock("../../../../../packages/api/src/workflows/recovery", () => ({
  runDispatchRecoveryScan: state.scan,
}));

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

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/store",
  () => ({
    REFUND_CLAIM_SWEEP_MIN_AGE_MS: 900_000,
    listLegacyRefundsForReview: state.page,
    adoptLegacyRefundForReview: state.adopt,
  }),
);

vi.mock("../../../../../packages/api/src/stripe/refunds", () => ({
  reconcileStripeRefundByProviderId: state.reconcile,
  reconcileAgedClaimedContributionRefundAttempt: state.reconcileClaimed,
}));

async function oneTick() {
  return await new InngestTestEngine({ function: dispatchRecoveryScan })
    .execute()
    .catch((error: unknown) => ({ result: undefined, error }));
}

beforeEach(() => {
  vi.stubGlobal("fetch", trimRequest);
  state.clients = 0;
  state.scan.mockReset().mockResolvedValue({ retried: 0 });
  state.page.mockReset().mockResolvedValue([]);
  state.adopt.mockReset().mockResolvedValue(true);
  state.reconcile.mockReset();
  state.reconcileClaimed.mockReset();
  vi.spyOn(console, "error").mockReturnValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  if (unexpected.mock.calls.length > 0) {
    throw new Error("The refund sweep attempted a non-fixture request");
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
    const stuck = Array.from({ length: 25 }, (_, i) => ({
      id: String(i).padStart(2, "0"),
    }));

    const unknown = { id: "25", state: "claimed", providerOutcome: null };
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
    expect(state.reconcile).not.toHaveBeenCalled();
    expect(state.reconcileClaimed).not.toHaveBeenCalled();
    expect(state.clients).toBe(1);
  });

  it("propagates dispatch failure while preserving a completed refund handoff", async () => {
    state.scan.mockRejectedValue(new Error("ledger read failed"));
    state.page.mockResolvedValueOnce([{ id: "last" }]);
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
    state.page.mockResolvedValueOnce([{ id: "changed" }]);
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
        .map((id) => ({ id })),
    );
    state.adopt.mockImplementation(async ({ attempt }) =>
      open.delete(attempt.id),
    );

    return open;
  };

  it("stops after its page cap and adopts the rest on the next tick", async () => {
    const open = backlog(60);

    const first = await sweepAgedPendingContributionRefunds({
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

    const second = await sweepAgedPendingContributionRefunds({
      supabaseAdmin: workflowClient,
      maxPages: 1,
      startAfter: null,
    });

    expect(second).toMatchObject({ adopted: 25, capped: true });

    const third = await sweepAgedPendingContributionRefunds({
      supabaseAdmin: workflowClient,
      maxPages: 1,
      startAfter: null,
    });

    expect(third).toEqual({ scanned: 10, adopted: 10, failed: 0 });
    expect(open.size).toBe(0);
  });

  it("caps a tick by default, so a large backlog never holds the step", async () => {
    backlog(1000);

    const result = await sweepAgedPendingContributionRefunds({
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

    const result = await sweepAgedPendingContributionRefunds({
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

    const result = await sweepAgedPendingContributionRefunds({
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
        .map((id) => ({ id })),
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

    const result = await sweepAgedPendingContributionRefunds({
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

    const result = await sweepAgedPendingContributionRefunds({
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
