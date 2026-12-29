import { z } from "zod";

import { RESEND_LIMITS } from "../constants";
import { extractResendErrorDetails } from "./errors";
import { asString } from "./json";
import { createResendClientInstance } from "./sdk";
import { buildTags, formatAddress } from "./send";

import type { EmailRecipient } from "../types";
import type { ErrorResponse } from "resend";

const CONTROL_CHARACTERS = /\p{Cc}/u;

const ONE_MAILBOX =
  /^(?:(?:"(?:[^"\\\p{Cc}]|\\.)*"|[^()<>[\]:;@\\,."\p{Cc}]+) <[^\s<>,;"@]+@[^\s<>,;"@]+>|[^\s<>,;"@]+@[^\s<>,;"@]+)$/u;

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

interface UnacceptedAnswer {
  answer: "held_back" | "no_answer" | "refused" | "unclear";
  code: string;
  message: string | null;
}

export type PreparedSendAnswer =
  | { answer: "accepted"; messageId: string }
  | UnacceptedAnswer;

interface ExactError {
  statusCode: number;
  answer: UnacceptedAnswer["answer"];
  code?: string;
}

const SEND_ERRORS: ReadonlyMap<string, ExactError | null> = new Map(
  Object.entries<ExactError | null>({
    application_error: {
      statusCode: 500,
      answer: "no_answer",
      code: "provider_5xx",
    },
    concurrent_idempotent_requests: {
      statusCode: 409,
      answer: "no_answer",
      code: "concurrent_idempotent_request",
    },
    daily_quota_exceeded: { statusCode: 429, answer: "held_back" },
    internal_server_error: {
      statusCode: 500,
      answer: "no_answer",
      code: "provider_5xx",
    },
    invalid_access: null,
    invalid_api_key: { statusCode: 403, answer: "refused" },
    invalid_attachment: { statusCode: 422, answer: "refused" },
    invalid_from_address: { statusCode: 422, answer: "refused" },
    invalid_idempotency_key: { statusCode: 400, answer: "refused" },
    invalid_idempotent_request: {
      statusCode: 409,
      answer: "unclear",
      code: "idempotency_payload_conflict",
    },
    invalid_parameter: null,
    invalid_region: null,
    method_not_allowed: { statusCode: 405, answer: "refused" },
    missing_api_key: { statusCode: 401, answer: "refused" },
    missing_required_field: { statusCode: 422, answer: "refused" },
    monthly_quota_exceeded: { statusCode: 429, answer: "held_back" },
    not_found: { statusCode: 404, answer: "refused" },
    rate_limit_exceeded: {
      statusCode: 429,
      answer: "held_back",
      code: "rate_limited",
    },
    restricted_api_key: null,
    security_error: { statusCode: 451, answer: "refused" },
    validation_error: null,
  } satisfies Record<ErrorResponse["name"], ExactError | null>),
);

function classify(
  error: ErrorResponse,
  headers: Record<string, string> | null,
): UnacceptedAnswer {
  const { message, name } = extractResendErrorDetails(error);

  if (!headers) {
    return { answer: "no_answer", code: "network_or_timeout", message };
  }

  const isMadeByLibrary =
    name === "application_error" && !headers["content-type"]?.includes("json");

  if (!name || isMadeByLibrary) {
    return {
      answer: "unclear",
      code: "malformed_or_missing_provider_code",
      message,
    };
  }

  const exact = SEND_ERRORS.get(name);

  if (exact === undefined) {
    return { answer: "unclear", code: "unknown_provider_code", message };
  }

  if (exact === null || exact.statusCode !== error.statusCode) {
    return { answer: "unclear", code: "provider_contract_drift", message };
  }

  return { answer: exact.answer, code: exact.code ?? name, message };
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
      return classify(response.error, response.headers);
    }

    const messageId = asString(response.data?.id);

    return messageId?.trim()
      ? { answer: "accepted", messageId }
      : {
          answer: "unclear",
          code: "malformed_or_missing_provider_code",
          message: null,
        };
  } catch (error) {
    return {
      answer: "no_answer",
      code: "network_or_timeout",
      message: extractResendErrorDetails(error).message,
    };
  }
}
