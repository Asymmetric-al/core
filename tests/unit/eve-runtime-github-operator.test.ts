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
import { z } from "zod";

import githubOperatorDefinition from "../../packages/eve-runtime/agent/tools/github_operator";
import { performEveGithubOperation } from "../../packages/eve-runtime/src/github/operator";
import { eveGithubOperationRunId } from "../../packages/eve-runtime/src/github/tool-runtime";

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

const operatorPath = path.resolve(
  import.meta.dirname,
  "../../packages/eve-runtime/agent/tools/github_operator.ts",
);

const runtimePath = path.resolve(
  import.meta.dirname,
  "../../packages/eve-runtime/src/github/operator.ts",
);

describe("Eve runtime GitHub operator", () => {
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
      principalType: "bot",
    };

    const resolve = githubOperatorDefinition.events["step.started"];
    assert.isDefined(resolve);

    const context = {
      session: { id: "session-bot", auth: { current, initiator: null } },
      channel: {},
      messages: [],
    };

    const description: unknown = expect.stringContaining(
      "governed, issue-first",
    );

    await expect(resolve({}, context)).resolves.toMatchObject({
      description,
    });
    current.attributes.authorized_app_id = "4321";
    await expect(resolve({}, context)).resolves.toBeNull();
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

    serveGithub(
      [
        "GET /orgs/Asymmetric-al/memberships/external-contributor",
        `GET ${repository}/collaborators/external-contributor/permission`,
      ],
      fetchMock,
    );
    const resolve = githubOperatorDefinition.events["step.started"];
    assert.isDefined(resolve);

    const context = {
      channel: {},
      messages: [],
      session: {
        id: "session-user",
        auth: {
          initiator: null,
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
            principalType: "user",
          },
        },
      },
    };

    await expect(resolve({}, context)).resolves.toBeNull();

    permission = "write";
    await expect(resolve({}, context)).resolves.toBeNull();

    context.session.auth.current.attributes.session_purpose =
      "github_operator_maintenance";
    const tool = await resolve({}, context);

    const description: unknown = expect.stringContaining(
      "governed, issue-first",
    );

    expect(tool).toMatchObject({
      description,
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

  describe("push_safe_fix replay", () => {
    const request = {
      branch: "eve/issue-431-fix",
      commitMessage: "Update the guide",
      issueNumber: 431,
      operation: "push_safe_fix" as const,
    };

    function runIdFor(deliveryId: string) {
      return eveGithubOperationRunId(
        deliveryId,
        "github_operator_maintenance",
        {
          ...request,
          changedPaths: ["docs/guide.md"],
        },
      );
    }

    const runId = runIdFor("one");

    const input = {
      accountableTrigger: "github:42:delivery:one",
      identity: createGithubBotEveAuditIdentity({
        botId: "eve[bot]",
        initiatorId: "github:42",
        initiatorType: "github_sender",
      }),
      installationId: 42,
      owner: "Asymmetric-al",
      repo: "core",
      request: {
        ...request,
        changedFiles: [
          {
            path: "docs/guide.md",
            content: "Guide",
            status: "modified" as const,
          },
        ],
        productDirection: false,
      },
      runId,
    };

    const initialHead = "a".repeat(40);
    const created = "c".repeat(40);

    const previous = {
      commit: {
        message: `Update the guide\n\neve-operation:push_safe_fix:${runId}`,
      },
      html_url: "https://github.com/Asymmetric-al/core/commit/prior",
      sha: "b".repeat(40),
    };

    const ref = `${repository}/git/ref/heads/eve%2Fissue-431-fix`;

    const fullPage = Array.from({ length: 100 }, (_, index) => ({
      sha: String(index).padStart(40, "0"),
      commit: { message: `Another change ${index}` },
    }));

    const issueCreatedAt = "2026-07-18T00:00:00Z";

    function serveSafeFix(
      pages: Response[],
      head = initialHead,
      createdAt: string | null = issueCreatedAt,
    ) {
      const commits = `${repository}/commits?sha=${head}&since=2026-07-17T23%3A59%3A59Z&per_page=100`;
      const writes: { method?: string; body: unknown }[] = [];
      const reads: number[] = [];

      serveGithub(
        [
          `GET ${repository}/issues/431`,
          `GET ${ref}`,
          ...pages.map((_, index) => `GET ${commits}&page=${index + 1}`),
          `GET ${repository}/git/commits/${head}`,
          `POST ${repository}/git/trees`,
          `POST ${repository}/git/commits`,
          `PATCH ${ref}`,
        ],
        async (url, init) => {
          if (init.method !== "GET") {
            writes.push({
              method: init.method,
              body: JSON.parse(z.string().parse(init.body)),
            });

            return Response.json({ sha: created });
          }

          if (url.endsWith("/issues/431")) {
            return Response.json({ created_at: createdAt });
          }

          if (url.endsWith(ref)) {
            return Response.json({ object: { sha: head } });
          }

          if (url.includes("/commits?")) {
            const page = Number(new URL(url).searchParams.get("page"));
            reads.push(page);

            return pages[page - 1];
          }

          return Response.json({ tree: { sha: "d".repeat(40) } });
        },
      );

      return { reads, writes };
    }

    it.each([99, 100, 200, 2999])(
      "reuses a marked commit after %i newer commits without writing",
      async (newer) => {
        const { writes } = serveSafeFix([
          ...Array.from({ length: Math.floor(newer / 100) }, () =>
            Response.json(fullPage),
          ),
          Response.json([...fullPage.slice(0, newer % 100), previous]),
        ]);

        await expect(performEveGithubOperation(input)).resolves.toEqual({
          resourceId: previous.sha,
          resourceUrl: previous.html_url,
        });
        expect(writes).toEqual([]);
      },
    );

    it("writes once after exhausting the history and reuses the result on retry", async () => {
      const otherRun = runIdFor("two");

      const first = serveSafeFix([
        Response.json([
          ...fullPage.slice(1),
          {
            ...previous,
            commit: { message: `eve-operation:push_safe_fix:${otherRun}` },
          },
        ]),
        Response.json([]),
      ]);

      await expect(performEveGithubOperation(input)).resolves.toEqual({
        resourceId: created,
      });
      expect(first.reads).toEqual([1, 2]);
      expect(first.writes.map(({ method }) => method)).toEqual([
        "POST",
        "POST",
        "PATCH",
      ]);

      const commit = first.writes[1]?.body;

      expect(commit).toMatchObject({
        message: previous.commit.message,
        parents: [initialHead],
      });
      expect(first.writes[2]?.body).toEqual({
        force: false,
        sha: created,
      });

      const retry = serveSafeFix(
        [Response.json([{ sha: created, commit }])],
        created,
      );

      await expect(performEveGithubOperation(input)).resolves.toEqual({
        resourceId: created,
      });
      expect(retry.writes).toEqual([]);
    });

    it.each([403, 429, 500])(
      "withholds writes when page two fails with HTTP %i",
      async (status) => {
        const { writes } = serveSafeFix([
          Response.json(fullPage),
          Response.json({}, { status }),
        ]);

        await expect(performEveGithubOperation(input)).rejects.toMatchObject({
          status,
        });
        expect(writes).toEqual([]);
      },
    );

    it("withholds writes on an incomplete commit record", async () => {
      const { writes } = serveSafeFix([
        Response.json(fullPage),
        Response.json([{ commit: previous.commit }]),
      ]);

      await expect(performEveGithubOperation(input)).rejects.toThrow(
        "unexpected response",
      );
      expect(writes).toEqual([]);
    });

    it("withholds writes without an issue creation time", async () => {
      const { writes } = serveSafeFix([], initialHead, null);
      await expect(performEveGithubOperation(input)).rejects.toThrow(
        z.ZodError,
      );
      expect(writes).toEqual([]);
    });

    it("withholds writes if the final allowed page is full", async () => {
      const { reads, writes } = serveSafeFix(
        Array.from({ length: 30 }, () => Response.json(fullPage)),
      );

      await expect(performEveGithubOperation(input)).rejects.toThrow(
        "commit page limit",
      );
      expect(reads).toHaveLength(30);
      expect(writes).toEqual([]);
    });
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

    serveGithub(
      [
        `GET ${repository}/issues/431`,
        `GET ${repository}/git/ref/heads/eve%2Fissue-431-fix`,
        `GET ${repository}/git/ref/heads/develop`,
        `POST ${repository}/git/refs`,
      ],
      fetchMock,
    );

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

    serveGithub(
      [`GET ${repository}/issues/431`, `GET ${repository}/pulls/99`],
      fetchMock,
    );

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

    serveGithub(
      [`GET ${repository}/issues?state=all&per_page=100&page=1`],
      fetchMock,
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
        runId,
      }),
    ).resolves.toEqual({
      resourceId: "77",
      resourceUrl: "https://github.com/Asymmetric-al/core/issues/77",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("rejects a created issue that GitHub returns without a number", async () => {
    serveGithub(
      [
        `GET ${repository}/issues?state=all&per_page=100&page=1`,
        `POST ${repository}/issues`,
      ],
      vi
        .fn<() => Promise<Response>>()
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

    serveGithub(
      [
        `GET ${repository}/issues/431`,
        `GET ${repository}/pulls/99`,
        `PATCH ${repository}/pulls/99`,
      ],
      fetchMock,
    );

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

  describe("open_pull_request on a reused issue branch", () => {
    const runId = "33333333-3333-4333-8333-333333333333";

    function pullPage(page: number) {
      return `GET ${repository}/pulls?state=all&head=Asymmetric-al%3Aeve%2Fissue-431-fix&per_page=100&page=${page}`;
    }

    function openPullRequest() {
      return performEveGithubOperation({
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
        request: {
          operation: "open_pull_request",
          productDirection: false,
          baseBranch: "develop",
          body: "Bounded fix.\n\nCloses #431",
          branch: "eve/issue-431-fix",
          issueNumber: 431,
          title: "Fix issue 431",
        },
        runId,
      });
    }

    function pullRequest(
      number: number,
      state: "closed" | "open",
      mergedAt: string | null = null,
      base = "develop",
    ) {
      return {
        base: { ref: base },
        html_url: `https://github.com/Asymmetric-al/core/pull/${number}`,
        merged_at: mergedAt,
        number,
        state,
      };
    }

    function closedOnOtherBases() {
      return Array.from({ length: 100 }, (_, index) =>
        pullRequest(200 - index, "closed", null, "production"),
      );
    }

    function serveHistory(...pages: Response[]) {
      serveGithub(
        [
          `GET ${repository}/issues/431`,
          ...pages.map((_, index) => pullPage(index + 1)),
        ],
        async (url) => {
          const page = new URL(url).searchParams.get("page");

          return page === null ? Response.json({}) : pages[Number(page) - 1];
        },
      );
    }

    it("refuses to replace a closed pull request on a later page", async () => {
      serveHistory(
        Response.json(closedOnOtherBases()),
        Response.json([pullRequest(99, "closed")]),
      );

      await expect(openPullRequest()).rejects.toThrow(
        "Pull request #99 on eve/issue-431-fix is closed",
      );
    });

    it("refuses an open pull request targeting another base on a later page", async () => {
      serveHistory(
        Response.json(closedOnOtherBases()),
        Response.json([pullRequest(99, "open", null, "production")]),
      );

      await expect(openPullRequest()).rejects.toThrow(
        "targets production, not develop",
      );
    });

    it("reuses a later open match even after seeing a closed match", async () => {
      const firstPage = closedOnOtherBases();
      firstPage[0] = pullRequest(200, "closed");
      serveHistory(
        Response.json(firstPage),
        Response.json([pullRequest(99, "open")]),
      );

      await expect(openPullRequest()).resolves.toEqual({
        resourceId: "99",
        resourceUrl: "https://github.com/Asymmetric-al/core/pull/99",
      });
    });

    it("does not create a pull request when a later page fails", async () => {
      serveHistory(
        Response.json(closedOnOtherBases()),
        Response.json({}, { status: 503 }),
      );

      await expect(openPullRequest()).rejects.toThrow("failed (503)");
    });

    it("refuses to create a pull request when every page up to the limit is full", async () => {
      serveHistory(
        ...Array.from({ length: 30 }, () =>
          Response.json(closedOnOtherBases()),
        ),
      );

      await expect(openPullRequest()).rejects.toThrow(
        "could not check the full pull request history",
      );
    });

    it("opens a marked pull request when the branch has none", async () => {
      const fetchMock = vi
        .fn<(url: string, init: RequestInit) => Promise<Response>>()
        .mockResolvedValueOnce(Response.json({}))
        .mockResolvedValueOnce(Response.json([]))
        .mockResolvedValueOnce(
          Response.json(pullRequest(101, "open"), { status: 201 }),
        );

      serveGithub(
        [
          `GET ${repository}/issues/431`,
          pullPage(1),
          `POST ${repository}/pulls`,
        ],
        fetchMock,
      );

      await expect(openPullRequest()).resolves.toEqual({
        resourceId: "101",
        resourceUrl: "https://github.com/Asymmetric-al/core/pull/101",
      });

      const created = fetchMock.mock.calls[2]?.[1];
      expect(created?.method).toBe("POST");
      expect(created?.body).toEqual(
        expect.stringContaining(
          `<!-- eve:github-operation:open_pull_request:${runId} -->`,
        ),
      );
    });

    it("reuses the open pull request even when a closed one is listed first", async () => {
      serveHistory(
        Response.json([pullRequest(99, "closed"), pullRequest(100, "open")]),
      );

      await expect(openPullRequest()).resolves.toEqual({
        resourceId: "100",
        resourceUrl: "https://github.com/Asymmetric-al/core/pull/100",
      });
    });

    it("refuses to report a closed pull request as opened and does not replace it", async () => {
      serveHistory(Response.json([pullRequest(99, "closed")]));

      await expect(openPullRequest()).rejects.toThrow(
        "Pull request #99 on eve/issue-431-fix is closed. Eve does not reopen or replace a closed pull request.",
      );
    });

    it("refuses to report a merged pull request as opened", async () => {
      serveHistory(
        Response.json([pullRequest(99, "closed", "2026-12-01T00:00:00Z")]),
      );

      await expect(openPullRequest()).rejects.toThrow(
        "Pull request #99 on eve/issue-431-fix is merged. Eve does not reopen or replace a closed pull request.",
      );
    });

    it("does not report an open pull request to another base as the requested one", async () => {
      serveHistory(
        Response.json([
          pullRequest(100, "open", null, "production"),
          pullRequest(99, "closed"),
        ]),
      );

      await expect(openPullRequest()).rejects.toThrow(
        "Pull request #99 on eve/issue-431-fix is closed. Eve does not reopen or replace a closed pull request.",
      );
    });

    it("refuses to open a second pull request beside an open one to another base", async () => {
      serveHistory(
        Response.json([pullRequest(100, "open", null, "production")]),
      );

      await expect(openPullRequest()).rejects.toThrow(
        "Pull request #100 on eve/issue-431-fix targets production, not develop. Eve does not reuse or retarget it.",
      );
    });

    it("opens a pull request to the requested base after a full page of closed requests to another base", async () => {
      const fetchMock = vi
        .fn<(url: string, init: RequestInit) => Promise<Response>>()
        .mockResolvedValueOnce(Response.json({}))
        .mockResolvedValueOnce(Response.json(closedOnOtherBases()))
        .mockResolvedValueOnce(Response.json([]))
        .mockResolvedValueOnce(
          Response.json(pullRequest(201, "open"), { status: 201 }),
        );

      serveGithub(
        [
          `GET ${repository}/issues/431`,
          pullPage(1),
          pullPage(2),
          `POST ${repository}/pulls`,
        ],
        fetchMock,
      );

      await expect(openPullRequest()).resolves.toEqual({
        resourceId: "201",
        resourceUrl: "https://github.com/Asymmetric-al/core/pull/201",
      });
      expect(fetchMock.mock.calls[3]?.[1]?.body).toEqual(
        expect.stringContaining('"base":"develop"'),
      );
    });
  });
});
