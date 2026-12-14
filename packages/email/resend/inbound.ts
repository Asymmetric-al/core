import { RESEND_ERROR_CODES } from "../constants";
import { extractResendErrorDetails, mapResendErrorCode } from "./errors";
import { asString, extractRows, isJsonRecord } from "./json";
import { createResendClientInstance } from "./sdk";

import type {
  EmailJsonValue,
  ResendReceivedAttachment,
  ResendReceivedEmail,
} from "../types";
import type { ResendInboundResult } from "./types";
import type {
  GetReceivingEmailResponseSuccess,
  ListReceivingEmail,
} from "resend";

// Provider IDs are opaque single path segments. Reject encoded separators,
// dot segments, backslashes and whitespace before constructing SDK requests.
function invalidEmailId(emailId: string) {
  if (/^[A-Za-z0-9_-]+$/u.test(emailId)) {
    return null;
  }

  return {
    success: false as const,
    error: "A valid inbound email ID is required",
    errorCode: RESEND_ERROR_CODES.VALIDATION_ERROR,
  };
}

function asStringArray(
  value: EmailJsonValue | undefined,
): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const items = value
    .map((entry) => asString(entry))
    .filter((entry): entry is string => entry !== null);

  return items;
}

function asHeaderListOrMap(
  value: EmailJsonValue | undefined,
): ResendReceivedEmail["headers"] {
  if (Array.isArray(value)) {
    const entries: { name: string; value: string }[] = [];

    for (const item of value) {
      if (!isJsonRecord(item)) {
        continue;
      }

      const name = asString(item.name);
      const headerValue = asString(item.value);

      if (name !== null && headerValue !== null) {
        entries.push({ name, value: headerValue });
      }
    }

    return entries;
  }

  if (isJsonRecord(value)) {
    const record: Record<string, string> = {};

    for (const [key, entry] of Object.entries(value)) {
      const text = asString(entry);

      if (text !== null) {
        record[key] = text;
      }
    }

    return record;
  }

  return undefined;
}

function toReceivedEmail(
  raw: GetReceivingEmailResponseSuccess | null | undefined,
): ResendReceivedEmail {
  if (!isJsonRecord(raw)) {
    return {};
  }

  const result: ResendReceivedEmail = {};

  for (const [key, value] of Object.entries(raw)) {
    if (
      key === "id" ||
      key === "from" ||
      key === "to" ||
      key === "cc" ||
      key === "bcc" ||
      key === "subject" ||
      key === "html" ||
      key === "text" ||
      key === "headers" ||
      key === "created_at"
    ) {
      continue;
    }

    result[key] = value;
  }

  const id = asString(raw.id);

  if (id !== null) {
    result.id = id;
  }

  const from = asString(raw.from);

  if (from !== null) {
    result.from = from;
  }

  const to = asStringArray(raw.to);

  if (to !== undefined) {
    result.to = to;
  }

  const cc = asStringArray(raw.cc);

  if (cc !== undefined) {
    result.cc = cc;
  }

  const bcc = asStringArray(raw.bcc);

  if (bcc !== undefined) {
    result.bcc = bcc;
  }

  const subject = asString(raw.subject);

  if (subject !== null) {
    result.subject = subject;
  }

  if (raw.html === null) {
    result.html = null;
  } else {
    const html = asString(raw.html);

    if (html !== null) {
      result.html = html;
    }
  }

  if (raw.text === null) {
    result.text = null;
  } else {
    const text = asString(raw.text);

    if (text !== null) {
      result.text = text;
    }
  }

  const headers = asHeaderListOrMap(raw.headers);

  if (headers !== undefined) {
    result.headers = headers;
  }

  const createdAt = asString(raw.created_at);

  if (createdAt !== null) {
    result.created_at = createdAt;
  }

  return result;
}

export async function listReceivedEmails(
  apiKey: string,
  limit: number,
): Promise<ListReceivingEmail[]> {
  const response = await createResendClientInstance(
    apiKey,
  ).emails.receiving.list({ limit });

  if (response.error) {
    throw new Error("Received mail could not be listed");
  }

  return response.data.data;
}

export async function getReceivedEmail(
  apiKey: string,
  emailId: string,
): Promise<ResendInboundResult<ResendReceivedEmail>> {
  const invalid = invalidEmailId(emailId);

  if (invalid) {
    return invalid;
  }

  const resend = createResendClientInstance(apiKey);
  const response = await resend.emails.receiving.get(emailId);

  if (response.error) {
    const details = extractResendErrorDetails(response.error);

    return {
      success: false,
      error: details.message,
      errorCode: mapResendErrorCode(details.name, details.statusCode),
    };
  }

  return {
    success: true,
    data: toReceivedEmail(response.data),
  };
}

export async function listReceivedEmailAttachments(
  apiKey: string,
  emailId: string,
): Promise<ResendInboundResult<ResendReceivedAttachment[]>> {
  const invalid = invalidEmailId(emailId);

  if (invalid) {
    return invalid;
  }

  const resend = createResendClientInstance(apiKey);
  const response = await resend.emails.receiving.attachments.list({ emailId });

  if (response.error) {
    const details = extractResendErrorDetails(response.error);

    return {
      success: false,
      error: details.message,
      errorCode: mapResendErrorCode(details.name, details.statusCode),
    };
  }

  const rows = extractRows(response.data).map(
    (row): ResendReceivedAttachment => ({
      id: asString(row.id) ?? "",
      filename: asString(row.filename) ?? "attachment",
      content_type: asString(row.content_type) ?? undefined,
      download_url: asString(row.download_url) ?? "",
      expires_at: asString(row.expires_at) ?? undefined,
    }),
  );

  return {
    success: true,
    data: rows.filter((attachment) => attachment.id && attachment.download_url),
  };
}
