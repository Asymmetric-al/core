import { fetchJsonResult } from "@asym/lib/http/fetch-result";

import { answeredWithRow } from "./feed-model";
import type { Post, SavedWords } from "./feed-model";

import type { FetchFailure } from "@asym/lib/http/fetch-result";

type PostWrite = SavedWords & {
  autosave?: true;
};

type PendingWrite = {
  tail: Promise<unknown>;
  revision: string | null | undefined;
};

export type SavedAnswer = { post: Post; revision?: unknown };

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

export function boundRevision(answer: SavedAnswer): string | null {
  if (typeof answer.revision === "string" && answer.revision !== "") {
    return answer.revision;
  }

  return answer.revision === undefined && answeredWithRow(answer.post)
    ? (answer.post.updated_at ?? null)
    : null;
}

const pendingWrites = new Map<string, PendingWrite>();

export function writeExistingPost(
  postId: string,
  updates: PostWrite,
  revision: string | null | undefined,
  canDispatch: () => boolean,
  isHeld: () => boolean,
) {
  const pending = pendingWrites.get(postId) ?? {
    tail: Promise.resolve(),
    revision,
  };

  const write = async () => {
    if (!canDispatch()) {
      return {
        ok: false as const,
        error: {
          kind: "network" as const,
          cause: null,
          message: "The editor no longer permits this save.",
        },
      };
    }

    if (isHeld() || !pending.revision) {
      return heldSave();
    }

    const result = await fetchJsonResult<SavedAnswer>(`/api/posts/${postId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...updates,
        expected_updated_at: pending.revision,
      }),
    });

    if (result.ok) {
      pending.revision = boundRevision(result.data) ?? undefined;
    }

    return result;
  };

  const request = pending.tail.then(write, write);
  pending.tail = request;
  pendingWrites.set(postId, pending);

  const clear = () => {
    if (pendingWrites.get(postId)?.tail === request) {
      pendingWrites.delete(postId);
    }
  };

  void request.then(clear, clear);

  return request;
}
