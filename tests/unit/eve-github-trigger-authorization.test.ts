import { describe, expect, it, vi } from "vitest";

import {
  APPROVED_PR_AUTOMATION_BOT_IDS,
  authorizeEveGithubActor,
  authorizeEveGithubCheckSuite,
} from "../../packages/eve-runtime/src/github/authorize-trigger";

const actor = { id: 42, login: "member", type: "User" };

function github(state: string, permission: string) {
  return vi.fn(async ({ path }: { path: string; method: "GET" }) => ({
    status: 200,
    body: path.includes("/memberships/")
      ? { state, user: { id: 42 } }
      : { permission },
  }));
}

describe("Eve GitHub trigger authorization", () => {
  it.each(["write", "maintain", "admin"])(
    "accepts active private member with %s access",
    async (permission) => {
      const request = github("active", permission);
      await expect(authorizeEveGithubActor({ actor, request })).resolves.toBe(
        true,
      );
      expect(request.mock.calls.map(([call]) => call.path)).toEqual([
        "/orgs/Asymmetric-al/memberships/member",
        "/repos/Asymmetric-al/core/collaborators/member/permission",
      ]);
    },
  );

  it.each([
    ["active", "read"],
    ["pending", "write"],
    ["inactive", "admin"],
  ])("denies %s membership with %s permission", async (state, permission) => {
    await expect(
      authorizeEveGithubActor({
        actor,
        request: github(state, permission),
      }),
    ).resolves.toBe(false);
  });

  it("fails closed on revoked membership and lookup failure", async () => {
    const first = github("active", "write");
    await expect(
      authorizeEveGithubActor({ actor, request: first }),
    ).resolves.toBe(true);
    await expect(
      authorizeEveGithubActor({
        actor,
        request: github("inactive", "write"),
      }),
    ).resolves.toBe(false);
    const onLookupError = vi.fn<() => void>();
    await expect(
      authorizeEveGithubActor({
        actor,
        request: async () => {
          throw new Error("Members: read unavailable");
        },
        onLookupError,
      }),
    ).resolves.toBe(false);
    expect(onLookupError).toHaveBeenCalledOnce();
  });

  it("rejects mismatched numeric identity and bot-name spoofing", async () => {
    await expect(
      authorizeEveGithubActor({
        actor: { ...actor, id: 99 },
        request: github("active", "admin"),
      }),
    ).resolves.toBe(false);
    await expect(
      authorizeEveGithubActor({
        actor: { id: 99, login: "member[bot]", type: "Bot" },
        request: github("active", "admin"),
      }),
    ).resolves.toBe(false);
  });

  it("allows only a configured App proven by the signed event payload", async () => {
    const bot = { id: 99, login: "approved[bot]", type: "Bot" };
    const request = github("inactive", "none");
    const approvedAppIds = new Set([1234]);
    await expect(
      authorizeEveGithubActor({
        actor: bot,
        appProof: { id: 1234, slug: "approved" },
        approvedAppIds,
        request,
      }),
    ).resolves.toBe(true);
    expect(request).not.toHaveBeenCalled();
    await expect(
      authorizeEveGithubActor({
        actor: bot,
        appProof: { id: 4321, slug: "unknown" },
        approvedAppIds,
        request,
      }),
    ).resolves.toBe(false);
  });

  it.each([
    ["an array", [{ id: 1234, slug: "approved" }]],
    ["a string", "approved"],
    ["an empty slug", { id: 1234, slug: "" }],
    ["a string App ID", { id: "1234", slug: "approved" }],
    ["a missing slug", { id: 1234 }],
  ])(
    "denies a configured App whose signed proof is %s",
    async (_, appProof) => {
      await expect(
        authorizeEveGithubActor({
          actor: { id: 99, login: "approved[bot]", type: "Bot" },
          appProof,
          approvedAppIds: new Set([1234]),
          request: github("inactive", "none"),
        }),
      ).resolves.toBe(false);
    },
  );

  it("fails closed without reporting an unavailable lookup when GitHub answers 404", async () => {
    const lookupErrors: unknown[] = [];
    const notFound = Object.assign(new Error("Not Found"), { status: 404 });

    await expect(
      authorizeEveGithubActor({
        actor,
        onLookupError: (cause) => {
          lookupErrors.push(cause);
        },
        request: async () => {
          throw notFound;
        },
      }),
    ).resolves.toBe(false);
    expect(lookupErrors).toEqual([]);
  });

  it("denies a membership or permission body that GitHub did not shape as expected", async () => {
    for (const body of [
      { state: "active", user: null },
      { state: "active", user: { id: "42" } },
      [{ state: "active", user: { id: 42 } }],
    ]) {
      await expect(
        authorizeEveGithubActor({
          actor,
          request: async () => ({ body, status: 200 }),
        }),
      ).resolves.toBe(false);
    }

    await expect(
      authorizeEveGithubActor({
        actor,
        request: async ({ path }) => ({
          body: path.includes("/memberships/")
            ? { state: "active", user: { id: 42 } }
            : { permission: ["admin"] },
          status: 200,
        }),
      }),
    ).resolves.toBe(false);
  });

  it("accepts a configured immutable App bot account on signed PR events", async () => {
    await expect(
      authorizeEveGithubActor({
        actor: { id: 206_951_365, login: "cursor[bot]", type: "Bot" },
        approvedBotAccountIds: APPROVED_PR_AUTOMATION_BOT_IDS,
        request: github("inactive", "none"),
      }),
    ).resolves.toBe(true);
    await expect(
      authorizeEveGithubActor({
        actor: { id: 999, login: "cursor[bot]", type: "Bot" },
        approvedBotAccountIds: APPROVED_PR_AUTOMATION_BOT_IDS,
        request: github("inactive", "none"),
      }),
    ).resolves.toBe(false);
  });

  it.each([
    [301_899_336, false],
    [206_951_365, true],
    [199_175_422, true],
    [299_239_962, true],
  ])(
    "rejects the retired bot account and keeps approved App bot accounts (%i -> %s)",
    async (id, expected) => {
      await expect(
        authorizeEveGithubActor({
          actor: { id, login: "automation[bot]", type: "Bot" },
          approvedBotAccountIds: APPROVED_PR_AUTOMATION_BOT_IDS,
          request: github("inactive", "none"),
        }),
      ).resolves.toBe(expected);
    },
  );

  it("only accepts GitHub Actions check suites for automatic merge consideration", () => {
    expect(
      authorizeEveGithubCheckSuite({
        appId: 15_368,
        appSlug: "github-actions",
        conclusion: "success",
      }),
    ).toBe(true);
    expect(
      authorizeEveGithubCheckSuite({
        appId: 1,
        appSlug: "github-actions",
        conclusion: "success",
      }),
    ).toBe(false);
  });
});
