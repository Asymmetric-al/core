import { visitorAddress } from "@asym/auth/visitor-address";
import { rpcArgs } from "@asym/database/types";
import {
  WORKER_RECORD_NOT_SET_UP,
  WORKER_RECORD_NOT_SET_UP_MESSAGE,
} from "@asym/database/worker-record-state";
import { revalidateTag } from "next/cache";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import {
  commandClient,
  isWorkerRecordNotSetUp,
  savedUpdate,
  UPDATE_NOT_SAVED,
} from "./command-client";
import { normalizeStoredPostContent } from "./content";
import { FEED_POST_SELECT, forReader } from "./select";
import type { FeedPostRow } from "./select";
import { postIdParamSchema, postUpdateSchema } from "../schemas/posts";
import { CACHE_TAGS } from "../shared/cache-tags";
import {
  ApiHttpError,
  ensureJsonBody,
  logApiError,
  toApiHttpError,
} from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

type PostRouteContext = { params: Promise<{ postId: string }> };

function revalidatePostTags(postId: string) {
  revalidateTag(CACHE_TAGS.post(postId), "max");
}

function formatReadbackPost(
  post: FeedPostRow | null,
  userId: string,
): FeedPostRow | null {
  return post === null ? null : forReader(post, userId);
}

const patchPost = withOperation<PostRouteContext>(
  async ({ sessionClient, auth, request }, routeContext) => {
    const ctx = auth;

    if (!routeContext) {
      throw new ApiHttpError(400, "Missing post route parameters");
    }

    const { postId } = postIdParamSchema.parse(await routeContext.params);

    const {
      title,
      content,
      media,
      status,
      visibility,
      post_type,
      autosave,
      expected_updated_at,
    } = postUpdateSchema.parse(await ensureJsonBody(request));

    if (
      title === undefined ||
      content === undefined ||
      visibility === undefined ||
      status === undefined
    ) {
      return NextResponse.json(
        { error: "Send the update’s title, words, visibility and status." },
        { status: 400 },
      );
    }

    const { data: answer, error: commandError } = await commandClient(
      sessionClient,
    ).rpc(
      "save_ministry_update",
      rpcArgs("save_ministry_update", {
        p_tenant_id: ctx.tenantId,
        p_post_id: postId,
        p_title: title ?? null,
        p_content: normalizeStoredPostContent(content),
        p_media: media ?? null,
        p_visibility: visibility,
        p_post_type: post_type ?? null,
        p_publish: status === "published",
        p_expected_updated_at: expected_updated_at ?? null,
        p_expected_draft: autosave === true,
      }),
    );

    if (commandError) {
      if (commandError.code === "40001") {
        return NextResponse.json(
          {
            error:
              "This update changed while you were editing. Reload it before saving again.",
          },
          { status: 409 },
        );
      }

      if (isWorkerRecordNotSetUp(commandError)) {
        return NextResponse.json(
          {
            error: WORKER_RECORD_NOT_SET_UP_MESSAGE,
            code: WORKER_RECORD_NOT_SET_UP,
          },
          { status: 409 },
        );
      }

      if (commandError.code === "42501") {
        return NextResponse.json({ error: "Post not found" }, { status: 404 });
      }

      if (commandError.code === "22023") {
        return NextResponse.json(
          { error: commandError.message ?? "Invalid update" },
          { status: 400 },
        );
      }

      logApiError("posts.edit.save", commandError);

      return NextResponse.json({ error: UPDATE_NOT_SAVED }, { status: 500 });
    }

    revalidatePostTags(postId);
    const revision = savedUpdate(answer)?.revision ?? null;

    if (!revision) {
      console.error("[posts] save_ministry_update named no revision", answer);

      return NextResponse.json({ post: { id: postId } });
    }

    const readResult = await sessionClient
      .from("posts")
      .select(FEED_POST_SELECT)
      .eq("id", postId)
      .single();

    if (readResult.error) {
      logApiError("posts.edit.readback", readResult.error);

      return NextResponse.json({ post: { id: postId }, revision });
    }

    const formatted = formatReadbackPost(readResult.data, ctx.userId);

    if (formatted === null) {
      return NextResponse.json({ post: { id: postId }, revision });
    }

    return NextResponse.json({
      post: formatted,
      revision,
    });
  },
  { roleClasses: ["missionary"] },
);

const deletePost = withOperation<PostRouteContext>(
  async ({ sessionClient, auth, request }, routeContext) => {
    const ctx = auth;

    if (!routeContext) {
      throw new ApiHttpError(400, "Missing post route parameters");
    }

    const { postId } = postIdParamSchema.parse(await routeContext.params);

    const { data: deleted, error } = await commandClient(sessionClient).rpc(
      "delete_own_ministry_update",
      rpcArgs("delete_own_ministry_update", {
        p_tenant_id: ctx.tenantId,
        p_post_id: postId,
        p_ip_address: visitorAddress(request),
        p_user_agent: request.headers.get("user-agent"),
      }),
    );

    if (error) {
      if (isWorkerRecordNotSetUp(error)) {
        return NextResponse.json(
          {
            error: WORKER_RECORD_NOT_SET_UP_MESSAGE,
            code: WORKER_RECORD_NOT_SET_UP,
          },
          { status: 409 },
        );
      }

      throw toApiHttpError(error, "Failed to delete post.");
    }

    if (!deleted) {
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    }

    revalidatePostTags(postId);

    return NextResponse.json({ success: true });
  },
  { roleClasses: ["missionary"] },
);

export function PATCH(request: NextRequest, context: PostRouteContext) {
  return patchPost(request, context);
}

export function DELETE(request: NextRequest, context: PostRouteContext) {
  return deletePost(request, context);
}
