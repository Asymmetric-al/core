export const STAFF_ACTIVITY_PATH = "/api/auth/activity";

export const STAFF_ACTIVITY_HEADER = "x-asym-activity";

export const STAFF_DEADLINES_HEADER = "x-asym-staff-deadlines";

export type StaffDeadlines = { idleEndsAt: string; endsAt: string | null };

function isTime(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

export function staffDeadlinesOf(value: unknown): StaffDeadlines | null {
  if (!value || typeof value !== "object") return null;
  const { idleEndsAt, endsAt } = value as Record<string, unknown>;
  if (!isTime(idleEndsAt)) return null;
  return { idleEndsAt, endsAt: isTime(endsAt) ? endsAt : null };
}

export function readStaffDeadlines(headers: Headers): StaffDeadlines | null {
  const value = headers.get(STAFF_DEADLINES_HEADER);
  if (!value) return null;
  try {
    return staffDeadlinesOf(JSON.parse(value));
  } catch {
    return null;
  }
}
