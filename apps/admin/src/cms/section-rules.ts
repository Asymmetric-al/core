import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../lib/value-guards";

import { repeaterProblem, savedRows } from "./page-repeaters";
import type { JsonBodyObject, JsonBodyValue } from "../../lib/value-guards";
import { refuse } from "./tenancy/refusal";
import type { FieldHookArgs, TypeWithID } from "payload";
import type { DocumentRule } from "./tenancy/tenant-scoped";

export const PAGE_LAYOUT_BLOCK_SLUGS = {
  callToAction: "call-to-action",
  cards: "cards",
  faq: "faq",
  gallery: "gallery",
  form: "form",
  hero: "hero",
  impactStats: "impact-stats",
  mediaFeature: "media-feature",
  richText: "rich-text",
  testimonial: "testimonial",
} as const;

const sectionTypes = new Set<string>(Object.values(PAGE_LAYOUT_BLOCK_SLUGS));

export function unsupportedSection(name: string) {
  return `Web Studio cannot show the "${name || "unnamed"}" section. Replace it with a supported section or remove it before publishing.`;
}

export function checkSectionTypes({
  req,
  value,
}: FieldHookArgs<TypeWithID, JsonBodyValue>) {
  if (isJsonBodyArray(value)) {
    for (const [index, block] of value.entries()) {
      const type =
        isJsonBodyRecord(block) && isString(block.blockType)
          ? block.blockType
          : "";

      if (!sectionTypes.has(type)) {
        refuse(req, "pages", [
          { path: `layout.${index}`, message: unsupportedSection(type) },
        ]);
      }
    }
  }

  return value;
}

const layoutFields = [
  "children",
  "rows",
  "columns",
  "layout",
  "blocks",
  "style",
  "styles",
  "className",
];

export function sectionProblem(block: JsonBodyObject, index: number) {
  const type = isString(block.blockType) ? block.blockType : "";

  if (
    !type ||
    (block.schemaVersion !== undefined && block.schemaVersion !== 1) ||
    layoutFields.some((field) => Object.hasOwn(block, field))
  ) {
    return unsupportedSection(type);
  }

  if (type === "hero" && index !== 0) {
    return "Use only one Hero section and put it first on the page.";
  }

  return null;
}

export function sectionRefusals(
  layout: JsonBodyValue,
  previous?: JsonBodyValue,
) {
  if (!isJsonBodyArray(layout)) {
    return [];
  }

  const ids = new Set<string>();

  const saved = savedRows(previous);

  return layout.flatMap((block: JsonBodyValue, index) => {
    if (!isJsonBodyRecord(block)) {
      return [];
    }

    const path = `layout.${index}`;

    const message =
      isString(block.blockType) && sectionTypes.has(block.blockType)
        ? sectionProblem(block, index)
        : unsupportedSection(isString(block.blockType) ? block.blockType : "");

    if (message) {
      return [{ path, message }];
    }

    if (isString(block.id)) {
      if (ids.has(block.id)) {
        return [
          {
            path,
            message:
              "Two sections share the same identity. Add the second one again.",
          },
        ];
      }

      ids.add(block.id);
    }

    const problem = repeaterProblem(
      block,
      isString(block.id) ? saved.get(block.id) : undefined,
    );

    if (problem) {
      return [
        {
          path: problem.field ? `${path}.${problem.field}` : path,
          message: problem.message,
        },
      ];
    }

    return [];
  });
}

export const sectionRule: DocumentRule = ({ merged, operation, originalDoc }) =>
  sectionRefusals(
    merged.layout,
    operation === "update" ? originalDoc?.layout : undefined,
  );
