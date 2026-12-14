import { NextResponse } from "next/server";

import { readCommentAuthors } from "./authors";
import type { CommentAuthor } from "./authors";
import { logApiError, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

import type { ModerationCommentsAnswer } from "../moderation-answers";

export const GET = withOperation(
  async ({ auth, sessionClient, request }) => {
    const { searchParams } = new URL(request.url);
    const limit = Number.parseInt(searchParams.get("limit") || "50", 10);
    const offset = Number.parseInt(searchParams.get("offset") || "0", 10);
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
        { count: "exact" },
      )
      .eq("post.tenant_id", auth.tenantId);

    if (postId) {
      query = query.eq("post_id", postId);
    }

    query = query
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1);

    const { data: comments, error, count } = await query;

    if (error) {
      logApiError("admin.comments.list", error);

      return toErrorResponse(error);
    }

    const authorIds = [
      ...new Set(
        (comments ?? [])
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
      comments: (comments ?? []).map((comment) => ({
        ...comment,
        author: authors.get(comment.user_id ?? "") ?? null,
      })),
      total: count ?? null,
    } satisfies ModerationCommentsAnswer);
  },
  { capability: "admin.dashboard.access" },
);
