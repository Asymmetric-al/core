import { z } from "zod";

export const STAFF_ACTIVITY_PATH = "/api/auth/activity";

export const STAFF_ACTIVITY_HEADER = "x-asym-activity";

export const STAFF_DEADLINES_HEADER = "x-asym-staff-deadlines";

export type StaffDeadlines = {
  idleEndsAt: string;
  endsAt: string | null;
  checkedAt: string;
};

const staffTimeSchema = z
  .string()
  .refine((value) => Number.isFinite(Date.parse(value)));

const staffDeadlinesSchema = z.object({
  idleEndsAt: staffTimeSchema,
  endsAt: staffTimeSchema.nullable().catch(null),
  checkedAt: staffTimeSchema,
}) satisfies z.ZodType<StaffDeadlines>;

const optionalDeadlines = staffDeadlinesSchema.nullable().catch(null);

export const staffDeadlinesOf = optionalDeadlines.parse.bind(optionalDeadlines);

export function readStaffDeadlines(headers: Headers): StaffDeadlines | null {
  const value = headers.get(STAFF_DEADLINES_HEADER);

  if (!value) {
    return null;
  }

  try {
    return staffDeadlinesOf(JSON.parse(value));
  } catch {
    return null;
  }
}
