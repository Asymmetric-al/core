export const memberCare = {
  positive: `
  const careActivity: { description: string }[] | null =
    (await session.from("member_care_activities").select("id, missionary_id, author_user_id, author_name_snapshot, type, title, description, occurred_at")).data;
  const careNote: { content: string }[] | null =
    (await session.from("member_care_private_notes").select("id, missionary_id, author_user_id, author_name_snapshot, content, created_at")).data;
  const careInterval: { interval_days: number }[] | null =
    (await session.from("member_care_requirements").select("id, missionary_id, activity_type, interval_days, notes")).data;

  const sessionRequirement = await session
    .from("member_care_requirements")
    .select("interval_days, notes")
    .maybeSingle();
  const exactSessionRequirement: ExactRow<
    NonNullable<typeof sessionRequirement.data>,
    { interval_days: number; notes: string | null }
  > = true;

  const careActivities = await session
    .from("member_care_activities")
    .select(
      "id, missionary_id, author_user_id, author_name_snapshot, type, title, description, occurred_at",
    )
    .eq("tenant_id", "t")
    .order("occurred_at", { ascending: false })
    .limit(500);
  const exactCareActivity: ExactRow<
    NonNullable<typeof careActivities.data>[number],
    {
      id: string;
      missionary_id: string;
      author_user_id: string;
      author_name_snapshot: string | null;
      type: string;
      title: string | null;
      description: string;
      occurred_at: string;
    }
  > = true;
  const careRequirements = await session
    .from("member_care_requirements")
    .select("id, missionary_id, activity_type, interval_days, notes")
    .eq("tenant_id", "t")
    .order("updated_at", { ascending: false })
    .limit(1000);
  const exactCareRequirement: ExactRow<
    NonNullable<typeof careRequirements.data>[number],
    {
      id: string;
      missionary_id: string;
      activity_type: string;
      interval_days: number;
      notes: string | null;
    }
  > = true;
  const careNotes = await session
    .from("member_care_private_notes")
    .select(
      "id, missionary_id, author_user_id, author_name_snapshot, content, created_at",
    )
    .eq("tenant_id", "t")
    .eq("author_user_id", "a")
    .order("created_at", { ascending: false })
    .limit(500);
  const exactCareNote: ExactRow<
    NonNullable<typeof careNotes.data>[number],
    {
      id: string;
      missionary_id: string;
      author_user_id: string;
      author_name_snapshot: string | null;
      content: string;
      created_at: string;
    }
  > = true;
`,
  negative: `
export async function negCareActivityProjection(session: RequestSessionClient) {
  const { data } = await session.from("member_care_activities").select("id, missionary_id, author_user_id, author_name_snapshot, type, title, description, occurred_at");
  const wrong: { tenant_id: string }[] | null = data;
  return wrong;
}

export async function negCareNoteProjection(session: RequestSessionClient) {
  const { data } = await session.from("member_care_private_notes").select("id, missionary_id, author_user_id, author_name_snapshot, content, created_at");
  const wrong: { tenant_id: string }[] | null = data;
  return wrong;
}

export async function negCareIntervalProjection(session: RequestSessionClient) {
  const { data } = await session.from("member_care_requirements").select("id, missionary_id, activity_type, interval_days, notes");
  const wrong: { tenant_id: string }[] | null = data;
  return wrong;
}

export async function negCareActivityDescription(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("member_care_activities")
    .select(
      "id, missionary_id, author_user_id, author_name_snapshot, type, title, description, occurred_at",
    )
    .eq("tenant_id", "t")
    .order("occurred_at", { ascending: false })
    .limit(500);
  const bad: { description: number }[] | null = data;
  return bad;
}

export async function negCareRequirementIntervalDays(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("member_care_requirements")
    .select("id, missionary_id, activity_type, interval_days, notes")
    .eq("tenant_id", "t")
    .order("updated_at", { ascending: false })
    .limit(1000);
  const bad: { interval_days: string }[] | null = data;
  return bad;
}

export async function negCareNoteContent(session: RequestSessionClient) {
  const { data } = await session
    .from("member_care_private_notes")
    .select(
      "id, missionary_id, author_user_id, author_name_snapshot, content, created_at",
    )
    .eq("tenant_id", "t")
    .eq("author_user_id", "a")
    .order("created_at", { ascending: false })
    .limit(500);
  const bad: { content: number }[] | null = data;
  return bad;
}
`,
};
