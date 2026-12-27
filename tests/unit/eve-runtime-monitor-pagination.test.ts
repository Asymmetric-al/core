import { generateKeyPairSync } from "node:crypto";

import {
  createEveEngineeringMonitorDefaults,
  prepareEveEngineeringFinding,
} from "@asym/api/eve/engineering-monitors";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import { collectEveEngineeringMonitorEvidence } from "../../packages/eve-runtime/src/monitors/collect";
import {
  createEveMonitorGithubReader,
  runEveEngineeringMonitorFollowup,
} from "../../packages/eve-runtime/src/monitors/github";
import { processMonitorSample } from "../../packages/eve-runtime/src/monitors/sample";
import { STOPS_DURING_RUN } from "./helpers/eve-governance-stops";
import { governance } from "./packages/api/eve-notification-test-fixture";

import type { EveAuditEventRecord } from "@asym/api/eve/audit";
import type {
  EveEngineeringFinding,
  EveEngineeringMonitorConfig,
} from "@asym/api/eve/engineering-monitors";
import type { EveGovernanceSnapshot } from "@asym/api/eve/governance";
import type { GithubJsonValue } from "../../packages/eve-runtime/src/value-guards";

vi.hoisted(() => {
  vi.stubEnv("EVE_GITHUB_CONNECT_UID", undefined);
});

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});

const now = new Date("2026-07-18T08:30:00.000Z");

const defaults = createEveEngineeringMonitorDefaults({
  now: now.toISOString(),
  policyVersion: 7,
  tenantId: "11111111-1111-4111-8111-111111111111",
}).find((config) => config.type === "protected_area_pull_request");

assert.isDefined(defaults);

const config = { ...defaults, threshold: { maxItems: 1 } };
const root = "/repos/Asymmetric-al/core";

const pull = {
  base: { sha: "base123" },
  head: { sha: "abc123" },
  html_url: "https://github.com/Asymmetric-al/core/pull/42",
  number: 42,
};

function fileAt(filename: string, sha = pull.head.sha, status = "modified") {
  return {
    filename,
    status,
    contents_url: `https://api.github.com${root}/contents/${encodeURIComponent(filename)}?ref=${sha}`,
  };
}

const firstPage = Array.from({ length: 100 }, (_, i) =>
  fileAt(`docs/example-${i}.md`),
);

const currentRevision = { sha: pull.head.sha, changedFiles: 102 };

function collectFiles(
  readPage: (page: number) => { filename: string | null }[],
  revision = currentRevision,
  comparedFiles: string[] = [],
) {
  const requests: string[] = [];

  const result = collectEveEngineeringMonitorEvidence({
    config,
    now,
    github: async (path): Promise<GithubJsonValue> => {
      requests.push(path);

      if (path.startsWith(`${root}/pulls?`)) {
        return [pull];
      }

      if (path === `${root}/compare/base123...abc123?per_page=1`) {
        return { files: comparedFiles.map((filename) => ({ filename })) };
      }

      if (path === `${root}/pulls/42`) {
        return {
          head: { sha: revision.sha },
          changed_files: revision.changedFiles,
        };
      }

      const { searchParams } = new URL(path, "https://api.github.com");

      return readPage(Number(searchParams.get("page") ?? 1));
    },
  });

  return { requests, result };
}

describe("Eve protected-area monitor", () => {
  it("checks file 101 of the selected PR without widening maxItems", async () => {
    const { requests, result } = collectFiles((page) =>
      page === 1 ? firstPage : [fileAt("AGENTS.md"), fileAt("docs/AGENTS.md")],
    );

    await expect(result).resolves.toMatchObject([
      {
        type: "protected_area_pull_request",
        matchedRules: ["agent_instructions"],
        targetRevision: "abc123",
        pullRequestNumber: 42,
      },
    ]);
    expect(requests).toEqual([
      `${root}/pulls?state=open&per_page=1`,
      `${root}/pulls/42/files?per_page=100&page=1`,
      `${root}/pulls/42/files?per_page=100&page=2`,
      `${root}/pulls/42`,
    ]);
  });

  it("keeps one finding with all rule classes across overlapping file pages", async () => {
    const { result } = collectFiles((page) =>
      page === 1
        ? [fileAt("AGENTS.md"), ...firstPage.slice(1)]
        : [fileAt("AGENTS.md"), fileAt("package.json"), fileAt("bun.lock")],
    );

    await expect(result).resolves.toMatchObject([
      { matchedRules: ["agent_instructions", "packages_and_dependencies"] },
    ]);
  });

  it("reads only the PR list and one file page for a small change", async () => {
    const { requests, result } = collectFiles(() => firstPage.slice(0, 99));

    await expect(result).resolves.toEqual([]);
    expect(requests).toHaveLength(2);
  });

  it("rechecks the head of a one-page PR before reporting it", async () => {
    const { requests, result } = collectFiles(() => [fileAt("AGENTS.md")], {
      sha: "abc123",
      changedFiles: 1,
    });

    await expect(result).resolves.toMatchObject([
      { matchedRules: ["agent_instructions"], targetRevision: "abc123" },
    ]);
    expect(requests).toEqual([
      `${root}/pulls?state=open&per_page=1`,
      `${root}/pulls/42/files?per_page=100&page=1`,
      `${root}/pulls/42`,
    ]);
  });

  it("rejects another head’s file when the original head and count return", async () => {
    const { result } = collectFiles(
      () => [fileAt("AGENTS.md", "intermediate")],
      { sha: pull.head.sha, changedFiles: 1 },
    );

    await expect(result).rejects.toThrow(/stale|incomplete/u);
  });

  it("rejects an intermediate revision on a later page even with the same count", async () => {
    const { result } = collectFiles(
      (page) =>
        page === 1 ? firstPage : [fileAt("AGENTS.md", "intermediate")],
      { sha: pull.head.sha, changedFiles: 101 },
    );

    await expect(result).rejects.toThrow(/stale|incomplete/u);
  });

  it("withholds a protected file with no usable revision reference", async () => {
    const { result } = collectFiles(
      () => [{ ...fileAt("AGENTS.md"), contents_url: null }],
      { sha: pull.head.sha, changedFiles: 1 },
    );

    await expect(result).rejects.toThrow(/incomplete/u);
  });

  it("uses head references beyond 300 files and refuses a truncated comparison", async () => {
    const names = Array.from(
      { length: 300 },
      (_, index) => `docs/page-${index}.md`,
    );

    const collect = (last: ReturnType<typeof fileAt>) =>
      collectFiles(
        (page) =>
          page === 4
            ? [last]
            : names
                .slice((page - 1) * 100, page * 100)
                .map((name) => fileAt(name)),
        { sha: pull.head.sha, changedFiles: 301 },
        names,
      );

    const verified = collect(fileAt("AGENTS.md"));
    await expect(verified.result).resolves.toMatchObject([
      { matchedRules: ["agent_instructions"], targetRevision: pull.head.sha },
    ]);
    expect(verified.requests).toHaveLength(6);

    const incomplete = collect(fileAt("AGENTS.md", "merge-base", "removed"));
    await expect(incomplete.result).rejects.toThrow(/incomplete/u);
  });

  it("checks a deletion-only page against the sampled base and head", async () => {
    const { result, requests } = collectFiles(
      () => [fileAt("AGENTS.md", "merge-base", "removed")],
      { sha: pull.head.sha, changedFiles: 1 },
      ["AGENTS.md"],
    );

    await expect(result).resolves.toMatchObject([
      { matchedRules: ["agent_instructions"], targetRevision: pull.head.sha },
    ]);
    expect(requests.slice(-2)).toEqual([
      `${root}/compare/base123...abc123?per_page=1`,
      `${root}/pulls/42`,
    ]);
  });

  it.each([{ files: ["README.md"] }, { files: [] }])(
    "withholds unconfirmed deletions when the comparison has $files",
    async ({ files }) => {
      const { result } = collectFiles(
        () => [fileAt("AGENTS.md", "merge-base", "removed")],
        { sha: pull.head.sha, changedFiles: 1 },
        files,
      );

      await expect(result).rejects.toThrow(/stale|incomplete/u);
    },
  );

  it("accepts a deletion alongside a file at the sampled head without a comparison", async () => {
    const { result, requests } = collectFiles(
      () => [fileAt("AGENTS.md", "merge-base", "removed"), fileAt("README.md")],
      { sha: pull.head.sha, changedFiles: 2 },
    );

    await expect(result).resolves.toMatchObject([
      { matchedRules: ["agent_instructions"], targetRevision: pull.head.sha },
    ]);
    expect(requests).toHaveLength(3);
  });

  it.each([
    { sha: "new-head", changedFiles: 1 },
    { sha: pull.head.sha, changedFiles: 2 },
  ])(
    "withholds a stale or incomplete one-page PR ($sha, $changedFiles)",
    async (revision) => {
      const { result } = collectFiles(() => [fileAt("AGENTS.md")], revision);

      await expect(result).rejects.toThrow(/stale|incomplete/u);
    },
  );

  it.each([
    { sha: "new-head", changedFiles: 101 },
    { sha: "abc123", changedFiles: 102 },
  ])(
    "rejects a changed revision or incomplete file set ($sha, $changedFiles)",
    async (revision) => {
      const { result } = collectFiles(
        (page) => (page === 1 ? firstPage : [fileAt("AGENTS.md")]),
        revision,
      );

      await expect(result).rejects.toThrow(/stale|incomplete/u);
    },
  );

  it("rejects partial findings if the thirtieth file page is full", async () => {
    const { requests, result } = collectFiles(() => [
      fileAt("AGENTS.md"),
      ...firstPage.slice(1),
    ]);

    await expect(result).rejects.toThrow(/incomplete/u);
    expect(requests).toHaveLength(31);
    expect(requests.at(-1)).toBe(`${root}/pulls/42/files?per_page=100&page=30`);
  });

  it("cannot clear a PR if a later file has no filename", async () => {
    const { result } = collectFiles((page) =>
      page === 1 ? firstPage : [{ filename: null }],
    );

    await expect(result).rejects.toThrow(/filename/u);
  });
});

const finding = prepareEveEngineeringFinding({
  config,
  evidence: {
    type: "protected_area_pull_request",
    matchedRules: ["agent_instructions"],
    observedAt: now.toISOString(),
    pullRequestNumber: 42,
    repository: "Asymmetric-al/core",
    reviewState: "unreviewed",
    safeUrl: pull.html_url,
    targetId: "pull-request:42",
    targetRevision: pull.head.sha,
  },
  now: now.toISOString(),
  runId: "22222222-2222-4222-8222-222222222222",
});

const marker = `<!-- eve:engineering-monitor:${finding.dedupeKey} -->`;

const botComment = {
  body: marker,
  id: 101,
  user: { id: 299_239_962, type: "Bot" },
};

const comments = Array.from({ length: 100 }, (_, i) => ({
  id: i + 1,
  body: "Unrelated",
}));

function followup(
  target: EveEngineeringFinding = finding,
  options: {
    append?: (record: EveAuditEventRecord) => Promise<void>;
    destination?: EveEngineeringMonitorConfig["destinationPolicy"];
    loadSnapshot?: () => Promise<EveGovernanceSnapshot | null>;
  } = {},
) {
  return runEveEngineeringMonitorFollowup({
    config: {
      ...config,
      enabled: true,
      paused: false,
      destinationPolicy: options.destination ?? {
        kind: "comment",
        minimumSeverity: "high",
      },
    },
    finding: target,
    installationId: 42,
    auditStore: { append: options.append ?? vi.fn() },
    governanceStore: {
      loadSnapshot: options.loadSnapshot ?? (async () => governance),
      recordDecision: vi.fn().mockResolvedValue(undefined),
    },
    policyConsult: async () => ({
      actionId: "engineering.github_operation.write",
      decision: "allow",
      reason: "operational_policy_allowed",
      trustZone: "engineering",
      writeClass: "operational",
    }),
  });
}

function serveComments(
  readPage: (page: number) => { body: string; id?: number }[],
  currentHead = () => pull.head.sha,
) {
  const calls: string[] = [];

  vi.stubEnv("GITHUB_APP_ID", "12345");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey);

  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { pathname, search, searchParams } = new URL(url);

    if (pathname === "/app/installations/42/access_tokens") {
      return Response.json({ token: "fixture" }, { status: 201 });
    }

    calls.push(`${init.method} ${pathname}${search}`);

    if (pathname === `${root}/pulls/42`) {
      return Response.json({ head: { sha: currentHead() } });
    }

    if (init.method === "POST") {
      return Response.json({ id: 303 });
    }

    return Response.json(readPage(Number(searchParams.get("page") ?? 1)));
  });

  return calls;
}

describe("Eve monitor comment deduplication", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("reuses a marker on the second page without posting or reading further", async () => {
    const calls = serveComments((page) =>
      page === 1 ? comments : [botComment, ...comments.slice(1)],
    );

    await expect(followup()).resolves.toMatchObject({
      published: true,
      resourceId: "101",
    });
    expect(calls).toEqual([
      `GET ${root}/pulls/42`,
      `GET ${root}/issues/42/comments?per_page=100&page=1`,
      `GET ${root}/issues/42/comments?per_page=100&page=2`,
    ]);
  });

  it("ignores copied markers before the one published by Eve", async () => {
    const calls = serveComments((page) =>
      page === 1
        ? comments
        : [
            { id: 201, body: marker, user: { type: "User", id: 12 } },
            { id: 202, body: marker, user: { type: "Bot", id: 206_951_365 } },
            botComment,
          ],
    );

    await expect(followup()).resolves.toMatchObject({
      published: true,
      resourceId: "101",
    });
    expect(calls.some((call) => call.startsWith("POST"))).toBe(false);
  });

  it("posts once if only a participant copied the marker", async () => {
    const calls = serveComments(() => [
      { id: 201, body: marker, user: { type: "User", id: 12 } },
    ]);

    await expect(followup()).resolves.toMatchObject({ resourceId: "303" });
    expect(calls.filter((call) => call.startsWith("POST"))).toEqual([
      `POST ${root}/issues/42/comments`,
    ]);
  });

  it("cannot claim or repeat a delivery when its author is unknown", async () => {
    const calls = serveComments(() => [{ id: 201, body: marker }]);

    await expect(followup()).rejects.toThrow(/author/u);
    expect(calls.some((call) => call.startsWith("POST"))).toBe(false);
  });

  it("posts once after an empty page confirms an exact multiple with no marker", async () => {
    const calls = serveComments((page) => (page === 1 ? comments : []));

    await expect(followup()).resolves.toMatchObject({ resourceId: "303" });
    expect(calls).toEqual([
      `GET ${root}/pulls/42`,
      `GET ${root}/issues/42/comments?per_page=100&page=1`,
      `GET ${root}/issues/42/comments?per_page=100&page=2`,
      `GET ${root}/pulls/42`,
      `POST ${root}/issues/42/comments`,
    ]);
  });

  it("does not post if the head changes while reading more comments", async () => {
    let sha = pull.head.sha;

    const calls = serveComments(
      (page) => {
        sha = "new-head";

        return page === 1 ? comments : [];
      },
      () => sha,
    );

    await expect(followup()).rejects.toThrow(/revision is stale/u);
    expect(calls.some((call) => call.startsWith("POST"))).toBe(false);
  });

  it("does not post if the comment window ends on a full page", async () => {
    const calls = serveComments(() => comments);

    await expect(followup()).rejects.toThrow(/incomplete/u);
    expect(calls).toHaveLength(31);
    expect(calls.at(-1)).toBe(
      `GET ${root}/issues/42/comments?per_page=100&page=30`,
    );
  });

  it("does not post when a matching marker is missing its comment id", async () => {
    const calls = serveComments(() => [
      { body: `<!-- eve:engineering-monitor:${finding.dedupeKey} -->` },
    ]);

    await expect(followup()).rejects.toThrow(/unexpected response/u);
    expect(calls).toHaveLength(2);
  });
});

describe("Eve monitor governance read right before the GitHub write", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const commentReads = [
    `GET ${root}/pulls/42`,
    `GET ${root}/issues/42/comments?per_page=100&page=1`,
    `GET ${root}/issues/42/comments?per_page=100&page=2`,
    `GET ${root}/pulls/42`,
  ];

  const issueReads = [
    `GET ${root}/issues?state=all&per_page=100&page=1`,
    `GET ${root}/issues?state=all&per_page=100&page=2`,
  ];

  describe.each([
    {
      kind: "comment" as const,
      reads: commentReads,
      refusal: { published: false },
    },
    {
      kind: "issue" as const,
      reads: issueReads,
      refusal: { executed: false, operation: "create_issue" },
    },
  ])("for a follow-up $kind", ({ kind, reads, refusal }) => {
    it.each(STOPS_DURING_RUN)(
      "sends nothing when $stop arrives during the last read",
      async ({ loadStopped, reason }) => {
        const calls = serveComments((page) => (page === 1 ? comments : []));
        const audit: EveAuditEventRecord[] = [];

        await expect(
          followup(finding, {
            append: async (record) => {
              audit.push(record);
            },
            destination: { kind, minimumSeverity: "high" },
            loadSnapshot: async () =>
              calls.length >= reads.length ? await loadStopped() : governance,
          }),
        ).resolves.toEqual({ ...refusal, reason });
        expect(calls).toEqual(reads);
        expect(audit).toMatchObject([
          { result: "started" },
          { policyId: "eve-governance-kernel", result: "blocked" },
        ]);
        expect(audit.at(-1)?.decisionSummary).toContain(reason);
      },
    );
  });
});

type Sample = Parameters<typeof processMonitorSample>[0];

const readProtectedPull: Sample["github"] = async (path) =>
  path.includes("/files?")
    ? [fileAt("AGENTS.md")]
    : { head: pull.head, changed_files: 1 };

function processPulls(readMiddle: Sample["github"], next: Sample["followup"]) {
  const saved: string[] = [];
  const notified: string[] = [];
  const record = vi.fn<Sample["record"]>().mockResolvedValue(undefined);

  const result = processMonitorSample({
    config: { ...config, threshold: { maxItems: 3 } },
    now,
    github: async (path) => {
      if (path.startsWith(`${root}/pulls?`)) {
        return [41, 42, 43].map((number) => ({
          ...pull,
          number,
          html_url: `https://github.com/Asymmetric-al/core/pull/${number}`,
        }));
      }

      if (
        path.startsWith(`${root}/pulls/42/`) ||
        path === `${root}/pulls/42` ||
        path === `${root}/compare/base123...abc123?per_page=1`
      ) {
        return await readMiddle(path);
      }

      return await readProtectedPull(path);
    },
    save: async (evidence) => {
      saved.push(evidence.targetId);

      return prepareEveEngineeringFinding({
        config,
        evidence,
        now: now.toISOString(),
        runId: finding.runId,
      });
    },
    followup: next,
    record,
    notify: async (item) => {
      notified.push(item.targetId);

      return { created: 1, deduplicated: 0, suppressed: 0 };
    },
  });

  return { result, saved, notified, record };
}

function processWithMiddleComment() {
  return processPulls(readProtectedPull, async (item) =>
    item.targetId === "pull-request:42"
      ? await followup(item)
      : { executed: false, reason: "destination_policy_suppressed" },
  );
}

function processWithRefusal(
  target: "comparison" | "detail" | "files",
  response: Response,
) {
  vi.stubEnv("GITHUB_APP_ID", "12345");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey);
  vi.stubGlobal("fetch", async (url: string) =>
    new URL(url).pathname === "/app/installations/42/access_tokens"
      ? Response.json({ token: "fixture" }, { status: 201 })
      : response,
  );

  const read = createEveMonitorGithubReader(42);

  const refusedPath = {
    comparison: `${root}/compare/base123...abc123?per_page=1`,
    detail: `${root}/pulls/42`,
    files: `${root}/pulls/42/files?per_page=100&page=1`,
  }[target];

  return processPulls(
    async (path) => {
      if (path === refusedPath) {
        return await read(path);
      }

      if (target === "comparison" && path.includes("/files?")) {
        return [{ filename: "AGENTS.md", status: "removed" }];
      }

      return await readProtectedPull(path);
    },
    async () => ({ executed: false, reason: "destination_policy_suppressed" }),
  );
}

describe("Eve monitor sweep with incomplete GitHub reads", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([
    ["comparison", 403, "Resource not accessible by integration"],
    ["comparison", 404, "Not Found"],
    ["detail", 404, "Not Found"],
    ["detail", 410, "Gone"],
    ["files", 404, "Not Found"],
  ] as const)(
    "keeps other verified PRs when the %s request returns %i",
    async (target, status, message) => {
      const { result, saved, notified } = processWithRefusal(
        target,
        Response.json({ message }, { status }),
      );

      await expect(result).rejects.toThrow(/files for #42/u);
      expect(saved).toEqual(["pull-request:41", "pull-request:43"]);
      expect(notified).toEqual(saved);
    },
  );

  it.each([
    [401, "Bad credentials", {}],
    [403, "Forbidden", {}],
    [403, "You have exceeded a secondary rate limit", {}],
    [403, "Resource not accessible by integration", { "retry-after": "60" }],
    [404, "Not Found", { "x-ratelimit-remaining": "0" }],
    [422, "Validation failed", {}],
    [429, "Too Many Requests", {}],
    [503, "Service Unavailable", {}],
  ] as const)(
    "stops the sample for shared or ambiguous comparison errors (%i, %s)",
    async (status, message, headers) => {
      const { result, saved, notified } = processWithRefusal(
        "comparison",
        Response.json({ message }, { status, headers }),
      );

      await expect(result).rejects.toMatchObject({
        name: "EveGithubRequestError",
        status,
      });
      expect(saved).toEqual([]);
      expect(notified).toEqual([]);
    },
  );

  it("retains valid findings on either side of an incomplete PR and fails the run", async () => {
    const { result, saved, notified } = processPulls(
      async () => [fileAt("AGENTS.md"), ...firstPage.slice(1)],
      async () => ({
        executed: false,
        reason: "destination_policy_suppressed",
      }),
    );

    await expect(result).rejects.toThrow(/incomplete/u);
    expect(saved).toEqual(["pull-request:41", "pull-request:43"]);
    expect(notified).toEqual(saved);
  });

  it("rejects a changed revision without losing the other two findings", async () => {
    const { result, saved, notified } = processPulls(
      async (path) => {
        if (path === `${root}/pulls/42`) {
          return { head: { sha: "new-head" }, changed_files: 101 };
        }

        return path.endsWith("page=1") ? firstPage : [fileAt("AGENTS.md")];
      },
      async () => ({
        executed: false,
        reason: "destination_policy_suppressed",
      }),
    );

    await expect(result).rejects.toThrow(/files for #42/u);
    expect(saved).toEqual(["pull-request:41", "pull-request:43"]);
    expect(notified).toEqual(saved);
  });

  it.each([1, 2])(
    "withholds only the stale notification when head check %i detects a change",
    async (staleOnCheck) => {
      let checks = 0;

      const calls = serveComments(
        (page) => (page === 1 ? comments : []),
        () => {
          checks += 1;

          return checks === staleOnCheck ? "new-head" : pull.head.sha;
        },
      );

      const { result, saved, notified, record } = processWithMiddleComment();

      await expect(result).rejects.toThrow(
        /stale revision for pull-request:42/u,
      );
      expect(notified).toEqual(["pull-request:41", "pull-request:43"]);
      expect(saved).toHaveLength(3);
      expect(record).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ targetId: "pull-request:42" }),
        { published: false, reason: "stale_revision" },
      );
      expect(checks).toBe(staleOnCheck);
      expect(calls.some((call) => call.startsWith("POST"))).toBe(false);
    },
  );

  it("records a refused comment, notifies independently and still handles the next PR", async () => {
    const calls = serveComments(() => comments);

    const { result, saved, notified, record } = processWithMiddleComment();

    await expect(result).rejects.toThrow(/incomplete/u);
    expect(record).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ targetId: "pull-request:42" }),
      {
        published: false,
        reason: "comment_lookup_incomplete",
      },
    );
    expect(saved).toEqual([
      "pull-request:41",
      "pull-request:42",
      "pull-request:43",
    ]);
    expect(notified).toEqual(saved);
    expect(calls.some((call) => call.startsWith("POST"))).toBe(false);
  });

  it("keeps unexpected failures fatal", async () => {
    const { result, saved, notified } = processPulls(
      readProtectedPull,
      async () => {
        throw new Error("Audit store unavailable");
      },
    );

    await expect(result).rejects.toThrow(/Audit store unavailable/u);
    expect(saved).toEqual(["pull-request:41"]);
    expect(notified).toEqual([]);
  });
});
