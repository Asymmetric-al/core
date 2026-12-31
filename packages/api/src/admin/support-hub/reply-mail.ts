import { createHash } from "node:crypto";

import type { Json } from "@asym/database/types";
import { prepareEmail } from "@asym/email";
import type { PreparedEmail } from "@asym/email";
import { MESSAGE_RENDERER } from "@asym/email/message-render";
import { z } from "zod";

import { toJson } from "@asym/database/types";

import { SupportHubDbError } from "./adapter/supabase";
import type {
  SupportReplyDesk,
  SupportReplyDestination,
  SupportReplyReceipt,
  SupportReplyReview,
} from "./answers";
import { composeReply, replySubject, threadHeaders } from "./reply-document";
import type { ComposedReply } from "./reply-document";
import { replyRefusal, SupportReplyRefusalError } from "./reply-refusal";
import type { saveReplyDraftSchema, sendPreparedReplySchema } from "./schemas";
import { withoutAddress } from "../../email/address";
import { freezeMail } from "../../email/frozen-mail";
import type { FrozenMailSender } from "../../email/frozen-mail";

import type { RequestSessionClient } from "../../shared/request-session-client";

const REPLY_VERSION = "support_reply@1";

const nullableText = z.string().nullable();

const targetSchema = z.object({
  message_id: nullableText,
  messages_seen: z.int(),
  recipient_id: nullableText,
  to: nullableText,
  from: nullableText,
  others: z.int(),
  subject: nullableText,
  in_reply_to: nullableText,
  references: z.array(z.string()).nullable(),
  sender_email: nullableText,
  sender_name: nullableText,
  reply_to: nullableText,
  problem: nullableText,
});

const agentSchema = z.object({
  name: nullableText,
  title: nullableText,
  email: nullableText,
});

const deskSchema = z.object({
  target: targetSchema,
  agent: agentSchema.nullable(),
  draft: z
    .object({
      id: z.string(),
      revision: z.int(),
      answers_message_id: nullableText,
      messages_seen: z.int(),
      to_address: nullableText,
      body: z.json(),
      with_signature: z.boolean(),
      updated_at: z.string(),
    })
    .nullable(),
});

const savedSchema = z.object({
  id: z.string(),
  revision: z.int(),
  updated_at: z.string(),
});

const answerSchema = z.object({
  conversation_id: z.string(),
  message_id: z.string(),
  mail_id: z.string(),
});

type Answer = z.infer<typeof answerSchema>;

const preparationSchema = z.union([
  z.object({ answer: answerSchema }),
  z.object({
    target: targetSchema.extend({
      recipient_id: z.string(),
      recipient_ref: z.string(),
      profile_ref: z.string(),
      reply_to: z.string(),
      to: z.string(),
    }),
    body: z.json(),
    with_signature: z.boolean(),
    agent: agentSchema,
    conversation: z.object({
      subject: z.string(),
      name: nullableText,
      email: z.string(),
    }),
  }),
]);

type Preparation = Exclude<
  z.infer<typeof preparationSchema>,
  { answer: unknown }
>;

export interface ReplyMailPorts {
  tenantId: string;
  session: Pick<RequestSessionClient, "rpc">;
  isEnabled: () => boolean;
  readSender: (tenantId: string) => Promise<FrozenMailSender | null>;
  deliver: (record: { tenantId: string; recordId: string }) => Promise<void>;
}

interface PreparedReply {
  composed: ComposedReply;
  destination: SupportReplyDestination & { to: string };
  digest: string;
  email: PreparedEmail;
  sender: FrozenMailSender;
  target: Preparation["target"];
}

interface DraftRef {
  conversationId: string;
  draftId: string;
  revision: number;
}

interface RefusedCall {
  code?: string;
  message: string;
  details?: string | null;
}

function commandFailure({ code, details, message }: RefusedCall): Error {
  if (code === "55000") {
    return replyRefusal(details);
  }

  if (message === "mail_request_stale") {
    return new SupportReplyRefusalError("review_changed");
  }

  if (message === "mail_request_conflict") {
    return new SupportReplyRefusalError("draft_sent");
  }

  return new SupportHubDbError(message, code);
}

function answered<Schema extends z.ZodType>(
  schema: Schema,
  { data, error }: { data: Json; error: RefusedCall | null },
): z.output<Schema> {
  if (error) {
    throw commandFailure(error);
  }

  const parsed = schema.safeParse(data);

  if (!parsed.success) {
    throw new SupportHubDbError(
      "A Support reply command returned an answer that cannot be read.",
    );
  }

  return parsed.data;
}

function problemOf(code: string | null) {
  if (code === null) {
    return null;
  }

  const refusal = replyRefusal(code);

  return { code: refusal.code, message: refusal.message };
}

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function destinationOf(
  target: z.infer<typeof targetSchema>,
  agent: z.infer<typeof agentSchema> | null,
): SupportReplyDestination {
  const shown = {
    messageId: target.message_id,
    to: target.to,
    from: target.from,
    others: target.others,
    subject: replySubject(target.subject),
    senderEmail: target.sender_email,
    senderName: target.sender_name,
  };

  return {
    ...shown,
    messagesSeen: target.messages_seen,
    fingerprint: sha256(
      JSON.stringify([
        ...Object.values(shown),
        target.reply_to,
        agent && [agent.name, agent.title, agent.email],
      ]),
    ),
  };
}

function requireOn({ isEnabled }: ReplyMailPorts) {
  if (!isEnabled()) {
    throw new SupportReplyRefusalError("sending_off");
  }
}

export async function readReplyDesk(
  ports: ReplyMailPorts,
  conversationId: string,
): Promise<SupportReplyDesk> {
  if (!ports.isEnabled()) {
    return { enabled: false };
  }

  const { agent, draft, target } = answered(
    deskSchema,
    await ports.session.rpc("support_reply_desk", {
      p_tenant_id: ports.tenantId,
      p_conversation_id: conversationId,
    }),
  );

  return {
    enabled: true,
    target: {
      ...destinationOf(target, agent),
      problem: problemOf(target.problem),
    },
    draft: draft && {
      id: draft.id,
      revision: draft.revision,
      answersMessageId: draft.answers_message_id,
      messagesSeen: draft.messages_seen,
      to: draft.to_address,
      body: draft.body,
      withSignature: draft.with_signature,
      updatedAt: draft.updated_at,
    },
  };
}

async function refuseUnprepared<Prepared>(
  { tenantId }: ReplyMailPorts,
  { draftId }: DraftRef,
  prepare: () => Prepared | Promise<Prepared>,
): Promise<Prepared> {
  try {
    return await prepare();
  } catch (error) {
    if (error instanceof SupportReplyRefusalError) {
      throw error;
    }

    console.warn("A saved Support reply could not be prepared", {
      tenantId,
      draftId,
      error: withoutAddress(
        error instanceof Error ? error.message : String(error),
      ),
    });

    throw new SupportReplyRefusalError("review_unavailable");
  }
}

async function buildReply(
  ports: ReplyMailPorts,
  { agent, body, conversation, target, ...prepared }: Preparation,
): Promise<PreparedReply> {
  const sender = await ports.readSender(ports.tenantId);

  if (!sender?.default_from_email || !sender.default_from_name) {
    throw new SupportReplyRefusalError("sender_not_ready");
  }

  const from = {
    email: sender.default_from_email,
    name: sender.default_from_name,
  };

  const composed = composeReply({
    body,
    withSignature: prepared.with_signature,
    facts: {
      agent,
      conversation,
      subject: target.subject,
      senderName: from.name,
    },
  });

  const { html, subject, text } = composed.rendered;

  const email = prepareEmail({
    from,
    to: { email: target.to },
    replyTo: { email: target.reply_to },
    subject,
    html,
    text,
    headers: threadHeaders(target.in_reply_to, target.references ?? []),
    tags: [],
  });

  return {
    composed,
    destination: {
      ...destinationOf(target, agent),
      to: target.to,
      subject,
      senderEmail: from.email,
      senderName: from.name,
    },
    digest: sha256(JSON.stringify(email)),
    email,
    sender,
    target,
  };
}

async function prepareReply(
  ports: ReplyMailPorts,
  ref: DraftRef,
  reviewed: string | null,
): Promise<PreparedReply | { answer: Answer }> {
  const prepared = answered(
    preparationSchema,
    await ports.session.rpc("support_prepare_reply", {
      p_tenant_id: ports.tenantId,
      p_conversation_id: ref.conversationId,
      p_draft_id: ref.draftId,
      p_revision: ref.revision,
      p_reviewed_sha256: reviewed,
    }),
  );

  if ("answer" in prepared) {
    return prepared;
  }

  return await refuseUnprepared(ports, ref, () => buildReply(ports, prepared));
}

async function reviewReply(
  ports: ReplyMailPorts,
  ref: DraftRef,
  fingerprint: string,
): Promise<SupportReplyReview> {
  try {
    const prepared = await refuseUnprepared(ports, ref, () =>
      prepareReply(ports, ref, null),
    );

    if ("answer" in prepared) {
      throw new SupportReplyRefusalError("draft_sent");
    }

    const { composed, destination, digest } = prepared;

    return {
      ready: true,
      digest,
      target: destination,
      html: composed.rendered.html,
      hasFields: composed.hasFields,
      changed: destination.fingerprint !== fingerprint,
    };
  } catch (error) {
    if (!(error instanceof SupportReplyRefusalError)) {
      throw error;
    }

    return {
      ready: false,
      problem: { code: error.code, message: error.message },
    };
  }
}

export async function saveReplyDraft(
  ports: ReplyMailPorts,
  conversationId: string,
  input: z.infer<typeof saveReplyDraftSchema>,
) {
  requireOn(ports);

  const saved = answered(
    savedSchema,
    await ports.session.rpc("support_save_reply_draft", {
      p_tenant_id: ports.tenantId,
      p_conversation_id: conversationId,
      p_draft_id: input.draftId,
      p_revision: input.revision,
      p_answers_message_id: input.answersMessageId,
      p_messages_seen: input.messagesSeen,
      p_to_address: input.to,
      p_body: toJson(input.body),
      p_with_signature: input.withSignature,
    }),
  );

  return {
    draft: {
      id: saved.id,
      revision: saved.revision,
      updatedAt: saved.updated_at,
    },
    review: await reviewReply(
      ports,
      { conversationId, draftId: saved.id, revision: saved.revision },
      input.fingerprint,
    ),
  };
}

function freezeReply(
  ports: ReplyMailPorts,
  ref: DraftRef,
  { email, sender, target }: PreparedReply,
) {
  return refuseUnprepared(
    ports,
    ref,
    () =>
      freezeMail({
        tenantId: ports.tenantId,
        purpose: "support_reply",
        sourceId: ref.draftId,
        recipientId: target.recipient_id,
        recipientRef: target.recipient_ref,
        profileRef: target.profile_ref,
        submissionKey: `support-reply/${ref.draftId}`,
        sender,
        email,
        artifactVersion: REPLY_VERSION,
        rendererVersion: MESSAGE_RENDERER,
      }).frozen,
  );
}

async function deliverTaken(
  ports: ReplyMailPorts,
  answer: Answer,
): Promise<SupportReplyReceipt> {
  await ports.deliver({ tenantId: ports.tenantId, recordId: answer.mail_id });

  return { id: answer.message_id, conversationId: answer.conversation_id };
}

export async function sendPreparedReply(
  ports: ReplyMailPorts,
  conversationId: string,
  { digest, draftId, revision, to }: z.infer<typeof sendPreparedReplySchema>,
): Promise<SupportReplyReceipt> {
  requireOn(ports);

  const ref = { conversationId, draftId, revision };
  const prepared = await prepareReply(ports, ref, digest);

  if ("answer" in prepared) {
    return await deliverTaken(ports, prepared.answer);
  }

  if (
    prepared.digest !== digest ||
    prepared.target.to.toLowerCase() !== to.toLowerCase()
  ) {
    throw new SupportReplyRefusalError("review_changed");
  }

  const { document, rendered } = prepared.composed;

  const answer = answered(
    answerSchema,
    await ports.session.rpc("support_admit_reply", {
      p_tenant_id: ports.tenantId,
      p_conversation_id: conversationId,
      p_draft_id: draftId,
      p_revision: revision,
      p_reviewed_sha256: digest,
      p_message: {
        document: toJson(document.body),
        subject: rendered.subject,
        ...rendered.content,
      },
      p_frozen: await freezeReply(ports, ref, prepared),
    }),
  );

  return await deliverTaken(ports, answer);
}
