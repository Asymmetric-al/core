import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createAssignment } from "../../../scripts/archon-factory/pack/.shared/workitem.mjs";

import type * as FileSystem from "node:fs";
import type { Mock } from "vitest";
import type * as ChildProcesses from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { replayCommand } from "./archon-admission-fixture";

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
  outbox: vi.fn<(action: string, name: string) => void>(),
  events: [] as string[],
}));

const unexpected: string[] = [];
let spawn: ReturnType<typeof replayCommand>;
let root: string;

function hookChange(action: string, file: FileSystem.PathOrFileDescriptor) {
  const { repo, outbox } = present(state.round).where;
  const hooks = `${repo}/.husky/_`;
  const target = String(file);

  if (
    (action === "write" &&
      [".gitignore", "pre-commit", "pre-push"].some(
        (name) => target === `${hooks}/${name}`,
      )) ||
    (action !== "write" && target === hooks)
  ) {
    return true;
  }

  const name = path.posix.relative(outbox, target);

  if (
    (action === "remove" &&
      [
        "config.worktree",
        "commondir",
        "gitdir",
        "worktrees",
        "info/attributes",
        "objects/info/http-alternates",
        "hooks",
        "objects/info/alternates",
        "config",
      ].includes(name)) ||
    (action === "mkdir" && name === "hooks") ||
    (action === "write" && name === "config")
  ) {
    state.outbox(action, name);

    return false;
  }

  unexpected.push(`${action} ${target}`);
  throw new Error("Unexpected publication filesystem request");
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The publisher removes and recreates .husky/_ before pushing. Observe every removal so a refused storage probe cannot rewrite the candidate hooks.
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof FileSystem>();

  return {
    ...fs,
    rmSync(...args: Parameters<typeof fs.rmSync>) {
      state.remove(...args);

      if (hookChange("remove", args[0])) {
        fs.rmSync(...args);
      }
    },
    mkdirSync(...args: Parameters<typeof fs.mkdirSync>) {
      if (hookChange("mkdir", args[0])) {
        fs.mkdirSync(...args);
      }
    },
    writeFileSync(...args: Parameters<typeof fs.writeFileSync>) {
      if (hookChange("write", args[0])) {
        fs.writeFileSync(...args);
      }
    },
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Readiness requests the gh token before its first GitHub fetch and accepts no injected runner. Replay that command and reject every other spawn.
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof ChildProcesses>()),
  spawn: (file: string, args: string[], options: ChildProcesses.SpawnOptions) =>
    spawn(file, args, options),
}));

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
  paths: { root: string; issues: string; mirror: string; control: string };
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
  materials: () => string;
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

const githubQuery = z.object({
  query: z.string().regex(/reviewThreads\(/),
  variables: z.object({
    owner: z.literal("fixture"),
    name: z.literal("core"),
    number: z.literal(99),
    cursor: z.null(),
  }),
});

const mergeBody = z
  .object({
    sha: z.string(),
    merge_method: z.string(),
    commit_title: z.string(),
  })
  .strict();

async function reply(url: string, init: RequestInit) {
  const api = "https://api.github.com/repos/fixture/core/";
  const github = present(state.github);

  if (
    new Headers(init.headers).get("authorization") !== "Bearer fixture-token"
  ) {
    throw new Error("Unexpected GitHub authorization");
  }

  if (url === "https://api.github.com/graphql" && init.method === "POST") {
    const query = githubQuery.parse(JSON.parse(z.string().parse(init.body)));

    return Response.json({
      data: {
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: z
                .array(z.unknown())
                .parse(await github.reviewThreads(query.variables.number)),
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        },
      },
    });
  }

  if (url === `${api}pulls/99/merge` && init.method === "PUT") {
    const body = mergeBody.parse(JSON.parse(z.string().parse(init.body)));

    return Response.json(
      await github.merge(99, {
        sha: body.sha,
        method: body.merge_method,
        title: body.commit_title,
      }),
    );
  }

  if (init.method === "GET" && url.startsWith(api)) {
    const route = url.slice(api.length);

    switch (route) {
      case "pulls/99": {
        return Response.json(await github.pull(99));
      }

      case "pulls/99/reviews?per_page=100": {
        return Response.json(await github.reviews(99));
      }

      case "issues/99/comments?per_page=100": {
        return Response.json(await github.issueComments(99));
      }

      case `commits/${HEAD}/check-runs?filter=latest&per_page=100`: {
        return Response.json({
          check_runs: z.array(z.unknown()).parse(await github.checkRuns(HEAD)),
        });
      }

      case `commits/${HEAD}/status`: {
        return Response.json(await github.statuses(HEAD));
      }

      case "branches/develop/protection": {
        return Response.json(await github.branchProtection("develop"));
      }

      case "rules/branches/develop?per_page=100": {
        return Response.json(await github.branchRules("develop"));
      }

      case `compare/${"d".repeat(40)}...develop`: {
        return Response.json(await github.compare("d".repeat(40), "develop"));
      }

      case "issues/12": {
        return Response.json(await github.issue(12));
      }

      default: {
        break;
      }
    }
  }

  throw new Error("Unexpected readiness request");
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  state.events = [];
  unexpected.length = 0;
  root = (await mkdtemp(path.join(tmpdir(), "archon-publication-")))
    .split(path.sep)
    .join("/");

  const control = path.posix.join(root, "control");
  await mkdir(path.posix.join(control, ".archon"), { recursive: true });
  await writeFile(
    path.posix.join(control, ".archon", "core-factory-release.json"),
    JSON.stringify({ policyRevision: "c".repeat(64) }),
  );
  const issues = path.posix.join(root, "issues");
  const mirror = path.posix.join(root, "mirror.git");
  const checkout = path.posix.join(issues, "12");
  const repo = path.posix.join(checkout, "repo");
  const outbox = path.posix.join(checkout, "outbox.git");

  await mkdir(outbox, { recursive: true });
  await mkdir(path.posix.join(repo, ".husky"), { recursive: true });
  await writeFile(
    path.posix.join(checkout, "git-trust.json"),
    JSON.stringify({
      v: 1,
      repoConfig: "",
      alternates: "",
      outboxConfig: "[core]\n bare = true\n",
    }),
  );
  spawn = replayCommand(unexpected, async (file, args, options) => {
    if (
      file === "/fixture/bin/gh" &&
      args.join(" ") === "auth token --hostname github.com" &&
      options.env?.GH_CONFIG_DIR === "/no-auth"
    ) {
      return { code: 0, stdout: "fixture-token" };
    }

    return null;
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    try {
      return await reply(url, init);
    } catch {
      unexpected.push(`${init.method} ${url}`);

      return new Response(null, { status: 400 });
    }
  });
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
    by: undefined,
    lane: undefined,
    reason: undefined,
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
    paths: { root, issues, mirror, control },
    materials: () => {
      throw new Error("Unexpected material read");
    },
    where: {
      root: checkout,
      repo,
      outbox,
    },
    config: {
      root,
      repository: {
        slug: "fixture/core",
        targetBranch: "develop",
        remote: "fixture-remote",
        mergeMethod: "merge",
      },
      github: { executable: "/fixture/bin/gh", configDir: "/no-auth" },
    },
    limits: {},
    now: () => "2026-11-12T00:00:00Z",
    git: {
      ok: vi.fn(
        async (args: string[], options?: { cwd?: string; gitDir?: string }) => {
          const command = args.join(" ");

          if (
            command === "rev-parse --verify --quiet origin/develop^{commit}" &&
            options?.cwd === repo
          ) {
            return "b".repeat(40);
          }

          if (
            command ===
              "rev-parse --verify refs/heads/factory/12-fixture^{commit}" &&
            options?.gitDir === outbox
          ) {
            return HEAD;
          }

          if (
            command ===
              `fetch --no-tags ${outbox} +refs/heads/factory/12-fixture:refs/factory/12/published` &&
            options?.gitDir === mirror
          ) {
            return "";
          }

          if (
            command ===
              "rev-parse --verify --quiet refs/factory/12/published^{commit}" &&
            options?.gitDir === mirror
          ) {
            return HEAD;
          }

          if (
            command ===
            "ls-remote --heads fixture-remote refs/heads/factory/12-fixture"
          ) {
            return `${await state.remoteHead(args)}\trefs/heads/factory/12-fixture`;
          }

          unexpected.push(command);
          throw new Error("Unexpected publication read");
        },
      ),
      git: vi.fn(async (args: string[], options: { gitDir: string }) => {
        const command = args.join(" ");

        if (
          command !==
            `-c credential.helper=!/fixture/bin/gh auth git-credential push --porcelain fixture-remote ${HEAD}:refs/heads/factory/12-fixture` ||
          options.gitDir !== mirror
        ) {
          unexpected.push(command);
          throw new Error("Unexpected publication command");
        }

        return await state.publish(args, options);
      }),
    },
    ledger: { read: () => ({}), write: vi.fn() },
    archon: {
      get: vi.fn(async (name: string) => {
        if (name === "core/issues/12") {
          return structuredClone(present(state.document));
        }

        if (name === "core/factory") {
          return { revision: 1, value: { mode: "run", mergeHold: false } };
        }

        if (name === "core/scope") {
          return { revision: 1, value: { issues: [12], endState: "MERGED" } };
        }

        return { revision: 1, value: {} };
      }),
      put: vi.fn(
        async (
          name: string,
          next: Candidate | { issue: number | null; pr: number | null },
          options: { ifRevision: number; lease?: string },
        ) => {
          if (name === "core/issues/12") {
            const document = present(state.document);

            if (
              !("assignment" in next) ||
              options.ifRevision !== document.revision ||
              options.lease !== undefined
            ) {
              throw new Error(
                "Expected an issue checkpoint at the current revision without changing the lease",
              );
            }

            state.events.push(
              `checkpoint:${next.pr?.mergeRequest?.status ?? "other"}`,
            );
            state.document = {
              ...document,
              value: structuredClone(next),
              revision: document.revision + 1,
            };

            return { revision: state.document.revision };
          }

          if (name !== "core/merge-lane") {
            throw new Error("Unexpected state write");
          }

          state.events.push(`lane:${options.lease}`);

          return { revision: 2 };
        },
      ),
    },
  };
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw EXIT;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(root, { force: true, recursive: true });

  if (unexpected.length > 0) {
    throw new Error(unexpected.join(", "));
  }
});

const publish = async (branch = "factory/12-fixture") => {
  const { publishCandidate } =
    await import("../../../scripts/archon-factory/pack/.shared/publication.mjs");

  return await publishCandidate(
    present(state.round),
    {
      branch,
      candidate: HEAD,
    },
    { checkStorage: state.guard, run: state.run },
  );
};

async function readiness() {
  const { runReadiness } =
    await import("../../../scripts/archon-factory/pack/deliver/scripts/readiness-operation.ts");

  await runReadiness(present(state.round), null, {
    checkStorage: state.guard,
    run: state.run,
    output: (result: Output) => {
      state.output = result;
    },
  });
}

describe("fresh storage on the actual publication caller", () => {
  it("uses the installed storage policy without taking overrides from the candidate", async () => {
    const { publishCandidate } =
      await import("../../../scripts/archon-factory/pack/.shared/publication.mjs");

    const candidate = {
      branch: "factory/12-fixture",
      candidate: HEAD,
      checkStorage: state.guard,
      run: state.run,
    };

    await expect(
      publishCandidate(present(state.round), candidate),
    ).resolves.toMatchObject({
      ok: false,
      blocked: { code: "STORAGE_POLICY_MISSING" },
    });
    expect(state.guard).not.toHaveBeenCalled();
    expect(state.remove).not.toHaveBeenCalled();
    expect(state.run).not.toHaveBeenCalled();
    expect(state.publish).not.toHaveBeenCalled();
  });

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
    expect(state.guard).toHaveBeenCalledExactlyOnceWith({
      ...present(state.round),
      operation: "publish",
    });
    expect(state.round?.ledger.write).toHaveBeenCalledExactlyOnceWith(
      "publication-storage",
      refused(code),
    );
    expect(state.remove).not.toHaveBeenCalled();
    expect(state.run).not.toHaveBeenCalled();
    expect(state.publish).not.toHaveBeenCalled();
  });

  it("holds all publication effects until the first publish probe completes", async () => {
    const probe = Promise.withResolvers<ReturnType<typeof refused>>();

    state.guard.mockReturnValueOnce(probe.promise);
    const running = publish();
    await vi.waitFor(() => expect(state.guard).toHaveBeenCalledOnce(), {
      timeout: 20_000,
    });
    expect(state.remove).not.toHaveBeenCalled();
    expect(state.run).not.toHaveBeenCalled();
    expect(state.publish).not.toHaveBeenCalled();
    probe.resolve(refused());
    await expect(running).resolves.toMatchObject({
      ok: false,
      blocked: { code: "STORAGE_PROBE_FAILED" },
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
    await vi.waitFor(() => expect(state.guard).toHaveBeenCalledTimes(2), {
      timeout: 20_000,
    });
    expect(state.publish).not.toHaveBeenCalled();
    release(ready());
    await expect(running).resolves.toMatchObject({
      ok: true,
      hooks: { prePush: true },
    });
    expect(state.publish).toHaveBeenCalledWith(
      [
        "-c",
        "credential.helper=!/fixture/bin/gh auth git-credential",
        "push",
        "--porcelain",
        "fixture-remote",
        `${HEAD}:refs/heads/factory/12-fixture`,
      ],
      expect.objectContaining({ gitDir: present(state.round).paths.mirror }),
    );
    expect(state.remoteHead).toHaveBeenCalledExactlyOnceWith([
      "ls-remote",
      "--heads",
      "fixture-remote",
      "refs/heads/factory/12-fixture",
    ]);
    expect(state.outbox).toHaveBeenLastCalledWith("write", "config");
  });
});

describe("storage immediately before readiness writer effects", () => {
  it("uses the real guard by default after taking the lane and recording intent", async () => {
    const { runReadiness } =
      await import("../../../scripts/archon-factory/pack/deliver/scripts/readiness-operation.ts");

    await expect(
      runReadiness(present(state.round), null, {
        output: (result: Output) => {
          state.output = result;
        },
      }),
    ).rejects.toBe(EXIT);
    expect(state.output).toStrictEqual({
      verdict: "BLOCKED",
      reason: "Storage refused: STORAGE_POLICY_MISSING",
    });
    expect(state.events).toStrictEqual([
      "lane:take",
      "checkpoint:requested",
      "checkpoint:refused",
      "lane:release",
    ]);
    expect(state.github?.merge).not.toHaveBeenCalled();
  });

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
    await vi.waitFor(() => expect(state.guard).toHaveBeenCalledOnce(), {
      timeout: 20_000,
    });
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
    expect(state.guard).toHaveBeenCalledExactlyOnceWith({
      ...present(state.round),
      operation: "merge",
    });
    expect(state.events).toStrictEqual([
      "lane:take",
      "checkpoint:requested",
      "checkpoint:refused",
      "lane:release",
    ]);
    expect(state.round?.archon.put).toHaveBeenNthCalledWith(
      1,
      "core/merge-lane",
      {
        v: 1,
        issue: 12,
        pr: 99,
        at: "2026-11-12T00:00:00Z",
      },
      { ifRevision: 1, lease: "take" },
    );
    expect(state.github?.merge).not.toHaveBeenCalled();
    expect(state.round?.archon.put).toHaveBeenLastCalledWith(
      "core/merge-lane",
      expect.anything(),
      expect.objectContaining({ lease: "release" }),
    );
  });

  it("holds the lane with intent recorded while the final merge probe is pending", async () => {
    const probe = Promise.withResolvers<ReturnType<typeof refused>>();

    state.guard.mockReturnValueOnce(probe.promise);
    const running = readiness();
    await vi.waitFor(() => expect(state.guard).toHaveBeenCalledOnce(), {
      timeout: 20_000,
    });
    expect(state.events).toStrictEqual(["lane:take", "checkpoint:requested"]);
    expect(state.document?.value.pr?.mergeRequest).toStrictEqual({
      head: HEAD,
      at: "2026-11-12T00:00:00Z",
      run: "round-12",
      status: "requested",
    });
    expect(state.github?.merge).not.toHaveBeenCalled();
    expect(state.output).toBeNull();
    probe.resolve(refused());
    await expect(running).rejects.toBe(EXIT);
    expect(state.events).toStrictEqual([
      "lane:take",
      "checkpoint:requested",
      "checkpoint:refused",
      "lane:release",
    ]);
    expect(state.github?.merge).not.toHaveBeenCalled();
  });

  it("checks storage after recording intent, just before expected-head merge", async () => {
    await expect(readiness()).rejects.toBe(EXIT);
    expect(state.events).toStrictEqual([
      "lane:take",
      "checkpoint:requested",
      "storage",
      "github-merge",
      "checkpoint:confirmed",
      "checkpoint:confirmed",
      "lane:release",
    ]);
    expect(state.guard).toHaveBeenCalledExactlyOnceWith({
      ...present(state.round),
      operation: "merge",
    });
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
