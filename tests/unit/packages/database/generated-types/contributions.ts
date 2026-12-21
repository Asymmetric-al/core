export const contributions = {
  positive: `
  const rowInputAllocations = await admin
    .from("staged_gift_allocations")
    .select(
      "id, staged_gift_id, amount, fund_id, missionary_id, memo, is_fee_cover",
    )
    .eq("tenant_id", "t")
    .in("staged_gift_id", ["s"])
    .order("created_at", { ascending: true });
  const exactRowInputAllocation: ExactRow<
    NonNullable<typeof rowInputAllocations.data>[number],
    {
      id: string;
      staged_gift_id: string;
      amount: number;
      fund_id: string | null;
      missionary_id: string | null;
      memo: string | null;
      is_fee_cover: boolean | null;
    }
  > = true;
  const rowInputFunds = await admin
    .from("funds")
    .select(
      "id, name, missionary_id, goal_amount, start_date, end_date, system_purpose, fund_kind",
    )
    .eq("tenant_id", "t")
    .in("id", ["f"]);
  const exactRowInputFund: ExactRow<
    NonNullable<typeof rowInputFunds.data>[number],
    {
      id: string;
      name: string;
      missionary_id: string | null;
      goal_amount: number;
      start_date: string | null;
      end_date: string | null;
      system_purpose: string | null;
      fund_kind: string;
    }
  > = true;
  const linkedLoginDonors = await session
    .from("donors")
    .select("id")
    .eq("tenant_id", "t")
    .in("party_id", ["p"])
    .limit(1);
  const exactLinkedLoginDonor: ExactRow<
    NonNullable<typeof linkedLoginDonors.data>[number],
    { id: string }
  > = true;
  const searchDonors = await session
    .from("donors")
    .select("id")
    .eq("tenant_id", "t")
    .or("name.ilike.x")
    .limit(200);
  const exactSearchDonor: ExactRow<
    NonNullable<typeof searchDonors.data>[number],
    { id: string }
  > = true;
  const contributionDonors = await session
    .from("donors")
    .select(
      "id, party_id, name, email, phone, type, location, organization, notes",
    )
    .eq("tenant_id", "t")
    .in("id", ["d"]);
  const exactContributionDonor: ExactRow<
    NonNullable<typeof contributionDonors.data>[number],
    {
      id: string;
      party_id: string;
      name: string | null;
      email: string | null;
      phone: string | null;
      type: string | null;
      location: string | null;
      organization: string | null;
      notes: string | null;
    }
  > = true;
  const contributionStagedGifts = await session
    .from("staged_gifts")
    .select(
      "id, donation_id, fund_id, missionary_id, status, review_reason, receipt_status, crm_post_status",
    )
    .eq("tenant_id", "t")
    .in("donation_id", ["d"]);
  const exactContributionStagedGift: ExactRow<
    NonNullable<typeof contributionStagedGifts.data>[number],
    {
      id: string;
      donation_id: string;
      fund_id: string | null;
      missionary_id: string | null;
      status: string;
      review_reason: string | null;
      receipt_status: string;
      crm_post_status: string;
    }
  > = true;
`,
  negative: `
export async function negRowInputsAllocationAmount(admin: AdminSupabaseClient) {
  const { data } = await admin
    .from("staged_gift_allocations")
    .select(
      "id, staged_gift_id, amount, fund_id, missionary_id, memo, is_fee_cover",
    )
    .eq("tenant_id", "t")
    .in("staged_gift_id", ["s"])
    .order("created_at", { ascending: true });
  const bad: { amount: string }[] | null = data;
  return bad;
}

export async function negRowInputsFundGoalAmount(admin: AdminSupabaseClient) {
  const { data } = await admin
    .from("funds")
    .select(
      "id, name, missionary_id, goal_amount, start_date, end_date, system_purpose, fund_kind",
    )
    .eq("tenant_id", "t")
    .in("id", ["f"]);
  const bad: { goal_amount: string }[] | null = data;
  return bad;
}

export async function negLinkedLoginDonorId(session: RequestSessionClient) {
  const { data } = await session
    .from("donors")
    .select("id")
    .eq("tenant_id", "t")
    .in("party_id", ["p"])
    .limit(1);
  const bad: { id: number }[] | null = data;
  return bad;
}

export async function negSearchDonorId(session: RequestSessionClient) {
  const { data } = await session
    .from("donors")
    .select("id")
    .eq("tenant_id", "t")
    .or("name.ilike.x")
    .limit(200);
  const bad: { id: number }[] | null = data;
  return bad;
}

export async function negContributionDonorPartyId(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("donors")
    .select(
      "id, party_id, name, email, phone, type, location, organization, notes",
    )
    .eq("tenant_id", "t")
    .in("id", ["d"]);
  const bad: { party_id: number }[] | null = data;
  return bad;
}

export async function negContributionStagedGiftDonationId(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("staged_gifts")
    .select(
      "id, donation_id, fund_id, missionary_id, status, review_reason, receipt_status, crm_post_status",
    )
    .eq("tenant_id", "t")
    .in("donation_id", ["d"]);
  const bad: { donation_id: number }[] | null = data;
  return bad;
}
`,
};
