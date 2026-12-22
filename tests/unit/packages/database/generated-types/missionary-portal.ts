export const missionaryPortal = {
  positive: `
  const portalProfile = await session
    .from("profiles")
    .select("id, email, first_name, last_name, full_name, display_name, phone")
    .eq("id", "p")
    .single();
  const exactPortalProfile: ExactRow<
    NonNullable<typeof portalProfile.data>,
    {
      id: string;
      email: string | null;
      first_name: string | null;
      last_name: string | null;
      full_name: string | null;
      display_name: string | null;
      phone: string | null;
    }
  > = true;
  const portalMissionary = await session
    .rpc("missionary_own_workspace_record")
    .select(\`
  id,
  tenant_id,
  worker_public_profile,
  mission_field,
  funding_goal,
  current_funding,
  location,
  phone,
  timezone,
  region,
  social_links
\`)
    .single();
  const exactPortalMissionary: ExactRow<
    NonNullable<typeof portalMissionary.data>,
    {
      id: string;
      tenant_id: string;
      worker_public_profile: Json;
      mission_field: string;
      funding_goal: number;
      current_funding: number;
      location: string;
      phone: string;
      timezone: string;
      region: string;
      social_links: Json;
    }
  > = true;
`,
  negative: `
export async function negPortalProfileEmail(session: RequestSessionClient) {
  const { data } = await session
    .from("profiles")
    .select("id, email, first_name, last_name, full_name, display_name, phone")
    .eq("id", "p")
    .single();
  const bad: { email: number } | null = data;
  return bad;
}

export async function negPortalMissionaryFundingGoal(
  session: RequestSessionClient,
) {
  const { data } = await session
    .rpc("missionary_own_workspace_record")
    .select(\`
  id,
  tenant_id,
  worker_public_profile,
  mission_field,
  funding_goal,
  current_funding,
  location,
  phone,
  timezone,
  region,
  social_links
\`)
    .single();
  const bad: { funding_goal: string } | null = data;
  return bad;
}
`,
};
