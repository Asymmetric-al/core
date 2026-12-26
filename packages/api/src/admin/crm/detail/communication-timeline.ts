import { z } from "zod";

import { loadFieldPolicies } from "../../../field-policies/reader";
import { projectPortalRow } from "../../../projection/portal";
import { ApiHttpError, toApiHttpError } from "../../../shared/http-errors";

import type { PortalAssignment } from "../../../projection/portal";
import type { RequestSessionClient } from "../../../shared/request-session-client";
import type { CrmTimelineEntry } from "@asym/database/types";

const COMMUNICATION_LIMIT = 50;
const READ_FAILED = "Failed to load the person's messages.";

const TITLES = {
  receipt: "Receipt",
  updated_receipt: "Updated receipt",
  correction_notice: "Correction notice",
  account_access: "Account email",
} as const;

const CHANNELS = {
  email: "Email",
  support: "Support",
  sms: "Text message",
  push: "Push notification",
  whatsapp: "WhatsApp",
  mail: "Postal mail",
  in_product: "In the product",
} as const;

const OUTCOMES = {
  conflict: "Reports disagree",
  stopped_by_core: "Stopped by Core",
  stopped_by_mail_service: "Stopped by the mail service",
  stopped: "Stopped before delivery",
  queued: "No result recorded yet",
  sent: "Sent",
  delayed: "Delivery delayed",
  delivered: "Delivered",
  bounced: "Bounced",
  failed: "Failed",
  not_sent: "Not sent",
  unknown: "Outcome unknown",
} as const;

const STOP_REASONS = {
  do_not_contact: "Marked do not contact",
  do_not_email: "Marked do not email",
  suppressed: "The address is on the do-not-send list",
} as const;

function keyOf<Labels extends Readonly<Record<string, string>>>(
  labels: Labels,
) {
  return z.string().transform((value, context): keyof Labels & string => {
    if (Object.hasOwn(labels, value)) {
      return value;
    }

    context.addIssue({ code: "custom", message: "Unknown code." });

    return z.NEVER;
  });
}

const messageSchema = z.strictObject({
  kind: keyOf(TITLES),
  channel: keyOf(CHANNELS),
  occurred_at: z.string(),
  outcome: keyOf(OUTCOMES),
  stop_reason: keyOf(STOP_REASONS).nullable(),
  complained: z.boolean(),
});

const READABLE_FIELDS = Object.keys(messageSchema.shape);

function describeMessage(message: z.infer<typeof messageSchema>): string {
  const outcome = OUTCOMES[message.outcome];

  return [
    CHANNELS[message.channel],
    message.stop_reason
      ? `${outcome}: ${STOP_REASONS[message.stop_reason]}`
      : outcome,
    ...(message.complained ? ["Marked as spam"] : []),
  ].join(" · ");
}

export async function loadCrmCommunications(input: {
  sessionClient: RequestSessionClient;
  donorId: string;
}) {
  try {
    const [policies, answer] = await Promise.all([
      loadFieldPolicies({
        sessionClient: input.sessionClient,
        surface: "mission_control",
        recordType: "communication_timeline_staff",
      }),
      input.sessionClient.rpc("staff_person_communications", {
        p_donor_id: input.donorId,
        p_limit: COMMUNICATION_LIMIT + 1,
      }),
    ]);

    return { policies, answer };
  } catch (error) {
    return { failure: error };
  }
}

export function buildCrmCommunicationTimeline(input: {
  loaded: Awaited<ReturnType<typeof loadCrmCommunications>>;
  assignment: PortalAssignment;
  donorId: string;
}) {
  if ("failure" in input.loaded) {
    throw input.loaded.failure;
  }

  const { answer, policies } = input.loaded;
  const { data, error } = answer;

  if (error) {
    throw toApiHttpError(error, READ_FAILED);
  }

  const entries = data
    .slice(0, COMMUNICATION_LIMIT)
    .map((row, index): CrmTimelineEntry => {
      const parsed = messageSchema.safeParse(
        projectPortalRow({
          surface: "mission_control",
          recordType: "communication_timeline_staff",
          purpose: "crm.person.communications",
          policies,
          assignment: input.assignment,
          readableFields: READABLE_FIELDS,
          recordId: input.donorId,
          row,
        }),
      );

      if (!parsed.success) {
        throw new ApiHttpError(500, READ_FAILED);
      }

      return {
        id: `communication:${index}`,
        kind: "communication",
        occurredAt: parsed.data.occurred_at,
        title: TITLES[parsed.data.kind],
        description: describeMessage(parsed.data),
        amountCents: null,
        currencyCode: null,
        paymentStatus: null,
        source: "platform",
        visibility: "standard",
      };
    });

  return { entries, truncated: data.length > COMMUNICATION_LIMIT };
}
