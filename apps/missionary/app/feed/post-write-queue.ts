import { fetchJsonResult } from "@asym/lib/http/fetch-result";

import { answeredWithRow, type Post, type SavedWords } from "./feed-model";

import type { FetchFailure } from "@asym/lib/http/fetch-result";

type PostWrite = SavedWords & {
  autosave?: true;
};
type PendingWrite = {
  tail: Promise<unknown>;
  revision: string | null | undefined;
};

const heldSave = () => ({
  ok: false as const,
  error: {
    kind: "network" as const,
    cause: new HeldSave(),
    message: "This update must be refreshed before it is saved again.",
  },
});

export class HeldSave extends Error {}

export function isHeldSave(error: FetchFailure) {
  return error.kind === "network" && error.cause instanceof HeldSave;
}

// Shared across composer mounts so an old autosave cannot race a new editor.
const pendingWrites = new Map<string, PendingWrite>();

export function writeExistingPost(
  postId: string,
  updates: PostWrite,
  revision: string | null | undefined,
  canDispatch: () => boolean,
  confirm: (
    postId: string,
    saved: SavedWords,
  ) => Promise<string | null | undefined>,
  isHeld: () => boolean,
) {
  const pending = pendingWrites.get(postId) ?? {
    tail: Promise.resolve(),
    revision,
  };
  const write = async () => {
    // A discard or access change can invalidate a request while it waits.
    if (!canDispatch())
      return {
        ok: false as const,
        error: {
          kind: "network" as const,
          cause: null,
          message: "The editor no longer permits this save.",
        },
      };
    if (isHeld() || pending.revision === undefined) return heldSave();
    const result = await fetchJsonResult<{ post: Post }>(
      `/api/posts/${postId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...updates,
          expected_updated_at: pending.revision,
        }),
      },
    );
    if (result.ok)
      pending.revision = answeredWithRow(result.data.post)
        ? (result.data.post.updated_at ?? null)
        : await confirm(postId, updates);
    return result;
  };
  const request = pending.tail.then(write, write);
  pending.tail = request;
  pendingWrites.set(postId, pending);
  const clear = () => {
    if (pendingWrites.get(postId)?.tail === request)
      pendingWrites.delete(postId);
  };
  void request.then(clear, clear);
  return request;
}
