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

export const ownMemberCareAnswerSchema = z.object({
  result: z.object({
    changed: z.boolean(),
    enabled: z.boolean(),
    tenant_id: z.string(),
    user_id: z.string(),
    membership_id: z.string().nullable(),
  }),
});

export type OwnMemberCareAnswer = z.infer<typeof ownMemberCareAnswerSchema>;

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

export function memberRoleChangeReceiptSchema(membershipId: string) {
  return memberRoleChangeAnswerSchema.extend({
    result: memberRoleChangeAnswerSchema.shape.result.extend({
      previous_membership_id: z.literal(membershipId),
    }),
  });
}

export function membershipRevokeReceiptSchema(membershipId: string) {
  return membershipRevokeAnswerSchema.extend({
    result: membershipRevokeAnswerSchema.shape.result.extend({
      membership_id: z.literal(membershipId),
    }),
  });
}

export function invitationRevokeReceiptSchema(invitationId: string) {
  return invitationRevokeAnswerSchema.extend({
    result: invitationRevokeAnswerSchema.shape.result.extend({
      invitation_id: z.literal(invitationId),
    }),
  });
}

export function ownMemberCareReceiptSchema(enabled: boolean) {
  return ownMemberCareAnswerSchema.extend({
    result: ownMemberCareAnswerSchema.shape.result.extend({
      enabled: z.literal(enabled),
    }),
  });
}
