import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createAssignment } from "../../../scripts/archon-factory/pack/.shared/workitem.mjs";

import type * as FileSystem from "node:fs";
import type { Mock } from "vitest";
import type * as Git from "../../../scripts/archon-factory/pack/.shared/git.mjs";

function present<T>(value: T | null): T {
  if (value === null) {
    throw new Error("Expected the fixture to be initialized in beforeEach");
  }

  return value;
}

const state = vi.hoisted(() => ({
  round: null as Round | null,
  document: null as WorkDocument | null,
  github: null as GitHub | null,
  output: null as Output | null,
  guard:
    vi.fn<
      (
        ...args: unknown[]
      ) => Promise<ReturnType<typeof ready> | ReturnType<typeof refused>>
    >(),
  run: vi.fn<
    (...args: unknown[]) => Promise<{
      status: string;
      exitCode?: number;
      cleanupConfirmed?: boolean;
      stdout: string;
      stderr: string;
    }>
  >(),
  publish:
    vi.fn<(...args: unknown[]) => Promise<{ code: number; stderr: string }>>(),
  remoteHead: vi.fn<(...args: unknown[]) => Promise<string>>(),
  behind: false,
  remove: vi.fn<(...args: unknown[]) => void>(),
  events: [] as string[],
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The publisher removes and recreates .husky/_ before pushing. Observe every removal so a refused storage probe cannot rewrite the candidate hooks.
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof FileSystem>()),
  lstatSync: () => ({ isSymbolicLink: () => false, isDirectory: () => true }),
  rmSync: (...args: unknown[]) => state.remove(...args),
  mkdirSync: vi.fn(),
  writeFileSync: vi.fn(),
}));

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/storage-policy.mjs",
  () => ({
    checkFactoryStorage: (...args: unknown[]) => state.guard(...args),
  }),
);

vi.mock("../../../scripts/archon-factory/pack/.shared/round.mjs", () => ({
  openRound: () => state.round,
  input: () => null,
  policyRevision: () => ({ policyRevision: "c".repeat(64) }),
  workItem: async () => structuredClone(state.document),
  writeWorkItem: async (_round: unknown, plan: { value: Candidate }) => {
    state.events.push(
      `checkpoint:${plan.value.pr?.mergeRequest?.status ?? "other"}`,
    );
    const document = present(state.document);

    state.document = {
      ...document,
      value: plan.value,
      revision: document.revision + 1,
    };
  },
  runInIssueRepo: (...args: unknown[]) => state.run(...args),
  emit: (output: Output) => {
    state.output = output;
  },
}));

vi.mock("../../../scripts/archon-factory/pack/.shared/github.mjs", () => ({
  createGitHub: () => state.github,
  githubToken: async () => "fixture-token",
}));

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/git.mjs",
  async (original) => ({
    ...(await original<typeof Git>()),
    revParse: async () => "b".repeat(40),
    publishFromOutbox: (...args: unknown[]) => state.publish(...args),
    remoteHead: (...args: unknown[]) => state.remoteHead(...args),
  }),
);

type MergeRequest = { head: string; status: string };

type Candidate = Omit<ReturnType<typeof createAssignment>, "pr"> & {
  pr: { number: number; head: string; mergeRequest?: MergeRequest } | null;
};

type WorkDocument = {
  revision: number;
  lease: { runId: string };
  value: Candidate;
};

type GitHub = Record<
  | "pull"
  | "reviewThreads"
  | "reviews"
  | "issueComments"
  | "checkRuns"
  | "statuses"
  | "branchProtection"
  | "branchRules"
  | "merge"
  | "compare"
  | "issue"
  | "closeIssue",
  Mock
>;

type Round = {
  issue: number;
  runId: string;
  artifacts: string;
  paths: { root: string };
  where: { root: string; repo: string; outbox: string };
  config: {
    root: string;
    repository: {
      slug: string;
      targetBranch: string;
      remote: string;
      mergeMethod: string;
    };
    github: { executable: string; configDir: string };
  };
  limits: { admittedIssues?: number };
  now: () => string;
  git: { ok: Mock; git: Mock };
  ledger: { read: () => object; write: Mock };
  archon: { get: Mock; put: Mock };
};

type Output = { verdict: string; reason?: string };

const HEAD = "a".repeat(40);
const EXIT = new Error("readiness fixture exited");
const WRITER = new Error("base writer reached");

const refused = (code = "STORAGE_PROBE_FAILED") => ({
  ok: false,
  code,
  role: "effective-artifacts",
  targetIndex: 16,
});

const ready = () => ({ ok: true, code: "STORAGE_READY" });

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  state.events = [];
  state.output = null;
  state.guard.mockImplementation(async () => {
    state.events.push("storage");

    return ready();
  });
  state.run.mockImplementation(async () => {
    state.events.push("pre-push");

    return {
      status: "passed",
      exitCode: 0,
      cleanupConfirmed: true,
      stdout: "core-factory: pre-push hook passed\n==> PASS ci:preflight",
      stderr: "",
    };
  });
  state.publish.mockImplementation(async () => {
    state.events.push("host-push");

    return { code: 0, stderr: "" };
  });
  state.remoteHead.mockResolvedValue(HEAD);
  state.behind = false;

  const value = createAssignment({
    issue: 12,
    assignmentId: "a12",
    owner: "fixture",
    profileDigest: "a".repeat(64),
    scopeRevision: "b".repeat(64),
    policyRevision: "c".repeat(64),
    endState: "MERGED",
    now: "2026-11-12T00:00:00Z",
  });

  const candidate = Object.assign(value, {
    status: "active",
    run: { id: "round-12" },
    head: HEAD,
    base: "b".repeat(40),
    branch: "factory/12-fixture",
    acceptance: { revision: "storage-review" },
    reviews: {
      micaiah: {
        candidate: HEAD,
        decision: "CLEAR",
        acceptance: "storage-review",
      },
      luke: {
        candidate: HEAD,
        decision: "CLEAR",
        acceptance: "storage-review",
      },
    },
    final: {
      candidate: HEAD,
      decision: "PASS",
      taskStatus: "DONE",
      acceptanceRevision: "storage-review",
    },
    pr: { number: 99, head: HEAD },
  });

  state.document = {
    revision: 1,
    lease: { runId: "round-12" },
    value: candidate,
  };

  const pr = {
    title: "Fixture",
    state: "open",
    head: { sha: HEAD, ref: "factory/12-fixture" },
    base: { ref: "develop" },
    merged: false,
    mergeable: true,
    mergeable_state: "clean",
  };

  state.github = {
    pull: vi.fn(async () =>
      structuredClone({
        ...pr,
        mergeable_state: state.behind ? "behind" : pr.mergeable_state,
      }),
    ),
    reviewThreads: vi.fn(async () => []),
    reviews: vi.fn(async () => []),
    issueComments: vi.fn(async () => []),
    checkRuns: vi.fn(async () => []),
    statuses: vi.fn(async () => ({ statuses: [] })),
    branchProtection: vi.fn(async () =>
      state.behind
        ? {
            required_status_checks: {
              strict: true,
              checks: [{ context: "CI" }],
            },
          }
        : null,
    ),
    branchRules: vi.fn(async () => []),
    merge: vi.fn(async () => {
      state.events.push("github-merge");
      pr.merged = true;
      Object.assign(pr, {
        merge_commit_sha: "d".repeat(40),
        merged_at: "2026-11-12T00:00:01Z",
      });

      return { merged: true, sha: "d".repeat(40) };
    }),
    compare: vi.fn(async () => ({ status: "ahead" })),
    issue: vi.fn(async () => ({ state: "closed" })),
    closeIssue: vi.fn(),
  };
  state.round = {
    issue: 12,
    runId: "round-12",
    artifacts: "/external/artifacts/round-12",
    paths: { root: "/factory" },
    where: {
      root: "/checkouts/12",
      repo: "/checkouts/12/repo",
      outbox: "/checkouts/12/outbox.git",
    },
    config: {
      root: "/factory",
      repository: {
        slug: "fixture/core",
        targetBranch: "develop",
        remote: "fixture-remote",
        mergeMethod: "merge",
      },
      github: { executable: "/usr/bin/gh", configDir: "/no-auth" },
    },
    limits: {},
    now: () => "2026-11-12T00:00:00Z",
    git: { ok: vi.fn(), git: vi.fn() },
    ledger: { read: () => ({}), write: vi.fn() },
    archon: {
      get: vi.fn(async (name: string) => {
        if (name === "core/factory") {
          return { revision: 1, value: { mode: "run", mergeHold: false } };
        }

        if (name === "core/scope") {
          return { revision: 1, value: { issues: [12], endState: "MERGED" } };
        }

        return { revision: 1, value: {} };
      }),
      put: vi.fn(async () => ({ revision: 2 })),
    },
  };
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw EXIT;
  });
});

afterEach(() => vi.restoreAllMocks());

const publish = async (branch = "factory/12-fixture") => {
  const { publishCandidate } =
    await import("../../../scripts/archon-factory/pack/.shared/publication.mjs");

  return await publishCandidate(present(state.round), {
    branch,
    candidate: HEAD,
  });
};

const readiness = () =>
  import("../../../scripts/archon-factory/pack/deliver/scripts/readiness.ts");

describe("fresh storage on the actual publication caller", () => {
  it.each([
    "STORAGE_POLICY_MISSING",
    "STORAGE_INODES_LOW",
    "STORAGE_PROBE_FAILED",
    "STORAGE_PROBE_MISMATCH",
  ])("refuses %s before hook rewrites, checks or host push", async (code) => {
    state.guard.mockResolvedValue(refused(code));
    await expect(publish()).resolves.toMatchObject({
      ok: false,
      blocked: { code },
    });
    expect(state.remove).not.toHaveBeenCalled();
    expect(state.run).not.toHaveBeenCalled();
    expect(state.publish).not.toHaveBeenCalled();
  });

  it("checks again after the potentially long pre-push gate and before host publication", async () => {
    state.guard
      .mockResolvedValueOnce(ready())
      .mockResolvedValueOnce(refused("STORAGE_BYTES_LOW"));
    await expect(publish()).resolves.toMatchObject({
      ok: false,
      blocked: { code: "STORAGE_BYTES_LOW" },
    });
    expect(state.run).toHaveBeenCalledOnce();
    expect(state.publish).not.toHaveBeenCalled();
    expect(state.guard).toHaveBeenCalledTimes(2);
    expect(state.guard).toHaveBeenLastCalledWith(
      expect.objectContaining({
        config: state.round?.config,
        operation: "publish",
        artifacts: state.round?.artifacts,
        where: state.round?.where,
      }),
    );
  });

  it("keeps hook evidence and target restrictions mandatory despite storage readiness", async () => {
    await expect(publish("develop")).resolves.toMatchObject({
      ok: false,
      blocked: { code: "forbidden-target" },
    });
    expect(state.guard).not.toHaveBeenCalled();
    state.run.mockResolvedValue({
      status: "passed",
      stdout: "no hook evidence",
      stderr: "",
    });
    await expect(publish()).resolves.toMatchObject({
      ok: false,
      blocked: { code: "hooks-unverified" },
    });
    expect(state.publish).not.toHaveBeenCalled();
  });

  it("awaits the final re-probe then performs the existing verified outbox publication", async () => {
    let release: (value: ReturnType<typeof ready>) => void = () => {};

    state.guard.mockResolvedValueOnce(ready()).mockImplementationOnce(
      () =>
        new Promise<ReturnType<typeof ready> | ReturnType<typeof refused>>(
          (resolve) => {
            release = resolve;
          },
        ),
    );
    const running = publish();
    await vi.waitFor(() => expect(state.guard).toHaveBeenCalledTimes(2));
    expect(state.publish).not.toHaveBeenCalled();
    release(ready());
    await expect(running).resolves.toMatchObject({
      ok: true,
      hooks: { prePush: true },
    });
    expect(state.publish).toHaveBeenCalledWith(
      expect.objectContaining({ expected: HEAD, branch: "factory/12-fixture" }),
    );
    expect(state.remoteHead).toHaveBeenCalledOnce();
  });
});

describe("storage immediately before readiness writer effects", () => {
  it("blocks the base-writer command on an inode or persistence refusal", async () => {
    state.behind = true;
    state.guard.mockResolvedValue(refused("STORAGE_INODES_LOW"));
    await expect(readiness()).rejects.toBe(EXIT);
    expect(state.output).toMatchObject({ verdict: "BLOCKED" });
    expect(state.output?.reason).toEqual(
      expect.stringContaining("STORAGE_INODES_LOW"),
    );
    expect(state.run).not.toHaveBeenCalled();
    const writes = present(state.round).ledger.write.mock.calls;

    const storageRefusal = z.tuple([
      z.literal("readiness"),
      z.object({
        storage: z.object({ code: z.literal("STORAGE_INODES_LOW") }),
      }),
    ]);

    expect(writes.some((args) => storageRefusal.safeParse(args).success)).toBe(
      true,
    );
  });

  it("awaits a fresh merge-operation probe immediately before the base writer", async () => {
    state.behind = true;
    state.run.mockRejectedValue(WRITER);
    let release: (value: ReturnType<typeof ready>) => void = () => {};

    state.guard.mockImplementation(
      () =>
        new Promise<ReturnType<typeof ready> | ReturnType<typeof refused>>(
          (resolve) => {
            release = resolve;
          },
        ),
    );
    const running = readiness();
    await vi.waitFor(() => expect(state.guard).toHaveBeenCalledOnce());
    expect(state.run).not.toHaveBeenCalled();
    expect(state.guard).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "merge",
        artifacts: state.round?.artifacts,
        where: state.round?.where,
      }),
    );
    release(ready());
    await expect(running).rejects.toBe(WRITER);
    expect(state.run).toHaveBeenCalledWith(
      state.round,
      expect.objectContaining({
        command: ["git", "merge", "--no-edit", "origin/develop"],
      }),
    );
  });

  it.each([
    "STORAGE_POLICY_MISSING",
    "STORAGE_CAPACITY_INVALID",
    "STORAGE_PROBE_MISMATCH",
  ])("refuses %s inside the final merge lane and releases it", async (code) => {
    state.guard.mockResolvedValue(refused(code));
    await expect(readiness()).rejects.toBe(EXIT);
    expect(state.output).toMatchObject({ verdict: "BLOCKED" });
    expect(state.output?.reason).toEqual(expect.stringContaining(code));
    expect(state.github?.merge).not.toHaveBeenCalled();
    expect(state.round?.archon.put).toHaveBeenLastCalledWith(
      "core/merge-lane",
      expect.anything(),
      expect.objectContaining({ lease: "release" }),
    );
  });

  it("checks storage after recording intent, just before expected-head merge", async () => {
    await expect(readiness()).rejects.toBe(EXIT);
    expect(state.events).toContain("storage");
    expect(state.events.indexOf("storage")).toBeGreaterThan(
      state.events.indexOf("checkpoint:requested"),
    );
    expect(state.events[state.events.indexOf("github-merge") - 1]).toBe(
      "storage",
    );
    expect(state.github?.merge).toHaveBeenCalledWith(
      99,
      expect.objectContaining({ sha: HEAD, method: "merge" }),
    );
    expect(state.output).toMatchObject({ verdict: "MERGED" });
  });

  it("does not bypass a changed readiness decision", async () => {
    present(state.github)
      .branchProtection.mockResolvedValueOnce(null)
      .mockResolvedValue({
        required_status_checks: { checks: [{ context: "CI" }] },
      });
    await expect(readiness()).rejects.toBe(EXIT);
    expect(state.output).toMatchObject({ verdict: "WAIT" });
    expect(state.output?.reason).toContain(
      "Re-check before merge: check CI missing",
    );
    expect(state.guard).not.toHaveBeenCalled();
    expect(state.github?.merge).not.toHaveBeenCalled();
  });

  it.each(["requested", "unknown", "confirmed"])(
    "does not bypass a prior %s merge request",
    async (status) => {
      present(present(state.document).value.pr).mergeRequest = {
        head: HEAD,
        status,
      };
      await expect(readiness()).rejects.toBe(EXIT);
      expect(state.output).toMatchObject({ verdict: "BLOCKED" });
      expect(state.output?.reason).toEqual(
        expect.stringContaining("reconciliation"),
      );
      expect(state.guard).not.toHaveBeenCalled();
      expect(state.github?.merge).not.toHaveBeenCalled();
      expect(state.round?.archon.put).toHaveBeenLastCalledWith(
        "core/merge-lane",
        expect.anything(),
        expect.objectContaining({ lease: "release" }),
      );
    },
  );
});
