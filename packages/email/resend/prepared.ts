import { z } from "zod";

import { HTTP_STATUS, RESEND_LIMITS } from "../constants";
import { extractResendErrorDetails } from "./errors";
import { createResendClientInstance } from "./sdk";
import { buildTags, formatAddress } from "./send";

import type { EmailRecipient } from "../types";
import type { ResendErrorDetails } from "./types";

const CONTROL_CHARACTERS = /\p{Cc}/u;

const ONE_MAILBOX =
  /^(?:(?:"(?:[^"\\\p{Cc}]|\\.)*"|[^()<>[\]:;@\\,."\p{Cc}]+) <[^\s<>,;"@]+@[^\s<>,;"@]+>|[^\s<>,;"@]+@[^\s<>,;"@]+)$/u;

const HELD_BACK: ReadonlyMap<string, string> = new Map([
  ["daily_quota_exceeded", "daily_quota_exceeded"],
  ["monthly_quota_exceeded", "monthly_quota_exceeded"],
  ["rate_limit_exceeded", "rate_limited"],
]);

const REFUSALS: ReadonlySet<string> = new Set([
  "invalid_access",
  "invalid_api_key",
  "invalid_attachment",
  "invalid_from_address",
  "invalid_idempotency_key",
  "invalid_parameter",
  "invalid_region",
  "method_not_allowed",
  "missing_api_key",
  "missing_required_field",
  "not_found",
  "restricted_api_key",
  "security_error",
  "validation_error",
]);

const HEADERS: ReadonlySet<string> = new Set([
  "In-Reply-To",
  "List-Unsubscribe",
  "List-Unsubscribe-Post",
  "References",
]);

export interface PreparedEmail {
  from: string;
  to: string;
  replyTo?: string | undefined;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string> | undefined;
  tags: { name: string; value: string }[];
}

const oneLine = z
  .string()
  .refine(
    (value) => value.trim() !== "" && !CONTROL_CHARACTERS.test(value),
    "Expected one line of text.",
  );

const mailbox = z.string().regex(ONE_MAILBOX, "Expected one mailbox.");

export const preparedEmailSchema: z.ZodType<PreparedEmail> = z.strictObject({
  from: mailbox,
  to: mailbox,
  replyTo: mailbox.optional(),
  subject: oneLine,
  html: z.string().min(1),
  text: z.string().min(1),
  headers: z
    .record(z.string(), oneLine)
    .refine(
      (headers) => Object.keys(headers).every((name) => HEADERS.has(name)),
      "Expected a header this product sends.",
    )
    .optional(),
  tags: z.array(z.strictObject({ name: z.string(), value: z.string() })),
});

export interface PrepareEmailInput {
  from: EmailRecipient;
  to: EmailRecipient;
  replyTo?: EmailRecipient | undefined;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string> | undefined;
  tags: { name: string; value: string }[];
}

export function prepareEmail(input: PrepareEmailInput): PreparedEmail {
  return preparedEmailSchema.parse({
    from: formatAddress(input.from.email, input.from.name),
    to: formatAddress(input.to.email, input.to.name),
    ...(input.replyTo && {
      replyTo: formatAddress(input.replyTo.email, input.replyTo.name),
    }),
    subject: input.subject,
    html: input.html,
    text: input.text,
    ...(input.headers && { headers: input.headers }),
    tags: buildTags(input.tags) ?? [],
  });
}

export type PreparedSendAnswer =
  | { answer: "accepted"; messageId: string }
  | {
      answer: "held_back" | "no_answer" | "refused" | "unclear";
      code: string;
      message: string | null;
    };

function classify(details: ResendErrorDetails): PreparedSendAnswer {
  const { message, name = "", statusCode } = details;

  if (statusCode === undefined && name === "application_error") {
    return { answer: "no_answer", code: "network_or_timeout", message };
  }

  if (
    statusCode === HTTP_STATUS.SERVER_ERROR &&
    (name === "application_error" || name === "internal_server_error")
  ) {
    return { answer: "no_answer", code: "provider_5xx", message };
  }

  if (statusCode === HTTP_STATUS.CONFLICT) {
    if (name === "concurrent_idempotent_requests") {
      return {
        answer: "no_answer",
        code: "concurrent_idempotent_request",
        message,
      };
    }

    if (name === "invalid_idempotent_request") {
      return {
        answer: "unclear",
        code: "idempotency_payload_conflict",
        message,
      };
    }
  }

  const heldBack = HELD_BACK.get(name);

  if (statusCode === HTTP_STATUS.TOO_MANY_REQUESTS && heldBack) {
    return { answer: "held_back", code: heldBack, message };
  }

  const isRefusal =
    REFUSALS.has(name) &&
    statusCode !== undefined &&
    statusCode >= HTTP_STATUS.BAD_REQUEST &&
    statusCode < HTTP_STATUS.SERVER_ERROR;

  return isRefusal
    ? { answer: "refused", code: name, message }
    : { answer: "unclear", code: "provider_answer_unclear", message };
}

export async function sendPreparedEmail(
  apiKey: string,
  email: PreparedEmail,
  idempotencyKey: string,
): Promise<PreparedSendAnswer> {
  const signal = AbortSignal.timeout(RESEND_LIMITS.requestTimeoutMs);

  try {
    const response = await createResendClientInstance(apiKey).emails.send(
      email,
      { idempotencyKey, signal },
    );

    if (response.error) {
      return classify(extractResendErrorDetails(response.error));
    }

    const messageId = response.data?.id;

    return messageId
      ? { answer: "accepted", messageId }
      : { answer: "unclear", code: "accepted_without_id", message: null };
  } catch (error) {
    return {
      answer: "no_answer",
      code: "network_or_timeout",
      message: extractResendErrorDetails(error).message,
    };
  }
}
