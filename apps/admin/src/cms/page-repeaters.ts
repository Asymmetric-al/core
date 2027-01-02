import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { hasVisibleText } from "@asym/database/cms-text";
import { codePointCount } from "@asym/lib/cms/public-menu";
import { resolvePublicCmsCtaHref } from "@asym/lib/cms/public-page";
import { readPublicLinkAddress } from "@asym/lib/payments/checkout-designations";
import { z } from "zod";

import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../lib/value-guards";

import type { JsonBodyObject, JsonBodyValue } from "../../lib/value-guards";

const optional = z.string().nullish();

const blank = "Write some visible text.";
const required = z.string({ error: blank }).refine(hasVisibleText, blank);

const meta = {
  id: optional,
  blockName: optional,
  schemaVersion: z.literal(1).optional(),
  heading: optional,
};

const card = z
  .strictObject({
    id: optional,
    title: required,
    text: required,
    buttonLabel: optional,
    buttonHref: optional,
    openInNewTab: z.boolean().nullish(),
  })
  .superRefine((item, ctx) => {
    if (!item.buttonHref && !item.buttonLabel && !item.openInNewTab) {
      return;
    }

    if (!hasVisibleText(item.buttonLabel ?? "")) {
      ctx.addIssue({
        code: "custom",
        path: ["buttonLabel"],
        message: blank,
      });
    }

    if (!readPublicLinkAddress(item.buttonHref)) {
      ctx.addIssue({
        code: "custom",
        path: ["buttonHref"],
        message:
          "Write a link visitors can open, such as /about or https://example.org.",
      });
    }
  });

const repeaters = z.discriminatedUnion("blockType", [
  z.strictObject({
    ...meta,
    blockType: z.literal("cards"),
    introduction: optional,
    items: z.array(card).min(1),
  }),
  z.strictObject({
    ...meta,
    blockType: z.literal("faq"),
    items: z
      .array(
        z.strictObject({ id: optional, question: required, answer: required }),
      )
      .min(1),
  }),
  z.strictObject({
    ...meta,
    blockType: z.literal("impact-stats"),
    items: z
      .array(
        z.strictObject({
          id: optional,
          label: required,
          value: required,
          description: optional,
        }),
      )
      .min(1),
  }),
]);

const limits = {
  cards: {
    name: "Cards",
    rows: budgetLimit("cards.items"),
    fields: {
      title: budgetLimit("cards.titleCharacters"),
      text: budgetLimit("cards.textCharacters"),
      buttonLabel: budgetLimit("cards.linkLabelCharacters"),
      buttonHref: budgetLimit("cards.linkAddressCharacters"),
    },
  },
  faq: {
    name: "FAQ",
    rows: budgetLimit("faq.items"),
    fields: {
      question: budgetLimit("faq.questionCharacters"),
      answer: budgetLimit("faq.answerCharacters"),
    },
  },
  "impact-stats": {
    name: "Impact statistics",
    rows: budgetLimit("impactStats.items"),
    fields: {
      label: budgetLimit("impactStats.labelCharacters"),
      value: budgetLimit("impactStats.valueCharacters"),
      description: budgetLimit("impactStats.descriptionCharacters"),
    },
  },
};

export function savedRows(value: JsonBodyValue) {
  const rows = new Map<string, JsonBodyObject>();

  if (isJsonBodyArray(value)) {
    for (const row of value) {
      if (isJsonBodyRecord(row) && isString(row.id) && row.id) {
        rows.set(row.id, row);
      }
    }
  }

  return rows;
}

function size(value: JsonBodyValue) {
  return isString(value) ? codePointCount(value) : 0;
}

function fieldName(field: string) {
  if (field === "buttonHref") {
    return "link address";
  }

  return field === "buttonLabel" ? "link label" : field;
}

export function repeaterProblem(block: JsonBodyObject, saved?: JsonBodyObject) {
  const type = block.blockType;

  if (type !== "cards" && type !== "faq" && type !== "impact-stats") {
    return null;
  }

  const { name, rows, fields } = limits[type];

  if (!isJsonBodyArray(block.items) || block.items.length === 0) {
    return {
      field: "items",
      message: `${name} needs at least one item.`,
      repair: "Add at least one item.",
    };
  }

  const parsed = repeaters.safeParse(block);

  if (!parsed.success) {
    const issue = parsed.error.issues[0];

    const reason =
      issue?.code === "custom"
        ? issue.message
        : "Use only the fields shown in this section.";

    const message =
      issue?.message === blank
        ? `${fieldName(String(issue.path.at(-1)))} — ${blank}`
        : reason;

    return {
      field: issue?.path.join(".") ?? "",
      message: `${name} — ${message}`,
      repair: issue?.message === blank ? blank : reason,
    };
  }

  const previous =
    type !== "cards" && saved?.blockType === type ? saved : undefined;

  const count = isJsonBodyArray(previous?.items) ? previous.items.length : 0;

  if (block.items.length > Math.max(rows, count)) {
    return {
      field: "items",
      message: `Use up to ${rows} items in ${name}.`,
      repair: `Use up to ${rows} items.`,
    };
  }

  for (const [field, max] of [
    ["heading", budgetLimit("section.headingCharacters")],
    ["introduction", budgetLimit("section.introductionCharacters")],
  ] as const) {
    if (size(block[field]) > Math.max(max, size(previous?.[field]))) {
      return {
        field,
        message: `Keep the ${name} ${field} to ${max} characters or fewer.`,
        repair: `Use ${max} characters or fewer.`,
      };
    }
  }

  const prior = savedRows(previous?.items);
  const ids = new Set<string>();

  for (const [index, item] of parsed.data.items.entries()) {
    if (item.id && ids.has(item.id)) {
      return {
        field: "items",
        message: `Add item ${index + 1} in ${name} again so it has its own identity.`,
      };
    }

    if (item.id) {
      ids.add(item.id);
    }

    const row: JsonBodyObject = item;
    const savedRow = item.id ? prior.get(item.id) : undefined;
    const existing = previous === block ? row : savedRow;

    for (const [field, max] of Object.entries(fields)) {
      if (size(row[field]) > Math.max(max, size(existing?.[field]))) {
        return {
          field: `items.${index}.${field}`,
          message: `Keep the ${fieldName(field)} in ${name} item ${index + 1} to ${max} characters or fewer.`,
          repair: `Use ${max} characters or fewer.`,
        };
      }
    }
  }

  return null;
}

const fieldLabels = new Map([
  ["items", "Items"],
  ["heading", "Heading"],
  ["introduction", "Introduction"],
  ["title", "Title"],
  ["text", "Text"],
  ["buttonHref", "Link address"],
  ["buttonLabel", "Link label"],
  ["openInNewTab", "Open in a new tab"],
  ["question", "Question"],
  ["answer", "Answer"],
  ["label", "Label"],
  ["value", "Value"],
  ["description", "Description"],
]);

export function repeaterPublishProblem(block: JsonBodyObject, index: number) {
  const problem = repeaterProblem(
    block,
    block.schemaVersion === undefined ? block : undefined,
  );

  if (!problem) {
    return null;
  }

  const [field, row, itemField] = problem.field.split(".");
  const item = field === "items" && row !== undefined ? Number(row) + 1 : null;
  const location = [`Section ${index + 1}`];

  if (block.blockType === "cards") {
    location.push(item === null ? "Cards" : `Card ${item}`);
  } else {
    location.push(block.blockType === "faq" ? "FAQ" : "Impact Stats");

    if (item !== null) {
      location.push(`Item ${item}`);
    }
  }

  const label = fieldLabels.get((item === null ? field : itemField) ?? "");

  if (label) {
    location.push(label);
  }

  return `${location.join(" > ")} — ${problem.repair ?? problem.message}`;
}

export function projectCards(
  block: JsonBodyObject,
  subject: Parameters<typeof resolvePublicCmsCtaHref>[0],
) {
  const section = repeaters.parse(block);

  if (section.blockType !== "cards") {
    throw new Error("Choose a Cards section.");
  }

  return {
    schemaVersion: 1,
    blockType: section.blockType,
    heading: section.heading || null,
    introduction: section.introduction || null,
    items: section.items.map((item) => ({
      title: item.title,
      text: item.text,
      buttonLabel: item.buttonLabel || null,
      buttonHref: resolvePublicCmsCtaHref({
        ...subject,
        label: item.buttonLabel,
        rawHref: item.buttonHref,
      }),
      openInNewTab: item.openInNewTab === true,
    })),
  };
}
