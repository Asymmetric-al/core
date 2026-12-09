import type { RequestSessionClient } from "../shared/request-session-client";

export async function findFullProfileById(
  supabase: Pick<RequestSessionClient, "from">,
  profileId: string,
) {
  return supabase
    .from("profiles")
    .select("id, email, first_name, last_name, avatar_url")
    .eq("id", profileId)
    .single();
}
