export const rpcRows = {
  positive: `
  const missionary = await client.rpc("web_studio_missionary_subject", {
    p_tenant_id: "t",
    p_missionary_id: "m",
  });
  const missionaryRows:
    | {
        id: string;
        public_name: string;
        security_level: string;
        security_level_source: string;
      }[]
    | null = missionary.data;

  const fund = await client.rpc("web_studio_fund_subject", {
    p_tenant_id: "t",
    p_fund_id: "f",
  });
  const fundRows: { id: string; is_active: boolean }[] | null = fund.data;

  const hosts = await client.rpc("web_studio_publish_hosts", {
    p_tenant_id: "t",
  });
  const hostRows: { host: string }[] | null = hosts.data;

  const pages = await client.rpc("web_studio_live_site_pages", {
    p_tenant_id: "t",
    p_site_id: "s",
    p_locale: "en",
  });
  const pageRows: { doc_id: string; path: string }[] | null = pages.data;

  const orgs = await client.rpc("current_user_organizations");
  const orgRows: { tenant_id: string; name: string }[] | null = orgs.data;

  const assignments = await client.rpc("current_user_assignments");
  const assignmentRows: { id: string; is_tenant_admin: boolean }[] | null =
    assignments.data;

  const interactions = await admin.rpc("get_user_post_interactions", {
    p_user_id: "u",
    p_post_ids: ["p"],
  });
  const interactionRows: { post_id: string; user_liked: boolean }[] | null =
    interactions.data;

  const exactOrganization: ExactRow<
    NonNullable<typeof orgs.data>[number],
    { name: string; tenant_id: string }
  > = true;
  const exactAssignment: ExactRow<
    NonNullable<typeof assignments.data>[number],
    {
      id: string;
      is_tenant_admin: boolean;
      role: string;
      staff_role: string;
      tenant_id: string;
      updated_at: string;
      user_id: string;
    }
  > = true;
  const exactInteraction: ExactRow<
    NonNullable<typeof interactions.data>[number],
    {
      post_id: string;
      user_fired: boolean;
      user_liked: boolean;
      user_prayed: boolean;
    }
  > = true;
  const exactHost: ExactRow<
    NonNullable<typeof hosts.data>[number],
    { host: string }
  > = true;
  const exactPage: ExactRow<
    NonNullable<typeof pages.data>[number],
    { doc_id: string; path: string }
  > = true;

  const feedContext = await session.rpc("donor_own_feed_context");
  const exactFeedContext: ExactRow<
    NonNullable<typeof feedContext.data>[number],
    { donor_id: string }
  > = true;
  const metricsWorker = await session
    .rpc("staff_resolve_metrics_worker", { p_identifier: "w" })
    .maybeSingle();
  const exactMetricsWorker: ExactRow<
    NonNullable<typeof metricsWorker.data>,
    { id: string; tenant_id: string }
  > = true;
  const recipientAnonymity = await session.rpc(
    "staff_donor_recipient_anonymity",
    { p_donor_ids: ["d"] },
  );
  const exactRecipientAnonymity: ExactRow<
    NonNullable<typeof recipientAnonymity.data>[number],
    { id: string; is_anonymous_to_recipient: boolean }
  > = true;
  const mediaAccess = await client.rpc("resolve_staff_media_access", {
    p_asset_id: "a",
  });
  const exactMediaAccess: ExactRow<
    NonNullable<typeof mediaAccess.data>[number],
    { assignment_id: string; tenant_id: string }
  > = true;
  const contained = await session.rpc("contain_media_asset", {
    p_tenant_id: "t",
    p_asset_id: "a",
    p_reason: "r",
  });
  const exactContainReply: Exact<typeof contained.data, Json> = true;
  const fulfilled = await admin.rpc("fulfil_site_publish", fulfilArgs);
  const exactFulfilReply: Exact<typeof fulfilled.data, Json> = true;
  const firstChallenge = await session.rpc(
    "start_first_domain_verification",
    firstChallengeArgs,
  );
  const exactFirstChallengeReply: Exact<typeof firstChallenge.data, Json> =
    true;
  const attachment = await session.rpc("record_domain_attachment", {
    p_tenant_id: "t",
    p_host: "h",
    p_reason: "r",
  });
  const exactAttachmentReply: Exact<typeof attachment.data, Json> = true;
`,
  negative: `
export async function negCoreSessionMissionaryRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("web_studio_missionary_subject", {
    p_tenant_id: "t",
    p_missionary_id: "m",
  });
  const badRows: { id: number; public_name: string }[] | null = data;
  return badRows;
}

export async function negCoreSessionFundRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("web_studio_fund_subject", {
    p_tenant_id: "t",
    p_fund_id: "f",
  });
  const badRows: { id: string; is_active: string }[] | null = data;
  return badRows;
}

export async function negCoreSessionPublishHostsRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("web_studio_publish_hosts", {
    p_tenant_id: "t",
  });
  const badRows: { domain: string }[] | null = data;
  return badRows;
}

export async function negCoreSessionLiveSitePagesRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("web_studio_live_site_pages", {
    p_tenant_id: "t",
    p_site_id: "s",
    p_locale: "en",
  });
  const badRows: { doc_id: string; slug: string }[] | null = data;
  return badRows;
}

export async function negAuthOrgNamesRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("current_user_organizations");
  const badRows: { organization_id: string; name: string }[] | null = data;
  return badRows;
}

export async function negAuthAssignmentsRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("current_user_assignments");
  const badRows: { id: string; is_tenant_admin: string }[] | null = data;
  return badRows;
}

export async function negDatabasePostInteractionsRpcWrongField(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin.rpc("get_user_post_interactions", {
    p_user_id: "u",
    p_post_ids: ["p"],
  });
  const badRows: { post_id: string; user_liked: number }[] | null = data;
  return badRows;
}

export async function negFeedContextDonorId(session: RequestSessionClient) {
  const { data } = await session.rpc("donor_own_feed_context");
  const bad: { donor_id: number }[] | null = data;
  return bad;
}

export async function negMetricsWorkerId(session: RequestSessionClient) {
  const { data } = await session
    .rpc("staff_resolve_metrics_worker", { p_identifier: "w" })
    .maybeSingle();
  const bad: { id: number } | null = data;
  return bad;
}

export async function negRecipientAnonymityFlag(session: RequestSessionClient) {
  const { data } = await session.rpc("staff_donor_recipient_anonymity", {
    p_donor_ids: ["d"],
  });
  const bad: { is_anonymous_to_recipient: string }[] | null = data;
  return bad;
}

export async function negMediaAccessTenantId(client: SupabaseClient<Database>) {
  const { data } = await client.rpc("resolve_staff_media_access", {
    p_asset_id: "a",
  });
  const bad: { tenant_id: number }[] | null = data;
  return bad;
}

export async function negContainReplyUnparsed(session: RequestSessionClient) {
  const { data } = await session.rpc("contain_media_asset", {
    p_tenant_id: "t",
    p_asset_id: "a",
    p_reason: "r",
  });
  const bad: { asset_id: string; contained_at: string } | null = data;
  return bad;
}

export async function negFulfilReplyUnparsed(
  admin: AdminSupabaseClient,
  args: Database["public"]["Functions"]["fulfil_site_publish"]["Args"],
) {
  const { data } = await admin.rpc("fulfil_site_publish", args);
  const bad: { tenant_id: string; intent_id: string; site_id: string } | null =
    data;
  return bad;
}

export async function negFirstChallengeReplyUnparsed(
  session: RequestSessionClient,
  args: Database["public"]["Functions"]["start_first_domain_verification"]["Args"],
) {
  const { data } = await session.rpc("start_first_domain_verification", args);
  const bad: { resumed: boolean } | null = data;
  return bad;
}

export async function negAttachmentReplyUnparsed(
  session: RequestSessionClient,
) {
  const { data } = await session.rpc("record_domain_attachment", {
    p_tenant_id: "t",
    p_host: "h",
    p_reason: "r",
  });
  const bad: { attached_at: string } | null = data;
  return bad;
}
`,
};
