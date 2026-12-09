import { custodyImagePath } from "@asym/database/media-address";

import { isAnonymousToRecipient } from "../missionary-portal/redaction";

export type FollowerRequestDonor = {
  id?: string | null;
  name?: string | null;
  avatar_url?: string | null;
  total_given?: number | null;
  giving_preferences?: unknown;
  donor_is_restricted_party?: unknown;
};

export type FollowerRequestRow = {
  id: string;
  donor_id: string | null;
  status: string;
  access_level: string | null;
  created_at: string;
  updated_at: string | null;
  donor_name: string | null;
  donor_avatar_url: string | null;
  donor_total_given?: number | null;
  donor_giving_preferences: unknown;
  donor_is_restricted_party: unknown;
};

export function donorOfRequest(row: FollowerRequestRow): FollowerRequestDonor {
  return {
    id: row.donor_id,
    name: row.donor_name,
    avatar_url:
      row.donor_avatar_url && !custodyImagePath(row.donor_avatar_url)
        ? row.donor_avatar_url
        : null,
    total_given: row.donor_total_given ?? null,
    giving_preferences: row.donor_giving_preferences,
    donor_is_restricted_party: row.donor_is_restricted_party,
  };
}

export function requesterOf(
  donor: FollowerRequestDonor[] | FollowerRequestDonor | null | undefined,
): { donor: FollowerRequestDonor | null; shown: boolean } {
  const resolved = (Array.isArray(donor) ? donor[0] : donor) ?? null;
  return {
    donor: resolved,
    shown:
      resolved !== null &&
      !isAnonymousToRecipient({
        givingPreferences: resolved.giving_preferences,
        restrictedParty: resolved.donor_is_restricted_party,
      }),
  };
}
