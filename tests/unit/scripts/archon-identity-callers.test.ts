import {
  afterEach,
  beforeEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createAssignment } from "../../../scripts/archon-factory/pack/.shared/workitem.mjs";

type ClaimRound = {
  runId: string;
  issue: number;
  assignment: string;
  paths: Record<string, string>;
  now: () => string;
  ledger: { write: (...args: unknown[]) => void };
  archon: {
    get: (name: string) => Promise<{ revision: number; value: object }>;
  };
};

const state = vi.hoisted(() => ({
  round: null as ClaimRound | null,
  inherit: vi.fn<(...args: unknown[]) => Promise<void>>(),
  write: vi.fn<(...args: unknown[]) => Promise<never>>(),
  emit: vi.fn<(...args: unknown[]) => void>(),
}));

vi.mock("../../../scripts/archon-factory/pack/.shared/round.mjs", () => ({
  openRound: () => state.round,
  policyRevision: () => ({ policyRevision: "c".repeat(64) }),
  inheritRoundIdentity: (...args: unknown[]) => state.inherit(...args),
  writeWorkItem: (...args: unknown[]) => state.write(...args),
  emit: (...args: unknown[]) => state.emit(...args),
  ensureInstall: vi.fn(),
}));

const stopped = new Error("claim fixture stopped");

const item = createAssignment({
  issue: 12,
  assignmentId: "assignment-12",
  owner: "conrad",
  profileDigest: "a".repeat(64),
  policyRevision: "c".repeat(64),
  scopeRevision: "b".repeat(64),
  endState: "PR_READY",
  by: "selector",
  lane: 1,
  reason: "claim fixture",
  now: "2026-11-12T00:00:00.000Z",
});

const { assignment } = item;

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
    archon: {
      get: vi.fn(async (name: string) => {
        if (name === "core/factory") {
          return { revision: 1, value: { v: 1, mode: "run" } };
        }

        if (name === "core/issues/12") {
          return { revision: 1, value: item };
        }

        throw new Error(`Unexpected document ${name}`);
      }),
    },
  };
  state.round = round;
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
    expect(state.emit.mock.calls).toContainEqual([
      expect.objectContaining({
        proceed: "no",
        reason: "Identity refused: identity-run-binding-drift",
      }),
    ]);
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
