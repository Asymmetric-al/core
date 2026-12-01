export type SessionReadSelect = {
  file: string;
  table: string;
  match: string;
  reason: string;
};

export const SESSION_READ_SELECTS: readonly SessionReadSelect[] = [
  {
    file: "packages/api/src/admin/profile-revisions.ts",
    table: "ministry_profile_revisions",
    match: "ministry_assignment_id, display_name, story, tagline",
    reason:
      "Mission Control reads revisions on the caller's session; service_role has no privilege on ministry_profile_revisions.",
  },
  {
    file: "packages/api/src/admin/publication-reach-default.ts",
    table: "publication_reach_defaults",
    match: "default_reach, reason, set_at",
    reason:
      "Mission Control reads the organization publication reach default on the caller's session; service_role has no privilege on publication_reach_defaults.",
  },
  {
    file: "packages/api/src/profile/revisions.ts",
    table: "ministry_profile_revisions",
    match: "story, tagline, display_name, photo_asset_id, review_state",
    reason:
      "Missionaries read their own revision on the caller's session; service_role has no privilege on ministry_profile_revisions.",
  },
];
