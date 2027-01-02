import type { Database, Json } from "@asym/database/types";
import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { MEDIA_MAX_BYTES } from "./media-constants";
import { AnimatedImageError } from "./image-container";
import { preparationAction, preparationState } from "../cms/media/receipt";
import { ApiHttpError } from "../shared/api-http-error";

const started = z.object({
  outcome: z.literal("started"),
  attempt: z.number().int().positive(),
  since: z.iso.datetime({ offset: true }),
});

const answer = z.object({ outcome: z.string() });

export class PictureProgressError extends ApiHttpError {
  readonly progress;
  readonly discardSource;

  constructor(
    id: string,
    state: z.infer<typeof preparationState>,
    status?: number,
  ) {
    const code = state.status === "ready" ? 200 : 409;
    super(
      status ?? (state.status === "preparing" ? 202 : code),
      "Check your uploads for the latest update.",
    );
    this.name = "PictureProgressError";
    this.discardSource = state.status === "failed" && status !== undefined;
    this.progress = { id, ...state, next: preparationAction(state.status) };
  }
}

function failureReason(error: ApiHttpError | null) {
  if (error instanceof ApiHttpError) {
    if (error.status === 413) {
      return error.code === "output_size" ? "output_size" : "size";
    }

    if (error.status === 422) {
      return "pixels";
    }

    if (error.status === 415) {
      return error instanceof AnimatedImageError ? "animated" : "invalid";
    }

    if (error.code === "missing_stage") {
      return "waiting";
    }
  }

  return "service";
}

export function picturePreparation(
  admin: SupabaseClient<Database>,
  tenantId: string,
  assetId: string,
  actorId: string,
  assignmentId: string | null,
) {
  const command = async (action: string, attempt: number, payload: Json) => {
    const { data, error } = await admin.rpc("cms_media_preparation", {
      p_tenant_id: tenantId,
      p_asset_id: assetId,
      p_actor_id: actorId,
      p_assignment_id: assignmentId,
      p_action: action,
      p_attempt: attempt,
      p_payload: payload,
    });

    if (error?.code === "42501") {
      throw new ApiHttpError(403, "You can no longer finish this upload.");
    }

    if (error?.code === "P0002") {
      throw new ApiHttpError(404, "Media asset not found");
    }

    if (error) {
      const writing = action === "declare" || action === "ready";
      throw new ApiHttpError(
        writing ? 500 : 503,
        "We couldn’t check this upload.",
      );
    }

    if (action !== "status" && answer.parse(data).outcome === "current") {
      throw new PictureProgressError(assetId, preparationState.parse(data));
    }

    return data;
  };

  async function progress() {
    const state = preparationState.parse(await command("status", 0, {}));

    return new PictureProgressError(assetId, state);
  }

  async function begin() {
    const result = await command("begin", 0, {
      capacityProfile: CAPACITY_PROFILE.version,
    });

    if (answer.parse(result).outcome === "legacy") {
      return null;
    }

    const { attempt, since } = started.parse(result);

    return {
      since,
      verify: async (source: {
        size: number;
        type: string | null;
        sha256: string | null;
      }) => {
        const { outcome } = answer.parse(
          await command("source", attempt, source),
        );

        if (outcome === "verified") {
          return;
        }

        const unsupported = outcome === "invalid";
        const reason = unsupported ? "unsupported" : outcome;
        const invalidSize = source.size > MEDIA_MAX_BYTES ? 413 : 422;

        throw new PictureProgressError(
          assetId,
          preparationState.parse({ status: "failed", reason, since }),
          unsupported ? 415 : invalidSize,
        );
      },
      async write(action: "declare" | "ready", payload: Json) {
        return { data: await command(action, attempt, payload), error: null };
      },
      async fail(error: ApiHttpError | null) {
        const reason = failureReason(error);
        const data = await command("fail", attempt, { reason });
        const state = preparationState.parse(data);

        return new PictureProgressError(assetId, state, error?.status);
      },
    };
  }

  return { begin, progress };
}
