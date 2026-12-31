import { createHash } from "node:crypto";

import { escapeHtmlValue } from "./escape-html";
import {
  canonicalMessageDocument,
  hasVisibleText,
  messageDocumentSchema,
  normalizeMessageLink,
  spaceHiddenCharacters,
  wordsOf,
} from "./message-document";

import type {
  MessageBlock,
  MessageDocument,
  MessageImage,
  MessageInline,
} from "./message-document";

export const MESSAGE_RENDERER = "message_render@1";

export const MESSAGE_FRAME = "plain@1";

export const MAX_MESSAGE_HTML_BYTES = 100_000;

const CONTENT_WIDTH = 552;

const TEXT_RULE = "----------";

export type MessageRenderErrorCode =
  | "document_invalid"
  | "image_unusable"
  | "link_unsafe"
  | "sender_missing"
  | "too_large";

export class MessageRenderError extends Error {
  readonly code: MessageRenderErrorCode;

  constructor(code: MessageRenderErrorCode) {
    super(code);
    this.name = "MessageRenderError";
    this.code = code;
  }
}

export interface MessageImageSource {
  url: string;
  width: number;
  height: number;
}

export interface MessageFrame {
  organizationName: string;
  notice?: string;
  footer?: {
    lines: readonly string[];
    links: readonly { label: string; href: string }[];
  };
}

export interface MessageRenderInput {
  document: MessageDocument;
  frame: MessageFrame;
  images?: Readonly<Record<string, MessageImageSource>>;
}

export interface MessageRenderEvidence {
  schema: MessageDocument["schema"];
  renderer: typeof MESSAGE_RENDERER;
  frame: typeof MESSAGE_FRAME;
  documentSha256: string;
  htmlSha256: string;
  textSha256: string;
  htmlBytes: number;
  textBytes: number;
}

export interface RenderedMessage {
  subject: string;
  html: string;
  text: string;
  content: { html: string; text: string };
  evidence: MessageRenderEvidence;
}

interface FrameParts {
  organizationName: string;
  notice: string;
  lines: string[];
  links: { label: string; href: string }[];
}

interface HtmlContext {
  start: "left" | "right";
  images: ReadonlyMap<string, MessageImageSource>;
}

interface InlineRun {
  href: string | null;
  parts: MessageInline[];
}

function frameLine(value: string): string {
  return spaceHiddenCharacters(value.normalize("NFC"))
    .replaceAll(/\s+/gu, " ")
    .trim();
}

function safeAddress(value: string): string {
  const address = normalizeMessageLink(value);

  if (address === null) {
    throw new MessageRenderError("link_unsafe");
  }

  return address;
}

function readFrame(frame: MessageFrame): FrameParts {
  const organizationName = frameLine(frame.organizationName);

  if (!hasVisibleText(organizationName)) {
    throw new MessageRenderError("sender_missing");
  }

  return {
    organizationName,
    notice: frameLine(frame.notice ?? ""),
    lines: (frame.footer?.lines ?? []).flatMap((line) => {
      const words = frameLine(line);

      return words === "" ? [] : [words];
    }),
    links: (frame.footer?.links ?? []).map((link) => {
      const label = frameLine(link.label);

      if (!hasVisibleText(label)) {
        throw new MessageRenderError("link_unsafe");
      }

      return { label, href: safeAddress(link.href) };
    }),
  };
}

function hrefOf(part: MessageInline): string | null {
  if (part.type === "hardBreak") {
    return null;
  }

  for (const mark of part.marks) {
    if (mark.type === "link") {
      return mark.attrs.href;
    }
  }

  return null;
}

function inlineRuns(content: readonly MessageInline[]): InlineRun[] {
  const runs: InlineRun[] = [];

  for (const part of content) {
    const href = hrefOf(part);
    const last = runs.at(-1);

    if (last?.href === href) {
      last.parts.push(part);
    } else {
      runs.push({ href, parts: [part] });
    }
  }

  return runs.map((run) =>
    hasVisibleText(wordsOf(run.parts)) ? run : { ...run, href: null },
  );
}

function runText({ href, parts }: InlineRun): string {
  const words = wordsOf(parts);
  const label = words.trim();

  const namesItself =
    href === null ||
    (/^[ -~]*$/u.test(label) &&
      (normalizeMessageLink(label) === href ||
        normalizeMessageLink(`mailto:${label}`) === href));

  if (namesItself) {
    return words;
  }

  const end = words.trimEnd();

  return `${end} (${href})${words.slice(end.length)}`;
}

function inlineText(content: readonly MessageInline[]): string {
  return inlineRuns(content)
    .map((run) => runText(run))
    .join("")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .trim();
}

function indented(text: string, first: string, rest: string): string {
  return text
    .split("\n")
    .map((line, index) => `${index === 0 ? first : rest}${line}`.trimEnd())
    .join("\n");
}

function listText(items: readonly string[], start: number | null): string {
  return items
    .map((item, index) => {
      const marker = start === null ? "- " : `${start + index}. `;

      return indented(item, marker, " ".repeat(marker.length));
    })
    .join("\n");
}

function joinBlocks(blocks: readonly string[]): string {
  return blocks.filter((text) => text !== "").join("\n\n");
}

function itemText(blocks: readonly { isList: boolean; text: string }[]) {
  let joined = "";

  for (const { isList, text } of blocks) {
    if (joined !== "" && text !== "") {
      joined += isList ? "\n" : "\n\n";
    }

    joined += text;
  }

  return joined;
}

function blockText(block: MessageBlock): string {
  if (block.type === "paragraph") {
    return inlineText(block.content);
  }

  if (block.type === "heading") {
    const words = inlineText(block.content).replaceAll("\n", " ");

    return words === "" ? "" : `${"#".repeat(block.attrs.level)} ${words}`;
  }

  if (block.type === "blockquote") {
    const words = joinBlocks(block.content.map((child) => blockText(child)));

    return words === "" ? "" : indented(words, "> ", "> ");
  }

  if (block.type === "horizontalRule") {
    return TEXT_RULE;
  }

  if (block.type === "image") {
    return block.attrs.decorative ? "" : `[Image: ${block.attrs.alt}]`;
  }

  const items = block.content.map(({ content }) =>
    itemText(
      content.map((child) => ({
        isList: child.type !== "paragraph",
        text: blockText(child),
      })),
    ),
  );

  return listText(
    items,
    block.type === "orderedList" ? block.attrs.start : null,
  );
}

function messageText(words: string, frame: FrameParts): string {
  const closing = [
    TEXT_RULE,
    frame.organizationName,
    ...frame.lines,
    ...frame.links.map(({ label, href }) => `${label}: ${href}`),
  ].join("\n");

  return `${joinBlocks([
    frame.notice === "" ? "" : `[${frame.notice}]`,
    words,
    closing,
  ])}\n`;
}

const FONT = "font-family:Arial,Helvetica,sans-serif";

const DARK_STYLE = [
  ":root{color-scheme:light dark}",
  "@media (prefers-color-scheme:dark){",
  ".m-page{background-color:#18181b!important}",
  ".m-text{color:#fafafa!important}",
  ".m-quiet{color:#d4d4d8!important}",
  ".m-link{color:#93c5fd!important}",
  ".m-line{border-color:#71717a!important}",
  "}",
].join("");

const HEADING_SIZE = { 1: "24px", 2: "20px", 3: "18px" } as const;

function partHtml(part: MessageInline): string {
  if (part.type === "hardBreak") {
    return "<br>";
  }

  const styles = new Set(part.marks.map(({ type }) => type));
  const words = escapeHtmlValue(part.text);
  const slanted = styles.has("italic") ? `<em>${words}</em>` : words;

  return styles.has("bold") ? `<strong>${slanted}</strong>` : slanted;
}

function linkHtml(href: string, content: string): string {
  return `<a class="m-link" href="${escapeHtmlValue(href)}" style="color:#1d4ed8;text-decoration:underline">${content}</a>`;
}

function inlineHtml(content: readonly MessageInline[]): string {
  return inlineRuns(content)
    .map(({ href, parts }) => {
      const words = parts.map((part) => partHtml(part)).join("");

      return href === null ? words : linkHtml(href, words);
    })
    .join("");
}

function textBlockHtml(
  tag: string,
  style: string,
  content: readonly MessageInline[],
): string {
  return hasVisibleText(wordsOf(content))
    ? `<${tag} style="${style}">${inlineHtml(content)}</${tag}>`
    : "";
}

function imageHtml({ attrs }: MessageImage, { images }: HtmlContext): string {
  const source = images.get(attrs.asset);

  if (
    !source ||
    ![source.width, source.height].every(
      (length) => Number.isInteger(length) && length > 0,
    )
  ) {
    throw new MessageRenderError("image_unusable");
  }

  const url = safeAddress(source.url);

  if (!url.startsWith("https:")) {
    throw new MessageRenderError("link_unsafe");
  }

  const width = Math.min(source.width, CONTENT_WIDTH);
  const height = Math.round((source.height * width) / source.width);

  return `<div style="margin:0 0 16px"><img src="${escapeHtmlValue(url)}" alt="${escapeHtmlValue(attrs.alt)}" width="${width}" height="${height}" style="display:block;max-width:100%;height:auto;border:0"></div>`;
}

const RULE_HTML = `<hr class="m-line" style="margin:24px 0;border:0;border-top:1px solid #71717a">`;

function blockHtml(
  block: MessageBlock,
  context: HtmlContext,
  gap: "4px" | "16px",
): string {
  if (block.type === "paragraph") {
    return textBlockHtml("p", `margin:0 0 ${gap}`, block.content);
  }

  if (block.type === "heading") {
    const { level } = block.attrs;

    return textBlockHtml(
      `h${level}`,
      `margin:24px 0 8px;font-size:${HEADING_SIZE[level]};line-height:1.3`,
      block.content,
    );
  }

  if (block.type === "horizontalRule") {
    return RULE_HTML;
  }

  if (block.type === "image") {
    return imageHtml(block, context);
  }

  if (block.type === "blockquote") {
    const words = block.content
      .map((child) => blockHtml(child, context, "16px"))
      .join("");

    return `<blockquote class="m-line" style="margin:0 0 16px;padding:0;padding-${context.start}:16px;border:0 solid #71717a;border-${context.start}-width:3px">${words}</blockquote>`;
  }

  const items = block.content
    .map(({ content }) => {
      const words = content
        .map((child) => blockHtml(child, context, "4px"))
        .join("");

      return `<li style="margin:0 0 4px">${words}</li>`;
    })
    .join("");

  const style = `margin:0 0 ${gap};padding:0;padding-${context.start}:24px`;

  return block.type === "bulletList"
    ? `<ul style="${style}">${items}</ul>`
    : `<ol start="${block.attrs.start}" style="${style}">${items}</ol>`;
}

function closingHtml(frame: FrameParts): string {
  const lines = [
    `<strong>${escapeHtmlValue(frame.organizationName)}</strong>`,
    ...frame.lines.map((line) => escapeHtmlValue(line)),
    ...frame.links.map(({ label, href }) =>
      linkHtml(href, escapeHtmlValue(label)),
    ),
  ];

  return lines
    .map(
      (line) =>
        `<p class="m-quiet" dir="auto" style="margin:0 0 8px;color:#52525b;font-size:14px">${line}</p>`,
    )
    .join("\n");
}

const TABLE = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"`;

function messageHtml(
  document: MessageDocument,
  frame: FrameParts,
  content: { start: HtmlContext["start"]; html: string },
): string {
  const { direction, locale, preheader, subject } = document;
  const language = `lang="${locale}" dir="${direction}"`;

  return [
    "<!doctype html>",
    `<html ${language}>`,
    "<head>",
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<meta name="color-scheme" content="light dark">`,
    `<meta name="supported-color-schemes" content="light dark">`,
    `<title>${escapeHtmlValue(subject)}</title>`,
    `<style>${DARK_STYLE}</style>`,
    "</head>",
    `<body class="m-page" style="margin:0;padding:0;background-color:#ffffff">`,
    preheader.trim() === ""
      ? ""
      : `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escapeHtmlValue(preheader)}</div>`,
    `${TABLE}><tr><td class="m-page" align="center" style="padding:24px;background-color:#ffffff">`,
    `<!--[if mso]>${TABLE.replace("100%", String(CONTENT_WIDTH))}><tr><td><![endif]-->`,
    `${TABLE} style="max-width:${CONTENT_WIDTH}px"><tr><td class="m-text" ${language} style="${FONT};font-size:16px;line-height:1.5;color:#18181b;text-align:${content.start};overflow-wrap:anywhere;word-break:break-word">`,
    frame.notice === ""
      ? ""
      : `<div class="m-line" dir="auto" style="margin:0 0 24px;padding:8px 12px;border:1px solid #71717a">${escapeHtmlValue(frame.notice)}</div>`,
    content.html,
    RULE_HTML,
    closingHtml(frame),
    "</td></tr></table>",
    "<!--[if mso]></td></tr></table><![endif]-->",
    "</td></tr></table>",
    "</body>",
    "</html>",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

const sha256 = (value: string) =>
  createHash("sha256").update(value, "utf-8").digest("hex");

export function renderMessage({
  document: source,
  frame,
  images = {},
}: MessageRenderInput): RenderedMessage {
  const checked = messageDocumentSchema.safeParse(source);

  if (!checked.success) {
    throw new MessageRenderError("document_invalid");
  }

  const document = checked.data;
  const parts = readFrame(frame);
  const blocks = document.body.content;
  const start = document.direction === "rtl" ? "right" : "left";
  const context = { start, images: new Map(Object.entries(images)) } as const;

  const content = {
    html: blocks
      .map((block) => blockHtml(block, context, "16px"))
      .filter((block) => block !== "")
      .join("\n"),
    text: joinBlocks(blocks.map((block) => blockText(block))),
  };

  const text = messageText(content.text, parts);
  const html = messageHtml(document, parts, { start, html: content.html });

  const htmlBytes = Buffer.byteLength(html, "utf-8");

  if (htmlBytes > MAX_MESSAGE_HTML_BYTES) {
    throw new MessageRenderError("too_large");
  }

  return {
    subject: document.subject,
    html,
    text,
    content,
    evidence: {
      schema: document.schema,
      renderer: MESSAGE_RENDERER,
      frame: MESSAGE_FRAME,
      documentSha256: sha256(canonicalMessageDocument(document)),
      htmlSha256: sha256(html),
      textSha256: sha256(text),
      htmlBytes,
      textBytes: Buffer.byteLength(text, "utf-8"),
    },
  };
}
