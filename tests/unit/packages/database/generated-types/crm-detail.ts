export const crmDetail = {
  positive: `
  const crmDetailDonations = await session
    .from("donations")
    .select(
      "id, donor_id, missionary_id, fund_id, amount, currency, status, intake_format, is_recurring, recurring_interval, pledge_id, donation_type, gift_date, refund_amount, refunded_at, stripe_payment_intent_id, stripe_charge_id, created_at, updated_at",
    )
    .eq("tenant_id", "t")
    .eq("donor_id", "d")
    .order("created_at", { ascending: false })
    .limit(101);
  const exactCrmDetailDonation: ExactRow<
    NonNullable<typeof crmDetailDonations.data>[number],
    {
      id: string;
      donor_id: string | null;
      missionary_id: string | null;
      fund_id: string | null;
      amount: number;
      currency: string;
      status: string | null;
      intake_format: string;
      is_recurring: boolean | null;
      recurring_interval: string | null;
      pledge_id: string | null;
      donation_type: string | null;
      gift_date: string;
      refund_amount: number;
      refunded_at: string | null;
      stripe_payment_intent_id: string | null;
      stripe_charge_id: string | null;
      created_at: string | null;
      updated_at: string | null;
    }
  > = true;
  const crmDetailStagedGifts = await session
    .from("staged_gifts")
    .select(
      "id, donation_id, fund_id, missionary_id, receipt_status, crm_post_status, status, twenty_record_id, posted_at, created_at",
    )
    .eq("tenant_id", "t")
    .in("donation_id", ["d"]);
  const exactCrmDetailStagedGift: ExactRow<
    NonNullable<typeof crmDetailStagedGifts.data>[number],
    {
      id: string;
      donation_id: string;
      fund_id: string | null;
      missionary_id: string | null;
      receipt_status: string;
      crm_post_status: string;
      status: string;
      twenty_record_id: string | null;
      posted_at: string | null;
      created_at: string;
    }
  > = true;
  const crmDetailActivities = await session
    .from("donor_activities")
    .select("id, type, title, description, amount, date, created_at")
    .eq("donor_id", "d")
    .order("date", { ascending: false })
    .limit(50);
  const exactCrmDetailActivity: ExactRow<
    NonNullable<typeof crmDetailActivities.data>[number],
    {
      id: string;
      type: string;
      title: string;
      description: string | null;
      amount: number | null;
      date: string | null;
      created_at: string | null;
    }
  > = true;
  const crmDetailPledges = await session
    .from("donor_pledges")
    .select(
      "id, amount, frequency, status, missionary_id, fund_id, next_payment_date, updated_at",
    )
    .eq("tenant_id", "t")
    .eq("donor_id", "d")
    .order("updated_at", { ascending: false })
    .limit(50);
  const exactCrmDetailPledge: ExactRow<
    NonNullable<typeof crmDetailPledges.data>[number],
    {
      id: string;
      amount: number;
      frequency: string | null;
      status: string | null;
      missionary_id: string | null;
      fund_id: string | null;
      next_payment_date: string | null;
      updated_at: string | null;
    }
  > = true;
  const crmDetailLinks = await session
    .from("donation_crm_links")
    .select("id, donation_id, staged_gift_id, link_status, twenty_record_id")
    .eq("tenant_id", "t")
    .eq("scope", "parent")
    .in("staged_gift_id", ["s"]);
  const exactCrmDetailLink: ExactRow<
    NonNullable<typeof crmDetailLinks.data>[number],
    {
      id: string;
      donation_id: string | null;
      staged_gift_id: string | null;
      link_status: string;
      twenty_record_id: string | null;
    }
  > = true;
`,
  negative: `
export async function negCrmDetailDonationAmount(session: RequestSessionClient) {
  const { data } = await session
    .from("donations")
    .select(
      "id, donor_id, missionary_id, fund_id, amount, currency, status, intake_format, is_recurring, recurring_interval, pledge_id, donation_type, gift_date, refund_amount, refunded_at, stripe_payment_intent_id, stripe_charge_id, created_at, updated_at",
    )
    .eq("tenant_id", "t")
    .eq("donor_id", "d")
    .order("created_at", { ascending: false })
    .limit(101);
  const bad: { amount: string }[] | null = data;
  return bad;
}

export async function negCrmDetailStagedGiftRecordId(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("staged_gifts")
    .select(
      "id, donation_id, fund_id, missionary_id, receipt_status, crm_post_status, status, twenty_record_id, posted_at, created_at",
    )
    .eq("tenant_id", "t")
    .in("donation_id", ["d"]);
  const bad: { twenty_record_id: number }[] | null = data;
  return bad;
}

export async function negCrmDetailActivityAmount(session: RequestSessionClient) {
  const { data } = await session
    .from("donor_activities")
    .select("id, type, title, description, amount, date, created_at")
    .eq("donor_id", "d")
    .order("date", { ascending: false })
    .limit(50);
  const bad: { amount: string }[] | null = data;
  return bad;
}

export async function negCrmDetailPledgeFundId(session: RequestSessionClient) {
  const { data } = await session
    .from("donor_pledges")
    .select(
      "id, amount, frequency, status, missionary_id, fund_id, next_payment_date, updated_at",
    )
    .eq("tenant_id", "t")
    .eq("donor_id", "d")
    .order("updated_at", { ascending: false })
    .limit(50);
  const bad: { fund_id: number }[] | null = data;
  return bad;
}

export async function negCrmDetailLinkStagedGiftId(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("donation_crm_links")
    .select("id, donation_id, staged_gift_id, link_status, twenty_record_id")
    .eq("tenant_id", "t")
    .eq("scope", "parent")
    .in("staged_gift_id", ["s"]);
  const bad: { staged_gift_id: number }[] | null = data;
  return bad;
}
`,
};
