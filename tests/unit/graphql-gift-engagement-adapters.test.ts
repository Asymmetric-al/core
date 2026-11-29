import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const revalidateTag = vi.hoisted(() => vi.fn());

vi.mock("next/cache", () => ({
  revalidateTag,
}));

import {
  addGraphQLMinistryUpdateComment,
  applyGraphQLMinistryUpdateReaction,
} from "../../packages/graphql/ministry-update-engagement";

const repoRoot = resolve(import.meta.dirname, "../..");

function readRepoFile(...parts: string[]) {
  return readFileSync(resolve(repoRoot, ...parts), "utf8");
}

describe("GraphQL Ministry Update engagement adapter", () => {
  const rpc = vi.fn();

  beforeEach(() => {
    rpc.mockReset();
    revalidateTag.mockReset();
  });

  it("returns true when a like applies", async () => {
    rpc.mockResolvedValue({ data: { applied: true }, error: null });

    await expect(
      applyGraphQLMinistryUpdateReaction({
        rpc,
        kind: "like",
        postId: "post-1",
        userId: "user-1",
        tenantId: "tenant-1",
      }),
    ).resolves.toBe(true);

    expect(rpc).toHaveBeenCalledWith("atomic_like_post", {
      p_post_id: "post-1",
      p_user_id: "user-1",
      p_tenant_id: "tenant-1",
    });
  });

  it("returns true when a like is already applied", async () => {
    rpc.mockResolvedValue({ data: { applied: false }, error: null });

    await expect(
      applyGraphQLMinistryUpdateReaction({
        rpc,
        kind: "like",
        postId: "post-1",
        userId: "user-1",
        tenantId: "tenant-1",
      }),
    ).resolves.toBe(true);
  });

  it("throws Post not found for a missing Ministry Update", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "P0002", message: "no rows" },
    });

    await expect(
      applyGraphQLMinistryUpdateReaction({
        rpc,
        kind: "pray",
        postId: "missing",
        userId: "user-1",
        tenantId: "tenant-1",
      }),
    ).rejects.toThrow("Post not found");
  });

  it("returns the new comment id without revalidating", async () => {
    rpc.mockResolvedValue({
      data: { comment_id: "comment-1", applied: true },
      error: null,
    });

    await expect(
      addGraphQLMinistryUpdateComment({
        rpc,
        postId: "post-1",
        userId: "user-1",
        tenantId: "tenant-1",
        content: "Praying with you.",
      }),
    ).resolves.toBe("comment-1");

    expect(rpc).toHaveBeenCalledWith("atomic_add_post_comment", {
      p_post_id: "post-1",
      p_user_id: "user-1",
      p_tenant_id: "tenant-1",
      p_content: "Praying with you.",
    });
    expect(revalidateTag).not.toHaveBeenCalled();
  });
});

describe("GraphQL Gift and engagement source guards", () => {
  it("keeps GraphQL mutations off direct Gift and engagement RPCs", () => {
    const handler = readRepoFile("packages/graphql/handler.ts");
    expect(handler).not.toContain("begin_donation_saga");
    expect(handler).not.toContain("atomic_like_post");
    expect(handler).not.toContain("atomic_unlike_post");
    expect(handler).not.toContain("atomic_pray_for_post");
    expect(handler).not.toContain("atomic_unpray_for_post");
    expect(handler).not.toContain("atomic_add_post_comment");
  });

  it("revalidates Ministry Update tags through the public CACHE_TAGS seam, and no tenant-wide posts tag (AL-2680)", () => {
    const handler = readRepoFile("packages/graphql/handler.ts");
    const apiPackage = JSON.parse(
      readRepoFile("packages/api/package.json"),
    ) as { exports: Record<string, string> };

    expect(apiPackage.exports["./shared/cache-tags"]).toBe(
      "./src/shared/cache-tags.ts",
    );
    expect(handler).toContain('from "@asym/api/shared/cache-tags"');
    expect(handler).not.toContain("CACHE_TAGS.tenantPosts");
    expect(handler).toContain("CACHE_TAGS.post");
    expect(handler).toContain("revalidateTags");
    expect(handler).not.toContain("posts:tenant:");
    expect(handler).not.toContain('from "next/cache"');
  });

  it("passes Yoga rpc through to engagement commands without a second envelope wrap", () => {
    const engagement = readRepoFile(
      "packages/graphql/ministry-update-engagement.ts",
    );
    expect(engagement).toContain("MinistryUpdateReactionRpcInvoker");
    expect(engagement).toContain("MinistryUpdateCommentRpcInvoker");
    expect(engagement).not.toContain("GraphQLEngagementRpcClient");
    expect(engagement).not.toContain("input.supabaseAdmin.rpc");
  });

  it("moves HTTP reaction adapters onto the shared command", () => {
    const handlers = readRepoFile(
      "packages/api/src/posts/reaction-route-handlers.ts",
    );
    const like = readRepoFile("packages/api/src/posts/like.ts");
    const prayer = readRepoFile("packages/api/src/posts/prayer.ts");
    const fire = readRepoFile("packages/api/src/posts/fire.ts");

    expect(handlers).not.toContain("atomic_like_post");
    expect(like).not.toContain("atomic_like_post");
    expect(prayer).not.toContain("atomic_pray_for_post");
    expect(fire).not.toContain("atomic_fire_post");
  });
});
