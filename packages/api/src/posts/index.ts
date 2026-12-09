import {
  hasContextRoleClass,
  type AuthenticatedContext,
} from "@asym/auth/context";
import { custodyImagePath } from "@asym/database/media-address";
import {
  fetchUserPostInteractions,
  toUserPostInteractionSets,
} from "@asym/database/supabase/post-interactions";
import { NextResponse } from "next/server";
import { z } from "zod";

import { createMissionaryPost } from "./create";
import { FEED_POST_SELECT, forReader, type FeedPostRow } from "./select";
import { postsQuerySchema, postWriteSchema } from "../schemas/posts";
import { readJsonBodyOrNull } from "../shared/http-errors";
import {
  missionaryScope,
  resolveWorkspaceWorker,
} from "../shared/missionary-authority";
import { withOperation } from "../shared/with-operation";

import type { RequestSessionClient } from "../shared/request-session-client";

const NO_STORE = { "Cache-Control": "private, no-store" };

const feedPostAuthorRowSchema = z.object({
  post_id: z.string(),
  author_id: z.string().nullable().optional().default(null),
  post_author_public_name: z.string().nullable().optional().default(null),
  post_author_photo: z.string().nullable().optional().default(null),
});

const feedPostAuthorsSchema = z.array(feedPostAuthorRowSchema);

type PostAuthorRpcClient = {
  rpc(
    fn: "feed_post_authors",
    args: { p_post_ids: string[] },
  ): PromiseLike<{
    data: unknown;
    error: { code?: string; message: string } | null;
  }>;
};

async function withPostAuthors<T extends FeedPostRow>(
  sessionClient: RequestSessionClient,
  posts: T[],
) {
  if (posts.length === 0) return [];
  const rpcClient = sessionClient as unknown as PostAuthorRpcClient;
  const { data, error: readError } = await rpcClient.rpc("feed_post_authors", {
    p_post_ids: posts.map((post) => post.id),
  });
  if (readError) throw readError;
  const parsedRows = feedPostAuthorsSchema.parse(data ?? []);
  const authors = new Map(parsedRows.map((row) => [row.post_id, row]));
  return posts.map((post) => {
    const row =
      post.worker_withheld === true ? undefined : authors.get(post.id);
    return {
      ...post,
      author: row?.author_id
        ? {
            id: row.author_id,
            avatar_url: custodyImagePath(row.post_author_photo),
          }
        : null,
      post_author_public_name: row?.post_author_public_name ?? null,
    };
  });
}

export const GET = withOperation(async ({ sessionClient, auth, request }) => {
  const ctx = auth as AuthenticatedContext;
  const { searchParams } = new URL(request.url);
  const { limit, offset, status, missionaryId, id } = postsQuerySchema.parse({
    limit: searchParams.get("limit") ?? "10",
    offset: searchParams.get("offset") ?? "0",
    status: searchParams.get("status") ?? "published",
    missionaryId: searchParams.get("missionaryId"),
    id: searchParams.get("id"),
  });

  const ownDrafts = status !== "published";
  if (ownDrafts && !hasContextRoleClass(ctx, "missionary")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const workerId = ownDrafts
    ? await resolveWorkspaceWorker(sessionClient, missionaryScope(ctx))
    : null;

  let query = sessionClient
    .from("posts")
    .select(FEED_POST_SELECT)
    .eq("tenant_id", ctx.tenantId)
    .eq("status", status)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);
  if (workerId) {
    query = query
      .eq("ministry_assignment_id", workerId)
      .eq("author_user_id", ctx.userId);
  } else if (missionaryId) {
    query = query.eq("missionary_id", missionaryId);
  }
  if (id) query = query.eq("id", id);

  const { data, error } = await query;
  if (error) throw error;

  const posts = await withPostAuthors(
    sessionClient,
    (data ?? []) as unknown as FeedPostRow[],
  );
  if (posts.length === 0) {
    return NextResponse.json({ posts: [] }, { headers: NO_STORE });
  }

  const interactionRows = await fetchUserPostInteractions(
    sessionClient,
    ctx.userId,
    posts.map((post) => post.id),
  );
  const { likedPostIds, prayedPostIds, firedPostIds } =
    toUserPostInteractionSets(interactionRows);

  const postsWithStatus = posts.map((post) => ({
    ...forReader(post, ctx.userId),
    user_liked: likedPostIds.has(post.id),
    user_prayed: prayedPostIds.has(post.id),
    user_fired: firedPostIds.has(post.id),
  }));

  return NextResponse.json({ posts: postsWithStatus }, { headers: NO_STORE });
});

export const POST = withOperation(
  async ({ sessionClient, auth, request }) => {
    const ctx = auth as AuthenticatedContext;
    const parsed = postWriteSchema.safeParse(await readJsonBodyOrNull(request));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid update" },
        { status: 400 },
      );
    }

    const result = await createMissionaryPost({
      supabase: sessionClient,
      auth: ctx,
      input: parsed.data,
    });
    if (!result.ok) {
      return NextResponse.json(
        result.code
          ? { error: result.error, code: result.code }
          : { error: result.error },
        { status: result.status },
      );
    }

    const unnamed = {
      ...result.post,
      author: null,
      post_author_public_name: null,
    };
    const post = await withPostAuthors(sessionClient, [result.post]).then(
      ([named]) => named ?? unnamed,
      (error: unknown) => {
        console.error(
          "[posts] naming a submitted update's author failed",
          error,
        );
        return unnamed;
      },
    );
    return NextResponse.json(
      result.revision ? { post, revision: result.revision } : { post },
      { status: 201 },
    );
  },
  { roleClasses: ["missionary"] },
);
