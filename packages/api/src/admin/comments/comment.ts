import { visitorAddress } from "@asym/auth/visitor-address";
import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { readCommentAuthors } from "./authors";
import type { CommentAuthor } from "./authors";
import { runCommand } from "../../shared/command-rpc";
import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

type CommentContext = { params: Promise<{ commentId: string }> };

const NOT_FOUND = "Comment not found";

const updatedCommentSchema = z.looseObject({
  user_id: z.string().nullable().optional(),
});

const patchCommentBodySchema = z.object({
  content: z.string().nullable().optional(),
});

export const PATCH = withOperation<CommentContext>(
  async ({ auth, request, sessionClient }, context) => {
    const resolvedParams = await context?.params;
    const commentId = resolvedParams?.commentId;

    if (!commentId) {
      return NextResponse.json({ error: NOT_FOUND }, { status: 404 });
    }

    const parsedBody = patchCommentBodySchema.safeParse(
      await ensureJsonBody(request),
    );

    if (!parsedBody.success) {
      return NextResponse.json(
        { error: "Invalid comment update" },
        { status: 400 },
      );
    }

    const reply = await runCommand(
      sessionClient.rpc(
        "update_admin_post_comment",
        rpcArgs("update_admin_post_comment", {
          p_tenant_id: auth.tenantId,
          p_comment_id: commentId,
          p_content: parsedBody.data.content ?? null,
        }),
      ),
      { notFound: NOT_FOUND, fallback: "Failed to update comment" },
    );

    if (reply === null) {
      return NextResponse.json({ error: NOT_FOUND }, { status: 404 });
    }

    const parsed = updatedCommentSchema.safeParse(reply);

    if (!parsed.success) {
      throw new ApiHttpError(500, "Failed to update comment");
    }

    const comment = parsed.data;

    const authors = comment.user_id
      ? await readCommentAuthors(sessionClient, [comment.user_id])
      : new Map<string, CommentAuthor>();

    return NextResponse.json({
      comment: {
        ...comment,
        author: authors.get(comment.user_id ?? "") ?? null,
      },
    });
  },
  { capability: "admin.dashboard.access" },
);

export const DELETE = withOperation<CommentContext>(
  async ({ auth, request, sessionClient }, context) => {
    const resolvedParams = await context?.params;
    const commentId = resolvedParams?.commentId;

    if (!commentId) {
      return NextResponse.json({ error: NOT_FOUND }, { status: 404 });
    }

    await runCommand(
      sessionClient.rpc(
        "delete_admin_post_comment_thread",
        rpcArgs("delete_admin_post_comment_thread", {
          p_tenant_id: auth.tenantId,
          p_comment_id: commentId,
          p_ip_address: visitorAddress(request),
          p_user_agent: request.headers.get("user-agent"),
        }),
      ),
      { notFound: NOT_FOUND, fallback: "Failed to delete comment" },
    );

    return NextResponse.json({ success: true });
  },
  { capability: "admin.dashboard.access" },
);
