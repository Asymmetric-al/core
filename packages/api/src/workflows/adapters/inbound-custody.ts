import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { z } from "zod";

const takenMailSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("none") }),
  z.object({ outcome: z.literal("inactive") }),
  z.object({
    outcome: z.literal("routed"),
    conversationId: z.string(),
    messageId: z.string(),
  }),
  z.object({
    outcome: z.literal("review"),
    reason: z.enum(["address_in_setup", "ambiguous"]),
    problem: z.string().optional(),
  }),
  z.object({
    outcome: z.literal("kept"),
    state: z.enum([
      "held",
      "waiting",
      "check",
      "confirmation",
      "repeat",
      "expired",
    ]),
    reason: z.string().nullable(),
    problem: z.string().optional(),
  }),
]);

type TakenMail = z.output<typeof takenMailSchema>;

const KEPT_REASONS = {
  held: "Support keeps this message until its address has an inbox.",
  waiting: "Support asks about this message again later.",
  check: "This is test mail of an address setup.",
  confirmation: "Google asks to confirm the forwarding to an address setup.",
  repeat: "Support already has this message.",
  expired: "Support kept this message for 14 days and then deleted its text.",
} as const;

const DELIVERY_REASONS = new Map<string | null, string>([
  [
    "delivery_failed",
    "Support couldn’t deliver this message and tries again within an hour.",
  ],
  [
    "not_delivered",
    "Support tried five times to deliver this message and stopped. Its text is deleted after 14 days.",
  ],
]);

const keptReason = ({
  state,
  reason,
}: Extract<TakenMail, { outcome: "kept" }>) =>
  (state === "expired" ? undefined : DELIVERY_REASONS.get(reason)) ??
  KEPT_REASONS[state];

export async function takeInboundMail(
  client: Pick<AdminSupabaseClient, "rpc">,
  mail: { tenantId: string; inboundEmailRowId: string },
): Promise<TakenMail> {
  const { data, error } = await client.rpc("support_take_inbound_mail", {
    p_expected_tenant_id: mail.tenantId,
    p_inbound_email_id: mail.inboundEmailRowId,
  });

  if (error) {
    throw new Error(`support_take_inbound_mail: ${error.message}`);
  }

  return takenMailSchema.parse(data);
}

export function settledRoute(
  taken: Exclude<TakenMail, { outcome: "none" | "inactive" }>,
) {
  if (taken.outcome === "routed") {
    return {
      status: "routed" as const,
      conversationId: taken.conversationId,
      messageId: taken.messageId,
      reason: "Support delivered this message to its inbox.",
    };
  }

  const settled = {
    status:
      taken.outcome === "kept"
        ? ("kept" as const)
        : ("review_pending" as const),
    conversationId: null,
    messageId: null,
    reason:
      taken.outcome === "kept"
        ? keptReason(taken)
        : "This message names an address in setup; held for tenant routing review.",
  };

  return taken.problem === undefined
    ? settled
    : { ...settled, problem: taken.problem };
}
