import { z } from "zod";

export const CONTACT_ACTIVITY_TYPES = [
  "Check-in",
  "Video Call",
  "In-Person Visit",
  "Pastoral Note",
  "Prayer Request",
  "Care Plan Update",
  "Crisis Intervention",
] as const;

export const logCareActivityFormSchema = z.object({
  type: z.enum(CONTACT_ACTIVITY_TYPES),
  content: z
    .string()
    .trim()
    .min(1, "Write a contact note.")
    .max(2000, "Keep the note to 2,000 characters."),
});

export type LogCareActivityForm = z.infer<typeof logCareActivityFormSchema>;
