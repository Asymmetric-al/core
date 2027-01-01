import { z } from "zod";

import { HTTP_STATUS, RESEND_LIMITS } from "../constants";
import { headerFields } from "../mail-origin";
import type { HeaderField } from "../mail-origin";
import { extractResendErrorDetails } from "./errors";
import { collectResendPages } from "./pagination";
import { failureOf, providerId, providerMoment } from "./receiving";
import type { ReceivingReadFailure } from "./receiving";
import { createResendClientInstance } from "./sdk";

import type { ResendWebhookEnvelope } from "../types";

export interface ReceivedMail {
  text: string | null;
  html: string | null;
  headers: Record<string, string> | null;
  replyTo: string[] | null;
  messageId: string | null;
  attachments: number;
  originalUrl: string | null;
}

export type ReceivedMailAnswer =
  | { outcome: "read"; mail: ReceivedMail }
  | { outcome: "incomplete" | "missing" | "too_large" | ReceivingReadFailure };

export type ReceivedAttachments =
  | { outcome: "read"; ids: string[] }
  | { outcome: "incomplete" | "missing" | ReceivingReadFailure };

export interface ArrivedMail {
  id: string;
  from: string;
  subject: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  receivedFor: string[];
  receivedAt: string;
}

export type ReceivedPage =
  | {
      outcome: "read";
      mails: ArrivedMail[];
      hasMore: boolean;
      unreadable: number;
    }
  | { outcome: "restart" | "incomplete" | ReceivingReadFailure };

export type OriginalHeader =
  | { outcome: "read"; fields: HeaderField[] }
  | { outcome: "not_approved"; origin: string | null }
  | { outcome: "too_large" | "unavailable" };

const PAGE_SIZE = 100;
const HALF_SIGN = /\p{Cs}/gu;
const HEADER_END = /\r\n\r\n|^\r\n/u;

const CURSOR_GONE = new Set<number | undefined>([
  HTTP_STATUS.BAD_REQUEST,
  HTTP_STATUS.NOT_FOUND,
  422,
]);

export const storableText = (value: string): string =>
  value.replaceAll(HALF_SIGN, "\uFFFD").replaceAll("\0", "");

const words = z.string().transform(storableText);

const receivedMail = z.object({
  id: z.string(),
  text: words.nullable(),
  html: words.nullable(),
  headers: z.record(z.string(), words).nullable(),
  reply_to: z.array(words).nullish(),
  message_id: words.nullish(),
  raw: z.object({ download_url: z.string() }).nullish(),
  attachments: z.array(z.unknown()),
});

const attachmentPage = z.object({
  has_more: z.boolean(),
  data: z
    .array(
      z.looseObject({
        id: z.string().min(1),
        download_url: z.string().min(1),
      }),
    )
    .max(PAGE_SIZE),
});

const recipients = z
  .array(words)
  .nullish()
  .transform((addresses) => addresses ?? []);

const envelope = z.object({
  from: words.catch(""),
  subject: words.nullable().catch(null),
  to: recipients,
  cc: recipients,
  bcc: recipients,
  received_for: recipients,
});

const listedMail = envelope.extend({
  id: providerId,
  created_at: providerMoment,
});

const listedPage = z.object({
  has_more: z.boolean(),
  data: z.array(z.unknown()).max(PAGE_SIZE),
});

const arrival = envelope.extend({
  email_id: providerId,
  created_at: providerMoment.optional().catch(undefined),
});

const waitAtMost = () => AbortSignal.timeout(RESEND_LIMITS.requestTimeoutMs);

const isTooLong = (value: string | null) =>
  value !== null &&
  Buffer.byteLength(value) > RESEND_LIMITS.maxReceivedTextBytes;

const messageFailure = (cause: unknown) => ({
  outcome:
    extractResendErrorDetails(cause).name === "not_found"
      ? ("missing" as const)
      : failureOf(cause),
});

export async function readReceivedMail(
  apiKey: string,
  emailId: string,
): Promise<ReceivedMailAnswer> {
  if (!providerId.safeParse(emailId).success) {
    return { outcome: "incomplete" };
  }

  const answer = await createResendClientInstance(apiKey).emails.receiving.get(
    emailId,
    { html_format: "cid" },
    { signal: waitAtMost() },
  );

  if (answer.error) {
    return messageFailure(answer.error);
  }

  const mail = receivedMail.safeParse(answer.data);

  if (!mail.success || mail.data.id !== emailId) {
    return { outcome: "incomplete" };
  }

  const {
    text,
    html,
    headers,
    reply_to: replyTo,
    message_id: messageId,
    raw,
    attachments,
  } = mail.data;

  return isTooLong(text) || isTooLong(html)
    ? { outcome: "too_large" }
    : {
        outcome: "read",
        mail: {
          text,
          html,
          headers,
          replyTo: replyTo ?? null,
          messageId: messageId ?? null,
          attachments: attachments.length,
          originalUrl: raw?.download_url ?? null,
        },
      };
}

export async function listReceivedAttachments(
  apiKey: string,
  emailId: string,
): Promise<ReceivedAttachments> {
  if (!providerId.safeParse(emailId).success) {
    return { outcome: "incomplete" };
  }

  const { attachments } = createResendClientInstance(apiKey).emails.receiving;
  const signal = waitAtMost();

  const listed = await collectResendPages({
    fetchPage: async (cursor) => {
      const answer = await attachments.list({ emailId, ...cursor }, { signal });
      const page = attachmentPage.safeParse(answer.data);

      return { data: page.data ?? null, error: answer.error };
    },
    rowsOf: ({ data }) => data,
    idOf: ({ id }) => id,
    maxPages: RESEND_LIMITS.maxReceivedAttachmentListPages,
  });

  if (listed.error) {
    return messageFailure(listed.error);
  }

  const ids = listed.rows.map(({ id }) => id);

  return listed.complete && new Set(ids).size === ids.length
    ? { outcome: "read", ids }
    : { outcome: "incomplete" };
}

const arrived = (
  id: string,
  receivedAt: string,
  mail: z.infer<typeof envelope>,
): ArrivedMail => ({
  id,
  from: mail.from,
  subject: mail.subject,
  to: mail.to,
  cc: mail.cc,
  bcc: mail.bcc,
  receivedFor: mail.received_for,
  receivedAt,
});

export const eventMoment = (event: ResendWebhookEnvelope): string =>
  providerMoment.safeParse(event.created_at).data ?? new Date().toISOString();

export function arrivedMailOf(
  event: ResendWebhookEnvelope,
): ArrivedMail | null {
  const { data: mail } = arrival.safeParse(event.data);

  return mail
    ? arrived(mail.email_id, mail.created_at ?? eventMoment(event), mail)
    : null;
}

export async function listReceivedPage(
  apiKey: string,
  after: string | null,
): Promise<ReceivedPage> {
  if (after !== null && !providerId.safeParse(after).success) {
    return { outcome: "restart" };
  }

  const answer = await createResendClientInstance(apiKey).emails.receiving.list(
    after === null ? { limit: PAGE_SIZE } : { limit: PAGE_SIZE, after },
    { signal: waitAtMost() },
  );

  if (answer.error) {
    const { statusCode } = extractResendErrorDetails(answer.error);

    return {
      outcome:
        after !== null && CURSOR_GONE.has(statusCode)
          ? "restart"
          : failureOf(answer.error),
    };
  }

  const page = listedPage.safeParse(answer.data);

  if (!page.success) {
    return { outcome: "incomplete" };
  }

  const { has_more: hasMore, data } = page.data;

  const mails = data.flatMap((entry) => {
    const { data: mail } = listedMail.safeParse(entry);

    return mail ? [arrived(mail.id, mail.created_at, mail)] : [];
  });

  const last = mails.at(-1)?.id ?? after;

  return hasMore && last === after
    ? { outcome: "incomplete" }
    : {
        outcome: "read",
        hasMore,
        mails,
        unreadable: data.length - mails.length,
      };
}

const isApproved = (address: URL, hosts: readonly string[]) =>
  address.protocol === "https:" &&
  hosts.includes(address.host) &&
  address.username + address.password === "";

async function readHeader(
  body: ReadableStream<Uint8Array>,
): Promise<OriginalHeader> {
  let read = Buffer.alloc(0);

  for await (const chunk of body) {
    read = Buffer.concat([read, chunk]);
    const end = HEADER_END.exec(read.toString("latin1"));
    const length = end?.index ?? read.length;

    if (length > RESEND_LIMITS.maxOriginalHeaderBytes) {
      return { outcome: "too_large" };
    }

    if (end) {
      read = read.subarray(0, length);
      break;
    }
  }

  return { outcome: "read", fields: headerFields(read.toString("utf-8")) };
}

export async function readOriginalHeader(
  url: string,
  hosts: readonly string[],
): Promise<OriginalHeader> {
  const address = URL.parse(url);

  if (!address || !isApproved(address, hosts)) {
    return { outcome: "not_approved", origin: address?.origin ?? null };
  }

  try {
    const response = await fetch(address, {
      redirect: "manual",
      signal: waitAtMost(),
    });

    if (response.status === HTTP_STATUS.OK && response.body) {
      return await readHeader(response.body);
    }

    await response.body?.cancel();
  } catch {
    return { outcome: "unavailable" };
  }

  return { outcome: "unavailable" };
}
