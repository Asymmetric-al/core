import { custodyImagePath } from "@asym/database/media-address";

export function giftWorker(row: Record<string, unknown>) {
  const { worker_public_profile: approved, profile, ...worker } = row;

  const story =
    approved &&
    typeof approved === "object" &&
    "story" in approved &&
    typeof approved.story === "string"
      ? approved.story
      : null;

  const photo =
    approved && typeof approved === "object" && "photo_url" in approved
      ? custodyImagePath(approved.photo_url)
      : null;

  return {
    ...worker,
    bio: story,
    profile:
      profile && typeof profile === "object" && "id" in profile
        ? { id: profile.id, avatar_url: photo }
        : null,
  };
}
