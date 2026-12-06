import { z } from "zod";

export const STAFF_SUBROLES = [
  "finance",
  "mobilizer",
  "development",
  "hr",
  "member_care",
] as const;

export const memberRoleChangeAnswerSchema = z.object({
  result: z.object({
    changed: z.boolean(),
    tenant_id: z.string(),
    user_id: z.string(),
    membership_id: z.string(),
    previous_membership_id: z.string(),
    role: z.literal("staff"),
    staff_role: z.enum(STAFF_SUBROLES),
    is_tenant_admin: z.boolean(),
    updated_at: z.string(),
  }),
});

export type MemberRoleChangeAnswer = z.infer<
  typeof memberRoleChangeAnswerSchema
>;

export const membershipRevokeAnswerSchema = z.object({
  result: z.object({
    changed: z.literal(true),
    tenant_id: z.string(),
    user_id: z.string(),
    membership_id: z.string(),
    revoked_at: z.string(),
  }),
});

export type MembershipRevokeAnswer = z.infer<
  typeof membershipRevokeAnswerSchema
>;

export const invitationRevokeAnswerSchema = z.object({
  result: z.object({
    invitation_id: z.string(),
    tenant_id: z.string(),
    status: z.literal("revoked"),
    revoked_at: z.string(),
  }),
});

export type InvitationRevokeAnswer = z.infer<
  typeof invitationRevokeAnswerSchema
>;
