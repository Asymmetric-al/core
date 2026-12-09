import { ScopeRefusedError, type AuthContext } from "@asym/auth/context";

import { postIdParamSchema } from "../schemas/posts";
import { ApiHttpError, toApiHttpError } from "../shared/http-errors";

import type { createClient } from "@asym/database/supabase/server";

type PostsRouteSupabaseClient = Awaited<ReturnType<typeof createClient>>;

export interface ReactionRouteContext {
  postId: string;
  userId: string;
  tenantId: string;
}

export async function resolveReactionRouteContext(
  auth: AuthContext,
  supabase: PostsRouteSupabaseClient,
  params: Promise<{ postId: string }>,
): Promise<ReactionRouteContext> {
  if (!auth.isAuthenticated || !auth.userId || !auth.tenantId) {
    if (auth.scopeRefused) throw new ScopeRefusedError(auth.assignmentDenial);
    throw new ApiHttpError(401, "Unauthorized");
  }
  const { postId } = postIdParamSchema.parse(await params);

  const { data: post, error: postError } = await supabase
    .from("posts")
    .select("tenant_id")
    .eq("id", postId)
    .eq("tenant_id", auth.tenantId)
    .single();

  if (postError) {
    if (postError.code === "PGRST116") {
      throw new ApiHttpError(404, "Post not found");
    }
    throw toApiHttpError(postError, "Failed to verify post");
  }

  if (post?.tenant_id !== auth.tenantId) {
    throw new ApiHttpError(404, "Post not found");
  }

  return {
    postId,
    userId: auth.userId,
    tenantId: auth.tenantId,
  };
}
