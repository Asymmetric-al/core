export type SessionReadSelect = {
  file: string;
  table: string;
  match: string;
  whole?: boolean;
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
    file: "packages/api/src/admin/publication-policies.ts",
    table: "publication_policies",
    match: "ministry_assignment_id, path, mode, reason, set_at",
    reason:
      "Mission Control reads publication policies on the reviewer's session. Only authenticated callers can select them through the staff read policy.",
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
  {
    file: "packages/api/src/reads/member-care.ts",
    table: "member_care_activities",
    match: "author_name_snapshot, type, title, description",
    reason:
      "Member Care reads activity on the caller's session; service_role has no privilege on member_care_activities.",
  },
  {
    file: "packages/api/src/reads/member-care.ts",
    table: "member_care_goals",
    match: "missionary_id, title, status, target_date",
    reason:
      "Member Care reads goals on the caller's session; service_role has no privilege on member_care_goals.",
  },
  {
    file: "packages/api/src/reads/member-care.ts",
    table: "member_care_goals",
    match: "id",
    whole: true,
    reason:
      "Member Care reads the number of open goals on the caller's session; service_role has no privilege on member_care_goals.",
  },
  {
    file: "packages/api/src/reads/member-care.ts",
    table: "member_care_requirements",
    match: "activity_type, interval_days, notes",
    reason:
      "Member Care reads schedules on the caller's session; service_role has no privilege on member_care_requirements.",
  },
  {
    file: "packages/api/src/reads/member-care.ts",
    table: "member_care_private_notes",
    match: "author_name_snapshot, content, created_at",
    reason:
      "Member Care reads the author's private notes on the caller's session; service_role has no privilege on member_care_private_notes.",
  },
  {
    file: "packages/api/src/cms/publish/reads.ts",
    table: "site_release_heads",
    match:
      "release:site_releases!site_release_heads_release_fkey(id, reach, doc_version_id, doc_updated_at, published_at)",
    reason:
      "Web Studio reads each editor head and its release on the caller's session. The service role has no privilege on either table.",
  },
  {
    file: "packages/api/src/cms/publish/reads.ts",
    table: "site_release_heads",
    match: "doc_id, release_id, path",
    whole: true,
    reason:
      "When a page moves, Web Studio checks which releases still match the selected pages and addresses on the editor's session. The service role cannot read release heads.",
  },
  {
    file: "packages/api/src/cms/publish/reads.ts",
    table: "site_release_heads",
    match: "status, path, withdrawal_cause",
    whole: true,
    reason:
      "Web Studio checks the page's current address and withdrawal on the editor's session. The service role cannot read release heads.",
  },
  {
    file: "packages/api/src/cms/publish/reads.ts",
    table: "site_release_heads",
    match: "doc_id, menu_purpose",
    whole: true,
    reason:
      "Web Studio matches public Home links to the website's live menus on the editor's session. The service role cannot read release heads.",
  },
  {
    file: "packages/api/src/cms/publish/reads.ts",
    table: "media_uses",
    match: "release_id, asset_id",
    whole: true,
    reason:
      "Web Studio checks pictures on those releases on the editor's session. The service role cannot read media_uses.",
  },
  {
    file: "packages/api/src/cms/publish/reads.ts",
    table: "publication_reach_defaults",
    match: "default_reach",
    reason:
      "Web Studio reads the organization publication reach default on the caller's session; service_role has no privilege on publication_reach_defaults.",
  },
  {
    file: "packages/api/src/cms/publish/page-history.ts",
    table: "site_release_heads",
    match: "release_id",
    whole: true,
    reason:
      "The page history marks the live version on the editor's session. The service role cannot read release heads.",
  },
  {
    file: "packages/api/src/cms/publish/page-history.ts",
    table: "site_releases",
    match: "id, doc_version_id, doc_updated_at, published_at",
    whole: true,
    reason:
      "The page history marks the published versions on the editor's session. The service role has no privilege on site_releases.",
  },
  {
    file: "packages/api/src/cms/publish/page-publication.ts",
    table: "site_releases",
    match: "reach, doc_version_id, doc_updated_at, published_at",
    reason:
      "Web Studio lists read live releases on the caller's session. The service role has no privilege on site_releases.",
  },
  {
    file: "packages/api/src/cms/publish/page-publication.ts",
    table: "site_release_heads",
    match: "doc_id, status, path, release_id, withdrawal_cause",
    reason:
      "Web Studio lists read page release heads on the caller's session; service_role has no privilege on site_release_heads.",
  },
  {
    file: "packages/api/src/cms/publish/page-publication.ts",
    table: "site_release_heads",
    match: "doc_id, release_id",
    reason:
      "The Web Studio dashboard reads live page release heads on the caller's session; service_role has no privilege on site_release_heads.",
  },
  {
    file: "packages/api/src/cms/publish/page-publication.ts",
    table: "site_release_heads",
    match: "doc_id",
    whole: true,
    reason:
      "The Web Studio dashboard reads withdrawn page release heads on the caller's session; service_role has no privilege on site_release_heads.",
  },
  {
    file: "packages/api/src/admin/crm/detail/person-record.ts",
    table: "org_profiles",
    match: "legal_name",
    whole: true,
    reason:
      "Mission Control reads an organization's legal name on the caller's session; service_role has no privilege on org_profiles.",
  },
];
