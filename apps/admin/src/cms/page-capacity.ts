import { withinBudget } from "@asym/lib/cms/capacity-profile";
import { codePointCount } from "@asym/lib/cms/public-menu";

import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../lib/value-guards";

import type { JsonBodyObject, JsonBodyValue } from "../../lib/value-guards";

const TOO_LONG = "This page is too long to publish. Split it into two pages.";

function textSize(value: JsonBodyValue) {
  const root = isJsonBodyRecord(value) ? value.root : null;
  const pending = [{ node: root, depth: 1 }];
  let characters = 0;
  let depth = 0;

  while (pending.length > 0) {
    const entry = pending.pop();

    if (!entry || !isJsonBodyRecord(entry.node)) {
      continue;
    }

    depth = Math.max(depth, entry.depth);

    if (isString(entry.node.text)) {
      characters += codePointCount(entry.node.text);
    }

    if (isJsonBodyArray(entry.node.children)) {
      for (const node of entry.node.children) {
        pending.push({ node, depth: entry.depth + 1 });
      }
    }
  }

  return { characters, depth };
}

export function requireTextWithinBudget(value: JsonBodyValue, place: string) {
  const { characters, depth } = textSize(value);

  if (!withinBudget("page.textDepth", depth).ok) {
    throw new Error(
      `${place} has too many lists inside each other to publish. Move some of them out a level.`,
    );
  }

  if (!withinBudget("page.textCharacters", characters).ok) {
    throw new Error(`${TOO_LONG} ${place} is too long.`);
  }
}

export function requireSectionsWithinBudget(count: number) {
  const sections = withinBudget("page.sections", count);

  if (!sections.ok) {
    throw new Error(
      `${TOO_LONG} It has ${count} sections, and a page can have up to ${sections.limit}.`,
    );
  }
}

export function requirePicturesWithinBudget(count: number) {
  const pictures = withinBudget("page.pictures", count);

  if (!pictures.ok) {
    throw new Error(
      `This page has too many pictures to publish. It has ${count}, and a page can have up to ${pictures.limit}.`,
    );
  }
}

const encoder = new TextEncoder();

const storedBytes = (value: JsonBodyValue) =>
  encoder.encode(JSON.stringify(value ?? null)).length;

export function requirePageWithinBudget(
  body: JsonBodyObject,
  sections: readonly { block: JsonBodyObject; index: number }[],
) {
  if (withinBudget("page.publishedBytes", storedBytes(body)).ok) {
    return;
  }

  let largest = { name: "The body text", size: storedBytes(body.content) };

  for (const part of [
    { name: "The title", size: storedBytes(body.title) },
    { name: "The summary", size: storedBytes(body.summary) },
    { name: "The search description", size: storedBytes(body.seoDescription) },
    ...sections.map(({ block, index }) => ({
      name: `Section ${index + 1}`,
      size: storedBytes(block),
    })),
  ]) {
    if (part.size > largest.size) {
      largest = part;
    }
  }

  throw new Error(`${TOO_LONG} ${largest.name} takes the most room.`);
}
