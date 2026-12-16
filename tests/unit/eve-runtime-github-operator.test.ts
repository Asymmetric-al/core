import { readFile } from "node:fs/promises";
import path from "node:path";

import { createGithubBotEveAuditIdentity } from "@asym/api/eve/audit";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import githubOperatorDefinition from "../../packages/eve-runtime/agent/tools/github_operator";
import { performEveGithubOperation } from "../../packages/eve-runtime/src/github/operator";
import { eveGithubOperationRunId } from "../../packages/eve-runtime/src/github/tool-runtime";

const textHeaders = { "content-type": "text/plain;charset=UTF-8" };

vi.mock("../../packages/eve-runtime/src/github/credentials", () => ({
  resolveEveGithubInstallationToken: vi.fn(async () => "test-token"),
}));

const operatorPath = path.resolve(
  import.meta.dirname,
  "../../packages/eve-runtime/agent/tools/github_operator.ts",
);

const runtimePath = path.resolve(
  import.meta.dirname,
  "../../packages/eve-runtime/src/github/operator.ts",
);

describe("Eve runtime GitHub operator", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("allows only a configured App identity carried from signed event auth", async () => {
    vi.stubEnv("EVE_APPROVED_COMMAND_APP_IDS", "1234");

    const current = {
      attributes: {
        authorized_app_id: "1234",
        authorized_app_slug: "approved-app",
        delivery_id: "delivery-bot",
        installation_id: "42",
        repository: "Asymmetric-al/core",
        session_purpose: "github_operator_maintenance",
        user_login: "approved-app[bot]",
        user_type: "Bot",
      },
      authenticator: "github-webhook",
      principalId: "github:99",
    };

    const resolve = githubOperatorDefinition.events["step.started"];
    assert.isDefined(resolve);
    const context = { session: { auth: { current } } };
    await expect(resolve({} as never, context as never)).resolves.toMatchObject(
      {
        description: expect.stringContaining("governed, issue-first"),
      },
    );
    current.attributes.authorized_app_id = "4321";
    await expect(resolve({} as never, context as never)).resolves.toBeNull();
  });

  it("is dynamically scoped to authorized Core GitHub senders", async () => {
    const source = await readFile(operatorPath, "utf-8");
    expect(source).toContain("defineDynamic");
    expect(source).toContain('auth?.authenticator !== "github-webhook"');
    expect(source).toContain('repository !== "Asymmetric-al/core"');
    expect(source).toContain("authorizeEveGithubActor");
    expect(source).toContain("return null");

    let permission = "read";

    const fetchMock = vi.fn(async (url: string) =>
      Response.json(
        url.includes("/memberships/")
          ? { state: "active", user: { id: 42 } }
          : { permission },
        {
          status: 200,
          headers: textHeaders,
        },
      ),
    );

    vi.stubGlobal("fetch", fetchMock);
    const resolve = githubOperatorDefinition.events["step.started"];
    assert.isDefined(resolve);

    const context = {
      session: {
        auth: {
          current: {
            attributes: {
              delivery_id: "delivery-one",
              installation_id: "42",
              repository: "Asymmetric-al/core",
              session_purpose: "github_review",
              user_login: "external-contributor",
              user_type: "User",
            },
            authenticator: "github-webhook",
            principalId: "github:42",
          },
        },
      },
    };

    await expect(resolve({} as never, context as never)).resolves.toBeNull();

    permission = "write";
    await expect(resolve({} as never, context as never)).resolves.toBeNull();

    context.session.auth.current.attributes.session_purpose =
      "github_operator_maintenance";
    const tool = await resolve({} as never, context as never);
    expect(tool).toMatchObject({
      description: expect.stringContaining("governed, issue-first"),
    });

    if (!tool || !("inputSchema" in tool)) {
      throw new Error("Expected the governed GitHub operator tool.");
    }

    const schema = tool.inputSchema;

    if (!(schema instanceof z.ZodType)) {
      throw new TypeError("Expected the tool's Zod input schema.");
    }

    expect(
      schema.safeParse({
        operation: "create_issue",
        title: "Invent a feature",
        body: "Skip OpenSpec.",
        productDirection: false,
      }).success,
    ).toBe(false);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      expect.stringContaining(
        "/orgs/Asymmetric-al/memberships/external-contributor",
      ),
      expect.stringContaining(
        "/repos/Asymmetric-al/core/collaborators/external-contributor/permission",
      ),
    ]);
  });

  it("contains the complete mutation vocabulary without merge", async () => {
    const source = await readFile(runtimePath, "utf-8");
    expect(source).toContain("rerun-failed-jobs");
    expect(source).toContain("git/trees");
    expect(source).toContain("draft: false");
    expect(source).not.toMatch(/\/merge|mergePullRequest|auto_merge/u);
  });

  it("derives delivery-stable, operation-specific durable run IDs", async () => {
    const issue = {
      operation: "create_issue" as const,
      title: "Safe issue",
      body: "Safe engineering work.",
    };

    expect(
      eveGithubOperationRunId(
        "delivery-one",
        "github_operator_maintenance",
        issue,
      ),
    ).toBe(
      eveGithubOperationRunId(
        "delivery-one",
        "github_operator_maintenance",
        issue,
      ),
    );
    expect(
      eveGithubOperationRunId(
        "delivery-one",
        "github_operator_maintenance",
        issue,
      ),
    ).not.toBe(
      eveGithubOperationRunId(
        "delivery-two",
        "github_operator_maintenance",
        issue,
      ),
    );
    expect(
      eveGithubOperationRunId(
        "delivery-one",
        "github_operator_maintenance",
        issue,
      ),
    ).not.toBe(
      eveGithubOperationRunId(
        "delivery-one",
        "github_operator_product_direction",
        issue,
      ),
    );

    const source = await readFile(operatorPath, "utf-8");
    expect(source).toMatch(
      /eveGithubOperationRunId\(\s*deliveryId,\s*sessionPurpose,\s*request,?\s*\)/u,
    );
  });

  it("creates an issue-derived branch through the non-mutating ref lookup", async () => {
    const responses = [
      Response.json(
        {},
        {
          status: 200,
          headers: textHeaders,
        },
      ),
      Response.json(
        { message: "Not Found" },
        {
          status: 404,
          headers: textHeaders,
        },
      ),
      Response.json(
        { object: { sha: "a".repeat(40) } },
        {
          status: 200,
          headers: textHeaders,
        },
      ),
      Response.json(
        { ref: "refs/heads/eve/issue-431-fix" },
        {
          status: 201,
          headers: textHeaders,
        },
      ),
    ];

    const fetchMock = vi.fn<
      (url: string, init?: RequestInit) => Promise<Response | undefined>
    >(async () => responses.shift());

    vi.stubGlobal("fetch", fetchMock);

    const identity = createGithubBotEveAuditIdentity({
      botId: "eve[bot]",
      initiatorId: "github:42",
      initiatorType: "github_sender",
    });

    await expect(
      performEveGithubOperation({
        accountableTrigger: "github:42:delivery:one",
        actorProfileId: "11111111-1111-4111-8111-111111111111",
        identity,
        installationId: 42,
        owner: "Asymmetric-al",
        repo: "core",
        request: {
          operation: "create_branch",
          issueNumber: 431,
          branch: "eve/issue-431-fix",
          baseBranch: "develop",
        },
        runId: "33333333-3333-4333-8333-333333333333",
      }),
    ).resolves.toEqual({ resourceId: "eve/issue-431-fix" });

    expect(String(fetchMock.mock.calls[1]?.[0])).toContain(
      "/git/ref/heads/eve%2Fissue-431-fix",
    );
    expect(fetchMock.mock.calls[3]?.[1]).toMatchObject({ method: "POST" });
  });

  it("rejects a pull-request state change when the PR is unrelated to the issue", async () => {
    const responses = [
      Response.json(
        {},
        {
          status: 200,
          headers: textHeaders,
        },
      ),
      Response.json(
        {
          body: "Closes #432",
          head: { ref: "human-authored-change" },
        },
        {
          status: 200,
          headers: textHeaders,
        },
      ),
    ];

    const fetchMock = vi.fn<
      (url: string, init?: RequestInit) => Promise<Response | undefined>
    >(async () => responses.shift());

    vi.stubGlobal("fetch", fetchMock);

    const identity = createGithubBotEveAuditIdentity({
      botId: "eve[bot]",
      initiatorId: "github:42",
      initiatorType: "github_sender",
    });

    await expect(
      performEveGithubOperation({
        accountableTrigger: "github:42:delivery:one",
        actorProfileId: "11111111-1111-4111-8111-111111111111",
        identity,
        installationId: 42,
        owner: "Asymmetric-al",
        repo: "core",
        request: {
          operation: "update_pull_request",
          issueNumber: 431,
          pullRequestNumber: 99,
          state: "closed",
        },
        runId: "33333333-3333-4333-8333-333333333333",
      }),
    ).rejects.toThrow(/does not belong to issue #431/u);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls).not.toContainEqual([
      expect.anything(),
      expect.objectContaining({ method: "PATCH" }),
    ]);
  });

  it("reuses a marked issue when other listed issues have no body", async () => {
    const runId = "33333333-3333-4333-8333-333333333333";

    const fetchMock = vi.fn(async () =>
      Response.json([
        { body: null, number: 5 },
        {
          body: `Existing.\n\n<!-- eve:github-operation:create_issue:${runId} -->`,
          html_url: "https://github.com/Asymmetric-al/core/issues/77",
          number: 77,
        },
      ]),
    );

    vi.stubGlobal("fetch", fetchMock);

    await expect(
      performEveGithubOperation({
        accountableTrigger: "github:42:delivery:one",
        actorProfileId: "11111111-1111-4111-8111-111111111111",
        identity: createGithubBotEveAuditIdentity({
          botId: "eve[bot]",
          initiatorId: "github:42",
          initiatorType: "github_sender",
        }),
        installationId: 42,
        owner: "Asymmetric-al",
        repo: "core",
        request: { operation: "create_issue", title: "Fix", body: "Body" },
        runId,
      }),
    ).resolves.toEqual({
      resourceId: "77",
      resourceUrl: "https://github.com/Asymmetric-al/core/issues/77",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("rejects a created issue that GitHub returns without a number", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json([]))
        .mockResolvedValueOnce(
          Response.json(
            { html_url: "https://github.com/Asymmetric-al/core/issues/78" },
            { status: 201 },
          ),
        ),
    );

    await expect(
      performEveGithubOperation({
        accountableTrigger: "github:42:delivery:one",
        actorProfileId: "11111111-1111-4111-8111-111111111111",
        identity: createGithubBotEveAuditIdentity({
          botId: "eve[bot]",
          initiatorId: "github:42",
          initiatorType: "github_sender",
        }),
        installationId: 42,
        owner: "Asymmetric-al",
        repo: "core",
        request: { operation: "create_issue", title: "Fix", body: "Body" },
        runId: "33333333-3333-4333-8333-333333333333",
      }),
    ).rejects.toThrow("returned an unexpected response");
  });

  it("updates an issue-linked Eve pull request", async () => {
    const responses = [
      Response.json(
        {},
        {
          status: 200,
          headers: textHeaders,
        },
      ),
      Response.json(
        {
          body: "Bounded fix.\n\nCloses #431",
          head: { ref: "eve/issue-431-safe-fix" },
        },
        {
          status: 200,
          headers: textHeaders,
        },
      ),
      Response.json(
        { state: "closed" },
        {
          status: 200,
          headers: textHeaders,
        },
      ),
    ];

    const fetchMock = vi.fn<
      (url: string, init?: RequestInit) => Promise<Response | undefined>
    >(async () => responses.shift());

    vi.stubGlobal("fetch", fetchMock);

    const identity = createGithubBotEveAuditIdentity({
      botId: "eve[bot]",
      initiatorId: "github:42",
      initiatorType: "github_sender",
    });

    await expect(
      performEveGithubOperation({
        accountableTrigger: "github:42:delivery:one",
        actorProfileId: "11111111-1111-4111-8111-111111111111",
        identity,
        installationId: 42,
        owner: "Asymmetric-al",
        repo: "core",
        request: {
          operation: "update_pull_request",
          issueNumber: 431,
          pullRequestNumber: 99,
          state: "closed",
        },
        runId: "33333333-3333-4333-8333-333333333333",
      }),
    ).resolves.toEqual({ resourceId: "99" });

    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({ method: "PATCH" });
  });
});
