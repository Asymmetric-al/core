import { serverEnv } from "@asym/env";
import { InngestTestEngine } from "@inngest/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { createDispatchRecoveryScan } from "../../../../../packages/api/src/workflows/functions/dispatch-recovery-scan";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "trim-fixture");
});

const state = {
  recoverIdentity: vi.fn(async () => undefined),
  trim: vi.fn<() => Promise<number>>(),
  trimCredentials: vi.fn<() => Promise<number>>(),
  scan: vi.fn(async () => ({
    retried: 0,
    scanned: 0,
    dispatched: 0,
    failed: 0,
    deadLettered: 0,
    skippedClaimed: 0,
  })),
  client: vi.fn(() => createFakeSupabaseClient(trimRequest)),
};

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

  try {
    return Response.json(await state.trim());
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "unavailable") {
      throw error;
    }

    return Response.json({ message: error.message }, { status: 400 });
  }
});

const receivedMail = {
  resumed: 0,
  found: 0,
  originals: 0,
  lookups: 0,
  failed: 0,
  complete: true,
};

const dispatchRecoveryScan = createDispatchRecoveryScan({
  recoverIdentity: state.recoverIdentity,
  trimCredentials: state.trimCredentials,
  recoverMail: async () => receivedMail,
  requestSweeps: async () => ({ requested: 0, failed: 0 }),
  requireClient: state.client,
  scan: state.scan,
  sweep: async () => ({ scanned: 0, adopted: 0, failed: 0, outcomes: [] }),
  recoverChunks: async () => ({
    scanned: 0,
    dispatched: 0,
    failed: 0,
    abandoned: 0,
    skipped: 0,
  }),
  requestWaiting: async () => ({ requested: 0, failed: 0 }),
});

beforeEach(() => {
  vi.stubGlobal("fetch", trimRequest);
  state.trim.mockReset().mockResolvedValue(4);
  state.trimCredentials.mockReset().mockResolvedValue(3);
  state.recoverIdentity.mockClear();
  state.scan.mockReset();
  state.client.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  if (trimRequest.mock.calls.length !== 1) {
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

async function oneTick() {
  return await new InngestTestEngine({ function: dispatchRecoveryScan })
    .execute()
    .catch((error: unknown) => ({ result: undefined, error }));
}

describe("the sign-in limits' ended windows go on a schedule that already runs (AL-2671 N4, Y8)", () => {
  it("trims them within one tick of the half-hourly dispatch recovery scan, in the same step (AL-2681 part C-2b fix round F2: the tick's result also carries the aged pending refund sweep)", async () => {
    const { result } = await oneTick();
    expect(state.trim).toHaveBeenCalledOnce();
    expect(result).toEqual({
      retried: 0,
      scanned: 0,
      dispatched: 0,
      failed: 0,
      deadLettered: 0,
      skippedClaimed: 0,
      chunks: {
        scanned: 0,
        dispatched: 0,
        failed: 0,
        abandoned: 0,
        skipped: 0,
      },
      refunds: { scanned: 0, adopted: 0, failed: 0, outcomes: [] },
      receivedMail,
    });
  });

  it("runs the identity sweep once and isolates its failures from the dispatch result", async () => {
    const report = vi.spyOn(console, "error").mockReturnValue(undefined);

    state.recoverIdentity.mockRejectedValueOnce(
      new Error("private login error"),
    );

    const { result } = await oneTick();
    expect(result).toMatchObject({ failed: 0 });
    expect(state.recoverIdentity).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledExactlyOnceWith(
      "[auth] identity_cleanup_failed",
    );
  });

  it("a trim that fails does not fail the scan, and is logged with a countable code (AL-2681 part C-2b fix round F2: the result also carries the refund sweep)", async () => {
    state.trim.mockRejectedValueOnce(new Error("unavailable"));

    const errors = vi.spyOn(console, "error").mockReturnValue(undefined);

    const { result } = await oneTick();
    expect(result).toMatchObject({ retried: 0 });
    expect(JSON.stringify(errors.mock.calls)).toContain(
      "sign_in_windows_trim_failed",
    );
    errors.mockRestore();
  });

  it.each([
    [
      "a scan that throws",
      () => state.scan.mockRejectedValue(new Error("ledger read failed")),
      "ledger read failed",
    ],
    [
      "a scan that cannot get its client",
      () =>
        state.client.mockImplementation(() => {
          throw new Error("workflow client unavailable");
        }),
      "workflow client unavailable",
    ],
  ] as const)(
    "%s still attempts the trim on that tick, and the scan's error still fails it (N4 closing round, J6)",
    async (_name, failScan, message) => {
      failScan();
      const { error } = await oneTick();
      expect(state.trim).toHaveBeenCalledWith();
      expect(state.trimCredentials).toHaveBeenCalledOnce();
      expect(error).toHaveProperty("message", expect.stringContaining(message));
    },
  );

  it("clears agents' old credentials in the same tick, and logs a failure by its code alone (AL-2898)", async () => {
    await oneTick();
    expect(state.trimCredentials).toHaveBeenCalledOnce();
    trimRequest.mockClear();
    state.trimCredentials.mockRejectedValueOnce(
      Object.assign(new Error("a secret"), { code: "57014" }),
    );

    const errors = vi.spyOn(console, "error").mockReturnValue(undefined);

    const { result } = await oneTick();
    expect(result).toMatchObject({ retried: 0 });
    expect(errors.mock.calls).toEqual([
      [
        "[agents.trim_credentials] Request failed",
        { operation: "agents.trim_credentials", name: "Error", code: "57014" },
      ],
    ]);
  });
});
