import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";

type RecordRound = {
  runId: string;
  issue: number;
  assignment: string;
  runDir: string;
  artifacts: string;
  paths: { views: string };
  limits: Record<string, number>;
  config: { executor: { docker: string } };
  now: () => string;
  ledger: {
    all: () => Record<string, string>;
    write: (...args: unknown[]) => void;
  };
  archon: {
    raw: () => Promise<{
      code: number;
      json: { id: string; status: string; metadata: object; events: never[] };
    }>;
    get: () => Promise<{ value: { cleanup?: { receipt: object } } }>;
  };
};

type Settled = { outcome: string; next: string; cleanupPending: boolean };

const state = vi.hoisted(() => ({
  round: null as RecordRound | null,
  result: null as Settled | null,
}));

vi.mock("../../../scripts/archon-factory/pack/.shared/round.mjs", () => ({
  openRound: () => state.round,
  emit: vi.fn(),
}));

vi.mock(
  "../../../scripts/archon-factory/pack/deliver/scripts/record-logic.mjs",
  () => ({ settleRound: async () => state.result }),
);

const roots: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();

  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(["pending", "stored", "unavailable", "clear"])(
  "retains mount-owned views unless cleanup is confirmed: %s",
  async (mode) => {
    vi.resetModules();
    const root = mkdtempSync(path.join(os.tmpdir(), "archon-record-views-"));
    roots.push(root);
    const views = path.join(root, "views").replaceAll("\\", "/");
    const runId = "run-view-123";
    mkdirSync(`${views}/${runId}`, { recursive: true });
    writeFileSync(`${views}/${runId}/candidate.txt`, "mounted candidate");
    const outcomes = path.join(root, "outcomes.json");
    writeFileSync(
      outcomes,
      JSON.stringify({ run_id: runId, first_failed_node: null, nodes: [] }),
    );
    vi.stubEnv("NODE_OUTCOMES_FILE", outcomes);
    state.result = {
      outcome: "continue",
      next: "review",
      cleanupPending: mode === "pending",
    };
    state.round = {
      runId,
      issue: 12,
      assignment: "a12",
      runDir: root,
      artifacts: root,
      paths: { views },
      limits: {},
      config: { executor: { docker: path.join(root, "docker") } },
      now: () => "2026-11-12T00:00:00Z",
      ledger: {
        all: () => ({}),
        write: vi.fn<(...args: unknown[]) => void>(),
      },
      archon: {
        raw: async () => ({
          code: 0,
          json: { id: runId, status: "completed", metadata: {}, events: [] },
        }),
        get: async () => {
          if (mode === "unavailable") {
            throw new Error("transport unavailable");
          }

          return {
            value: mode === "stored" ? { cleanup: { receipt: {} } } : {},
          };
        },
      },
    };
    await import("../../../scripts/archon-factory/pack/deliver/scripts/record.ts");
    expect(existsSync(`${views}/${runId}/candidate.txt`)).toBe(
      mode !== "clear",
    );
  },
);
