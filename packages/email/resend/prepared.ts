import { isDonorLoginAddress } from "@asym/env/donor-login-address";
import { z } from "zod";

import { RESEND_LIMITS } from "../constants";
import { extractResendErrorDetails } from "./errors";
import { createResendClientInstance } from "./sdk";
import { buildTags, formatAddress, NO_MAIL_AT_ADDRESS } from "./send";

import type { EmailRecipient } from "../types";
import type { EmailApiOptions, ErrorResponse } from "resend";

const CONTROL_CHARACTERS = /\p{Cc}/u;

const JSON_STRING = /"(?:[^"\\]|\\.)*"/g;

const ONE_MAILBOX =
  /^(?:(?:"(?:[^"\\\p{Cc}]|\\.)*"|[^()<>[\]:;@\\,."\p{Cc}]+) <[^\s<>,;"@]+@[^\s<>,;"@]+>|[^\s<>,;"@]+@[^\s<>,;"@]+)$/u;

const AUTHORED_HEADERS = [
  "In-Reply-To",
  "List-Unsubscribe",
  "List-Unsubscribe-Post",
  "References",
] as const;

export type AuthoredHeaders = Partial<
  Record<(typeof AUTHORED_HEADERS)[number], string>
>;

const AUTOMATIC_HEADER = "Auto-Submitted";
const AUTOMATIC = "auto-generated";

const HEADERS: ReadonlySet<string> = new Set(AUTHORED_HEADERS);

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

const asciiWord = z.string().regex(/^[!-~]+$/);
const submissionKey = asciiWord.max(256);

const answerBody = z.object({
  id: z.unknown().optional(),
  error: z.unknown().optional(),
  name: z.string().nullish(),
  message: z.string().nullable().catch(null),
  statusCode: z.number().nullish(),
});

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
      (headers) =>
        Object.entries(headers).every(
          ([name, value]) =>
            HEADERS.has(name) ||
            (name === AUTOMATIC_HEADER && value === AUTOMATIC),
        ),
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
  headers?: AuthoredHeaders | undefined;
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

export const isAutomaticMail = ({ headers }: PreparedEmail): boolean =>
  headers?.[AUTOMATIC_HEADER] !== undefined;

export const automaticMail = (email: PreparedEmail): PreparedEmail => ({
  ...email,
  headers: { ...email.headers, [AUTOMATIC_HEADER]: AUTOMATIC },
});

interface UnacceptedAnswer {
  answer: "held_back" | "no_answer" | "refused" | "unclear";
  code: string;
  message: string | null;
  retryAfterSeconds?: number;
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

function bodyFor(email: PreparedEmail): string {
  return JSON.stringify({
    from: email.from,
    headers: email.headers,
    html: email.html,
    reply_to: email.replyTo,
    subject: email.subject,
    tags: email.tags,
    text: email.text,
    to: email.to,
  } satisfies EmailApiOptions);
}

function countNames(json: string): number {
  return json.replaceAll(JSON_STRING, "").split(":").length - 1;
}

function readBody(text: string): z.infer<typeof answerBody> | null {
  try {
    const body: unknown = JSON.parse(text);
    const hasRepeatedName = countNames(JSON.stringify(body)) < countNames(text);

    return hasRepeatedName ? null : answerBody.parse(body);
  } catch {
    return null;
  }
}

function classify(
  { ok, status }: Response,
  body: z.infer<typeof answerBody> | null,
): PreparedSendAnswer {
  const unclear = (code: string): UnacceptedAnswer => ({
    answer: "unclear",
    code,
    message: [`HTTP ${status}`, body?.name, body?.message]
      .filter(Boolean)
      .join(": "),
  });

  if (!body) {
    return unclear("malformed_or_missing_provider_code");
  }

  const { error, id, message, name, statusCode } = body;
  const isOtherStatus = (statusCode ?? status) !== status;
  const hasNestedError = Boolean(error);
  const hasType = Boolean(name);

  const hasOtherOutcome = ok
    ? hasNestedError || hasType
    : Boolean(id) || (hasNestedError && hasType);

  if (isOtherStatus || hasOtherOutcome) {
    return unclear("contradictory_provider_evidence");
  }

  if (ok) {
    const messageId = asciiWord.safeParse(id);

    return messageId.success
      ? { answer: "accepted", messageId: messageId.data }
      : unclear("malformed_or_missing_provider_code");
  }

  if (!name) {
    return unclear("malformed_or_missing_provider_code");
  }

  const exact = SEND_ERRORS.get(name);

  if (exact === undefined) {
    return unclear("unknown_provider_code");
  }

  if (exact?.statusCode !== status || statusCode !== status) {
    return unclear("provider_contract_drift");
  }

  return { answer: exact.answer, code: exact.code ?? name, message };
}

const MAX_RETRY_SECONDS = 23 * 60 * 60;

function retryDelay(headers: Headers | undefined) {
  const value = headers?.get("retry-after");

  if (!value) {
    return {};
  }

  if (/^\d+$/.test(value)) {
    return { retryAfterSeconds: Math.min(Number(value), MAX_RETRY_SECONDS) };
  }

  const date = new Date(value);

  if (!Number.isFinite(date.getTime()) || date.toUTCString() !== value) {
    return {};
  }

  const seconds = Math.max(0, Math.ceil((date.getTime() - Date.now()) / 1000));

  return { retryAfterSeconds: Math.min(seconds, MAX_RETRY_SECONDS) };
}

export async function sendPreparedEmail(
  apiKey: string,
  email: PreparedEmail,
  idempotencyKey: string,
): Promise<PreparedSendAnswer> {
  if ([email.to, email.replyTo ?? ""].some(isDonorLoginAddress)) {
    return {
      answer: "refused",
      code: "validation_error",
      message: NO_MAIL_AT_ADDRESS,
    };
  }

  const signal = AbortSignal.timeout(RESEND_LIMITS.requestTimeoutMs);
  const providerKey = apiKey.trim();

  if (!asciiWord.safeParse(providerKey).success) {
    return { answer: "refused", code: "provider_key_unusable", message: null };
  }

  if (!submissionKey.safeParse(idempotencyKey).success) {
    return {
      answer: "refused",
      code: "submission_key_unusable",
      message: null,
    };
  }

  let response: Response | undefined;
  let text: string;

  try {
    const { baseUrl, userAgent } = createResendClientInstance(providerKey);

    response = await fetch(`${baseUrl}/emails`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${providerKey}`,
        "User-Agent": userAgent,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: bodyFor(email),
      redirect: "manual",
      signal,
    });

    text = await response.text();
  } catch (error) {
    return {
      answer: "no_answer",
      code: "network_or_timeout",
      message: extractResendErrorDetails(error).message,
      ...retryDelay(response?.headers),
    };
  }

  const answer = classify(response, readBody(text));

  return answer.answer === "no_answer"
    ? { ...answer, ...retryDelay(response.headers) }
    : answer;
}
