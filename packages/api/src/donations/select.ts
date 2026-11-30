const MISSIONARY_EMBED =
  "missionary:missionaries(id, tenant_id, bio, mission_field, funding_goal, current_funding, created_at, updated_at, worker_public_name, profile:profiles!profile_id(id, avatar_url))";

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
