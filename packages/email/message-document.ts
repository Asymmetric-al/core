import { z } from "zod";

export const MESSAGE_LIMITS = {
  subject: 150,
  preheader: 200,
  characters: 50_000,
  parts: 2000,
  images: 1,
  imageDescription: 500,
  link: 2048,
  problems: 50,
} as const;

const PROBLEM_CODES = [
  "hidden_characters",
  "image_description",
  "link",
  "markup",
  "too_long",
  "too_many_images",
  "unsupported",
] as const;

export interface MessageProblem {
  code: (typeof PROBLEM_CODES)[number];
  path: string;
}

export interface MessageReadinessProblem {
  code: "body_missing" | "subject_missing";
  path: string;
}

export type MessageMark =
  | { type: "bold" }
  | { type: "italic" }
  | { type: "link"; attrs: { href: string } };

export type MessageInline =
  | { type: "text"; text: string; marks: MessageMark[] }
  | { type: "hardBreak" };

export interface MessageImage {
  type: "image";
  attrs: { asset: string; alt: string; decorative: boolean };
}

export interface MessageListItem {
  type: "listItem";
  content: MessageBlock[];
}

export type MessageBlock =
  | { type: "paragraph"; content: MessageInline[] }
  | { type: "heading"; attrs: { level: 1 | 2 | 3 }; content: MessageInline[] }
  | { type: "bulletList"; content: MessageListItem[] }
  | {
      type: "orderedList";
      attrs: { start: number };
      content: MessageListItem[];
    }
  | { type: "blockquote"; content: MessageBlock[] }
  | { type: "horizontalRule" }
  | MessageImage;

export interface MessageDocument {
  schema: "message_document@1";
  locale: string;
  direction: "ltr" | "rtl";
  subject: string;
  preheader: string;
  body: { type: "doc"; content: MessageBlock[] };
}

const problemCode = z.enum(PROBLEM_CODES).catch("unsupported");

const HIDDEN_CHARACTERS =
  /[\p{Cc}\p{Cs}\u2028\u2029\u202A-\u202E\u2066-\u2069]|(?<!\u{1F3F4}[\u{E0030}-\u{E007A}]{0,5})[\u{E0000}-\u{E007F}]/u;

const VISIBLE_CHARACTER =
  /(?![\u115F\u1160\u2800\u3164\uFFA0])[\p{L}\p{N}\p{P}\p{S}]/u;

const MARKUP = /<[!/?a-z][^>]*>/iu;

const ENDLESS_ACCENTS = /\p{M}{31}/u;

const PLAIN_MAILTO = /^mailto:([\w.+-]+@[A-Za-z\d-]+(?:\.[A-Za-z\d-]+)+)$/iu;

export function hasVisibleText(value: string): boolean {
  return VISIBLE_CHARACTER.test(value);
}

export function normalizeMessageLink(value: string): string | null {
  if (
    value.length > MESSAGE_LIMITS.link ||
    /\s/u.test(value) ||
    HIDDEN_CHARACTERS.test(value)
  ) {
    return null;
  }

  const mail = PLAIN_MAILTO.exec(value);

  if (mail) {
    return `mailto:${mail[1]}`;
  }

  if (!/^https?:\/\//iu.test(value) || !URL.canParse(value)) {
    return null;
  }

  const url = new URL(value);

  return url.username || url.password || url.href.length > MESSAGE_LIMITS.link
    ? null
    : url.href;
}

const words = z.string().refine((value) => !HIDDEN_CHARACTERS.test(value), {
  error: "hidden_characters",
  abort: true,
});

const line = (limit: number) =>
  words
    .max(limit * 4, { error: "too_long", abort: true })
    .normalize("NFC")
    .regex(new RegExp(`^.{0,${limit}}$`, "su"), "too_long");

const headline = (limit: number) =>
  line(limit).refine((value) => !MARKUP.test(value), "markup");

const href = z.string().transform((value, context) => {
  const link = normalizeMessageLink(value);

  if (link === null) {
    context.addIssue({ code: "custom", message: "link" });

    return z.NEVER;
  }

  return link;
});

const mark = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("bold") }),
  z.strictObject({ type: z.literal("italic") }),
  z.strictObject({
    type: z.literal("link"),
    attrs: z.strictObject({ href }),
  }),
]);

const MARK_ORDER = ["bold", "italic", "link"] as const;

const marks = z
  .array(mark)
  .refine(
    (list) => new Set(list.map(({ type }) => type)).size === list.length,
    "unsupported",
  )
  .transform((list) =>
    MARK_ORDER.flatMap((type) => list.filter((entry) => entry.type === type)),
  );

const inline = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("text"),
    text: words,
    marks: marks.default([]),
  }),
  z.strictObject({ type: z.literal("hardBreak") }),
]);

function joinText(parts: readonly MessageInline[]): MessageInline[] {
  const joined: MessageInline[] = [];

  for (const part of parts) {
    const last = joined.at(-1);

    if (part.type === "hardBreak") {
      joined.push(part);
    } else if (
      last?.type === "text" &&
      JSON.stringify(last.marks) === JSON.stringify(part.marks)
    ) {
      last.text += part.text;
    } else if (part.text !== "") {
      joined.push({ ...part });
    }
  }

  return joined;
}

const inlines = z
  .array(inline)
  .default([])
  .transform(joinText)
  .refine(
    (parts) =>
      parts.every(
        (part) => part.type !== "text" || !ENDLESS_ACCENTS.test(part.text),
      ),
    { error: "unsupported", abort: true },
  )
  .transform((parts) =>
    parts.map((part) =>
      part.type === "text"
        ? { ...part, text: part.text.normalize("NFC") }
        : part,
    ),
  );

const paragraph = z.strictObject({
  type: z.literal("paragraph"),
  content: inlines,
});

const heading = z.strictObject({
  type: z.literal("heading"),
  attrs: z.strictObject({ level: z.literal([1, 2, 3]) }),
  content: inlines,
});

const horizontalRule = z.strictObject({ type: z.literal("horizontalRule") });

const image = z.strictObject({
  type: z.literal("image"),
  attrs: z
    .strictObject({
      asset: z.string().regex(/^[\w-]{1,64}$/u),
      alt: line(MESSAGE_LIMITS.imageDescription),
      decorative: z.boolean(),
    })
    .refine(({ alt, decorative }) => decorative !== hasVisibleText(alt), {
      error: "image_description",
      path: ["alt"],
    }),
});

function lists<Item extends z.ZodType>(item: Item) {
  return [
    z.strictObject({ type: z.literal("bulletList"), content: z.array(item) }),
    z.strictObject({
      type: z.literal("orderedList"),
      attrs: z
        .strictObject({
          start: z.int().min(0).max(9999),
          type: z.null().optional(),
        })
        .default({ start: 1 })
        .transform(({ start }) => ({ start })),
      content: z.array(item),
    }),
  ] as const;
}

const deepestItem = z.strictObject({
  type: z.literal("listItem"),
  content: z.tuple([paragraph], z.discriminatedUnion("type", [paragraph])),
});

const middleItem = z.strictObject({
  type: z.literal("listItem"),
  content: z.tuple(
    [paragraph],
    z.discriminatedUnion("type", [paragraph, ...lists(deepestItem)]),
  ),
});

const outerItem = z.strictObject({
  type: z.literal("listItem"),
  content: z.tuple(
    [paragraph],
    z.discriminatedUnion("type", [paragraph, ...lists(middleItem)]),
  ),
});

const blockquote = z.strictObject({
  type: z.literal("blockquote"),
  content: z.array(
    z.discriminatedUnion("type", [
      paragraph,
      heading,
      ...lists(outerItem),
      horizontalRule,
    ]),
  ),
});

const block = z.discriminatedUnion("type", [
  paragraph,
  heading,
  ...lists(outerItem),
  blockquote,
  horizontalRule,
  image,
]);

function sizeOf(part: MessageBlock | MessageInline | MessageListItem) {
  const size = { parts: 1, characters: 0 };

  if (part.type === "text") {
    size.characters = part.text.length;
  } else if ("content" in part) {
    for (const child of part.content) {
      const inner = sizeOf(child);

      size.parts += inner.parts;
      size.characters += inner.characters;
    }
  }

  return size;
}

function withoutEmptyEnd(content: readonly MessageBlock[]): MessageBlock[] {
  const kept = [...content];
  let last = kept.at(-1);

  while (last?.type === "paragraph" && last.content.length === 0) {
    kept.pop();
    last = kept.at(-1);
  }

  return kept;
}

const body = z
  .strictObject({ type: z.literal("doc"), content: z.array(block) })
  .superRefine(({ content }, context) => {
    const { parts, characters } = sizeOf({ type: "blockquote", content });

    if (
      parts > MESSAGE_LIMITS.parts ||
      characters > MESSAGE_LIMITS.characters
    ) {
      context.addIssue({ code: "custom", message: "too_long" });
    }

    const images = content.flatMap(({ type }, index) =>
      type === "image" ? [index] : [],
    );

    for (const index of images.slice(MESSAGE_LIMITS.images)) {
      context.addIssue({
        code: "custom",
        message: "too_many_images",
        path: ["content", index],
      });
    }
  })
  .transform(({ type, content }) => ({
    type,
    content: withoutEmptyEnd(content),
  }));

export const messageDocumentSchema: z.ZodType<MessageDocument> = z.strictObject(
  {
    schema: z.literal("message_document@1"),
    locale: z
      .string()
      .regex(/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/u),
    direction: z.enum(["ltr", "rtl"]),
    subject: headline(MESSAGE_LIMITS.subject),
    preheader: headline(MESSAGE_LIMITS.preheader),
    body,
  },
);

export function messageProblems(error: z.ZodError): MessageProblem[] {
  return error.issues
    .slice(0, MESSAGE_LIMITS.problems)
    .map(({ message, path }) => ({
      code: problemCode.parse(message),
      path: path.join("."),
    }));
}

export function canonicalMessageDocument(document: MessageDocument): string {
  const checked = messageDocumentSchema.safeParse(document);

  if (!checked.success) {
    throw new Error("message_document_invalid");
  }

  return JSON.stringify(checked.data);
}

function hasWords(part: MessageBlock | MessageInline | MessageListItem) {
  if (part.type === "text") {
    return hasVisibleText(part.text);
  }

  if (part.type === "image") {
    return !part.attrs.decorative;
  }

  return "content" in part && part.content.some(hasWords);
}

export function messageReadinessProblems(
  document: MessageDocument,
): MessageReadinessProblem[] {
  const problems: MessageReadinessProblem[] = [];

  if (!hasVisibleText(document.subject)) {
    problems.push({ code: "subject_missing", path: "subject" });
  }

  if (!document.body.content.some(hasWords)) {
    problems.push({ code: "body_missing", path: "body" });
  }

  return problems;
}
