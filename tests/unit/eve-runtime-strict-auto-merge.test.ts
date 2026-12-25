import { generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { createGithubBotEveAuditIdentity } from "@asym/api/eve/audit";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  escalateEveStrictAutoMerge,
  inspectEveStrictAutoMerge,
  mergeEveStrictAutoMerge,
} from "../../packages/eve-runtime/src/github/strict-auto-merge";
import { eveStrictAutoMergeRunId } from "../../packages/eve-runtime/src/github/strict-auto-merge-tool-runtime";
import { isString } from "../../packages/eve-runtime/src/value-guards";
import type { EveStrictAutoMergeEvidence } from "@asym/api/eve/strict-auto-merge";

const textHeaders = { "content-type": "text/plain;charset=UTF-8" };

vi.hoisted(() => {
  vi.stubEnv("EVE_GITHUB_CONNECT_UID", undefined);
});

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});

const unexpected: string[] = [];
const repository = "/repos/Asymmetric-al/core";

function serveGithub(
  routes: readonly string[],
  respond: (url: string, init: RequestInit) => Promise<Response | undefined>,
) {
  const pending = new Set(routes);

  let issued = false;

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = input instanceof Request ? input.url : input.toString();
      const method = init.method ?? "GET";
      const request = `${method} ${url}`;

      if (
        !issued &&
        request ===
          "POST https://api.github.com/app/installations/42/access_tokens"
      ) {
        issued = true;

        return Response.json({ token: "test-token" }, { status: 201 });
      }

      if (
        new Headers(init.headers).get("authorization") ===
          "Bearer test-token" &&
        url.startsWith("https://api.github.com/") &&
        pending.delete(
          `${method} ${url.slice("https://api.github.com".length)}`,
        )
      ) {
        const response = await respond(url, init);

        if (response) {
          return response;
        }
      }

      unexpected.push(request);
      throw new Error(`Unexpected GitHub request: ${request}`);
    },
  );
}

const toolPath = path.resolve(
  import.meta.dirname,
  "../../packages/eve-runtime/agent/tools/github_strict_auto_merge.ts",
);

const HEAD_SHA = "a".repeat(40);

const inspection = [
  `GET ${repository}/pulls/900`,
  `GET ${repository}/pulls/900/files?per_page=100&page=1`,
  `GET ${repository}/issues/432`,
  `GET ${repository}/branches/develop/protection`,
  `GET ${repository}/rules/branches/develop`,
  `GET ${repository}/commits/${HEAD_SHA}/check-runs?per_page=100&page=1`,
  `GET ${repository}/commits/${HEAD_SHA}/status?per_page=100`,
  `GET ${repository}/pulls/900/reviews?per_page=100&page=1`,
];

const merge = [`PUT ${repository}/pulls/900/merge`];

const githubIdentity = createGithubBotEveAuditIdentity({
  botId: "eve[bot]",
  initiatorId: "github:42",
  initiatorType: "github_sender",
});

const evidence: EveStrictAutoMergeEvidence = {
  activeRulesetCount: 0,
  baseBranch: "develop",
  changedPathsComplete: true,
  draft: false,
  expectedHeadSha: HEAD_SHA,
  headSha: HEAD_SHA,
  issueBranchVerified: true,
  issueLinkVerified: true,
  issueNumber: 432,
  mergeable: true,
  mergeableState: "clean",
  merged: false,
  observedChecks: [],
  observedReviews: [],
  open: true,
  protectedAreas: [],
  protection: null,
  pullRequestNumber: 900,
  pullRequestUrl: "https://github.com/Asymmetric-al/core/pull/900",
};

describe("Eve runtime strict auto-merge", () => {
  beforeEach(() => {
    vi.stubEnv("GITHUB_APP_ID", "12345");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey);
    vi.stubGlobal("fetch", async () => {
      unexpected.push("unconfigured fetch");
      throw new Error("Unexpected network request");
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();

    if (unexpected.length > 0) {
      throw new Error(
        `Unexpected requests: ${unexpected.splice(0).join(", ")}`,
      );
    }
  });

  it("is dynamically scoped and uses a separate no-bypass merge tool", async () => {
    const source = await readFile(toolPath, "utf-8");
    expect(source).toContain("defineDynamic");
    expect(source).toContain('auth?.authenticator !== "github-webhook"');
    expect(source).toContain('repository !== "Asymmetric-al/core"');
    expect(source).toContain('return "not-applicable"');
  });

  it("derives a stable run ID bound to the pull request and expected head", () => {
    const request = {
      accountableLogin: "maintainer",
      expectedHeadSha: HEAD_SHA,
      pullRequestNumber: 900,
    };

    expect(eveStrictAutoMergeRunId("delivery", request)).toBe(
      eveStrictAutoMergeRunId("delivery", request),
    );
    expect(eveStrictAutoMergeRunId("delivery", request)).not.toBe(
      eveStrictAutoMergeRunId("other-delivery", request),
    );
  });

  it("rejects an issue link whose number only shares the branch issue prefix", async () => {
    const fetchMock = vi.fn(async (request: string | URL | Request) => {
      const url = request instanceof Request ? request.url : request.toString();

      if (url.endsWith("/pulls/900")) {
        return Response.json(
          {
            base: { ref: "develop" },
            body: "Closes #4320",
            head: { ref: "eve/issue-432-strict-auto-merge", sha: HEAD_SHA },
            mergeable: true,
            mergeable_state: "clean",
            state: "open",
          },
          {
            status: 200,
            headers: textHeaders,
          },
        );
      }

      if (url.includes("/pulls/900/files?")) {
        return Response.json([], {
          status: 200,
          headers: textHeaders,
        });
      }

      if (url.endsWith("/issues/432")) {
        return Response.json(
          { number: 432 },
          {
            status: 200,
            headers: textHeaders,
          },
        );
      }

      if (url.endsWith("/branches/develop/protection")) {
        return Response.json(
          {},
          {
            status: 200,
            headers: textHeaders,
          },
        );
      }

      if (url.endsWith("/rules/branches/develop")) {
        return Response.json([], {
          status: 200,
          headers: textHeaders,
        });
      }

      if (url.includes(`/commits/${HEAD_SHA}/check-runs?`)) {
        return Response.json(
          { check_runs: [] },
          {
            status: 200,
            headers: textHeaders,
          },
        );
      }

      if (url.includes(`/commits/${HEAD_SHA}/status?`)) {
        return Response.json(
          { statuses: [] },
          {
            status: 200,
            headers: textHeaders,
          },
        );
      }

      if (url.includes("/pulls/900/reviews?")) {
        return Response.json([], {
          status: 200,
          headers: textHeaders,
        });
      }

      throw new Error(`Unexpected GitHub request: ${url}`);
    });

    serveGithub(inspection, fetchMock);

    const inspected = await inspectEveStrictAutoMerge({
      accountableLogin: "maintainer",
      accountableTrigger: "github:42:delivery:one",
      actorProfileId: "11111111-1111-4111-8111-111111111111",
      expectedHeadSha: HEAD_SHA,
      identity: githubIdentity,
      installationId: 42,
      owner: "Asymmetric-al",
      pullRequestNumber: 900,
      repo: "core",
      runId: "33333333-3333-4333-8333-333333333333",
    });

    expect(inspected).toMatchObject({
      issueBranchVerified: true,
      issueLinkVerified: false,
      issueNumber: 432,
    });
  });

  it("keeps nullable GitHub fields as fail-closed inspection evidence", async () => {
    const fetchMock = vi.fn(async (request: string | URL | Request) => {
      const url = request instanceof Request ? request.url : request.toString();

      if (url.endsWith("/pulls/900")) {
        return Response.json({
          base: { ref: "develop" },
          body: null,
          head: { ref: "eve/issue-432-strict-auto-merge", sha: HEAD_SHA },
          mergeable: null,
          mergeable_state: "unknown",
          state: "open",
        });
      }

      if (url.includes("/pulls/900/files?")) {
        return Response.json([{ filename: "README.md" }, { filename: 7 }]);
      }

      if (url.endsWith("/issues/432")) {
        return Response.json({ number: 432 });
      }

      if (url.endsWith("/branches/develop/protection")) {
        return Response.json({
          required_pull_request_reviews: null,
          required_status_checks: {
            checks: [
              { app_id: null, context: "ci" },
              { app_id: 15_368, context: "lint" },
              { app_id: 1, context: 5 },
            ],
            contexts: ["ci", "lint"],
            strict: true,
          },
        });
      }

      if (url.endsWith("/rules/branches/develop")) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }

      if (url.includes(`/commits/${HEAD_SHA}/check-runs?`)) {
        return Response.json({
          check_runs: [
            { app: null, conclusion: null, name: "queued", status: "queued" },
            { app: { id: 15_368 }, conclusion: "success", name: 9 },
          ],
        });
      }

      if (url.includes(`/commits/${HEAD_SHA}/status?`)) {
        return Response.json({
          statuses: [{ context: "legacy", state: "success" }, { state: "x" }],
        });
      }

      if (url.includes("/pulls/900/reviews?")) {
        return Response.json([
          {
            commit_id: HEAD_SHA,
            state: "APPROVED",
            submitted_at: null,
            user: { login: "maintainer", type: "User" },
          },
          { commit_id: null, state: "APPROVED", user: null },
        ]);
      }

      throw new Error(`Unexpected GitHub request: ${url}`);
    });

    serveGithub(inspection, fetchMock);

    const inspected = await inspectEveStrictAutoMerge({
      accountableLogin: "maintainer",
      accountableTrigger: "github:42:delivery:one",
      actorProfileId: "11111111-1111-4111-8111-111111111111",
      expectedHeadSha: HEAD_SHA,
      identity: githubIdentity,
      installationId: 42,
      owner: "Asymmetric-al",
      pullRequestNumber: 900,
      repo: "core",
      runId: "33333333-3333-4333-8333-333333333333",
    });

    expect(inspected).toMatchObject({
      activeRulesetCount: 1,
      issueBranchVerified: true,
      issueLinkVerified: false,
      mergeable: null,
      mergeableState: "unknown",
    });
    expect(inspected.protection?.requiredChecks).toEqual([
      { appId: null, context: "ci" },
      { appId: 15_368, context: "lint" },
    ]);
    expect(inspected.protection?.requiredApprovingReviewCount).toBe(0);
    expect(inspected.observedChecks).toEqual([
      {
        appId: undefined,
        conclusion: null,
        context: "queued",
        status: "queued",
      },
      { context: "legacy", state: "success" },
    ]);
    expect(inspected.observedReviews).toEqual([
      {
        commitId: HEAD_SHA,
        login: "maintainer",
        state: "APPROVED",
        submittedAt: null,
        userType: "User",
      },
    ]);
  });

  it("sends one expected-SHA merge request without a bypass parameter", async () => {
    const fetchMock = vi.fn<
      (url: string, init?: RequestInit) => Promise<Response>
    >(async () =>
      Response.json(
        {
          merged: true,
          message: "merged",
          sha: "c".repeat(40),
        },
        {
          status: 200,
          headers: textHeaders,
        },
      ),
    );

    serveGithub(merge, fetchMock);
    await expect(
      mergeEveStrictAutoMerge({
        evidence,
        request: {
          accountableLogin: "maintainer",
          accountableTrigger: "github:42:delivery:one",
          actorProfileId: "11111111-1111-4111-8111-111111111111",
          expectedHeadSha: HEAD_SHA,
          identity: githubIdentity,
          installationId: 42,
          owner: "Asymmetric-al",
          pullRequestNumber: 900,
          repo: "core",
          runId: "33333333-3333-4333-8333-333333333333",
        },
      }),
    ).resolves.toMatchObject({ merged: true, resourceId: "c".repeat(40) });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/pulls/900/merge");
    const init = fetchMock.mock.calls[0]?.[1];
    assert.isDefined(init);

    if (!isString(init.body)) {
      throw new TypeError("Expected the merge request to have a JSON body");
    }

    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toEqual({
      merge_method: "merge",
      sha: HEAD_SHA,
    });
  });

  it("reports a protected-branch merge refusal and rethrows other GitHub failures", async () => {
    const request = {
      accountableLogin: "maintainer",
      accountableTrigger: "github:42:delivery:one",
      actorProfileId: "11111111-1111-4111-8111-111111111111",
      expectedHeadSha: HEAD_SHA,
      identity: githubIdentity,
      installationId: 42,
      owner: "Asymmetric-al",
      pullRequestNumber: 900,
      repo: "core",
      runId: "33333333-3333-4333-8333-333333333333",
    };

    serveGithub(
      merge,
      vi.fn(async () =>
        Response.json({ message: "Conflict" }, { status: 409 }),
      ),
    );
    await expect(
      mergeEveStrictAutoMerge({ evidence, request }),
    ).resolves.toEqual({
      merged: false,
      message: "GitHub rejected the protected-branch merge.",
    });

    serveGithub(
      merge,
      vi.fn(async () =>
        Response.json({ message: "Server Error" }, { status: 500 }),
      ),
    );
    await expect(
      mergeEveStrictAutoMerge({ evidence, request }),
    ).rejects.toThrow("GitHub PUT");
  });

  it("makes the human escalation comment idempotent for one head SHA", async () => {
    const fetchMock = vi.fn<
      (url: string, init?: RequestInit) => Promise<Response>
    >(async () =>
      Response.json(
        [
          {
            body: `Already escalated <!-- eve:strict-auto-merge:900:${HEAD_SHA} -->`,
          },
        ],
        {
          status: 200,
          headers: textHeaders,
        },
      ),
    );

    serveGithub(
      [`GET ${repository}/issues/900/comments?per_page=100&page=1`],
      fetchMock,
    );
    await escalateEveStrictAutoMerge({
      accountableLogin: "maintainer",
      evidence,
      installationId: 42,
      owner: "Asymmetric-al",
      reasons: ["required_human_review_missing"],
      recheckGovernance: async () => ({
        allowed: true,
        reason: "governance_allowed",
      }),
      repo: "core",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "GET" });
  });

  function readEarlierCommentsThen(postRoutes: readonly string[]) {
    const steps: string[] = [];

    serveGithub(
      [
        `GET ${repository}/issues/900/comments?per_page=100&page=1`,
        `GET ${repository}/issues/900/comments?per_page=100&page=2`,
        ...postRoutes,
      ],
      async (url, init) => {
        steps.push(`${init.method} ${new URL(url).search}`.trim());

        if (init.method === "POST") {
          return Response.json({ id: 1 }, { status: 201 });
        }

        return Response.json(
          url.endsWith("page=1")
            ? Array.from({ length: 100 }, () => ({ body: "Earlier comment" }))
            : [],
        );
      },
    );

    return steps;
  }

  it("posts no escalation when a stop is set while earlier comments are read", async () => {
    const steps = readEarlierCommentsThen([]);

    await expect(
      escalateEveStrictAutoMerge({
        accountableLogin: "maintainer",
        evidence,
        installationId: 42,
        owner: "Asymmetric-al",
        reasons: ["required_human_review_missing"],
        recheckGovernance: async () =>
          steps.includes("GET ?per_page=100&page=2")
            ? { allowed: false, reason: "emergency_off" }
            : { allowed: true, reason: "governance_allowed" },
        repo: "core",
      }),
    ).resolves.toEqual({ escalated: false, reason: "emergency_off" });
    expect(steps).toEqual([
      "GET ?per_page=100&page=1",
      "GET ?per_page=100&page=2",
    ]);
  });

  it("reads the switches between the last earlier comment and the escalation post", async () => {
    const steps = readEarlierCommentsThen([
      `POST ${repository}/issues/900/comments`,
    ]);

    await expect(
      escalateEveStrictAutoMerge({
        accountableLogin: "maintainer",
        evidence,
        installationId: 42,
        owner: "Asymmetric-al",
        reasons: ["required_human_review_missing"],
        recheckGovernance: async () => {
          steps.push("recheck");

          return { allowed: true, reason: "governance_allowed" };
        },
        repo: "core",
      }),
    ).resolves.toEqual({ escalated: true });
    expect(steps).toEqual([
      "GET ?per_page=100&page=1",
      "GET ?per_page=100&page=2",
      "recheck",
      "POST",
    ]);
  });
});
