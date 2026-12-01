import { custodyImagePath } from "@asym/database/media-address";

const MISSIONARY_EMBED =
  "missionary:missionaries(id, tenant_id, worker_public_profile, mission_field, funding_goal, current_funding, created_at, updated_at, worker_public_name, profile:profiles!profile_id(id))";

/**
 * PostgREST select for a donation with its donor and missionary embedded.
 *
 * `donations.donor_id` references `donors`, not `profiles`, so the donor's
 * profile is reached through `donors.profile_id`. That profile is null for a
 * guest donor. Neither party embed hints a column: each resolves through its
 * sole relationship with donations, whether the key is single or composite.
 * The donors embed selects only `id` alongside the profile, adding no donor PII.
 */
export const DONATION_WITH_PARTIES_SELECT = `*, donor:donors(id, profile:profiles!profile_id(*)), ${MISSIONARY_EMBED}`;

export const SUPPORTER_DONATION_SELECT = `*, donor:donors(id, giving_preferences, donor_is_restricted_party, profile:profiles!profile_id(*)), ${MISSIONARY_EMBED}`;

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
