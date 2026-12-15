import { coreHostText, isCoreDevelopmentHost } from "@asym/auth/core-names";
import type { Json } from "@asym/database/types";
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

const rawCreatedEnvelope = createdEnvelope.extend({
  reason: z.unknown().optional(),
});

function parseCreatedMembershipInvitation(
  payload: z.infer<typeof rawCreatedEnvelope>,
): ReadMembershipInvitation {
  const base = {
    invitation: payload.invitation,
    delivery: payload.delivery,
  };

  const reason = createdReason.safeParse(payload.reason);

  if (!reason.success) {
    return { ...base, reason: "unrecognised" };
  }

  return reason.data === undefined ? base : { ...base, reason: reason.data };
}

export function readCreatedMembershipInvitation(
  payload: Json | undefined,
): ReadMembershipInvitation | null {
  const envelope = rawCreatedEnvelope.safeParse(payload);

  return envelope.success
    ? parseCreatedMembershipInvitation(envelope.data)
    : null;
}

const legacyCreatedInvitation = rawCreatedEnvelope.transform(
  parseCreatedMembershipInvitation,
);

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
