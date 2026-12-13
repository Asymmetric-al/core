import { z } from "zod";

import { STAFF_SUBROLES } from "./members/command-answers";

export const DIRECTORY_ROLES = [
  "admin",
  "donor",
  "missionary",
  "staff",
] as const;

export const directoryUserSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  membership_id: z.string(),
  display_name: z.string().nullable(),
  email: z.string().nullable(),
  tenant_id: z.string(),
  role: z.enum(DIRECTORY_ROLES),
  staff_role: z.enum(STAFF_SUBROLES).nullable(),
  is_tenant_admin: z.boolean(),
  updated_at: z.string(),
});

export const directoryUsersAnswerSchema = z.object({
  users: z.array(directoryUserSchema),
});

export type DirectoryUser = z.infer<typeof directoryUserSchema>;

export type DirectoryUsersAnswer = z.infer<typeof directoryUsersAnswerSchema>;
