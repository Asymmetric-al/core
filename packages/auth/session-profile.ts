import type { Profile } from "@asym/database/types";

export const SESSION_PROFILE_FIELDS = [
  "id",
  "user_id",
  "email",
  "first_name",
  "last_name",
  "display_name",
  "avatar_url",
] as const;

export type SessionProfile = Pick<
  Profile,
  (typeof SESSION_PROFILE_FIELDS)[number]
>;

export function sessionProfileOf(row: unknown): SessionProfile | null {
  if (row === null || typeof row !== "object") return null;
  const record = row as Record<string, unknown>;
  return Object.fromEntries(
    SESSION_PROFILE_FIELDS.map((field) => [field, record[field] ?? null]),
  ) as SessionProfile;
}
