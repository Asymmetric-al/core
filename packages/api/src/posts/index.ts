import { hasContextRoleClass } from "@asym/auth/context";
import { custodyImagePath } from "@asym/database/media-address";
import {
  fetchUserPostInteractions,
  toUserPostInteractionSets,
} from "@asym/database/supabase/post-interactions";
import { NextResponse } from "next/server";
import { z } from "zod";

import { createMissionaryPost } from "./create";
import { FEED_POST_SELECT, forReader } from "./select";
import type { FeedPostRow } from "./select";
import { postsQuerySchema, postWriteSchema } from "../schemas/posts";
import { logApiError, readJsonBodyOrNull } from "../shared/http-errors";
import {
  missionaryScope,
  resolveWorkspaceWorker,
} from "../shared/missionary-authority";
import { withOperation } from "../shared/with-operation";

import type { RequestSessionClient } from "../shared/request-session-client";

const NO_STORE = { "Cache-Control": "private, no-store" };

function readCreateKey(request: Request): string | null {
  const sent = request.headers.get("idempotency-key");

  if (sent === null) {
    return crypto.randomUUID();
  }

  const parsed = z.guid().safeParse(sent.trim());

  return parsed.success ? parsed.data.toLowerCase() : null;
}

const feedPostAuthorRowSchema = z.object({
  post_id: z.string(),
  author_id: z.string().nullable().optional().default(null),
  post_author_public_name: z.string().nullable().optional().default(null),
  post_author_photo: z.string().nullable().optional().default(null),
});

const feedPostAuthorsSchema = z.array(feedPostAuthorRowSchema);

async function withPostAuthors<T extends FeedPostRow>(
  sessionClient: RequestSessionClient,
  posts: T[],
) {
  if (posts.length === 0) {
    return [];
  }

  const { data, error: readError } = await sessionClient.rpc(
    "feed_post_authors",
    {
      p_post_ids: posts.map((post) => post.id),
    },
  );

  if (readError) {
    throw readError;
  }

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
  const ctx = auth;
  const { searchParams } = new URL(request.url);

  const { limit, offset, status, scope, id } = postsQuerySchema.parse({
    limit: searchParams.get("limit") ?? "10",
    offset: searchParams.get("offset") ?? "0",
    status: searchParams.get("status") ?? "published",
    scope: searchParams.get("scope") ?? "feed",
    id: searchParams.get("id"),
  });

  const ownUpdates = status !== "published" || scope === "own";

  if (ownUpdates && !hasContextRoleClass(ctx, "missionary")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const workerId = ownUpdates
    ? await resolveWorkspaceWorker(sessionClient, missionaryScope(ctx))
    : null;

  let query = sessionClient
    .from("posts")
    .select(FEED_POST_SELECT)
    .eq("tenant_id", ctx.tenantId)
    .eq("status", status)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(offset, offset + limit - 1);

  if (workerId) {
    query = query
      .eq("ministry_assignment_id", workerId)
      .eq("author_user_id", ctx.userId);
  }

  if (id) {
    query = query.eq("id", id);
  }

  const { data, error } = await query;

  if (error) {
    throw error;
  }

  const postRows: FeedPostRow[] = data ?? [];
  const posts = await withPostAuthors(sessionClient, postRows);

  if (posts.length === 0) {
    return NextResponse.json({ posts: [] }, { headers: NO_STORE });
  }

  const interactionRows = await fetchUserPostInteractions(
    sessionClient,
    ctx.userId,
    posts.map((post) => post.id),
  );

  const { likedPostIds, prayedPostIds } =
    toUserPostInteractionSets(interactionRows);

  const postsWithStatus = posts.map((post) => ({
    ...forReader(post, ctx.userId),
    user_liked: likedPostIds.has(post.id),
    user_prayed: prayedPostIds.has(post.id),
  }));

  return NextResponse.json({ posts: postsWithStatus }, { headers: NO_STORE });
});

export const POST = withOperation(
  async ({ sessionClient, auth, request }) => {
    const ctx = auth;
    const parsed = postWriteSchema.safeParse(await readJsonBodyOrNull(request));

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid update" },
        { status: 400 },
      );
    }

    const createKey = readCreateKey(request);

    if (createKey === null) {
      return NextResponse.json(
        { error: "Idempotency-Key must be a UUID." },
        { status: 400 },
      );
    }

    const result = await createMissionaryPost({
      supabase: sessionClient,
      auth: ctx,
      createKey,
      input: parsed.data,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, code: result.code, id: result.id },
        { status: result.status },
      );
    }

    const unnamed: Awaited<ReturnType<typeof withPostAuthors>>[number] = {
      ...result.post,
      author: null,
      post_author_public_name: null,
    };

    let post = unnamed;

    try {
      const [named] = await withPostAuthors(sessionClient, [result.post]);

      if (named) {
        post = named;
      }
    } catch (error) {
      logApiError("posts.create.author_name", error);
    }

    return NextResponse.json(
      result.revision ? { post, revision: result.revision } : { post },
      { status: 201 },
    );
  },
  { roleClasses: ["missionary"] },
);
