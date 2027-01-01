import type {
  RpcClient,
  RpcFunctionName,
  RpcResponse,
} from "@asym/database/types";
import { z } from "zod";

import { withoutAddress } from "./address";
import type { FrozenMailRecord } from "./frozen-mail";
import { replyCheckSignals } from "./reply-check-alert";
import type { ReplyCheckSignal } from "./reply-check-alert";
import type { ReplyCheckPurpose } from "./reply-check-letter";
import type { ReplyCheckServer } from "./reply-check-server";
import type { ReplyMailState } from "./reply-destination-answers";
import { staffRefusalError } from "../identity/staff-refusal";
import { ApiHttpError } from "../shared/api-http-error";
import { provesRollback } from "../shared/command-outcome";

export interface ReplyCheckRecord extends FrozenMailRecord {
  purpose: ReplyCheckPurpose;
}

export interface ReplyCheckPorts extends ReplyCheckServer {
  readonly tenantId: string;
  readonly actorId: string;
  readonly session: RpcClient;
  readonly isEnabled: () => boolean;
  readonly deliver: (record: ReplyCheckRecord) => Promise<void>;
  readonly warn: (signal: ReplyCheckSignal) => void;
}

export const SENDER_NOT_READY =
  "Your organization can’t send email yet. Connect its email first.";

export const refuse = (status: number, code: string, message: string) =>
  new ApiHttpError(status, message, undefined, code);

export const invalid = () =>
  refuse(400, "invalid", "This can’t be used. Reload the page and try again.");

export const keyReused = () =>
  refuse(
    409,
    "key_reused",
    "This request was already used for something else. Reload the page and try again.",
  );

const ended = () =>
  refuse(
    409,
    "ended",
    "This request has ended. Reload the page to see what became of it.",
  );

const unconfirmed = (cause: unknown) =>
  new ApiHttpError(
    503,
    "We couldn’t confirm what happened.",
    undefined,
    undefined,
    {
      cause,
      safeOutcome: {
        code: "unconfirmed",
        nextStep: "Try again. Nothing is done twice.",
      },
    },
  );

export function answered<Answer>(
  { data, error }: RpcResponse<RpcFunctionName>,
  schema: z.ZodType<Answer>,
): Answer {
  if (error) {
    throw (
      staffRefusalError(error) ??
      (provesRollback(error.code) ? error : unconfirmed(error))
    );
  }

  const answer = schema.safeParse(data);

  if (!answer.success) {
    throw unconfirmed(answer.error);
  }

  return answer.data;
}

export const waitRow = z.object({
  outcome: z.literal("wait"),
  until: z.string().nullable(),
});

export function heldBack(
  { warn }: ReplyCheckPorts,
  row: z.infer<typeof waitRow>,
) {
  if (row.until === null) {
    warn("held_back");
  }

  return row;
}

export const signals = z.array(z.enum(replyCheckSignals)).default([]);

const issuedRow = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("issued"),
    mail_id: z.guid().nullable(),
    signals,
  }),
  z.object({ outcome: z.literal("ended") }),
]);

async function deliverOrLeave(
  deliver: ReplyCheckPorts["deliver"],
  record: ReplyCheckRecord,
) {
  try {
    await deliver(record);
  } catch (error) {
    console.warn("The mail schedule will send this check mail", {
      recordId: record.recordId,
      tenantId: record.tenantId,
      error: withoutAddress(
        error instanceof Error ? error.message : String(error),
      ),
    });
  }
}

export async function deliverIssued(
  { tenantId, deliver, warn }: ReplyCheckPorts,
  purpose: ReplyCheckPurpose,
  answer: RpcResponse<RpcFunctionName>,
): Promise<void> {
  if (answer.error?.message === "mail_request_stale") {
    throw refuse(
      409,
      "sender_changed",
      "Your organization’s email settings just changed. Try again.",
    );
  }

  if (answer.error?.message === "mail_source_withheld") {
    throw ended();
  }

  const row = answered(answer, issuedRow);

  if (row.outcome === "ended") {
    throw ended();
  }

  row.signals.forEach(warn);

  if (row.mail_id) {
    await deliverOrLeave(deliver, {
      tenantId,
      recordId: row.mail_id,
      purpose,
    });
  }
}

export interface CheckMail {
  mail_status: string | null;
  mail_problem: string | null;
}

const MAIL_STATES = new Map<string, ReplyMailState>([
  ["pending", "sending"],
  ["submitting", "sending"],
  ["sent", "sent"],
  ["complained", "sent"],
  ["bounced", "returned"],
  ["failed", "not_sent"],
  ["not_sent", "not_sent"],
  ["suppressed", "not_sent"],
]);

function stateOf({ mail_status, mail_problem }: CheckMail): ReplyMailState {
  if (mail_status === null) {
    return "starting";
  }

  return mail_status === "submitting" && mail_problem !== null
    ? "unknown"
    : (MAIL_STATES.get(mail_status) ?? "unknown");
}

const REASONS = new Map([
  ["sender_changed", "Your organization’s email settings changed."],
  ["code_ended", "It took too long to send."],
  ["deadline_passed", "It took too long to send."],
  ["material_unreadable", "The email was damaged on our side."],
  ["organization_inactive", "Your organization wasn’t active."],
  [
    "starter_inactive",
    "The person who asked for it no longer manages replies.",
  ],
  ["address_received_here", "Mail to this address arrives in Asym now."],
  ["mailbox_not_proved", "The mailbox has to be confirmed again."],
  ["setup_changed", "The address was changed in the meantime."],
  [
    "connection_changed",
    "The receiving connection was changed in the meantime.",
  ],
  ["receiving_not_ready", "Asym couldn’t receive mail at the address."],
  [
    "rate_limited",
    "Too many emails were leaving at once. Try again in a minute.",
  ],
  [
    "daily_quota_exceeded",
    "Your organization reached its email limit for today. Try again tomorrow.",
  ],
  [
    "monthly_quota_exceeded",
    "Your organization reached its email limit for this month. Raise the limit at your email service, or try again next month.",
  ],
]);

function reasonOf(
  mail: ReplyMailState,
  { mail_status, mail_problem }: CheckMail,
): string | null {
  if (mail === "returned") {
    return "The mailbox didn’t accept the email.";
  }

  if (mail !== "not_sent") {
    return null;
  }

  if (mail_status === "suppressed") {
    return "Your organization doesn’t write to this address.";
  }

  return (
    REASONS.get(mail_problem ?? "") ??
    (mail_status === "failed"
      ? "The email service didn’t take the email."
      : "Asym stopped the email before it left.")
  );
}

export function mailOf(check: CheckMail) {
  const mail = stateOf(check);

  return { mail, reason: reasonOf(mail, check) };
}
