import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { routeReadyInboundEmail } from "../../../../packages/api/src/workflows/adapters/inbound-email";
import { readRows } from "../../../fixtures/pg-results";
import type { AddressOwners } from "./support-address-owners";
import { dispatchClient } from "./wp8b-3-inbound-transport";
import { ADMIN_URL, serviceClient } from "./wp8b-3-p3-harness";

export type Arrival = {
  at?: string;
  unclear?: string;
  to?: string[];
  cc?: string[];
  from?: string;
  sender?: string | null;
  subject?: string | null;
  text?: string | null;
  html?: string | null;
  messageId?: string;
  answers?: string | null;
  references?: string[];
  replyTo?: string[] | null;
  received?: Date;
  receiptKnown?: boolean;
  files?: number | "not listed" | "not confirmed";
};

export const UNDELIVERABLE = Array.from(
  { length: 160_000 },
  (_, word) => `w${word}`,
).join(" ");

type Place = { owners: AddressOwners; tenant: string; domain: string };

export function addressMail(db: Client, place: () => Place) {
  const worker = dispatchClient(serviceClient(ADMIN_URL));

  const rowsOf = async (sql: string, args: unknown[] = []) =>
    readRows((await db.query(sql, args)).rows);

  async function arrives({
    at,
    unclear,
    to = [at ?? `nobody@${place().domain}`],
    cc = [],
    from = "Jane <jane@writer.example>",
    sender = null,
    subject = "A question",
    text = "Can you help me?",
    html = null,
    messageId = `<${randomUUID()}@writer.example>`,
    answers = null,
    references = [],
    replyTo = null,
    received = new Date(),
    receiptKnown = true,
    files = 0,
  }: Arrival = {}) {
    const { owners, tenant } = place();
    const id = randomUUID();
    const isConfirmed = files !== "not confirmed";
    const counted = isConfirmed ? files : 0;

    await db.query(
      `INSERT INTO public.email_inbound_messages
         (id, tenant_id, resend_email_id, from_email, subject, to_recipients, cc_recipients, parsed_text,
          parsed_html, message_id_header, in_reply_to_header, reply_to_addresses, received_at,
          references_headers, body_retrieval_status, payload, attachment_count,
          attachment_retrieval_status, attachments_retrieved_at, attachment_retrieval_attempts)
       VALUES ($1::uuid, $2, $1::uuid::text, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'available',
               jsonb_build_object('subject', $4::text), COALESCE($14::integer, 0),
               CASE WHEN $14 IS NULL THEN 'failed' WHEN $14 = 0 THEN 'none' ELSE 'available' END,
               CASE WHEN $14 IS NOT NULL AND NOT $15::boolean THEN now() END, 1)`,
      [
        id,
        tenant,
        from,
        subject,
        to,
        cc,
        text,
        html,
        messageId,
        answers,
        replyTo,
        received,
        references,
        counted === "not listed" ? null : counted,
        !isConfirmed,
      ],
    );

    if (at !== undefined || unclear !== undefined) {
      await owners.evidence(tenant, id, {
        address: at,
        reason: unclear,
        received: receiptKnown ? received : null,
        sender,
      });
    }

    return id;
  }

  const route = (mail: string) =>
    routeReadyInboundEmail(worker, {
      tenantId: place().tenant,
      inboundEmailRowId: mail,
    });

  const inboxOf = (mail: string) =>
    rowsOf(
      `SELECT c.inbox_id AS inbox, m.posted_at AS posted, i.support_message_id = m.id AS linked
         FROM public.support_messages AS m
         JOIN public.support_conversations AS c ON c.tenant_id = m.tenant_id AND c.id = m.conversation_id
         JOIN public.email_inbound_messages AS i ON i.id = m.inbound_email_id
        WHERE m.inbound_email_id = $1`,
      [mail],
    );

  const reviewsOf = (mail: string) =>
    rowsOf(
      `SELECT status, reason, candidate_inbox_ids AS inboxes
         FROM public.support_inbound_routing_reviews WHERE inbound_email_id = $1`,
      [mail],
    );

  const savedRoute = (
    scope: "recipient" | "alias" | "domain_default",
    value: string,
    inbox: string,
  ) =>
    db.query(
      `INSERT INTO public.support_inbound_routes (tenant_id, scope, match_value, inbox_id)
       VALUES ($1, $2, $3, $4)`,
      [place().tenant, scope, value, inbox],
    );

  return { worker, arrives, route, inboxOf, reviewsOf, savedRoute };
}
