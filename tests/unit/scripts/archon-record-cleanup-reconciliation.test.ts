import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";

import type { settleRound } from "../../../scripts/archon-factory/pack/deliver/scripts/record-logic.mjs";

const state = {
  emit: vi.fn<(value: unknown) => void>(),
  create: vi.fn(),
  reconcile: vi.fn(),
  readNativeFaults: vi.fn(),
  settle:
    vi.fn<
      (input: { nativeFaults: object }) => ReturnType<typeof settleRound>
    >(),
};

async function record() {
  const { recordRound } =
    await import("../../../scripts/archon-factory/pack/deliver/scripts/record-operation.ts");

  await recordRound(round, {
    createCleanupReconciler: state.create,
    readNativeFaults: state.readNativeFaults,
    settleRound: state.settle,
    emit: state.emit,
  });
}

function makeRound(root: string) {
  return {
    runId: "run-record-12345678",
    assignment: "assignment-12",
    issue: 12,
    artifacts: path.join(root, "engine-artifacts"),
    runDir: root,
    paths: { views: path.join(root, "views") },
    config: { executor: { docker: path.join(root, "operator-docker") } },
    limits: {},
    now: () => "2026-11-12T00:00:00Z",
    ledger: { all: () => ({}), write: vi.fn() },
    archon: { get: vi.fn() },
  };
}

let round: ReturnType<typeof makeRound>;
const roots: string[] = [];

beforeEach(() => {
  vi.resetModules();

  const root = mkdtempSync(
    path.join(os.tmpdir(), "archon-record-reconciliation-"),
  );

  roots.push(root);
  round = makeRound(root);
  const outcomesFile = path.join(root, "outcomes.json");
  writeFileSync(outcomesFile, JSON.stringify({ nodes: [] }));
  vi.stubEnv("NODE_OUTCOMES_FILE", outcomesFile);
  state.create.mockReturnValue(state.reconcile);
  state.readNativeFaults.mockResolvedValue({ action: "none" });
  state.settle.mockResolvedValue({
    outcome: "cleanup-unconfirmed",
    reason: "cleanup-unconfirmed",
    next: "",
    reservations: "kept",
    cleanupPending: true,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();

  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

test("binds record reconciliation to trusted executor, round identity and engine artifacts", async () => {
  await record();

  const root1 = roots[0];
  assert.isDefined(root1);
  expect(state.create).toHaveBeenCalledExactlyOnceWith({
    dockerExecutable: path.join(root1, "operator-docker"),
    artifactsDir: round.artifacts,
    runId: "run-record-12345678",
    assignment: "assignment-12",
    issue: 12,
  });
  expect(state.settle).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      artifactsDir: round.artifacts,
      reconcileCleanup: state.reconcile,
    }),
  );
});

test.each(["unavailable", "malformed"])(
  "forwards %s native evidence unchanged without fabricating code failure",
  async (reason) => {
    const outcomes = {
      run_id: "run-record-12345678",
      nodes: [{ node_id: "build", state: "failed" }],
    };

    assert.isDefined(process.env.NODE_OUTCOMES_FILE);
    writeFileSync(process.env.NODE_OUTCOMES_FILE, JSON.stringify(outcomes));

    const nativeFaults = {
      schema: "core-native-faults/v1",
      runId: "run-record-12345678",
      action: "reconcile",
      reason,
      preserveOwnership: true,
      automaticRetry: false,
    };

    state.readNativeFaults.mockResolvedValue(nativeFaults);

    await record();

    expect(state.readNativeFaults).toHaveBeenCalledExactlyOnceWith({
      archon: round.archon,
      runId: "run-record-12345678",
      outcomes,
    });
    const firstCall = state.settle.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0].nativeFaults).toBe(nativeFaults);
  },
);

test("awaits native evidence before settling while retaining cleanup reconciliation", async () => {
  let complete!: (value: unknown) => void;

  const pendingFaults = new Promise((resolve) => {
    complete = resolve;
  });

  state.readNativeFaults.mockReturnValue(pendingFaults);

  const recording = record();

  await vi.waitFor(
    () => expect(state.readNativeFaults).toHaveBeenCalledOnce(),
    {
      timeout: 20_000,
    },
  );
  expect(state.settle).not.toHaveBeenCalled();

  const nativeFaults = { action: "owner-action", reason: "quota-exhausted" };
  complete(nativeFaults);
  await recording;

  const firstCall1 = state.settle.mock.calls[0];
  assert.isDefined(firstCall1);
  expect(firstCall1[0]).toEqual(
    expect.objectContaining({
      nativeFaults,
      reconcileCleanup: state.reconcile,
    }),
  );
});

test("retains mounted views during a native hold even when cleanup is not pending", async () => {
  const root2 = roots[0];
  assert.isDefined(root2);
  const view = path.join(root2, "views", "run-record-12345678");
  mkdirSync(view, { recursive: true });
  const candidate = path.join(view, "candidate.txt");
  writeFileSync(candidate, "mounted candidate");
  const getItem = vi.fn(async () => ({ value: {} }));
  round.archon = { get: getItem };
  state.settle.mockResolvedValue({
    outcome: "reconcile",
    reason: "reconcile",
    next: "",
    reservations: "kept",
    cleanupPending: false,
    nativePending: true,
  });

  await record();

  expect(existsSync(candidate)).toBe(true);
  expect(getItem).not.toHaveBeenCalled();
});

test.each([null, [], { nodes: null }, { nodes: {} }, { nodes: "invalid" }])(
  "keeps malformed outcomes available for native reconciliation: %j",
  async (outcomes) => {
    assert.isDefined(process.env.NODE_OUTCOMES_FILE);
    writeFileSync(process.env.NODE_OUTCOMES_FILE, JSON.stringify(outcomes));

    const nativeFaults = {
      schema: "core-native-faults/v1",
      runId: "run-record-12345678",
      action: "reconcile",
      reason: "malformed-outcomes",
      preserveOwnership: true,
      automaticRetry: false,
    };

    state.readNativeFaults.mockResolvedValue(nativeFaults);

    await record();

    expect(state.readNativeFaults).toHaveBeenCalledExactlyOnceWith({
      archon: round.archon,
      runId: "run-record-12345678",
      outcomes,
    });
    const firstCall2 = state.settle.mock.calls[0];
    assert.isDefined(firstCall2);
    expect(firstCall2[0]).toEqual(
      expect.objectContaining({ nativeFaults, nodes: [] }),
    );
  },
);
