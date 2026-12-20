import { createHash } from "node:crypto";
import { ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { runCheck } from "../../../scripts/archon-factory/pack/.shared/check-mcp.mjs";

import {
  nativeFaultRequiresHold,
  readNativeFaults,
} from "../../../scripts/archon-factory/pack/.shared/native-faults.mjs";
import {
  createAssignment,
  planClaim,
} from "../../../scripts/archon-factory/pack/.shared/workitem.mjs";

import type { ClaimPlan, WorkItem } from "./archon-workitem-fixtures";
import { recordFixture, offlineTransport } from "./archon-record-fixture";

type RecordItem = Omit<WorkItem, "cleanup"> & {
  cleanup?: {
    runId: string;
    issue: number;
    assignment: string;
    step: string;
    receipt?: { labels: Record<string, string> };
    additionalCleanups?: unknown[];
  };
  cleanupReconciliation?: { confirmed: boolean };
};

const spawn = vi.fn<(file: string, args: string[]) => ChildProcess>();

const runId = "run-record-12345678";
const assignment = "a12-0123456789ab";
const policyRevision = "c".repeat(64);
const now = "2026-11-12T02:00:00Z";

const labels = {
  "core.archon.executor": "candidate-check",
  "core.archon.attempt": "01234567-89ab-4cde-8fab-0123456789ab",
  "core.archon.run": runId,
  "core.archon.issue": "12",
};

const roots: string[] = [];

beforeEach(() => {
  vi.resetModules();
  spawn.mockReset().mockImplementation(() => {
    throw new Error("Unexpected Docker call");
  });
});

afterEach(() => {
  vi.unstubAllEnvs();

  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function fixture() {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "archon-record-integration-")),
  );

  roots.push(root);
  const artifacts = path.join(root, "artifacts", runId);
  mkdirSync(path.join(artifacts, "round"), { recursive: true });
  const views = path.join(root, "views");
  const candidate = path.join(views, runId, "candidate.txt");
  mkdirSync(path.dirname(candidate), { recursive: true });
  writeFileSync(candidate, "mounted candidate");
  const outcomesFile = path.join(root, "outcomes.json");
  writeFileSync(
    outcomesFile,
    JSON.stringify({ run_id: runId, first_failed_node: null, nodes: [] }),
  );
  vi.stubEnv("NODE_OUTCOMES_FILE", outcomesFile);

  const boundary = recordFixture({
    root,
    artifacts,
    runId,
    owner: "operator",
    assignment,
    now,
  });

  const value = createAssignment({
    issue: 12,
    assignmentId: assignment,
    owner: "operator",
    profileDigest: boundary.profileDigest,
    scopeRevision: "b".repeat(64),
    policyRevision,
    endState: "PR_READY",
    reason: "Focused reconciliation integration",
    by: "selector:run-0",
    now,
  });

  const claimed: Omit<ClaimPlan, "value"> & { value: RecordItem } = planClaim(
    {
      name: "core/issues/12",
      revision: 10,
      value: { ...value, status: "waiting", route: "oracle", round: 4 },
      lease: null,
    },
    { runId, assignmentId: assignment, policyRevision, now },
  );

  const document = {
    name: "core/issues/12",
    revision: 11,
    value: claimed.value,
    lease: { runId, live: true },
  };

  const raw = vi.fn(async (): Promise<{ code: number; json: unknown }> => ({
    code: 0,
    json: { id: runId, status: "running", metadata: {}, events: [] },
  }));

  const persisted = {
    ...document,
    value: z.looseObject({}).parse(document.value),
  };

  const archon = {
    raw,
    docker: spawn,
    get: vi.fn(async (name: string) =>
      name === document.name
        ? structuredClone(persisted)
        : {
            name,
            revision: 3,
            value: { v: 1, intake: "open", mode: "run", mergeHold: false },
            lease: null,
          },
    ),
    put: vi.fn(
      async (
        name: string,
        next: unknown,
        options: { ifRevision: number; lease?: string },
      ) => {
        expect(name).toBe(document.name);
        expect(options.ifRevision).toBe(persisted.revision);
        persisted.revision += 1;
        persisted.value = z.looseObject({}).parse(next);

        if (options.lease === "release") {
          persisted.lease.live = false;
        }

        return structuredClone(persisted);
      },
    ),
  };

  const ledger: Record<
    string,
    { proceed?: boolean; taken?: boolean; ok?: boolean; cleanup?: object }
  > = {};

  ledger.claim = { proceed: true };
  ledger["claim-lease"] = { taken: true };
  ledger.context = { ok: true };

  async function record() {
    persisted.value = z.looseObject({}).parse(document.value);

    for (const [node, entry] of Object.entries(ledger)) {
      const file = path.join(artifacts, "round", `${node}.json`);

      if (existsSync(file)) {
        expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual(entry);
      } else {
        writeFileSync(file, JSON.stringify(entry));
      }
    }

    boundary.connect(archon);
    await import("../../../scripts/archon-factory/pack/deliver/scripts/record.ts");
    boundary.checkSuccessor();
    expect(raw).toHaveBeenCalledOnce();

    return {
      ...persisted,
      value: z
        .looseObject({
          cleanup: z.looseObject({}).nullish(),
          cleanupReconciliation: z
            .looseObject({ confirmed: z.boolean() })
            .nullish(),
        })
        .parse(persisted.value),
    };
  }

  return {
    root,
    artifacts,
    candidate,
    document,
    ledger,
    raw,
    outcomesFile,
    record,
    ...boundary,
  };
}

function docker(
  steps: {
    operation: "ps" | "rm";
    code?: number;
    stdout?: string;
    missing?: boolean;
  }[],
) {
  const allowed = steps.map((step) => step.operation);
  onTestFinished(() => {
    expect(spawn.mock.calls.map(([, args]) => args[4])).toEqual(
      allowed.slice(0, spawn.mock.calls.length),
    );
  });
  spawn.mockImplementation((_executable: string, args: string[]) => {
    const child = Object.assign(new ChildProcess(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(() => true),
    });

    queueMicrotask(() => {
      const step = steps.shift();

      if (!step || step.missing || args[4] !== step.operation) {
        child.emit("error", new Error("Missing exact Docker command evidence"));

        return;
      }

      child.stdout.end(step.stdout ?? "");
      child.stderr.end();
      child.emit("close", step.code ?? 0, null);
    });

    return child;
  });
}

test.each(["inline", "reference"])(
  "settles %s cleanup through record, the real adapter and the real executor",
  async (source) => {
    const current = fixture();

    const receipt = {
      labels,
      stdout: "unchanged receipt",
      cleanupConfirmed: false,
    };

    const content = Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`);
    const file = path.join(current.artifacts, "round", "cleanup-state.json");
    writeFileSync(file, content);

    const cleanup = {
      runId,
      assignment,
      issue: 12,
      step: "oracle",
      ...(source === "inline"
        ? { receipt }
        : {
            receiptReference: {
              path: file,
              bytes: content.byteLength,
              sha256: createHash("sha256").update(content).digest("hex"),
              labels,
            },
          }),
    };

    current.raw.mockResolvedValue({
      code: 0,
      json: {
        id: runId,
        status: "running",
        metadata: { detail: "x".repeat(512 * 1024) },
        events: [],
      },
    });
    current.ledger["executor-cleanup"] = { cleanup };
    docker([{ operation: "ps" }]);

    const recorded = await current.record();

    // The run's event record is read with the larger output bound.
    const raw = vi.fn(async () => ({
      code: 0,
      json: { id: runId, status: "running", metadata: {}, events: [] },
    }));

    const outcomes: unknown = JSON.parse(
      readFileSync(current.outcomesFile, "utf-8"),
    );

    await readNativeFaults({
      archon: { raw },
      runId,
      outcomes,
    });
    expect(raw).toHaveBeenCalledExactlyOnceWith(
      ["workflow", "get", runId, "--json", "--verbose", "--events"],
      undefined,
      { maxOutput: 64 * 1024 * 1024 },
    );
    expect(recorded).toMatchObject({
      value: {
        status: "waiting",
        cleanup,
        cleanupReconciliation: {
          confirmed: true,
          evidence: {
            ok: true,
            cleanupConfirmed: true,
            reusable: true,
            remaining: [],
            labels,
          },
        },
      },
      lease: { live: false },
    });
    expect(current.fire).toHaveBeenCalledOnce();
    expect(existsSync(current.candidate)).toBe(false);
    expect(readFileSync(file)).toEqual(content);
  },
);

test("keeps cleanup priority over native reconciliation when a removal command fails", async () => {
  const current = fixture();
  current.raw.mockResolvedValue({ code: 1, json: null });
  current.ledger["executor-cleanup"] = {
    cleanup: {
      runId,
      assignment,
      issue: 12,
      step: "oracle",
      receipt: { labels },
    },
  };
  docker([
    { operation: "ps", stdout: `${"a".repeat(64)}\n` },
    { operation: "rm", code: 1 },
    { operation: "ps" },
  ]);

  const recorded = await current.record();

  expect(recorded).toMatchObject({
    value: {
      status: "active",
      blocker: { code: "cleanup-unconfirmed" },
      cleanupReconciliation: { confirmed: false },
    },
    lease: { live: true },
  });
  expect(current.fire).not.toHaveBeenCalled();
  expect(existsSync(current.candidate)).toBe(true);
});

test("confirms cleanup but retains native ownership and views when the reader is unavailable", async () => {
  const current = fixture();
  current.raw.mockResolvedValue({ code: 1, json: null });
  current.ledger["executor-cleanup"] = {
    cleanup: {
      runId,
      assignment,
      issue: 12,
      step: "oracle",
      receipt: { labels },
    },
  };
  docker([{ operation: "ps" }]);

  const recorded = await current.record();

  expect(recorded).toMatchObject({
    value: {
      status: "active",
      nativeFaults: { runId, action: "reconcile", automaticRetry: false },
      cleanupReconciliation: {
        confirmed: true,
        evidence: {
          ok: true,
          cleanupConfirmed: true,
          reusable: true,
          remaining: [],
          labels,
        },
      },
    },
    lease: { live: true },
  });
  expect(current.emit).toHaveBeenCalledWith(
    expect.objectContaining({ outcome: "reconcile" }),
  );
  expect(current.fire).not.toHaveBeenCalled();
  expect(existsSync(current.candidate)).toBe(true);
});

test.each([false, true])(
  "retains a persisted native hold after a fault-free read (compact: %s)",
  async (compact) => {
    const current = fixture();

    const nativeFaults = {
      schema: "core-native-faults/v1",
      runId,
      runStatus: "running",
      action: "reconcile",
      reason: "Previous native effects still require reconciliation",
      faults: [],
      wait: null,
      automaticRetry: false,
      preserveOwnership: true,
      ...(compact && {
        artifact: {
          path: "round/native-fault-state.json",
          sha256: "e".repeat(64),
        },
      }),
    };

    current.document.value.nativeFaults = nativeFaults;

    const recorded = await current.record();

    expect(recorded).toMatchObject({
      value: { status: "active", nativeFaults },
      lease: { live: true },
    });
    expect(current.fire).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(existsSync(current.candidate)).toBe(true);
  },
);

test.each(["unavailable", "malformed", "wrong-run", "malformed-outcomes"])(
  "retains native ownership and views for %s real reader evidence",
  async (mode) => {
    const current = fixture();

    if (mode === "unavailable") {
      current.raw.mockRejectedValue(offlineTransport);
    }

    if (mode === "malformed") {
      current.raw.mockResolvedValue({ code: 0, json: {} });
    }

    if (mode === "wrong-run") {
      current.raw.mockResolvedValue({
        code: 0,
        json: {
          id: "different-run",
          status: "running",
          metadata: {},
          events: [],
        },
      });
    }

    if (mode === "malformed-outcomes") {
      writeFileSync(current.outcomesFile, "null");
    }

    const recorded = await current.record();

    expect(recorded).toMatchObject({
      value: {
        status: "active",
        nativeFaults: { runId, action: "reconcile", automaticRetry: false },
      },
      lease: { live: true },
    });
    expect(nativeFaultRequiresHold(recorded.value.nativeFaults)).toBe(true);
    expect(current.fire).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(existsSync(current.candidate)).toBe(true);
  },
);

test.each([false, true])(
  "actual MCP attempts reach record and all require cleanup proof (%s)",
  async (confirmed) => {
    const current = fixture();
    const contextDirectory = path.join(current.root, "runs", runId);
    mkdirSync(contextDirectory, { recursive: true });
    writeFileSync(
      path.join(contextDirectory, "context.json"),
      JSON.stringify({
        v: 1,
        runId,
        issue: 12,
        assignment,
        artifacts: current.artifacts,
        nodes: {
          review: {
            role: "micaiah",
            check: {
              workspaceRoot: current.root,
              workspaceDirectory: path.dirname(current.candidate),
              workspaceTarget: "/candidate",
              mounts: [],
            },
          },
        },
      }),
    );
    const receipts: unknown[] = [];

    for (let index = 0; index < 2; index++) {
      await runCheck({
        config: {
          root: current.root,
          executor: { docker: "docker", image: `sha256:${"a".repeat(64)}` },
          limits: { heavyCheckSlots: 2 },
        },
        args: { command: ["test"], reason: "fixture" },
        env: {
          WORKFLOW_ID: runId,
          ARCHON_NODE_EXECUTION: JSON.stringify({ runId, path: "review" }),
        },
        execute: async (input: { attempt: string }) => {
          const receipt = {
            status: "failed",
            cleanupConfirmed: false,
            reusable: false,
            labels: { ...labels, "core.archon.attempt": input.attempt },
            stdout: "complete MCP output",
            stderr: "original diagnostic",
          };

          receipts.push(receipt);

          return receipt;
        },
      });
    }

    for (const file of readdirSync(path.join(current.artifacts, "round"))) {
      current.ledger[file.slice(0, -5)] = z
        .looseObject({ cleanup: z.looseObject({}) })
        .parse(
          JSON.parse(
            readFileSync(path.join(current.artifacts, "round", file), "utf-8"),
          ),
        );
    }

    docker([
      { operation: "ps", missing: !confirmed },
      { operation: "ps", missing: !confirmed },
    ]);
    const recorded = await current.record();

    expect(current.fire).toHaveBeenCalledTimes(confirmed ? 1 : 0);
    expect(recorded.lease.live).toBe(!confirmed);
    expect(existsSync(current.candidate)).toBe(!confirmed);

    if (confirmed) {
      return;
    }

    const entry = z.object({ receipt: z.looseObject({}) });

    const cleanup = entry
      .extend({ additionalCleanups: z.array(entry) })
      .parse(recorded.value.cleanup);

    expect([
      cleanup.receipt,
      ...cleanup.additionalCleanups.map((attempt) => attempt.receipt),
    ]).toEqual(expect.arrayContaining(receipts));
  },
);

test.each([false, true])(
  "merges a new uncertain attempt into stored cleanup and proves every attempt (%s)",
  async (proveAll) => {
    const current = fixture();

    const attempt = (id: string) => ({
      step: "mcp:review",
      runId,
      assignment,
      issue: 12,
      error: { name: "CheckCleanupError", message: "uncertain" },
      receipt: {
        status: "failed",
        cleanupConfirmed: false,
        reusable: false,
        labels: { ...labels, "core.archon.attempt": id },
        stdout: `original ${id}`,
      },
    });

    const first = attempt(labels["core.archon.attempt"]);
    const second = attempt("11234567-89ab-4cde-8fab-0123456789ab");
    current.document.value.cleanup = first;
    current.document.value.blocker = {
      code: "cleanup-unconfirmed",
      route: "oracle",
    };
    current.ledger["mcp-cleanup-a"] = { cleanup: first };
    current.ledger["mcp-cleanup-b"] = { cleanup: second };
    docker(
      proveAll
        ? [{ operation: "ps" }, { operation: "ps" }]
        : [{ operation: "ps" }, { operation: "ps", missing: true }],
    );
    const recorded = await current.record();

    expect(spawn).toHaveBeenCalledTimes(2);
    expect(current.fire).toHaveBeenCalledTimes(proveAll ? 1 : 0);
    expect(recorded.lease.live).toBe(!proveAll);
    expect(existsSync(current.candidate)).toBe(!proveAll);

    if (proveAll) {
      return;
    }

    expect(recorded.value.cleanup?.additionalCleanups).toEqual([second]);
  },
);

test.each([null, false, 0, "", [], "invalid"])(
  "retains malformed nested cleanup evidence and ownership (%j)",
  async (malformed) => {
    const current = fixture();

    const attempt = (id: string) => ({
      step: "mcp:review",
      runId,
      assignment,
      issue: 12,
      error: { name: "CheckCleanupError", message: "uncertain" },
      receipt: {
        status: "failed",
        cleanupConfirmed: false,
        reusable: false,
        labels: { ...labels, "core.archon.attempt": id },
        stdout: `original ${id}`,
      },
    });

    const second = attempt("11234567-89ab-4cde-8fab-0123456789ab");

    const retained = {
      ...attempt(labels["core.archon.attempt"]),
      additionalCleanups: [second, malformed],
    };

    current.document.value.cleanup = structuredClone(retained);
    current.document.value.blocker = {
      code: "cleanup-unconfirmed",
      route: "oracle",
    };
    docker([{ operation: "ps" }, { operation: "ps" }]);
    const recorded = await current.record();
    expect(current.fire).not.toHaveBeenCalled();
    expect(recorded.lease.live).toBe(true);
    expect(existsSync(current.candidate)).toBe(true);
    expect(JSON.stringify(recorded.value.cleanup)).toContain(
      JSON.stringify(retained),
    );
  },
);

test.each([
  ["incoming", "labels"],
  ["stored", "labels"],
  ["incoming", "path"],
  ["stored", "path"],
  ["incoming", "bytes"],
  ["stored", "bytes"],
])(
  "retains digest-matching but malformed archive evidence (%s/%s)",
  async (source, invalid) => {
    const current = fixture();

    const receipt = {
      labels,
      status: "failed",
      cleanupConfirmed: false,
      reusable: false,
      stdout: "complete original output",
    };

    const original = {
      step: "mcp:review",
      runId,
      assignment,
      issue: 12,
      receipt,
    };

    const content = Buffer.from(JSON.stringify(receipt, null, 2));
    const file = path.join(current.artifacts, "round", "cleanup-state.json");
    writeFileSync(file, content);
    const { receipt: _receipt, ...identity } = original;

    const reference = {
      ...identity,
      receiptReference: {
        path: invalid === "path" ? "untrusted-relative" : file,
        sha256: createHash("sha256").update(content).digest("hex"),
        bytes: content.byteLength + (invalid === "bytes" ? 1 : 0),
        labels:
          invalid === "labels"
            ? {
                ...labels,
                "core.archon.attempt": "11234567-89ab-4cde-8fab-0123456789ab",
              }
            : labels,
      },
    };

    current.document.value.cleanup =
      source === "stored"
        ? { ...original, additionalCleanups: [reference] }
        : original;
    current.document.value.blocker = {
      code: "cleanup-unconfirmed",
      route: "oracle",
    };

    if (source === "incoming") {
      current.ledger.freeze = { cleanup: reference };
    }

    docker([{ operation: "ps" }, { operation: "ps" }]);
    const recorded = await current.record();
    expect(current.fire).not.toHaveBeenCalled();
    expect(recorded.lease.live).toBe(true);
    expect(existsSync(current.candidate)).toBe(true);
    expect(recorded.value.cleanup?.additionalCleanups).toContainEqual(
      reference,
    );
  },
);

test("confirms both inline and valid archived evidence before advancing", async () => {
  const current = fixture();

  const receipt = {
    labels,
    status: "failed",
    cleanupConfirmed: false,
    reusable: false,
    stdout: "complete original output",
  };

  const original = {
    step: "mcp:review",
    runId,
    assignment,
    issue: 12,
    receipt,
  };

  const content = Buffer.from(JSON.stringify(receipt, null, 2));
  const file = path.join(current.artifacts, "round", "cleanup-state.json");
  writeFileSync(file, content);
  const { receipt: _receipt, ...identity } = original;

  const reference = {
    ...identity,
    receiptReference: {
      path: file,
      sha256: createHash("sha256").update(content).digest("hex"),
      bytes: content.byteLength,
      labels,
    },
  };

  current.document.value.cleanup = original;
  current.ledger.freeze = { cleanup: reference };
  docker([{ operation: "ps" }, { operation: "ps" }]);
  const recorded = await current.record();
  expect(spawn).toHaveBeenCalledTimes(2);
  expect(current.fire).toHaveBeenCalledOnce();
  expect(recorded.lease.live).toBe(false);
  expect(existsSync(current.candidate)).toBe(false);
});

test.each(["labels", "path", "bytes"])(
  "keeps an oversized cleanup held when its inline receipt conflicts with its own reference (%s)",
  async (invalid) => {
    const current = fixture();

    const receipt = {
      labels,
      status: "failed",
      cleanupConfirmed: false,
      reusable: false,
      stdout: "x".repeat(70_000),
    };

    const content = Buffer.from(JSON.stringify(receipt, null, 2));

    const conflicting = {
      path:
        invalid === "path"
          ? "untrusted-relative"
          : path.join(current.artifacts, "round", "cleanup-state.json"),
      sha256: createHash("sha256").update(content).digest("hex"),
      bytes: content.byteLength + (invalid === "bytes" ? 1 : 0),
      labels:
        invalid === "labels"
          ? {
              ...labels,
              "core.archon.attempt": "11234567-89ab-4cde-8fab-0123456789ab",
            }
          : labels,
    };

    current.ledger.freeze = {
      cleanup: {
        step: "freeze",
        runId,
        assignment,
        issue: 12,
        receipt,
        receiptReference: conflicting,
      },
    };
    // Only the inline attempt can be proven; nothing vouches for the reference.
    docker([{ operation: "ps" }, { operation: "ps" }]);

    const recorded = await current.record();

    expect(current.fire).not.toHaveBeenCalled();
    expect(recorded.lease.live).toBe(true);
    expect(existsSync(current.candidate)).toBe(true);
    expect(recorded.value.cleanupReconciliation?.confirmed).not.toBe(true);
    expect(JSON.stringify(recorded.value.cleanup)).toContain(
      JSON.stringify(conflicting),
    );
  },
);
