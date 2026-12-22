export const funds = {
  positive: `
  const fundGiftPosted = await session
    .from("posted_gifts")
    .select("id, donation_id")
    .eq("tenant_id", "t")
    .in("id", ["p"]);
  const exactFundGiftPosted: ExactRow<
    NonNullable<typeof fundGiftPosted.data>[number],
    { id: string; donation_id: string | null }
  > = true;
  const fundSummaryStagedGifts = await session
    .from("staged_gifts")
    .select("id, currency")
    .eq("tenant_id", "t")
    .eq("intake_format", "line_based")
    .in("status", ["received"])
    .order("id", { ascending: true })
    .range(0, 999);
  const exactFundSummaryStagedGift: ExactRow<
    NonNullable<typeof fundSummaryStagedGifts.data>[number],
    { id: string; currency: string }
  > = true;
  const fundSummaryAllocations = await session
    .from("staged_gift_allocations")
    .select("id, staged_gift_id, fund_id, amount")
    .eq("tenant_id", "t")
    .in("staged_gift_id", ["s"])
    .order("id", { ascending: true })
    .range(0, 999);
  const exactFundSummaryAllocation: ExactRow<
    NonNullable<typeof fundSummaryAllocations.data>[number],
    {
      id: string;
      staged_gift_id: string;
      fund_id: string | null;
      amount: number;
    }
  > = true;
`,
  negative: `
export async function negFundGiftPostedDonationId(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("posted_gifts")
    .select("id, donation_id")
    .eq("tenant_id", "t")
    .in("id", ["p"]);
  const bad: { donation_id: number }[] | null = data;
  return bad;
}

export async function negFundSummaryStagedGiftCurrency(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("staged_gifts")
    .select("id, currency")
    .eq("tenant_id", "t")
    .eq("intake_format", "line_based")
    .in("status", ["received"])
    .order("id", { ascending: true })
    .range(0, 999);
  const bad: { currency: number }[] | null = data;
  return bad;
}

export async function negFundSummaryAllocationAmount(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("staged_gift_allocations")
    .select("id, staged_gift_id, fund_id, amount")
    .eq("tenant_id", "t")
    .in("staged_gift_id", ["s"])
    .order("id", { ascending: true })
    .range(0, 999);
  const bad: { amount: string }[] | null = data;
  return bad;
}
`,
};
