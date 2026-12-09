import { custodyImagePath } from "@asym/database/media-address";

const MISSIONARY_EMBED =
  "missionary:missionaries(id, tenant_id, worker_public_profile, mission_field, funding_goal, current_funding, created_at, updated_at, worker_public_name)";

export const DONATION_WITH_PARTIES_SELECT = `*, donor:donors(id), ${MISSIONARY_EMBED}`;

export const SUPPORTER_DONATION_SELECT = `*, donor:donors(id, giving_preferences, donor_is_restricted_party), ${MISSIONARY_EMBED}`;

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
