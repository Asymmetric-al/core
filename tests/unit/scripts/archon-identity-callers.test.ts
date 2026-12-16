import {
  afterEach,
  beforeEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type * as WorkItemModule from "../../../scripts/archon-factory/pack/.shared/workitem.mjs";

type Assignment = { owner: string; profileDigest: string };

type ClaimRound = {
  runId: string;
  issue: number;
  assignment: string;
  paths: Record<string, string>;
  now: () => string;
  ledger: { write: (...args: unknown[]) => void };
  archon: {
    get: (name: string) => Promise<{ value: { assignment: Assignment } }>;
  };
};

const state = vi.hoisted(() => ({
  round: null as ClaimRound | null,
  inherit: vi.fn<(...args: unknown[]) => Promise<void>>(),
  write: vi.fn<(...args: unknown[]) => Promise<never>>(),
  emit: vi.fn<(...args: unknown[]) => void>(),
  planClaim: vi.fn<
    (...args: unknown[]) => {
      value: { assignment: Assignment };
      lease: string;
    }
  >(),
}));

vi.mock("../../../scripts/archon-factory/pack/.shared/round.mjs", () => ({
  openRound: () => state.round,
  policyRevision: () => ({ policyRevision: "c".repeat(64) }),
  inheritRoundIdentity: (...args: unknown[]) => state.inherit(...args),
  writeWorkItem: (...args: unknown[]) => state.write(...args),
  emit: (...args: unknown[]) => state.emit(...args),
  ensureInstall: vi.fn(),
}));

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/workitem.mjs",
  async (original) => ({
    ...(await original<typeof WorkItemModule>()),
    planClaim: (...args: unknown[]) => state.planClaim(...args),
    factoryPermitsRound: () => ({ ok: true }),
  }),
);

const stopped = new Error("claim fixture stopped");

const assignment: Assignment = {
  owner: "conrad",
  profileDigest: "a".repeat(64),
};

let round: ClaimRound;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  round = {
    runId: "run-claim-identity",
    issue: 12,
    assignment: "assignment-12",
    paths: {},
    now: () => "2026-11-12T00:00:00.000Z",
    ledger: { write: vi.fn<(...args: unknown[]) => void>() },
    archon: { get: vi.fn(async () => ({ value: { assignment } })) },
  };
  state.round = round;
  state.planClaim.mockReturnValue({ value: { assignment }, lease: "take" });
  state.write.mockRejectedValue(stopped);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw stopped;
  });
});

afterEach(() => vi.restoreAllMocks());

describe("delivery claim identity barrier", () => {
  it("refuses inherited identity drift before taking the lease or preparing a workspace", async () => {
    const { NativeIdentityRefusal } =
      await import("../../../scripts/archon-factory/pack/.shared/identity.mjs");

    state.inherit.mockRejectedValue(
      new NativeIdentityRefusal("identity-run-binding-drift"),
    );
    await expect(
      import("../../../scripts/archon-factory/pack/deliver/scripts/claim.ts"),
    ).rejects.toThrow(stopped);
    expect(state.inherit).toHaveBeenCalledWith(state.round, assignment);
    expect(state.write).not.toHaveBeenCalled();
    expect(state.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        proceed: "no",
        reason: expect.stringContaining("identity-run-binding-drift"),
      }),
    );
    expect(round.ledger.write).toHaveBeenCalledWith(
      "claim",
      expect.objectContaining({
        leaseTaken: false,
        code: "identity-run-binding-drift",
      }),
    );
  });

  it("awaits verified assignment inheritance before the first lease write", async () => {
    const inheritance = Promise.withResolvers<undefined>();

    state.inherit.mockReturnValue(inheritance.promise);

    const claimed = Promise.allSettled([
      import("../../../scripts/archon-factory/pack/deliver/scripts/claim.ts"),
    ]);

    await vi.waitFor(() =>
      expect(state.inherit).toHaveBeenCalledWith(state.round, assignment),
    );
    expect(round.archon.get).toHaveBeenCalledWith("core/issues/12");
    expect(state.write).not.toHaveBeenCalled();
    inheritance.resolve(undefined);
    const [result] = await claimed;
    assert(result.status === "rejected");
    expect(result.reason).toBe(stopped);
    expect(state.write).toHaveBeenCalledOnce();
  });
});
