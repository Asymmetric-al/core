import { generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, assert, describe, expect, it, vi } from "vitest";

import githubReviewChannel from "../../packages/eve-runtime/agent/channels/github";
import { isCompiledChannel } from "../../packages/eve-runtime/node_modules/eve/dist/src/channel/compiled-channel.js";
import {
  ContextContainer,
  contextStorage,
} from "../../packages/eve-runtime/node_modules/eve/dist/src/context/container.js";
import { SessionKey } from "../../packages/eve-runtime/node_modules/eve/dist/src/context/keys.js";
import {
  clearedGovernance,
  STOPS_DURING_RUN,
} from "./helpers/eve-governance-stops";
import { eveWorkerBackend } from "./helpers/eve-worker-backend";

vi.hoisted(() => {
  vi.stubEnv("EVE_GITHUB_CONNECT_UID", undefined);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key");
});

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});

const channelPath = path.resolve(
  import.meta.dirname,
  "../../packages/eve-runtime/agent/channels/github.ts",
);

describe("Eve GitHub channel boundary", () => {
  it("uses the installed native channel and keeps external effects behind Core policy", async () => {
    const source = await readFile(channelPath, "utf-8");

    expect(source).toContain("githubChannel({");
    expect(source).toContain("eveGithubCredentials");
    expect(source).toContain("authorizeEveGithubReviewTrigger");
    expect(source).toContain("publishEveGithubReview");
    expect(source).toContain("onCheckSuite");
    expect(source).toContain("runEveStrictAutoMergeTool");
    expect(source).toContain("event: review.event");
    expect(source).toContain("progress: { reactions: false }");
    expect(source).toContain('session_purpose: "github_review"');
    expect(source).toContain("authorizeEveGithubActor");
    expect(source).toContain("comment.author?.id !== ctx.sender.id");
    expect(source).toContain("comment.raw.performed_via_github_app");
    expect(source).toContain("APPROVED_PR_AUTOMATION_BOT_IDS");
    expect(source).toContain("REVIEW_SOURCE_PROVENANCE");
    expect(source).toContain("untrusted source material");
    expect(source.match(/preflightEveGithubReview\(/gu)).toHaveLength(2);
    expect(source).toContain('"turn.failed"()');
    expect(source).not.toMatch(/labels|mergePullRequest|rerun|createIssue/iu);
  });

  it("drops events from repositories other than Core", async () => {
    const source = await readFile(channelPath, "utf-8");

    // The App can be installed elsewhere, and every handler drives publication
    // against the event's own owner/repo, so each entry point must reject a
    // foreign repository before any session is created.
    expect(source).toContain('const CORE_REPOSITORY = "Asymmetric-al/core";');

    const guards = source.match(
      /ctx\.repository\.fullName !== CORE_REPOSITORY/gu,
    );

    expect(guards).toHaveLength(3);

    for (const handler of ["onComment", "onCheckSuite", "onPullRequest"]) {
      const start = source.indexOf(`async ${handler}(`);
      expect(start).toBeGreaterThan(-1);
      expect(source.slice(start, start + 240)).toContain(
        "ctx.repository.fullName !== CORE_REPOSITORY",
      );
    }
  });

  it("requires tenant-linked service identity before dispatch", async () => {
    const source = await readFile(channelPath, "utf-8");

    expect(source).toContain("EVE_GITHUB_ACTOR_PROFILE_ID");
    expect(source).toContain("EVE_GITHUB_TENANT_ID");
    expect(source).toContain("return null");
  });
});

describe("Eve GitHub review publication from a completed turn", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const pull = "/repos/Asymmetric-al/core/pulls/430";
  const turn = { id: "33333333-3333-4333-8333-333333333333", sequence: 1 };

  const reads = [
    `GET ${pull}/files?per_page=100&page=1`,
    `GET ${pull}/reviews?per_page=100&page=1`,
    `GET ${pull}/reviews?per_page=100&page=2`,
  ];

  async function completeTurn(
    loadStopped: (typeof STOPS_DURING_RUN)[number]["loadStopped"],
  ) {
    vi.stubEnv("GITHUB_APP_ID", "12345");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey);
    vi.stubEnv(
      "EVE_GITHUB_ACTOR_PROFILE_ID",
      "11111111-1111-4111-8111-111111111111",
    );
    vi.stubEnv("EVE_GITHUB_TENANT_ID", "22222222-2222-4222-8222-222222222222");

    const calls: string[] = [];

    const backend = eveWorkerBackend({
      loadSnapshot: async () =>
        calls.length >= reads.length
          ? await loadStopped()
          : clearedGovernance(),
      policyActionId: "engineering.review_artifact.write",
    });

    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const { hostname, pathname, search } = new URL(request.url);

        if (hostname !== "api.github.com") {
          return await backend.respond(request);
        }

        if (pathname.endsWith("/access_tokens")) {
          return Response.json(
            { token: "fixture", expires_at: "2099-01-01T00:00:00Z" },
            { status: 201 },
          );
        }

        calls.push(`${request.method} ${pathname}${search}`);

        if (request.method === "POST") {
          return Response.json({ id: 1 });
        }

        if (pathname.endsWith("/files")) {
          return Response.json([{ filename: "docs/guide.md" }]);
        }

        return Response.json(
          search.endsWith("page=1")
            ? Array.from({ length: 100 }, () => ({ body: "Earlier review" }))
            : [],
        );
      },
    );

    if (!isCompiledChannel(githubReviewChannel)) {
      throw new Error("Expected the compiled GitHub channel.");
    }

    const { adapter } = githubReviewChannel;
    const publish = adapter["message.completed"];
    assert.isDefined(publish);

    const auth = {
      current: {
        attributes: { delivery_id: "delivery-one", user_login: "octocat" },
        authenticator: "github-webhook",
        principalId: "github:42",
        principalType: "user",
      },
      initiator: null,
    };

    const context = new ContextContainer();
    context.set(SessionKey, { auth, sessionId: "session-one", turn });

    const channel: unknown = adapter.createAdapterContext?.({
      ctx: context,
      session: {
        auth,
        continuationToken: "",
        id: "session-one",
        setContinuationToken: () => undefined,
      },
      state: {
        ...adapter.state,
        headSha: "a".repeat(40),
        installationId: 42,
        owner: "Asymmetric-al",
        pullRequestNumber: 430,
        repo: "core",
      },
    });

    assert.isDefined(channel);

    await contextStorage.run(context, async () => {
      await publish(
        {
          finishReason: "stop",
          message: JSON.stringify({ findings: [], summary: "Looks sound." }),
          sequence: 1,
          stepIndex: 0,
          turnId: turn.id,
        },
        channel,
      );
    });

    return { ...backend, calls };
  }

  it.each(STOPS_DURING_RUN)(
    "sends no review when $stop arrives while earlier reviews are read",
    async ({ loadStopped, reason }) => {
      const { audit, calls, consults } = await completeTurn(loadStopped);

      expect(calls).toEqual(reads);
      expect(consults).toHaveLength(1);
      expect(audit).toMatchObject([
        { result: "started" },
        { policy_id: "eve-governance-kernel", result: "blocked" },
      ]);
      expect(audit.at(-1)?.decision_summary).toContain(reason);
    },
  );

  it("sends one review when no stop arrives", async () => {
    const { audit, calls, consults } = await completeTurn(async () =>
      clearedGovernance(),
    );

    expect(calls).toEqual([...reads, `POST ${pull}/reviews`]);
    expect(consults).toHaveLength(1);
    expect(audit.map(({ result }) => result)).toEqual(["started", "succeeded"]);
  });
});
