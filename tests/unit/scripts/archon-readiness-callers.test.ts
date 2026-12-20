import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { factoryConfig } from "./archon-admission-fixture";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createAssignment } from "../../../scripts/archon-factory/pack/.shared/workitem.mjs";
import {
  afterDefinePlan,
  briefAfterDefine,
} from "../../../scripts/archon-factory/pack/deliver/scripts/define-logic.mjs";
import { publicationGate } from "../../../scripts/archon-factory/pack/deliver/scripts/publish-logic.mjs";
import { repairRoute } from "../../../scripts/archon-factory/pack/deliver/scripts/record-logic.mjs";
import { sealReview } from "../../../scripts/archon-factory/pack/deliver/scripts/review-logic.mjs";

import type { Mock } from "vitest";
import { factoryPaths } from "../../../scripts/archon-factory/pack/.shared/config.mjs";
import { runReadiness } from "../../../scripts/archon-factory/pack/deliver/scripts/readiness-operation.ts";
import { runFeedbackFacts } from "../../../scripts/archon-factory/pack/deliver/scripts/feedback-facts-operation.ts";

function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error("Expected the fixture to be initialized");
  }

  return value;
}

type CallerState = {
  round: Round | null;
  document: WorkDocument | null;
  github: GitHub | null;
  dispose: Dispose | null;
  output: Output | null;
};

const state: CallerState = {
  round: null,
  document: null,
  github: null,
  dispose: null,
  output: null,
};

const materialDirs: string[] = [];

const HEAD = "1".repeat(40);
const BASE = "3".repeat(40);
const MERGE = "2".repeat(40);
const BEFORE = "acceptance-before";
const AFTER = "acceptance-corrected";
const EXIT = new Error("script exited");

type MergeRequest = {
  head: string;
  status?: string;
  at?: string;
  run?: string;
  mergeCommit?: string;
};

type PullState = {
  number: number;
  head: string;
  publishedAt: string;
  mergeRequest?: MergeRequest;
  mergedBy?: string;
  mergedAt?: string;
};

type Final = {
  taskStatus: string;
  decision: string;
  candidate: string;
  acceptanceRevision: string;
  carriedFrom?: string;
};

type CandidateValue = Omit<
  ReturnType<typeof createAssignment>,
  | "run"
  | "head"
  | "base"
  | "branch"
  | "brief"
  | "acceptance"
  | "reviews"
  | "final"
  | "pr"
> & {
  run: { id: string; head: string };
  head: string;
  base: string;
  branch: string;
  brief: ReturnType<typeof briefAfterDefine>;
  acceptance: { revision: string; criteria: object[] };
  reviews: ReturnType<typeof reviews>;
  final: Final;
  pr: PullState;
};

type WorkDocument = {
  revision: number;
  lease: { runId: string };
  value: CandidateValue;
};

type LedgerEntry = {
  fingerprint?: string;
  acceptanceRevision?: string;
  blocked?: { code: string; recovery: string };
  repair?: { implementation: string[] };
};

type Disposition = {
  action: string;
  head: string;
  acceptanceRevision?: string;
  lastComment: string;
};

type StoredValue = {
  v?: number;
  dispositions?: { PRRT_1?: Disposition };
  mode?: string;
  mergeHold?: boolean;
  issues?: number[];
  endState?: string;
  issue?: number | null;
};

type StoredDocument = { revision: number; value: StoredValue | null };

type ThreadComment = {
  id: string;
  databaseId?: number;
  author?: { login: string };
  body?: string;
  url?: string;
};

type Thread = {
  id: string;
  isResolved: boolean;
  isOutdated?: boolean;
  comments: { nodes: ThreadComment[] };
  recent?: { nodes: ThreadComment[] };
};

type PullFixture = {
  number: number;
  title: string;
  html_url: string;
  state: string;
  merged: boolean;
  head: { sha: string; ref: string };
  base: { ref: string };
  mergeable: boolean;
  mergeable_state: string;
  node_id?: string;
  merge_commit_sha?: string;
  merged_at?: string;
  merged_by?: { login: string };
};

type GitHub = Record<
  | "rerunFailedJob"
  | "pull"
  | "reviewThreads"
  | "reviews"
  | "issueComments"
  | "checkRuns"
  | "statuses"
  | "branchProtection"
  | "branchRules"
  | "resolveThread"
  | "replyToReviewComment"
  | "comment"
  | "merge"
  | "compare"
  | "issue"
  | "closeIssue",
  Mock
>;

type Round = {
  issue: number;
  assignment: string;
  runId: string;
  paths: ReturnType<typeof factoryPaths>;
  artifacts: string;
  where: { root: string; repo: string; outbox: string };
  config: {
    github: { executable: string; configDir: string };
    repository: { slug: string; targetBranch: string; mergeMethod: string };
  };
  limits: { maxFeedbackRounds: number };
  materials: () => string;
  now: () => string;
  git: { ok: Mock; git: Mock };
  ledger: {
    read: (name: string) => LedgerEntry | null;
    write: (name: string, entry: LedgerEntry) => void;
  };
  archon: { get: Mock; put: Mock };
};

type Dispose = {
  task_status: string;
  items: { id: string; action: string; reason: string; reply?: string }[];
};

type Output = {
  verdict?: string;
  reason?: string;
  merged_by?: string;
  dispose?: string;
  samson_assignment?: string;
};

const entries = new Map<string, LedgerEntry>();
let documents: Map<string, StoredDocument>;
let threads: Thread[];
let pr: PullFixture;

function reviews(revision: string) {
  const raw = {
    task_status: "DONE",
    candidate_sha: HEAD,
    acceptance_revision: revision,
    decision: "CLEAR",
    scope: "Candidate verified",
    findings: [],
    checks_run: [],
    limitations: [],
  };

  const sealed = (name: "micaiah" | "luke") => ({
    ...sealReview(name, raw, {
      candidate: HEAD,
      acceptanceRevision: revision,
    }),
    candidate: HEAD,
    acceptance: revision,
  });

  return { micaiah: sealed("micaiah"), luke: sealed("luke") };
}

beforeEach(() => {
  state.dispose = null;
  state.output = null;
  const materials = mkdtempSync(path.join(tmpdir(), "archon-dispose-"));
  materialDirs.push(materials);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw EXIT;
  });

  const value = createAssignment({
    issue: 7,
    assignmentId: "A-7",
    by: undefined,
    lane: undefined,
    reason: undefined,
    owner: "fixture",
    profileDigest: "a".repeat(64),
    scopeRevision: "b".repeat(64),
    policyRevision: "c".repeat(64),
    endState: "PR_READY",
    now: "2026-11-12T00:00:00Z",
  });

  const candidate = Object.assign(value, {
    status: "active",
    run: { id: "round-1", head: HEAD },
    head: HEAD,
    base: BASE,
    branch: "factory/issue-7",
    brief: {
      summary: "Correct an acceptance criterion",
      repair: null,
      contextFingerprint: "context-1",
    },
    acceptance: { revision: BEFORE, criteria: [] },
    reviews: reviews(BEFORE),
    final: {
      taskStatus: "DONE",
      decision: "PASS",
      candidate: HEAD,
      acceptanceRevision: BEFORE,
    },
    pr: { number: 42, head: HEAD, publishedAt: "2026-11-11T10:00:00Z" },
  });

  state.document = {
    revision: 1,
    lease: { runId: "round-1" },
    value: candidate,
  };
  entries.clear();
  entries.set("context", { fingerprint: "context-1" });
  documents = new Map<string, StoredDocument>([
    [
      "core/issues/7/feedback",
      { revision: 1, value: { v: 1, dispositions: {} } },
    ],
    ["core/factory", { revision: 1, value: { mode: "run", mergeHold: false } }],
    [
      "core/scope",
      { revision: 1, value: { issues: [7], endState: "PR_READY" } },
    ],
    ["core/merge-lane", { revision: 1, value: null }],
  ]);
  threads = [
    {
      id: "PRRT_1",
      isResolved: false,
      isOutdated: false,
      comments: {
        nodes: [
          {
            id: "C1",
            databaseId: 101,
            author: { login: "reviewer" },
            body: "The acceptance criterion is wrong",
            url: "https://example.test/thread/1",
          },
        ],
      },
    },
  ];
  pr = {
    number: 42,
    title: "Candidate",
    html_url: "https://example.test/pr/42",
    state: "open",
    merged: false,
    head: { sha: HEAD, ref: "factory/issue-7" },
    base: { ref: "develop" },
    mergeable: true,
    mergeable_state: "clean",
  };
  state.github = {
    rerunFailedJob: vi.fn(),
    pull: vi.fn(async () => structuredClone(pr)),
    reviewThreads: vi.fn(async () => structuredClone(threads)),
    reviews: vi.fn(async () => []),
    issueComments: vi.fn(async () => []),
    checkRuns: vi.fn(async () => []),
    statuses: vi.fn(async () => ({ sha: HEAD, statuses: [] })),
    branchProtection: vi.fn(async () => null),
    branchRules: vi.fn(async () => []),
    resolveThread: vi.fn(async (id: string) => {
      present(threads.find((thread) => thread.id === id)).isResolved = true;
    }),
    replyToReviewComment: vi.fn(
      async (_number: number, _replyTo: number, body: string) => {
        present(threads[0]).comments.nodes.push({ id: "FACTORY", body });
      },
    ),
    comment: vi.fn(async () => ({})),
    merge: vi.fn(),
    compare: vi.fn(async () => ({ status: "ahead" })),
    issue: vi.fn(async () => ({ state: "closed" })),
    closeIssue: vi.fn(),
  };
  const paths = factoryPaths({ root: materials });
  mkdirSync(path.posix.join(paths.control, ".archon"), { recursive: true });
  writeFileSync(
    path.posix.join(paths.control, ".archon", "core-factory-release.json"),
    JSON.stringify({ policyRevision: "c".repeat(64) }),
  );
  state.round = {
    issue: 7,
    assignment: "A-7",
    runId: "round-1",
    paths,
    artifacts: materials,
    where: { root: materials, repo: "/candidate", outbox: paths.outbox },
    config: {
      github: {
        executable: path.join(materials, "missing-gh"),
        configDir: "/no-auth",
      },
      repository: {
        slug: "fixture/core",
        targetBranch: "develop",
        mergeMethod: "squash",
      },
    },
    limits: { maxFeedbackRounds: 3 },
    materials: () => materials,
    now: () => "2026-11-12T10:00:00Z",
    git: {
      git: vi.fn(() => {
        throw new Error("Unexpected git execution");
      }),
      ok: vi.fn(() => {
        throw new Error("Unexpected git execution");
      }),
    },
    ledger: {
      read: (name: string) => entries.get(name) ?? null,
      write: (name: string, entry: LedgerEntry) => {
        entries.set(name, structuredClone(entry));
      },
    },
    archon: {
      get: vi.fn(async (name: string) =>
        structuredClone(
          name === "core/issues/7"
            ? present(state.document)
            : (documents.get(name) ?? { revision: 0, value: null }),
        ),
      ),
      put: vi.fn(
        async (
          name: string,
          next: StoredValue | CandidateValue | null,
          options: { ifRevision: number; lease?: string },
        ) => {
          if (name === "core/issues/7") {
            const document = present(state.document);

            if (
              !next ||
              !("assignment" in next) ||
              options.ifRevision !== document.revision ||
              options.lease !== undefined
            ) {
              throw new Error(
                "Expected an issue checkpoint at the current revision without changing the lease",
              );
            }

            state.document = {
              ...document,
              value: structuredClone(next),
              revision: document.revision + 1,
            };

            return;
          }

          documents.set(name, {
            revision: (documents.get(name)?.revision ?? 0) + 1,
            value: structuredClone(next),
          });
        },
      ),
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();

  for (const directory of materialDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function runScript(script: "feedback-facts" | "readiness") {
  state.output = null;

  const round = present(state.round);

  const dependencies = {
    tokenFor: async () => "fixture-token",
    client: () => present(state.github),
    output: (result: Output) => {
      state.output = result;
    },
  };

  try {
    await (script === "feedback-facts"
      ? runFeedbackFacts(round, dependencies)
      : runReadiness(round, state.dispose, {
          ...dependencies,
          checkStorage: async () => ({ ok: true, code: "STORAGE_READY" }),
          run: () => {
            throw new Error("Unexpected candidate command");
          },
        }));
  } catch (error) {
    if (error !== EXIT) {
      throw error;
    }
  }

  expect(state.output).not.toBeNull();

  return present<Output>(state.output);
}

function github() {
  return present(state.github);
}

function workDocument() {
  return present(state.document);
}

function stored(name: string) {
  return present(present(documents.get(name)).value);
}

function authorizeMerge() {
  threads = [];
  workDocument().value.assignment.endState = "MERGED";
  stored("core/scope").endState = "MERGED";
}

function mergedPull() {
  Object.assign(pr, {
    merged: true,
    state: "closed",
    merge_commit_sha: MERGE,
    merged_at: "2026-11-12T10:00:00Z",
    merged_by: { login: "human-maintainer" },
  });
}

// The target branch's active rules require a merge queue, and GitHub accepts
// the enqueue (the shape github.merge returns for one).
function requireMergeQueue() {
  pr.node_id = "PR_kwDOnode42";
  github().branchRules.mockResolvedValue([
    { type: "merge_queue", parameters: { merge_method: "MERGE" } },
  ]);
  github().merge.mockResolvedValue({
    queued: true,
    mergeQueueEntry: { id: "MQE_1", state: "QUEUED", position: 1 },
  });
}

describe("readiness callers at local GitHub and Archon boundaries", () => {
  it.each(["throw", "false-response"])(
    "does not claim a later human merge after a known %s refusal (F3)",
    async (refusal) => {
      authorizeMerge();

      if (refusal === "throw") {
        github().merge.mockRejectedValue(
          Object.assign(new Error("Protection refused merge"), {
            outcome: "refused",
          }),
        );
      } else {
        github().merge.mockResolvedValue({
          merged: false,
          message: "Protection refused merge",
        });
      }

      await runScript("feedback-facts");
      await expect(runScript("readiness")).resolves.toMatchObject({
        verdict: "BLOCKED",
      });
      expect(workDocument().value.pr.mergeRequest).toMatchObject({
        head: HEAD,
        status: "refused",
      });
      mergedPull();
      await runScript("feedback-facts");
      await expect(runScript("readiness")).resolves.toMatchObject({
        verdict: "MERGED",
        merged_by: "external",
      });
      expect(workDocument().value.pr.mergedBy).toBe("external");
      expect(github().merge).toHaveBeenCalledOnce();
    },
  );

  it("attributes a positive exact-head/merge-commit receipt to the factory (F3)", async () => {
    authorizeMerge();
    github().merge.mockImplementation(async () => {
      mergedPull();

      return { merged: true, sha: MERGE };
    });
    await runScript("feedback-facts");
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "MERGED",
      merged_by: "factory",
    });
    expect(workDocument().value.pr.mergeRequest).toMatchObject({
      head: HEAD,
      status: "confirmed",
      mergeCommit: MERGE,
    });
    expect(stored("core/merge-lane").issue).toBeNull();
  });

  it.each(["unknown", undefined])(
    "reconciles a lost merge response %s without blind retries or attribution (F3)",
    async (outcome) => {
      authorizeMerge();
      github().merge.mockRejectedValue(
        Object.assign(new Error("Merge response lost"), { outcome }),
      );
      await runScript("feedback-facts");
      await expect(runScript("readiness")).resolves.toMatchObject({
        verdict: "BLOCKED",
      });
      expect(workDocument().value.pr.mergeRequest?.status).toBe("unknown");
      await runScript("feedback-facts");
      await expect(runScript("readiness")).resolves.toMatchObject({
        verdict: "BLOCKED",
      });
      expect(github().merge).toHaveBeenCalledOnce();
      mergedPull();
      await runScript("feedback-facts");
      await expect(runScript("readiness")).resolves.toMatchObject({
        verdict: "MERGED",
        merged_by: "external",
      });
      expect(github().merge).toHaveBeenCalledOnce();
    },
  );

  it("retains a confirmed receipt when its readback fails and closes out next round (F3)", async () => {
    authorizeMerge();
    github().merge.mockImplementation(async () => {
      mergedPull();
      github().pull.mockRejectedValueOnce(
        new Error("Readback temporarily failed"),
      );

      return { merged: true, sha: MERGE };
    });
    await runScript("feedback-facts");
    await expect(runScript("readiness")).rejects.toThrow(
      "Readback temporarily failed",
    );
    expect(workDocument().value.pr.mergeRequest).toMatchObject({
      status: "confirmed",
      mergeCommit: MERGE,
    });
    await runScript("feedback-facts");
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "MERGED",
      merged_by: "factory",
    });
    expect(github().merge).toHaveBeenCalledOnce();
  });

  it.each([undefined, "requested", "unknown", "confirmed"])(
    "does not retry an unresolved %s same-head receipt (F3)",
    async (status) => {
      authorizeMerge();
      workDocument().value.pr.mergeRequest =
        status === "confirmed"
          ? { head: HEAD, status, mergeCommit: MERGE }
          : { head: HEAD, status };
      await runScript("feedback-facts");
      await expect(runScript("readiness")).resolves.toMatchObject({
        verdict: "BLOCKED",
      });
      expect(entries.get("readiness")?.blocked?.code).toBe("merge-unconfirmed");
      expect(github().merge).not.toHaveBeenCalled();
      expect(stored("core/merge-lane").issue).toBeNull();
    },
  );

  it("records the request before calling GitHub and reconciles a lost response already merged (F3)", async () => {
    authorizeMerge();
    github().merge.mockImplementation(async () => {
      expect(workDocument().value.pr.mergeRequest).toMatchObject({
        head: HEAD,
        status: "requested",
      });
      mergedPull();
      throw Object.assign(new Error("Merge response lost"), {
        outcome: "unknown",
      });
    });
    await runScript("feedback-facts");
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "MERGED",
      merged_by: "external",
    });
    expect(workDocument().value.pr.mergeRequest?.status).toBe("unknown");
    expect(github().merge).toHaveBeenCalledOnce();
  });

  it.each([{}, { merged: true }, { merged: true, sha: "short" }])(
    "does not treat a non-confirming response as a receipt %# (F3)",
    async (response) => {
      authorizeMerge();
      github().merge.mockImplementation(async () => {
        mergedPull();

        return response;
      });
      await runScript("feedback-facts");
      await expect(runScript("readiness")).resolves.toMatchObject({
        verdict: "MERGED",
        merged_by: "external",
      });
      expect(workDocument().value.pr.mergeRequest?.status).toBe("unknown");
    },
  );

  it("sends the same direct merge request when no merge queue is required (merge queue)", async () => {
    authorizeMerge();
    github().merge.mockImplementation(async () => {
      mergedPull();

      return { merged: true, sha: MERGE };
    });
    await runScript("feedback-facts");
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "MERGED",
      merged_by: "factory",
    });
    expect(github().merge.mock.calls).toStrictEqual([
      [42, { sha: HEAD, method: "squash", title: "Candidate (#42)" }],
    ]);
  });

  it("enqueues at the reviewed head with the node id and waits, never merged (merge queue)", async () => {
    authorizeMerge();
    requireMergeQueue();
    await runScript("feedback-facts");
    github().pull.mockClear();
    const output = await runScript("readiness");
    expect(output).toStrictEqual({
      verdict: "WAIT",
      reason: `Added to the develop merge queue at ${HEAD.slice(0, 12)}; waiting for GitHub to merge it`,
    });
    expect(github().merge.mock.calls).toStrictEqual([
      [
        42,
        {
          sha: HEAD,
          method: "squash",
          title: "Candidate (#42)",
          mergeQueue: true,
          nodeId: "PR_kwDOnode42",
        },
      ],
    ]);
    expect(workDocument().value.pr.mergeRequest).toStrictEqual({
      head: HEAD,
      at: "2026-11-12T10:00:00Z",
      run: "round-1",
      status: "queued",
    });
    expect(present(entries.get("readiness")).blocked).toBeUndefined();
    expect(workDocument().value.pr.mergedAt).toBeUndefined();
    // Queued is not an unconfirmed merge: no read-back of the merge outcome.
    // Reads: step 1, the step 4 observation and the merge lane's re-check.
    expect(github().pull).toHaveBeenCalledTimes(3);
    expect(stored("core/merge-lane").issue).toBeNull();
  });

  it("keeps waiting on a queued request without enqueuing again (merge queue)", async () => {
    authorizeMerge();
    requireMergeQueue();
    await runScript("feedback-facts");
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "WAIT",
    });
    // Next round: GitHub has not merged it (still queued, or the queue
    // removed it; the pull request looks the same either way).
    await runScript("feedback-facts");
    const output = await runScript("readiness");
    expect(output).toStrictEqual({
      verdict: "WAIT",
      reason: `Still in the develop merge queue at ${HEAD.slice(0, 12)}; if GitHub removed it, a person re-adds it with Merge when ready (a direct merge is refused)`,
    });
    // GitHub refuses a direct merge while the queue is required.
    expect(output.reason).toContain("re-adds it with Merge when ready");
    expect(output.reason).not.toMatch(/or merges it/);
    expect(present(entries.get("readiness")).blocked).toBeUndefined();
    expect(github().merge).toHaveBeenCalledOnce();
    expect(workDocument().value.pr.mergeRequest?.status).toBe("queued");
    expect(stored("core/merge-lane").issue).toBeNull();
  });

  it("blocks an unknown enqueue once with queue recovery, never enqueuing again (merge queue)", async () => {
    authorizeMerge();
    requireMergeQueue();
    // GitHub's answer had no queue entry, or errors not all meaning rejected:
    // the enqueue may or may not have happened.
    github().merge.mockRejectedValue(
      Object.assign(new Error("GraphQL: Something went wrong"), {
        outcome: "unknown",
      }),
    );

    const expectQueueRecovery = () => {
      const { recovery } = present(entries.get("readiness")?.blocked);
      expect(recovery).toContain("develop merge queue page");
      expect(recovery).toContain("leave pr.mergeRequest as it is");
      expect(recovery).toContain("add it with Merge when ready");
      expect(recovery).toContain("only after GitHub reports it merged");
    };

    await runScript("feedback-facts");
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "BLOCKED",
    });
    expect(entries.get("readiness")?.blocked?.code).toBe("merge-unconfirmed");
    expectQueueRecovery();
    expect(workDocument().value.pr.mergeRequest).toMatchObject({
      head: HEAD,
      status: "unknown",
    });
    // A later round on the same open, unmerged pull request stays blocked.
    await runScript("feedback-facts");
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "BLOCKED",
    });
    expect(entries.get("readiness")?.blocked?.code).toBe("merge-unconfirmed");
    expectQueueRecovery();
    expect(github().merge).toHaveBeenCalledOnce();
    expect(workDocument().value.pr.mergeRequest?.status).toBe("unknown");
    expect(stored("core/merge-lane").issue).toBeNull();
  });

  it("closes out a pull request the queue merged through the existing MERGED path (merge queue)", async () => {
    authorizeMerge();
    requireMergeQueue();
    await runScript("feedback-facts");
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "WAIT",
    });
    mergedPull();
    pr.merged_by = { login: "github-merge-queue[bot]" };
    await runScript("feedback-facts");
    // Factory attribution needs a confirmed receipt for the exact merge
    // commit (F3); GitHub's queue made this one, so it is external.
    await expect(runScript("readiness")).resolves.toStrictEqual({
      verdict: "MERGED",
      reason: `Merged as ${MERGE} on develop; issue #7 is closed`,
      merged_by: "external",
    });
    expect(github().merge).toHaveBeenCalledOnce();
    expect(workDocument().value.pr).toMatchObject({
      mergeRequest: { head: HEAD, status: "queued" },
      mergeCommit: MERGE,
      onTarget: true,
      issueClosed: true,
    });
  });

  it("does not attribute a different actual merge commit to a confirmed request (F3)", async () => {
    authorizeMerge();
    github().merge.mockImplementation(async () => {
      mergedPull();
      pr.merge_commit_sha = "4".repeat(40);

      return { merged: true, sha: MERGE };
    });
    await runScript("feedback-facts");
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "MERGED",
      merged_by: "external",
    });
  });

  it.each(["missing", "new-reply", "edited-reply"])(
    "does not apply a disposition after current thread content becomes %s (F2)",
    async (scenario) => {
      await runScript("feedback-facts");
      present(threads[0]).recent = {
        nodes: [
          scenario === "missing"
            ? { id: "C51" }
            : {
                id: scenario === "edited-reply" ? "C1" : "C51",
                body: "Fresh safety objection Samson has not read",
              },
        ],
      };
      state.dispose = {
        task_status: "DONE",
        items: [
          {
            id: "PRRT_1",
            action: "rebut",
            reason: "Judged earlier content",
            reply: "Earlier evidence",
          },
        ],
      };
      const output = await runScript("readiness");
      expect(output.verdict).toBe(scenario === "missing" ? "BLOCKED" : "WAIT");
      expect(github().resolveThread).not.toHaveBeenCalled();
      expect(github().replyToReviewComment).not.toHaveBeenCalled();
      expect(stored("core/issues/7/feedback").dispositions).toEqual({});
    },
  );

  it("carries the exact current reply into the implementation repair, not old context (F2)", async () => {
    present(present(threads[0]).comments.nodes[0]).body =
      "Obsolete allegation ".repeat(400);

    const current =
      "Fix the current tenant authorization bypass, not the earlier resolved claim.";

    present(threads[0]).recent = {
      nodes: [{ id: "C51", author: { login: "reviewer" }, body: current }],
    };
    await runScript("feedback-facts");
    state.dispose = {
      task_status: "DONE",
      items: [
        {
          id: "PRRT_1",
          action: "fix-implementation",
          reason: "Confirmed defect",
        },
      ],
    };
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "REPAIR",
    });
    expect(entries.get("readiness")?.repair?.implementation[0]).toContain(
      current,
    );
    expect(entries.get("readiness")?.repair?.implementation[0]).not.toContain(
      "Obsolete allegation",
    );
  });

  it("blocks a factory-only page gap instead of reusing an older disposition (F2)", async () => {
    present(threads[0]).comments.nodes = Array.from(
      { length: 50 },
      (_, index) => ({
        id: `C${index + 1}`,
        body: "Old context",
      }),
    );
    present(threads[0]).recent = {
      nodes: Array.from({ length: 20 }, (_, index) => ({
        id: `C${index + 80}`,
        body: "Factory response <!-- core-factory -->",
      })),
    };
    stored("core/issues/7/feedback").dispositions = {
      PRRT_1: { action: "rebut", head: HEAD, lastComment: "C50" },
    };
    await expect(runScript("feedback-facts")).resolves.toMatchObject({
      dispose: "no",
      samson_assignment: "",
    });
    expect(entries.get("feedback-facts")).toMatchObject({
      blocked: { code: "feedback-content-unavailable" },
    });
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "BLOCKED",
    });
    expect(github().resolveThread).not.toHaveBeenCalled();
    expect(github().merge).not.toHaveBeenCalled();
  });

  it("sends the exact page-51 reply to Samson and records only that current identity (F2)", async () => {
    const body = `CURRENT-BEGIN ${"authorization detail ".repeat(320)} CURRENT-END`;
    present(threads[0]).comments.nodes = Array.from(
      { length: 50 },
      (_, index) => ({
        id: `C${index + 1}`,
        databaseId: index + 1,
        body: "obsolete suspicion ".repeat(500),
      }),
    );
    present(threads[0]).recent = {
      nodes: [{ id: "C51", databaseId: 51, body }],
    };
    const output = await runScript("feedback-facts");
    expect(output.dispose).toBe("yes");
    expect(output.samson_assignment).toContain(body);
    expect(output.samson_assignment).toContain("CURRENT-END");
    state.dispose = {
      task_status: "DONE",
      items: [
        {
          id: "PRRT_1",
          action: "rebut",
          reason: "Investigated the current reply",
          reply: "Current evidence",
        },
      ],
    };
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "WAIT",
    });
    expect(
      stored("core/issues/7/feedback").dispositions?.PRRT_1?.lastComment,
    ).toBe("C51");
    expect(github().resolveThread).toHaveBeenCalledOnce();
  });

  it("preserves every current reply when the combined surrounding context must be dropped (F2)", async () => {
    threads = Array.from({ length: 12 }, (_, index) => ({
      id: `T${index}`,
      isResolved: false,
      comments: {
        nodes: [
          { id: `old-${index}`, body: "old ".repeat(2000) },
          {
            id: `new-${index}`,
            body: `EXACT-CURRENT-${index} ${"detail ".repeat(200)}`,
          },
        ],
      },
    }));
    const output = await runScript("feedback-facts");
    expect(output.dispose).toBe("yes");

    for (const live of threads) {
      expect(output.samson_assignment).toContain(live.comments.nodes[1]?.body);
    }

    expect(output.samson_assignment).not.toContain(
      "characters omitted; read the full file",
    );
  });

  it.each(["missing", "oversized"])(
    "blocks %s current feedback rather than certifying unread content (F2)",
    async (scenario) => {
      present(threads[0]).recent = {
        nodes: [
          scenario === "oversized"
            ? { id: "C51", body: "Exact reply ".repeat(5000) }
            : { id: "C51" },
        ],
      };
      present(stored("core/issues/7/feedback").dispositions).PRRT_1 = {
        action: "rebut",
        head: HEAD,
        lastComment: "C51",
      };

      if (scenario === "oversized") {
        stored("core/issues/7/feedback").dispositions = {};
      }

      const output = await runScript("feedback-facts");
      expect(output).toMatchObject({ dispose: "no", samson_assignment: "" });
      expect(entries.get("feedback-facts")?.blocked?.code).toBe(
        scenario === "missing"
          ? "feedback-content-unavailable"
          : "feedback-context-limit",
      );
      state.dispose = {
        task_status: "DONE",
        items: [{ id: "PRRT_1", action: "rebut", reason: "Unread", reply: "" }],
      };
      await expect(runScript("readiness")).resolves.toMatchObject({
        verdict: "BLOCKED",
      });
      expect(github().resolveThread).not.toHaveBeenCalled();
      expect(github().replyToReviewComment).not.toHaveBeenCalled();
    },
  );

  it.each([
    "same-revision",
    "stale-micaiah",
    "stale-luke",
    "incomplete-final",
    "missing-original",
    "unchanged-implementation",
    "carried-implementation",
  ])(
    "leaves %s feedback unresolved at the caller boundary (F1)",
    async (scenario) => {
      const value = workDocument().value;
      value.acceptance.revision = AFTER;
      value.reviews = reviews(AFTER);
      value.final.acceptanceRevision = AFTER;

      const disposition: Disposition = {
        action: "fix-acceptance",
        head: HEAD,
        acceptanceRevision: BEFORE,
        lastComment: "C1",
      };

      if (scenario === "same-revision") {
        disposition.acceptanceRevision = AFTER;
      }

      if (scenario === "stale-micaiah") {
        value.reviews.micaiah.acceptance = BEFORE;
      }

      if (scenario === "stale-luke") {
        value.reviews.luke.acceptance = BEFORE;
      }

      if (scenario === "incomplete-final") {
        value.final.taskStatus = "BLOCKED";
      }

      if (scenario === "missing-original") {
        delete disposition.acceptanceRevision;
      }

      if (scenario === "unchanged-implementation") {
        disposition.action = "fix-implementation";
      }

      if (scenario === "carried-implementation") {
        disposition.action = "fix-implementation";
        disposition.head = BASE;
        value.final.carriedFrom = BASE;
      }

      present(stored("core/issues/7/feedback").dispositions).PRRT_1 =
        disposition;
      await runScript("feedback-facts");
      const output = await runScript("readiness");
      expect(["REPAIR", "BLOCKED"]).toContain(output.verdict);
      expect(github().resolveThread).not.toHaveBeenCalled();
      expect(github().merge).not.toHaveBeenCalled();
    },
  );

  it("completes feedback -> oracle -> same-head review -> resolution -> PR_READY (F1)", async () => {
    await expect(runScript("feedback-facts")).resolves.toMatchObject({
      dispose: "yes",
    });
    expect(entries.get("feedback-facts")?.acceptanceRevision).toBe(BEFORE);
    state.dispose = {
      task_status: "DONE",
      items: [
        {
          id: "PRRT_1",
          action: "fix-acceptance",
          reason: "Oracle criterion was incorrect",
        },
      ],
    };
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "REPAIR",
    });

    const disposition = stored("core/issues/7/feedback").dispositions?.PRRT_1;

    expect(disposition).toMatchObject({
      head: HEAD,
      acceptanceRevision: BEFORE,
    });
    expect(repairRoute(entries.get("readiness")?.repair)).toBe("oracle");

    const oracle = afterDefinePlan({
      route: "oracle",
      planned: "yes",
      hasAcceptance: true,
      scopeStopped: false,
      defined: true,
      hasHead: true,
      testsChanged: false,
      implementationRepairs: 0,
    });

    expect(oracle).toMatchObject({ build: false, freeze: false });
    expect(repairRoute(oracle.repair)).toBe("review");
    const value = workDocument().value;
    value.brief = z
      .looseObject({
        summary: z.string(),
        contextFingerprint: z.string(),
        repair: z.unknown(),
      })
      .parse(
        briefAfterDefine({
          ...value.brief,
          repair: entries.get("readiness")?.repair,
        }),
      );
    value.acceptance.revision = AFTER;
    value.reviews = reviews(AFTER);
    value.final = {
      taskStatus: "DONE",
      decision: "PASS",
      candidate: HEAD,
      acceptanceRevision: AFTER,
    };
    expect(publicationGate({ value, candidate: HEAD })).toEqual([]);
    state.dispose = null;
    await expect(runScript("feedback-facts")).resolves.toMatchObject({
      dispose: "no",
    });
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "WAIT",
    });
    expect(github().resolveThread).toHaveBeenCalledWith("PRRT_1");
    expect(stored("core/issues/7/feedback").dispositions?.PRRT_1).toMatchObject(
      {
        fixedAcceptanceRevision: AFTER,
        fixedIn: HEAD,
        status: "fixed",
      },
    );
    await expect(runScript("feedback-facts")).resolves.toMatchObject({
      dispose: "no",
    });
    await expect(runScript("readiness")).resolves.toMatchObject({
      verdict: "PR_READY",
    });
    expect(workDocument().value.head).toBe(HEAD);
    expect(github().merge).not.toHaveBeenCalled();
    expect(state.round?.git.ok).not.toHaveBeenCalled();
  });
});

describe("trusted delivery script entry points", () => {
  it.each(["readiness", "feedback-facts", "freeze"])(
    "executes the %s entry when the runner imports it",
    (script) => {
      const entry = new URL(
        `../../../scripts/archon-factory/pack/deliver/scripts/${script}.ts`,
        import.meta.url,
      );

      const imported = spawnSync(
        "bun",
        ["-e", `await import(${JSON.stringify(entry.href)})`],
        {
          cwd: present(state.round).materials(),
          timeout: 10_000,
          windowsHide: true,
          env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
          encoding: "utf-8",
        },
      );

      expect(imported.status).toBe(1);
      expect(imported.stdout).toBe("");
      expect(imported.stderr).toContain("Not inside a factory run");
    },
  );

  it.each(["readiness", "feedback-facts"])(
    "runs %s with the factory inputs and fails closed outside a run",
    (script) => {
      const entry = fileURLToPath(
        new URL(
          `../../../scripts/archon-factory/pack/deliver/scripts/${script}.ts`,
          import.meta.url,
        ),
      );

      const directory = present(state.round).materials();

      const env = {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
      };

      const options = { cwd: directory, timeout: 10_000, windowsHide: true };

      const outside = spawnSync("bun", [entry], {
        ...options,
        env,
        encoding: "utf-8",
      });

      expect(outside.status).toBe(1);
      expect(outside.stdout).toBe("");
      expect(outside.stderr).toContain("Not inside a factory run");

      const config = factoryConfig(directory);

      const file = path.join(directory, "factory.json");
      writeFileSync(file, JSON.stringify(config));

      const result = spawnSync("bun", [entry], {
        ...options,
        encoding: "utf-8",
        env: {
          ...env,
          CORE_FACTORY_CONFIG: file,
          ARCHON_CLI_COMMAND: JSON.stringify([
            process.execPath,
            "-p",
            "JSON.stringify({name:process.argv[3],value:{pr:null}})",
          ]),
          WORKFLOW_ID: "round-1",
          ARTIFACTS_DIR: config.root,
          INPUTS_ISSUE: "7",
          INPUTS_ASSIGNMENT: "A-7",
          INPUTS_DISPOSE: JSON.stringify({
            output: "untrusted",
            tokenFor: "untrusted",
            client: "untrusted",
            checkStorage: "untrusted",
            run: "untrusted",
          }),
        },
      });

      const blocked = { verdict: "BLOCKED", reason: "No feedback facts" };

      const output =
        script === "readiness"
          ? blocked
          : {
              dispose: "no",
              samson_assignment: "",
              reason: "No PR recorded",
            };

      const ledger =
        script === "readiness"
          ? blocked
          : {
              blocked: {
                code: "no-pr",
                detail: "Feedback round without a published PR",
              },
            };

      expect({
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
      }).toStrictEqual({
        status: 0,
        stdout: `${JSON.stringify(output)}\n`,
        stderr: "",
      });
      expect(
        readFileSync(path.join(directory, "round", `${script}.json`), "utf-8"),
      ).toBe(JSON.stringify(ledger, null, 2));
    },
  );
});
