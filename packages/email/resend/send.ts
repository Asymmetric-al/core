import { isDonorLoginAddress } from "@asym/env/donor-login-address";

import { RESEND_ERROR_CODES, RESEND_LIMITS, RETRY_CONFIG } from "../constants";
import { escapeHtmlValue } from "../escape-html";
import {
  calculateResendRetryDelayMs,
  extractResendErrorDetails,
  extractRetryAfterFromThrown,
  extractRetryAfterSeconds,
  isRetryable,
  mapResendErrorCode,
  sleep,
} from "./errors";
import { createResendClientInstance } from "./sdk";

import type { EmailSendResult } from "../types";
import type {
  ResendErrorDetails,
  SendEmailOptions,
  SendTestEmailOptions,
} from "./types";

export const NO_MAIL_AT_ADDRESS =
  "An address of this email belongs to a login and receives no mail.";

const DISPLAY_NAME_SPECIAL_CHARS = /[()<>[\]:;@\\,."]/;
const DISPLAY_NAME_CONTROL_CHARS = /\p{Cc}/u;
const DISPLAY_NAME_DROPPED_CHARS = /[<>\p{Cc}]/gu;

export function formatAddress(
  email: string,
  name?: string,
  legacy = false,
): string {
  const shown = legacy
    ? name
    : name?.replaceAll(DISPLAY_NAME_DROPPED_CHARS, "").trim();

  if (!shown) {
    return email;
  }

  if (!DISPLAY_NAME_SPECIAL_CHARS.test(shown)) {
    return `${shown} <${email}>`;
  }

  const escaped = shown.replaceAll("\\", "\\\\").replaceAll('"', '\\"');

  return `"${escaped}" <${email}>`;
}

function stripHtml(html: string): string {
  return html
    .replaceAll(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replaceAll(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replaceAll(/<[^>]+>/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
}

function sanitizeTagToken(value: string): string {
  return value.replaceAll(/[^A-Za-z0-9_-]/g, "_").slice(0, 256);
}

export function buildTags(
  tags?: { name: string; value: string }[],
  customArgs?: Record<string, string>,
): { name: string; value: string }[] | undefined {
  const normalized: { name: string; value: string }[] = [];

  if (Array.isArray(tags)) {
    for (const tag of tags) {
      const name = sanitizeTagToken(tag.name);
      const value = sanitizeTagToken(tag.value);

      if (name.length > 0 && value.length > 0) {
        normalized.push({ name, value });
      }
    }
  }

  if (customArgs) {
    for (const [rawName, rawValue] of Object.entries(customArgs)) {
      const name = sanitizeTagToken(rawName);
      const value = sanitizeTagToken(rawValue);

      if (name.length > 0 && value.length > 0) {
        normalized.push({ name, value });
      }
    }
  }

  if (normalized.length === 0) {
    return undefined;
  }

  return normalized;
}

const MAX_ATTACHMENTS = 3;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function attachmentProblem(options: SendEmailOptions): string | null {
  const attachments = options.attachments ?? [];

  if (attachments.length > MAX_ATTACHMENTS) {
    return `At most ${MAX_ATTACHMENTS} attachments are allowed.`;
  }

  if (attachments.some((a) => a.contentType !== "application/pdf")) {
    return "Only PDF attachments are allowed.";
  }

  if (attachments.some((a) => a.filename.trim().length === 0)) {
    return "Every attachment needs a file name.";
  }

  const total = attachments.reduce((sum, a) => sum + a.content.byteLength, 0);

  if (total > MAX_ATTACHMENT_BYTES) {
    return "Attachments may hold at most 10 MB in all.";
  }

  return null;
}

function validationFailure(
  correlationId: string,
  recipientCount: number,
  message: string,
): EmailSendResult {
  return {
    success: false,
    correlationId,
    recipientCount,
    retryCount: 0,
    refusedLocally: true,
    errors: [
      {
        code: RESEND_ERROR_CODES.VALIDATION_ERROR,
        message,
      },
    ],
  };
}

function displayNameHasControlCharacters(name: string | undefined): boolean {
  return name !== undefined && DISPLAY_NAME_CONTROL_CHARS.test(name);
}

function collectDisplayNames(
  options: SendEmailOptions,
): (string | undefined)[] {
  const recipients = Array.isArray(options.to) ? options.to : [options.to];

  return [
    options.from.name,
    options.replyTo?.name,
    ...recipients.map((recipient) => recipient.name),
  ];
}

function collectMailAddresses(options: SendEmailOptions): string[] {
  const recipients = Array.isArray(options.to) ? options.to : [options.to];

  return [...recipients, ...(options.replyTo ? [options.replyTo] : [])].map(
    ({ email }) => email,
  );
}

export interface ValidatedSendEmailOptions {
  error: EmailSendResult | null;
  idempotencyKey: string;
}

export function validateSendEmailOptions(
  options: SendEmailOptions,
  recipientCount: number,
  correlationId: string,
): ValidatedSendEmailOptions {
  const idempotencyKey = (options.idempotencyKey ?? "").trim();

  if (idempotencyKey.length === 0) {
    return {
      idempotencyKey,
      error: validationFailure(
        correlationId,
        recipientCount,
        "idempotencyKey is required for Resend sends to prevent duplicate email delivery.",
      ),
    };
  }

  if (idempotencyKey.length > 256) {
    return {
      idempotencyKey,
      error: validationFailure(
        correlationId,
        recipientCount,
        "idempotencyKey must be 256 characters or fewer.",
      ),
    };
  }

  if (recipientCount === 0) {
    return {
      idempotencyKey,
      error: validationFailure(
        correlationId,
        recipientCount,
        "At least one recipient is required.",
      ),
    };
  }

  if (recipientCount > RESEND_LIMITS.maxRecipientsPerEmail) {
    return {
      idempotencyKey,
      error: validationFailure(
        correlationId,
        recipientCount,
        `Resend supports at most ${RESEND_LIMITS.maxRecipientsPerEmail} recipients per single email request.`,
      ),
    };
  }

  if (collectMailAddresses(options).some(isDonorLoginAddress)) {
    return {
      idempotencyKey,
      error: validationFailure(
        correlationId,
        recipientCount,
        NO_MAIL_AT_ADDRESS,
      ),
    };
  }

  if (collectDisplayNames(options).some(displayNameHasControlCharacters)) {
    return {
      idempotencyKey,
      error: validationFailure(
        correlationId,
        recipientCount,
        "Display names cannot contain control characters.",
      ),
    };
  }

  const problem = attachmentProblem(options);

  if (problem) {
    return {
      idempotencyKey,
      error: validationFailure(correlationId, recipientCount, problem),
    };
  }

  return { error: null, idempotencyKey };
}

function sendFailure(
  correlationId: string,
  recipientCount: number,
  retryCount: number,
  unansweredAttempts: number,
  details: ResendErrorDetails,
): EmailSendResult {
  const errorCode = mapResendErrorCode(details.name, details.statusCode);

  return {
    success: false,
    correlationId,
    recipientCount,
    retryCount,
    unansweredAttempts,
    rateLimited: errorCode === RESEND_ERROR_CODES.RATE_LIMITED,
    retryAfter: details.retryAfter,
    providerStatus: details.statusCode,
    providerErrorName: details.name,
    errors: [
      {
        code: errorCode,
        message: details.message,
      },
    ],
  };
}

export async function sendEmail(
  apiKey: string,
  options: SendEmailOptions,
  onProviderCall?: () => void,
): Promise<EmailSendResult> {
  const correlationId = crypto.randomUUID();
  const resend = createResendClientInstance(apiKey);
  const recipients = Array.isArray(options.to) ? options.to : [options.to];

  const { error: validationError, idempotencyKey } = validateSendEmailOptions(
    options,
    recipients.length,
    correlationId,
  );

  if (validationError) {
    return validationError;
  }

  const tags = buildTags(options.tags, options.customArgs);

  const payload = {
    from: formatAddress(
      options.from.email,
      options.from.name,
      options.legacyAddressFormatting,
    ),
    to: recipients.map((recipient) =>
      formatAddress(
        recipient.email,
        recipient.name,
        options.legacyAddressFormatting,
      ),
    ),
    replyTo: options.replyTo
      ? formatAddress(
          options.replyTo.email,
          options.replyTo.name,
          options.legacyAddressFormatting,
        )
      : undefined,
    subject: options.subject,
    html: options.html,
    text: options.text ?? stripHtml(options.html),
    tags,
    attachments: options.attachments?.map((attachment) => ({
      filename: attachment.filename,
      contentType: attachment.contentType,
      content: Buffer.from(attachment.content),
    })),
  };

  let lastError: ResendErrorDetails | null = null;
  let unansweredAttempts = 0;

  for (let attempt = 0; attempt <= RETRY_CONFIG.maxRetries; attempt++) {
    const abortSignal = AbortSignal.timeout(RESEND_LIMITS.requestTimeoutMs);

    const sendOptions = {
      idempotencyKey,
      signal: abortSignal,
    };

    try {
      onProviderCall?.();
      const response = await resend.emails.send(payload, sendOptions);

      if (!response.error) {
        return {
          success: true,
          messageId: response.data?.id,
          correlationId,
          recipientCount: recipients.length,
          retryCount: attempt,
          unansweredAttempts,
        };
      }

      if (abortSignal.aborted) {
        lastError = { message: "Resend request timed out" };
      } else {
        const details = extractResendErrorDetails(response.error);
        details.retryAfter ??= extractRetryAfterSeconds(response.headers);
        lastError = details;
      }
    } catch (error) {
      if (abortSignal.aborted) {
        lastError = {
          message: "Resend request timed out",
          retryAfter: extractRetryAfterFromThrown(error),
        };
      } else {
        const details = extractResendErrorDetails(error);
        details.retryAfter ??= extractRetryAfterFromThrown(error);
        lastError = details;
      }
    }

    if (attempt < RETRY_CONFIG.maxRetries && isRetryable(lastError)) {
      if (
        lastError.statusCode === undefined ||
        lastError.statusCode === 408 ||
        lastError.statusCode >= 500
      ) {
        unansweredAttempts += 1;
      }

      await sleep(calculateResendRetryDelayMs(attempt, lastError.retryAfter));
      continue;
    }

    return sendFailure(
      correlationId,
      recipients.length,
      attempt,
      unansweredAttempts,
      lastError,
    );
  }

  return {
    success: false,
    correlationId,
    recipientCount: recipients.length,
    retryCount: RETRY_CONFIG.maxRetries,
    unansweredAttempts,
    errors: [
      {
        code: RESEND_ERROR_CODES.UNKNOWN,
        message: lastError?.message ?? "Failed to send email",
      },
    ],
  };
}

export interface TestEmailContent {
  subject: string;
  html: string;
  text: string;
}

export function testEmailContent(input: {
  fromEmail: string;
  fromName: string;
  toEmail: string;
}): TestEmailContent {
  const safeFromName = escapeHtmlValue(input.fromName);
  const safeFromEmail = escapeHtmlValue(input.fromEmail);
  const safeToEmail = escapeHtmlValue(input.toEmail);

  return {
    subject: "Resend connection test",
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
        <h1 style="margin: 0 0 12px;">Resend integration is active</h1>
        <p style="margin: 0 0 8px;">This is a test email from your integration settings.</p>
        <p style="margin: 0; color: #555;">
          From: ${safeFromName} &lt;${safeFromEmail}&gt;<br/>
          To: ${safeToEmail}
        </p>
      </div>
    `,
    text: [
      "Resend integration is active",
      "",
      "This is a test email from your integration settings.",
      `From: ${input.fromName} <${input.fromEmail}>`,
      `To: ${input.toEmail}`,
    ].join("\n"),
  };
}

export async function sendTestEmail(
  apiKey: string,
  toEmail: string,
  fromEmail: string,
  fromName: string,
  options: SendTestEmailOptions = {},
): Promise<EmailSendResult> {
  return await sendEmail(apiKey, {
    to: { email: toEmail },
    from: { email: fromEmail, name: fromName },
    ...testEmailContent({ fromEmail, fromName, toEmail }),
    idempotencyKey:
      options.idempotencyKey ?? `test-connection/${crypto.randomUUID()}`,
    tags: [
      { name: "email_type", value: "connection_test" },
      { name: "source", value: "admin_integration" },
    ],
  });
}
