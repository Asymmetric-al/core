import { NextResponse } from "next/server";
import { z } from "zod";

import { readCommentAuthors } from "./authors";
import type { CommentAuthor } from "./authors";
import {
  ApiHttpError,
  logApiError,
  toErrorResponse,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { postgrestQuoted } from "../shared/postgrest-filter-values";

import type { ModerationCommentsAnswer } from "../moderation-answers";

const DATA_API_ROW_LIMIT = 1000;
const DEFAULT_PAGE_SIZE = 50;

function commentPageSize(value: string | null) {
  const parsed = Number.parseInt(value ?? "", 10);

  return Number.isFinite(parsed) && parsed > 0
    ? Math.min(parsed, DATA_API_ROW_LIMIT - 1)
    : DEFAULT_PAGE_SIZE;
}

const commentCursorSchema = z.object({
  createdAt: z.iso.datetime({ offset: true }).nullable(),
  id: z.guid(),
});

type CommentCursor = z.infer<typeof commentCursorSchema>;

function encodeCommentCursor(cursor: CommentCursor) {
  return Buffer.from(JSON.stringify(cursor), "utf-8").toString("base64url");
}

function decodeCommentCursor(after: string): CommentCursor | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(Buffer.from(after, "base64url").toString("utf-8"));
  } catch {
    return null;
  }

  const cursor = commentCursorSchema.safeParse(parsed);

  return cursor.success ? cursor.data : null;
}

function readCommentCursor(after: string | null) {
  if (after === null) {
    return null;
  }

  const cursor = decodeCommentCursor(after);

  if (!cursor) {
    throw new ApiHttpError(
      400,
      "The page cursor does not fit this list.",
      undefined,
      "INVALID_CURSOR",
    );
  }

  return cursor;
}

export const GET = withOperation(
  async ({ auth, sessionClient, request }) => {
    const { searchParams } = new URL(request.url);
    const limit = commentPageSize(searchParams.get("limit"));
    const cursor = readCommentCursor(searchParams.get("after"));
    const postId = searchParams.get("postId");

    let query = sessionClient
      .from("post_comments")
      .select(
        `
        id,
        post_id,
        user_id,
        parent_id,
        content,
        created_at,
        updated_at,
        tenant_id,
        post:posts!post_comments_same_tenant_post_fkey!inner(id, content, ministry_assignment_id, tenant_id)
      `,
        { count: cursor ? undefined : "exact" },
      )
      .eq("post.tenant_id", auth.tenantId);

    if (postId) {
      query = query.eq("post_id", postId);
    }

    if (cursor?.createdAt) {
      query = query
        .lte("created_at", cursor.createdAt)
        .or(
          `created_at.lt.${postgrestQuoted(cursor.createdAt)},id.lt.${cursor.id}`,
        );
    } else if (cursor) {
      query = query.or(
        `and(created_at.is.null,id.lt.${cursor.id}),created_at.not.is.null`,
      );
    }

    query = query
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit + 1);

    const { data: rows, error, count } = await query;

    if (error) {
      logApiError("admin.comments.list", error);

      return toErrorResponse(error);
    }

    const comments = (rows ?? []).slice(0, limit);
    const last = comments.at(-1);

    const nextCursor =
      (rows ?? []).length > limit && last
        ? encodeCommentCursor({ createdAt: last.created_at, id: last.id })
        : null;

    const authorIds = [
      ...new Set(
        comments
          .map((comment) => comment.user_id)
          .filter((id): id is string => !!id),
      ),
    ];

    let authors: Map<string, CommentAuthor>;

    try {
      authors = await readCommentAuthors(sessionClient, authorIds);
    } catch (authorError) {
      logApiError("admin.comments.authors", authorError);

      return NextResponse.json(
        { error: "Failed to load comment authors." },
        { status: 500 },
      );
    }

    return NextResponse.json({
      comments: comments.map((comment) => ({
        ...comment,
        author: authors.get(comment.user_id ?? "") ?? null,
      })),
      total: count ?? null,
      nextCursor,
    } satisfies ModerationCommentsAnswer);
  },
  { capability: "admin.dashboard.access" },
);
