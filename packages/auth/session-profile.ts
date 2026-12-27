import type { Tables } from "@asym/database/types";
import type { User } from "@supabase/supabase-js";

export interface SessionUser {
  id: string;
  email: string | null;
}

export const SESSION_PROFILE_FIELDS = [
  "id",
  "user_id",
  "first_name",
  "last_name",
  "display_name",
  "avatar_url",
] as const;

type SessionProfileRow = Pick<
  Tables<"profiles">,
  (typeof SESSION_PROFILE_FIELDS)[number]
>;

export type SessionProfile = SessionProfileRow & { email: string | null };

export function sessionUserOf(
  user: Pick<User, "id" | "email"> | null,
): SessionUser | null {
  if (user === null || !user.id) {
    return null;
  }

  return {
    id: user.id,
    email: user.email ?? null,
  };
}

export function sessionProfileOf(
  row: SessionProfileRow | null,
  email: string | null,
): SessionProfile | null {
  if (row === null) {
    return null;
  }

  return {
    id: row.id,
    user_id: row.user_id,
    email,
    first_name: row.first_name,
    last_name: row.last_name,
    display_name: row.display_name,
    avatar_url: row.avatar_url,
  };
}
