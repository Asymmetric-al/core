import { coreHostText, isCoreDevelopmentHost } from "@asym/auth/core-names";
import { z } from "zod";

import { INVITATION_MAIL_REASONS } from "../../auth/invitation-delivery";
import type { InvitationMailReason } from "../../auth/invitation-delivery";

export const membershipInvitationSummarySchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  email: z.string(),
  role: z.enum(["staff", "missionary"]),
  staff_role: z.string().nullable(),
  is_tenant_admin: z.boolean(),
  purpose: z.string(),
  delivery_mode: z.string(),
  status: z.enum(["issued", "accepted", "expired", "revoked"]),
  expires_at: z.string(),
  created_at: z.string(),
  mail_delivery: z
    .enum([
      "waiting",
      "sent",
      "bounced",
      "spam",
      "do_not_contact",
      "suppressed",
      "uncertain",
      "sender_unready",
      "not_sent",
    ])
    .nullish(),
  revoked_at: z.string().nullish(),
  revocation_reason: z.string().nullish(),
});

export type MembershipInvitationSummary = z.infer<
  typeof membershipInvitationSummarySchema
>;

export const membershipInvitationListSchema = z.object({
  invitations: z.array(membershipInvitationSummarySchema),
});

export const createdMembershipInvitationSchema = z.object({
  invitation: z.object({
    invitation_id: z.string(),
    tenant_id: z.string(),
    expires_at: z.string(),
    role: z.enum(["staff", "missionary"]),
    staff_role: z.string().nullable(),
    is_tenant_admin: z.boolean(),
  }),
  delivery: z.enum(["mailed", "not-mailed"]),
  reason: z.enum(INVITATION_MAIL_REASONS).optional(),
});

export type CreatedMembershipInvitation = z.infer<
  typeof createdMembershipInvitationSchema
>;

export type InvitationAnswerReason = InvitationMailReason | "unrecognised";

export type ReadMembershipInvitation = Omit<
  CreatedMembershipInvitation,
  "reason"
> & { reason?: InvitationAnswerReason };

const createdEnvelope = createdMembershipInvitationSchema.omit({
  reason: true,
});

const createdReason = createdMembershipInvitationSchema.shape.reason;

export function readCreatedMembershipInvitation(
  payload: unknown,
): ReadMembershipInvitation | null {
  const envelope = createdEnvelope.safeParse(payload);

  if (!envelope.success) {
    return null;
  }

  const reason = createdReason.safeParse(
    (payload as { reason?: unknown }).reason,
  );

  if (!reason.success) {
    return { ...envelope.data, reason: "unrecognised" };
  }

  return reason.data === undefined
    ? envelope.data
    : { ...envelope.data, reason: reason.data };
}

const legacyCreatedInvitation = z.unknown().transform((payload, ctx) => {
  const answer = readCreatedMembershipInvitation(payload);

  if (answer) {
    return answer;
  }

  ctx.addIssue({
    code: "custom",
    message: "Not a created membership invitation.",
  });

  return z.NEVER;
});

const summary = createdMembershipInvitationSchema.shape.invitation;

export const readableCreatedMembershipInvitationSchema = z.union([
  z.object({
    invitation: summary,
    delivery: z.enum(["queued", "already_issued"]),
  }),
  z.object({
    invitation: summary,
    delivery: z.literal("handoff"),
    handoffUrl: z.url().refine((raw) => {
      const url = new URL(raw);

      return (
        (url.protocol === "https:" ||
          (url.protocol === "http:" &&
            isCoreDevelopmentHost(coreHostText(url.hostname)))) &&
        !url.username &&
        !url.password &&
        !url.search &&
        /^\/(?:admin\/|missionary\/)?invite\/[A-Za-z0-9_-]{32}$/.test(
          url.pathname,
        ) &&
        /^#[A-Za-z0-9_-]{43}$/.test(url.hash)
      );
    }),
  }),
  legacyCreatedInvitation,
]);
