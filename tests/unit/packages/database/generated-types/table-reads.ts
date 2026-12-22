export const tableReads = {
  positive: `
  const donation = await admin
    .from("donations")
    .select("id, amount, currency, donor_id")
    .maybeSingle();
  const donationRow: {
    id: string;
    amount: number;
    currency: string;
    donor_id: string | null;
  } | null = donation.data;

  const profile = await server
    .from("profiles")
    .select("email, first_name, last_name, avatar_url")
    .maybeSingle();
  const profileRow: {
    email: string | null;
    first_name: string | null;
    last_name: string | null;
    avatar_url: string | null;
  } | null = profile.data;

  const media = await client
    .from("media_assets")
    .select("id, tenant_id, status")
    .maybeSingle();
  const mediaRow: { id: string; tenant_id: string; status: string } | null =
    media.data;

  const post = await server
    .from("posts")
    .select("id, content_version")
    .maybeSingle();
  const postRow: { id: string; content_version: number } | null = post.data;

  const policies = await admin
    .from("eve_model_policies")
    .select("id, eval_status, policy_hash");
  const policyRows:
    | { id: string; eval_status: string; policy_hash: string }[]
    | null = policies.data;

  const overrides = await admin
    .from("eve_model_budget_overrides")
    .select("id, additional_requests");
  const overrideRows: { id: string; additional_requests: number }[] | null =
    overrides.data;

  const tenant = await client
    .from("tenants")
    .select("id, name, slug")
    .maybeSingle();
  const tenantRow: { id: string; name: string; slug: string } | null =
    tenant.data;

  const donationFields = await admin
    .from("donations")
    .select("id, amount, currency, status, donor_id")
    .maybeSingle();
  const exactDonation: ExactRow<
    NonNullable<typeof donationFields.data>,
    {
      id: string;
      amount: number;
      currency: string;
      status: string | null;
      donor_id: string | null;
    }
  > = true;
  const exactProfile: ExactRow<
    NonNullable<typeof profile.data>,
    {
      email: string | null;
      first_name: string | null;
      last_name: string | null;
      avatar_url: string | null;
    }
  > = true;

  const exactDonationAmount: Exact<Tables<"donations">["amount"], number> = true;
  const exactProfileEmail: Exact<Tables<"profiles">["email"], string | null> =
    true;
  const exactTenantSlug: Exact<Tables<"tenants">["slug"], string> = true;
`,
  negative: `
export async function negAdminDonationsWrongFieldType(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin
    .from("donations")
    .select("id, amount, currency")
    .maybeSingle();
  const badRow: { id: string; amount: string; currency: number } | null = data;
  return badRow;
}

export async function negAdminDonationsMisspelledProjection(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin
    .from("donations")
    .select("id, nonexistent_col")
    .maybeSingle();
  const badRow: { id: string; nonexistent_col: string } | null = data;
  return badRow;
}

export async function negAdminAccessProfileWrongProjection(
  server: ServerSupabaseClient,
) {
  const { data } = await server
    .from("profiles")
    .select("email, first_name")
    .maybeSingle();
  const badRow: {
    email: string | null;
    first_name: string | null;
    last_name: string | null;
    avatar_url: string | null;
  } | null = data;
  return badRow;
}

export async function negCoreSessionMediaCustodyWrongProjection(
  client: SupabaseClient<Database>,
) {
  const { data } = await client
    .from("media_assets")
    .select("id, status")
    .maybeSingle();
  const badRow: { id: string; tenant_id: string; status: string } | null = data;
  return badRow;
}

export async function negDatabaseQueryOncePostsWrongProjection(
  server: ServerSupabaseClient,
) {
  const { data } = await server.from("posts").select("id, content").maybeSingle();
  const badRow: { id: string; content_version: number } | null = data;
  return badRow;
}

export async function negEveRuntimeModelPoliciesWrongProjection(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin
    .from("eve_model_policies")
    .select("id, eval_status");
  const badRows: { id: string; policy_hash: string }[] | null = data;
  return badRows;
}

export async function negEveRuntimeBudgetOverridesWrongField(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin
    .from("eve_model_budget_overrides")
    .select("id, additional_requests");
  const badRows: { id: string; additional_requests: string }[] | null = data;
  return badRows;
}

export async function negSeedDemoUsersTenantsWrongProjection(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.from("tenants").select("id, slug").maybeSingle();
  const badRow: { id: string; name: string; slug: string } | null = data;
  return badRow;
}
`,
};
