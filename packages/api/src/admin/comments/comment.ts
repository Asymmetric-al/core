import { visitorAddress } from "@asym/auth/visitor-address";
import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";

import { readCommentAuthors } from "./authors";
import { runCommand } from "../../shared/command-rpc";
import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

type CommentContext = { params: Promise<{ commentId: string }> };

const NOT_FOUND = "Comment not found";

export const PATCH = withOperation<CommentContext>(
  async ({ auth, request, sessionClient }, context) => {
    const { commentId } = await context!.params;
    const body = (await ensureJsonBody(request)) as { content?: string };

    const comment = await runCommand<{ user_id?: string | null } | null>(
      sessionClient.rpc(
        "update_admin_post_comment",
        rpcArgs("update_admin_post_comment", {
          p_tenant_id: auth.tenantId,
          p_comment_id: commentId,
          p_content: body.content ?? null,
        }),
      ),
      { notFound: NOT_FOUND, fallback: "Failed to update comment" },
    );

    if (!comment) {
      return NextResponse.json({ error: NOT_FOUND }, { status: 404 });
    }

    const authors = comment.user_id
      ? await readCommentAuthors(sessionClient, [comment.user_id])
      : new Map();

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
    const { commentId } = await context!.params;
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
