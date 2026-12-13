import { InngestTestEngine } from "@inngest/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  trim: vi.fn(),
  scan: vi.fn(),
  client: vi.fn(),
}));

vi.mock("../../../../../packages/api/src/workflows/admin-client", () => ({
  requireWorkflowAdminClient: () => state.client(),
}));

vi.mock("../../../../../packages/api/src/workflows/recovery", () => ({
  runDispatchRecoveryScan: state.scan,
}));

vi.mock("../../../../../packages/api/src/identity/sign-in-limits", () => ({
  trimSignInWindows: state.trim,
}));

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/pending-refund-sweep",
  () => ({
    sweepAgedPendingContributionRefunds: async () => ({
      scanned: 0,
      outcomes: [],
    }),
  }),
);

import { dispatchRecoveryScan } from "../../../../../packages/api/src/workflows/functions/dispatch-recovery-scan";

beforeEach(() => {
  state.trim.mockReset().mockResolvedValue(4);
  state.scan.mockReset().mockResolvedValue({ retried: 0 });
  state.client.mockReset().mockReturnValue({});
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
      refunds: { scanned: 0, outcomes: [] },
    });
  });

  it("a trim that fails does not fail the scan, and is logged with a countable code (AL-2681 part C-2b fix round F2: the result also carries the refund sweep)", async () => {
    state.trim.mockRejectedValueOnce(new Error("unavailable"));

    const errors = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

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
      expect(state.trim).toHaveBeenCalled();
      expect(String((error as Error | undefined)?.message ?? error)).toContain(
        message,
      );
    },
  );
});
