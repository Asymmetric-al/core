import { custodyImagePath } from "@asym/database/media-address";

import { isWithheldFromWorker } from "../missionary-portal/redaction";

export type FollowerRequestDonor = {
  id?: string | null;
  name?: string | null;
  avatar_url?: string | null;
  total_given?: number | null;
  named_to_worker?: unknown;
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
  donor_named_to_worker?: unknown;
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
    named_to_worker: row.donor_named_to_worker,
  };
}

export interface ResolvedRequester {
  donor: FollowerRequestDonor | null;
  shown: boolean;
}

export function requesterOf(
  donor: FollowerRequestDonor[] | FollowerRequestDonor | null | undefined,
): ResolvedRequester {
  const resolved = (Array.isArray(donor) ? donor[0] : donor) ?? null;

  return {
    donor: resolved,
    shown: resolved !== null && !isWithheldFromWorker(resolved.named_to_worker),
  };
}
