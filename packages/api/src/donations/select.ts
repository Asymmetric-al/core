import { custodyImagePath } from "@asym/database/media-address";

import type { Json, JsonObject } from "@asym/database/types";

function isJsonObject(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: Json | undefined): value is string {
  return typeof value === "string";
}

export function giftWorker(row: JsonObject): JsonObject {
  const { worker_public_profile: approved, profile, ...worker } = row;

  const approvedObject = isJsonObject(approved) ? approved : null;

  const story =
    approvedObject && isString(approvedObject.story)
      ? approvedObject.story
      : null;

  const photo =
    approvedObject && "photo_url" in approvedObject
      ? custodyImagePath(approvedObject.photo_url)
      : null;

  const profileObject = isJsonObject(profile) ? profile : null;

  return {
    ...worker,
    bio: story,
    profile:
      profileObject && "id" in profileObject
        ? { id: profileObject.id ?? null, avatar_url: photo }
        : null,
  };
}
