import { rpcArgs } from "@asym/database/types";
import {
  WORKER_RECORD_NOT_SET_UP,
  WORKER_RECORD_NOT_SET_UP_MESSAGE,
} from "@asym/database/worker-record-state";

import {
  commandClient,
  isWorkerRecordNotSetUp,
  savedUpdate,
  UPDATE_CHANGED,
  UPDATE_NOT_SAVED,
} from "./command-client";
import type { CommandRefusal } from "./command-client";
import { normalizeStoredPostContent } from "./content";
import { FEED_POST_SELECT, forReader } from "./select";
import { logApiError } from "../shared/http-errors";

import type { FeedPostRow } from "./select";
import type { PostWriteInput } from "../schemas/posts";
import type { RequestSessionClient } from "../shared/request-session-client";
import type { AuthenticatedContext } from "@asym/auth/context";

type CreatePostResult =
  | { ok: true; post: FeedPostRow; revision?: string }
  | { ok: false; status: number; error: string; code?: string; id?: string };

function refused(error: CommandRefusal): CreatePostResult {
  if (isWorkerRecordNotSetUp(error)) {
    return {
      ok: false,
      status: 409,
      error: WORKER_RECORD_NOT_SET_UP_MESSAGE,
      code: WORKER_RECORD_NOT_SET_UP,
    };
  }

  if (error.code === "42501") {
    return { ok: false, status: 403, error: "Forbidden" };
  }

  if (error.code === "22023") {
    return {
      ok: false,
      status: 400,
      error: error.message ?? "Invalid update",
    };
  }

  logApiError("posts.create.save", error);

  return { ok: false, status: 500, error: UPDATE_NOT_SAVED };
}

function formatReadbackPost(
  post: FeedPostRow | null,
  userId: string,
): FeedPostRow | null {
  return post === null ? null : forReader(post, userId);
}

export async function createMissionaryPost({
  supabase,
  auth,
  createKey,
  input,
}: {
  supabase: RequestSessionClient;
  auth: AuthenticatedContext;
  createKey: string;
  input: PostWriteInput;
}): Promise<CreatePostResult> {
  const { data, error } = await commandClient(supabase).rpc(
    "create_ministry_update",
    rpcArgs("create_ministry_update", {
      p_tenant_id: auth.tenantId,
      p_create_key: createKey,
      p_title: input.title ?? null,
      p_content: normalizeStoredPostContent(input.content),
      p_media: input.media,
      p_visibility: input.visibility,
      p_post_type: input.post_type,
      p_publish: input.status === "published",
    }),
  );

  if (error) {
    return refused(error);
  }

  const saved = savedUpdate(data);

  if (!saved) {
    console.error("[posts] create_ministry_update returned no id", data);

    return { ok: false, status: 500, error: UPDATE_NOT_SAVED };
  }

  if (saved.changed) {
    return {
      ok: false,
      status: 409,
      error: UPDATE_CHANGED,
      id: saved.id,
    };
  }

  const revision = saved.revision;

  if (!revision) {
    console.error("[posts] create_ministry_update named no revision", data);

    return { ok: true, post: { id: saved.id } };
  }

  const readResult = await supabase
    .from("posts")
    .select(FEED_POST_SELECT)
    .eq("id", saved.id)
    .single();

  if (readResult.error) {
    logApiError("posts.create.readback", readResult.error);

    return { ok: true, post: { id: saved.id }, revision };
  }

  const formatted = formatReadbackPost(readResult.data, auth.userId);

  if (formatted === null) {
    return { ok: true, post: { id: saved.id }, revision };
  }

  return {
    ok: true,
    post: formatted,
    revision,
  };
}
