import { z } from "zod";

import { isRecord } from "./email-builder-types";
import { spaceHiddenCharacters } from "./message-document";

import type { EmailJsonObject, EmailJsonValue } from "./types";

const DEEPEST_PART = 16;

const plainWords = z.string().transform(spaceHiddenCharacters);

const KEPT_ATTRIBUTES: ReadonlyMap<
  EmailJsonValue | undefined,
  readonly string[]
> = new Map([
  ["heading", ["level"]],
  ["image", ["asset", "alt", "decorative"]],
  ["link", ["href"]],
  ["orderedList", ["start"]],
]);

function keptAttributes(
  type: EmailJsonValue | undefined,
  attrs: EmailJsonObject,
) {
  const names = KEPT_ATTRIBUTES.get(type);

  return (
    names &&
    Object.fromEntries(
      names.flatMap((name) => (name in attrs ? [[name, attrs[name]]] : [])),
    )
  );
}

function cleanPart(value: EmailJsonValue, depth: number): EmailJsonValue {
  if (!isRecord(value) || depth > DEEPEST_PART) {
    return value;
  }

  const { attrs, ...part } = value;
  const kept = isRecord(attrs) ? keptAttributes(part.type, attrs) : undefined;

  const words = plainWords.safeParse(part.text);

  const list = (items: EmailJsonValue | undefined) =>
    Array.isArray(items)
      ? items.map((item) => cleanPart(item, depth + 1))
      : items;

  return {
    ...part,
    ...(kept && { attrs: kept }),
    ...("content" in part && { content: list(part.content) }),
    ...("marks" in part && { marks: list(part.marks) }),
    ...(words.success && { text: words.data }),
  };
}

export function messageBodyFromEditor(value: EmailJsonValue): EmailJsonValue {
  return cleanPart(value, 0);
}
