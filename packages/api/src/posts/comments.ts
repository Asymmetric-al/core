import {
  getAuthContext,
  requestScopeOf,
  scopeRefusedHeaders,
} from "@asym/auth/context";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  CommentsForReaderError,
  readCommentsForReader,
} from "./comments-for-reader";
import { logApiError, respondToSessionOutage } from "../shared/http-errors";
import { createRequestSessionClient } from "../shared/request-session-client";

export interface PostCommentView {
  id: string;
  post_id: string | null;
  parent_id: string | null;
  content: string;
  created_at: string | null;
  updated_at: string | null;
  user: {
    id: null;
    first_name: string;
    last_name: string;
    avatar_url: string | null;
  };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ postId: string }> },
) {
  // Explicit auth check — do not rely on RLS alone. (finding 06 Gap 3)
  const auth = await getAuthContext(request).catch(respondToSessionOutage);

  if (auth instanceof Response) {
    return auth;
  }

  // Not `!auth.userId`: a person whose proposed scope the resolver refused
  // keeps their user id and has no scope (check of the fix lists, JR8). The
  // refusal carries its mark, so the page retires its document (JB1).
  if (!auth.isAuthenticated) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: scopeRefusedHeaders(auth) },
    );
  }

  // The caller's own token, sending the tenant and assignment the resolver
  // selected for this request (plan 5.4; AL-2675): the bearer token first,
  // as `getAuthContext` authenticated it, otherwise the cookies (JB13).
  const supabase = await createRequestSessionClient(
    request,
    requestScopeOf(auth),
  );

  const { postId } = await params;

  if (!z.guid().safeParse(postId).success || !auth.tenantId) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  const { data: post, error: postError } = await supabase
    .from("posts")
    .select("id")
    .eq("id", postId)
    .eq("tenant_id", auth.tenantId)
    .maybeSingle();

  if (postError) {
    logApiError("posts.comments.read_post", postError);

    return NextResponse.json(
      { error: "Couldn’t read that update’s comments." },
      { status: 500 },
    );
  }

  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  let comments;

  try {
    comments = await readCommentsForReader(supabase, postId);
  } catch (error) {
    if (!(error instanceof CommentsForReaderError)) {
      throw error;
    }

    if (error.cause !== undefined) {
      logApiError("posts.comments.read", error.cause);
    }

    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const view: PostCommentView[] = comments.map(
    ({ author_name, author_avatar_url, ...comment }) => ({
      ...comment,
      user: {
        id: null,
        first_name: author_name ?? "",
        last_name: "",
        avatar_url: author_avatar_url,
      },
    }),
  );

  return NextResponse.json(
    { comments: view },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

/** Read-only demo: no-op so UI does not break; comments are client-only. */
export async function POST(
  _request: NextRequest,
  _context: { params: Promise<{ postId: string }> },
) {
  return NextResponse.json({ success: true, readOnlyDemo: true });
}
