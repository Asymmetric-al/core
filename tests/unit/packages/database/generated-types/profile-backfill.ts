export const profileBackfill = {
  positive: `
  const avatar: { avatar_url: string | null } | null =
    (await admin.from("profiles").select("id, avatar_url").maybeSingle()).data;

  const backfillProfile = await admin
    .from("profiles")
    .select("id, avatar_url")
    .eq("user_id", "u")
    .maybeSingle();
  const exactBackfillProfile: ExactRow<
    NonNullable<typeof backfillProfile.data>,
    { id: string; avatar_url: string | null }
  > = true;
`,
  negative: `
export async function negAvatarProjection(admin: AdminSupabaseClient) {
  const { data } = await admin.from("profiles").select("id, avatar_url").maybeSingle();
  const wrong: { user_id: string } | null = data;
  return wrong;
}

export async function negBackfillProfileAvatarUrl(admin: AdminSupabaseClient) {
  const { data } = await admin
    .from("profiles")
    .select("id, avatar_url")
    .eq("user_id", "u")
    .maybeSingle();
  const bad: { avatar_url: number } | null = data;
  return bad;
}
`,
};
