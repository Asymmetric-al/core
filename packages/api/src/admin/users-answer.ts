import { z } from "zod";

export const directoryUserSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  membership_id: z.string(),
  display_name: z.string().nullable(),
  email: z.string().nullable(),
  tenant_id: z.string(),
  role: z.string(),
  staff_role: z.string().nullable(),
  is_tenant_admin: z.boolean(),
  updated_at: z.string(),
});

export const directoryUsersAnswerSchema = z.object({
  users: z.array(directoryUserSchema),
});

export type DirectoryUser = z.infer<typeof directoryUserSchema>;
export type DirectoryUsersAnswer = z.infer<typeof directoryUsersAnswerSchema>;
