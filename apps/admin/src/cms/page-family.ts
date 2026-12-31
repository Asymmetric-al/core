import { z } from "zod";

import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../lib/value-guards";

import type { JsonBodyObject, JsonBodyValue } from "../../lib/value-guards";
import type { FieldRefusal } from "./tenancy/refusal";

export const PAGE_FAMILIES = [
  "standard",
  "article",
  "missionary",
  "project",
] as const;

export type PageFamily = (typeof PAGE_FAMILIES)[number];

export function isPageFamily(value: JsonBodyValue): value is PageFamily {
  return PAGE_FAMILIES.some((entry) => entry === value);
}

export function mayHaveChildren(family: PageFamily) {
  return family !== "article";
}

export const ARTICLE_SECTIONS = [
  "rich-text",
  "media-feature",
  "gallery",
  "testimonial",
  "call-to-action",
];

const pageOnly = new Map([
  ["hero", "Hero"],
  ["cards", "Cards"],
  ["faq", "FAQ"],
  ["form", "Form"],
  ["impact-stats", "Impact statistics"],
]);

const emptyParagraph = z.object({
  type: z.literal("paragraph"),
  children: z
    .array(z.object({ type: z.literal("text"), text: z.literal("") }))
    .max(1)
    .nullish(),
});

const emptyText = z
  .object({
    root: z.object({ children: z.array(emptyParagraph).max(1) }),
  })
  .nullish();

export function omittedSections(
  layout: JsonBodyValue,
  target: "article" | "standard" = "article",
) {
  if (!isJsonBodyArray(layout)) {
    return [];
  }

  return layout.flatMap((block, index) => {
    const type =
      isJsonBodyRecord(block) && isString(block.blockType)
        ? block.blockType
        : "";

    if (target === "standard") {
      return type === "rich-text" &&
        isJsonBodyRecord(block) &&
        emptyText.safeParse(block.body).success
        ? [{ index, name: "Empty rich text section" }]
        : [];
    }

    return ARTICLE_SECTIONS.includes(type)
      ? []
      : [{ index, name: pageOnly.get(type) ?? (type || "Unknown section") }];
  });
}

export const calendarDay = z.iso
  .date()
  .refine((day) => !day.startsWith("0000"));

export function articleRefusals(doc: JsonBodyObject, publishing = false) {
  const errors: FieldRefusal[] = [];

  if (doc.slug === "home" || doc.slug === "/") {
    errors.push({
      path: "slug",
      message: "An article cannot be the home page. Choose another address.",
    });
  }

  const blank =
    doc.articleDate === null ||
    doc.articleDate === undefined ||
    doc.articleDate === "";

  if (
    (publishing || !blank) &&
    !calendarDay.safeParse(doc.articleDate).success
  ) {
    errors.push({
      path: "articleDate",
      message: blank
        ? "Choose a date before you publish this article."
        : "This date doesn't exist. Choose another one.",
    });
  }

  for (const { index, name } of omittedSections(doc.layout)) {
    errors.push({
      path: `layout.${index}`,
      message: `${name} is not available in articles. Remove this section or copy the article as a page.`,
    });
  }

  return errors;
}
