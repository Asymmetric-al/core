export const clientFactories = {
  positive: `
  const serviceIds: { id: string }[] | null =
    (await service.from("donors").select("id")).data;
  const scopedIds: { id: string }[] | null =
    (await sweep.client.from("profiles").select("id")).data;
  const probe = await sweep.probeRelation("authz", "memberships").select("*");
  const campaignIds: { id: string }[] | null =
    (await script.from("campaigns").select("id")).data;
  const donorIds: { id: string }[] | null =
    (await script.from("donors").select("id")).data;
  const runtimeProfiles: { id: string }[] | null =
    (await runtime.from("profiles").select("id")).data;
  const runtimeFunds: { id: string }[] | null =
    (await runtime.from("funds").select("id")).data;
  const serverProfiles: { id: string }[] | null =
    (await ssr.from("profiles").select("id")).data;

  const sweepProfile = await sweep.client
    .from("profiles")
    .select("id, email")
    .maybeSingle();
  const exactSweepProfile: ExactRow<
    NonNullable<typeof sweepProfile.data>,
    { id: string; email: string | null }
  > = true;
  const ssrProfile = await ssr
    .from("profiles")
    .select("id, user_id")
    .maybeSingle();
  const exactSsrProfile: ExactRow<
    NonNullable<typeof ssrProfile.data>,
    { id: string; user_id: string }
  > = true;
`,
  negative: `
export async function negServiceDonorId(service: Service) {
  const result = await service.from("donors").select("id");
  const bad: { id: number }[] | null = result.data;
  return bad;
}

export async function negSweepProfileProjection(sweep: Sweep) {
  const result = await sweep.client.from("profiles").select("id");
  const bad: { email: string | null }[] | null = result.data;
  return bad;
}

export async function negCatalogRow(sweep: Sweep) {
  const result = await sweep.probeRelation("authz", "memberships").select("*");
  const bad: { id: string }[] | null = result.data;
  return bad;
}

export function negCatalogWrite(sweep: Sweep) {
  return sweep.probeRelation("authz", "memberships").insert({});
}

export async function negSmokeCampaignId(script: ScriptClient) {
  const result = await script.from("campaigns").select("id");
  const bad: { id: number }[] | null = result.data;
  return bad;
}

export async function negAvatarDonorProjection(script: ScriptClient) {
  const result = await script.from("donors").select("id");
  const bad: { tenant_id: string }[] | null = result.data;
  return bad;
}

export async function negVerificationProfile(runtime: QualificationClient) {
  const result = await runtime.from("profiles").select("id");
  const bad: { id: number }[] | null = result.data;
  return bad;
}

export async function negVerificationFund(runtime: QualificationClient) {
  const result = await runtime.from("funds").select("id:absent_column");
  const bad: { id: string }[] | null = result.data;
  return bad;
}

export async function negVerificationSession(ssr: QualificationServer) {
  const result = await ssr.from("profiles").select("id");
  const bad: { user_id: string }[] | null = result.data;
  return bad;
}
`,
};
