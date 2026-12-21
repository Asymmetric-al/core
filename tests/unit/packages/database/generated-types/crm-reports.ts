export const crmReports = {
  positive: `
  const crmReportDonations = await session
    .from("donations")
    .select(
      "id, donor_id, missionary_id, fund_id, amount, refund_amount, status, currency, is_anonymous, gift_date, created_at",
    )
    .eq("tenant_id", "t")
    .neq("intake_format", "line_based")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(0, 0);
  const exactCrmReportDonation: ExactRow<
    NonNullable<typeof crmReportDonations.data>[number],
    {
      id: string;
      donor_id: string | null;
      missionary_id: string | null;
      fund_id: string | null;
      amount: number;
      refund_amount: number;
      status: string | null;
      currency: string;
      is_anonymous: boolean | null;
      gift_date: string;
      created_at: string | null;
    }
  > = true;
  const crmReportFunds = await session
    .from("funds")
    .select("id, name, fund_kind, restriction_class, system_purpose")
    .eq("tenant_id", "t")
    .in("id", ["f"]);
  const exactCrmReportFund: ExactRow<
    NonNullable<typeof crmReportFunds.data>[number],
    {
      id: string;
      name: string;
      fund_kind: string;
      restriction_class: string;
      system_purpose: string | null;
    }
  > = true;
  const crmReportDonors = await session
    .from("donors")
    .select("id, name, organization, status")
    .eq("tenant_id", "t")
    .in("id", ["d"]);
  const exactCrmReportDonor: ExactRow<
    NonNullable<typeof crmReportDonors.data>[number],
    {
      id: string;
      name: string | null;
      organization: string | null;
      status: string | null;
    }
  > = true;
  const crmReportExportDonors = await session
    .from("donors")
    .select("id, name, organization, status, giving_preferences")
    .eq("tenant_id", "t")
    .in("id", ["d"]);
  const exactCrmReportExportDonor: ExactRow<
    NonNullable<typeof crmReportExportDonors.data>[number],
    {
      id: string;
      name: string | null;
      organization: string | null;
      status: string | null;
      giving_preferences: Json | null;
    }
  > = true;
  const crmReportLinks = await session
    .from("donation_crm_links")
    .select("id, link_status, updated_at")
    .eq("tenant_id", "t")
    .eq("scope", "parent")
    .in("link_status", ["queued", "failed"])
    .limit(250);
  const exactCrmReportLink: ExactRow<
    NonNullable<typeof crmReportLinks.data>[number],
    { id: string; link_status: string; updated_at: string }
  > = true;
`,
  negative: `
export async function negCrmReportDonationRefund(session: RequestSessionClient) {
  const { data } = await session
    .from("donations")
    .select(
      "id, donor_id, missionary_id, fund_id, amount, refund_amount, status, currency, is_anonymous, gift_date, created_at",
    )
    .eq("tenant_id", "t")
    .neq("intake_format", "line_based")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(0, 0);
  const bad: { refund_amount: string }[] | null = data;
  return bad;
}

export async function negCrmReportFundKind(session: RequestSessionClient) {
  const { data } = await session
    .from("funds")
    .select("id, name, fund_kind, restriction_class, system_purpose")
    .eq("tenant_id", "t")
    .in("id", ["f"]);
  const bad: { fund_kind: number }[] | null = data;
  return bad;
}

export async function negCrmReportDonorStatus(session: RequestSessionClient) {
  const { data } = await session
    .from("donors")
    .select("id, name, organization, status")
    .eq("tenant_id", "t")
    .in("id", ["d"]);
  const bad: { status: number }[] | null = data;
  return bad;
}

export async function negCrmReportExportDonorPreferences(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("donors")
    .select("id, name, organization, status, giving_preferences")
    .eq("tenant_id", "t")
    .in("id", ["d"]);
  const bad: { giving_preferences: string }[] | null = data;
  return bad;
}

export async function negCrmReportLinkStatus(session: RequestSessionClient) {
  const { data } = await session
    .from("donation_crm_links")
    .select("id, link_status, updated_at")
    .eq("tenant_id", "t")
    .eq("scope", "parent")
    .in("link_status", ["queued", "failed"])
    .limit(250);
  const bad: { link_status: number }[] | null = data;
  return bad;
}
`,
};
