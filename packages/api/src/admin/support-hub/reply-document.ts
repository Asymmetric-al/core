import {
  hasVisibleText,
  messageDocumentSchema,
  messageProblems,
  messageReadinessProblems,
  spaceHiddenCharacters,
  wordsOf,
  MESSAGE_LIMITS,
} from "@asym/email/message-document";
import type {
  MessageBlock,
  MessageDocument,
  MessageInline,
} from "@asym/email/message-document";
import { messageBodyFromEditor } from "@asym/email/message-editor";
import { MessageRenderError, renderMessage } from "@asym/email/message-render";
import type { RenderedMessage } from "@asym/email/message-render";

import type { Json } from "@asym/database/types";

import { extractEmailAddress, extractEmailName } from "../../email/address";
import { SupportReplyRefusalError } from "./reply-refusal";
import type { ReplyRefusalCode } from "./reply-refusal";

const FIELD = /\{\{([^{}]*)\}\}/gu;
const FIELD_IN_ADDRESS = /(?:\{|%7b){2}.*(?:\}|%7d){2}/iu;
const SHOWN_FIELD_LIMIT = 60;
const MESSAGE_ID = /^<[!-;=?-~]{1,250}>$/u;
const REFERENCES_LIMIT = 900;

export interface ReplyFacts {
  agent: Record<"name" | "title" | "email", string | null>;
  conversation: { subject: string; name: string | null; email: string };
  subject: string | null;
  senderName: string;
}

export interface ComposedReply {
  document: MessageDocument;
  rendered: RenderedMessage;
  hasFields: boolean;
}

type FieldValues = ReadonlyMap<string, string>;

function oneLine(value: string | null): string {
  return spaceHiddenCharacters((value ?? "").normalize("NFC"))
    .replaceAll(/\s+/gu, " ")
    .trim();
}

const CONTENT_REFUSALS: ReadonlyMap<string, ReplyRefusalCode> = new Map([
  ["link", "link_unusable"],
  ["too_long", "content_too_long"],
]);

export function replySubject(subject: string | null): string {
  const words = oneLine(subject)
    .replaceAll(/<(?=[!/?a-z])/giu, "")
    .replaceAll(/(\p{M}{30})\p{M}+/gu, "$1");

  const answer = /^re:/iu.test(words)
    ? words
    : `Re: ${words === "" ? "your message" : words}`;

  return answer
    .slice(0, MESSAGE_LIMITS.subject)
    .replace(/\p{Cs}$/u, "")
    .trim();
}

function fieldValues({ agent, conversation }: ReplyFacts): FieldValues {
  return new Map(
    Object.entries({
      "agent.name": agent.name,
      "agent.title": agent.title,
      "conversation.subject": conversation.subject,
      "donor.email": extractEmailAddress(conversation.email),
      "donor.name": conversation.name ?? extractEmailName(conversation.email),
    }).map(([name, value]) => [name, oneLine(value)]),
  );
}

function hasFieldInLink(part: Extract<MessageInline, { type: "text" }>) {
  return part.marks?.some(
    (mark) => mark.type === "link" && FIELD_IN_ADDRESS.test(mark.attrs.href),
  );
}

function fillWords(
  parts: readonly MessageInline[],
  values: FieldValues,
): MessageInline[] {
  const found = [...wordsOf(parts).matchAll(FIELD)];
  const shown = (field = "") => field.slice(0, SHOWN_FIELD_LIMIT);
  let filled = 0;

  const next = parts.map((part) => {
    if (part.type !== "text") {
      return part;
    }

    if (hasFieldInLink(part)) {
      throw new SupportReplyRefusalError("field_in_link", shown(part.text));
    }

    const text = part.text.replaceAll(FIELD, (field, name: string) => {
      const value = values.get(name.trim());

      if (value === undefined) {
        throw new SupportReplyRefusalError("field_unknown", shown(field));
      }

      if (!hasVisibleText(value)) {
        throw new SupportReplyRefusalError("field_empty", shown(field));
      }

      filled += 1;

      return value;
    });

    return { ...part, text };
  });

  if (filled !== found.length) {
    throw new SupportReplyRefusalError("field_split", shown(found[0]?.[0]));
  }

  return next;
}

function fillBlock(block: MessageBlock, values: FieldValues): MessageBlock {
  if (block.type === "paragraph" || block.type === "heading") {
    return { ...block, content: fillWords(block.content, values) };
  }

  if (block.type === "bulletList" || block.type === "orderedList") {
    return {
      ...block,
      content: block.content.map((item) => ({
        ...item,
        content: item.content.map((child) => fillBlock(child, values)),
      })),
    };
  }

  return block;
}

function signatureOf({ agent }: ReplyFacts): MessageBlock {
  const lines = [agent.name, agent.title, agent.email].flatMap(
    (line) => oneLine(line) || [],
  );

  return {
    type: "paragraph",
    content: lines.flatMap((line, at): MessageInline[] => [
      ...(at === 0 ? [] : [{ type: "hardBreak" } as const]),
      { type: "text", text: line, marks: [] },
    ]),
  };
}

function readBody(body: Json, subject: string): MessageDocument {
  const checked = messageDocumentSchema.safeParse({
    schema: "message_document@1",
    locale: "en",
    direction: "ltr",
    subject,
    preheader: "",
    body: messageBodyFromEditor(body),
  });

  if (!checked.success) {
    const problem = messageProblems(checked.error).at(0);

    throw new SupportReplyRefusalError(
      CONTENT_REFUSALS.get(problem?.code ?? "") ?? "content_unsupported",
    );
  }

  if (messageReadinessProblems(checked.data).length > 0) {
    throw new SupportReplyRefusalError("body_missing");
  }

  return checked.data;
}

export function composeReply({
  body,
  withSignature,
  facts,
}: {
  body: Json;
  withSignature: boolean;
  facts: ReplyFacts;
}): ComposedReply {
  const source = readBody(body, replySubject(facts.subject));
  const values = fieldValues(facts);
  const filled = source.body.content.map((block) => fillBlock(block, values));

  const document: MessageDocument = {
    ...source,
    body: {
      type: "doc",
      content: withSignature ? [...filled, signatureOf(facts)] : filled,
    },
  };

  try {
    return {
      document,
      rendered: renderMessage({
        document,
        frame: { organizationName: facts.senderName },
      }),
      hasFields: JSON.stringify(filled) !== JSON.stringify(source.body.content),
    };
  } catch (error) {
    if (error instanceof MessageRenderError) {
      throw new SupportReplyRefusalError(
        error.code === "too_large" ? "content_too_long" : "content_unsupported",
      );
    }

    throw error;
  }
}

export function threadHeaders(
  answered: string | null,
  earlier: readonly string[],
): Record<string, string> | undefined {
  if (!answered || !MESSAGE_ID.test(answered)) {
    return undefined;
  }

  const [first, ...later] = earlier.filter(
    (id) => id !== answered && MESSAGE_ID.test(id),
  );

  const kept = [answered];
  let length = answered.length + (first ? first.length + 1 : 0);

  for (let at = later.length - 1; at >= 0; at -= 1) {
    const id = later[at] ?? "";
    length += id.length + 1;

    if (length > REFERENCES_LIMIT) {
      break;
    }

    kept.unshift(id);
  }

  return {
    "In-Reply-To": answered,
    References: (first ? [first, ...kept] : kept).join(" "),
  };
}
