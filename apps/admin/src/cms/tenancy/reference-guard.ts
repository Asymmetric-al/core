import { pictureRefusal } from "@asym/api/cms/media/picture-use";
import { checkPagePictures } from "../picture-endpoint";
import { z } from "zod";

import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../../lib/value-guards";
import { isServicePortRequest, serviceFind } from "../ports/service-port";
import { unsupportedSection } from "../section-rules";
import { idOf } from "./reference-id";
import { withoutListBreaks } from "./refusal";

import type { JsonBodyObject, JsonBodyValue } from "../../../lib/value-guards";
import type { FieldRefusal } from "./refusal";
import type { Field, PayloadRequest, Where } from "payload";

export { idOf } from "./reference-id";

export const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const FIELD_TARGETS = [
  "site-presentations",
  "media",
  "pages",
  "forms",
] as const;

const STAMPED_FIELDS = new Set(["createdBy", "updatedBy"]);
const INSIDE_TEXT = /\.root(?:\..*)?$/;
const SECTION_FIELD = /^layout\.(\d+)\.(\w)(\w*)$/;

type FieldTarget = (typeof FIELD_TARGETS)[number];

export type Reference = {
  path: string;
  relationTo: FieldTarget;
  id: string;
};

type Collected = { references: Reference[]; refusals: FieldRefusal[] };

type BlockLike = { slug: string; fields: Field[] };

type BlockContainerField = {
  blocks?: readonly (string | BlockLike)[];
  blockReferences?: readonly (string | BlockLike)[];
};

type LexicalState = { root: JsonBodyObject };

function isLexicalState(value: JsonBodyValue): value is LexicalState {
  return (
    isJsonBodyRecord(value) &&
    isJsonBodyRecord(value.root) &&
    Array.isArray(value.root.children)
  );
}

function pushRelation(
  out: Collected,
  path: string,
  relationTo: string | readonly string[] | undefined,
  value: JsonBodyValue,
) {
  if (value === null || value === undefined) {
    return;
  }

  if (Array.isArray(relationTo)) {
    if (!isJsonBodyRecord(value) || !isString(value.relationTo)) {
      out.refusals.push({ path, message: "This reference is not valid." });

      return;
    }

    pushRelation(out, path, value.relationTo, value.value);

    return;
  }

  const id = idOf(value);

  if (!isString(relationTo) || relationTo.length === 0 || id === null) {
    out.refusals.push({ path, message: "This reference is not valid." });

    return;
  }

  const target = FIELD_TARGETS.find((slug) => slug === relationTo);

  if (target === undefined) {
    out.refusals.push({ path, message: "This reference is not allowed." });

    return;
  }

  out.references.push({ path, relationTo: target, id });
}

function findBlock(
  field: BlockContainerField,
  blockType: JsonBodyValue,
  configBlocks: readonly BlockLike[],
): BlockLike | null {
  if (!isString(blockType)) {
    return null;
  }

  for (const candidate of field.blocks ?? []) {
    if (isString(candidate)) {
      if (candidate === blockType) {
        return configBlocks.find((block) => block.slug === candidate) ?? null;
      }

      continue;
    }

    if (candidate.slug === blockType) {
      return candidate;
    }
  }

  for (const reference of field.blockReferences ?? []) {
    const slug = isString(reference) ? reference : reference.slug;

    if (slug !== blockType) {
      continue;
    }

    if (!isString(reference)) {
      return reference;
    }

    return configBlocks.find((block) => block.slug === slug) ?? null;
  }

  return null;
}

function visitNode(
  node: JsonBodyValue,
  path: string,
  out: Collected,
  walkNested: (
    value: JsonBodyValue,
    nestedPath: string,
    target: Collected,
  ) => void,
) {
  if (!isJsonBodyRecord(node)) {
    return;
  }

  const fields = isJsonBodyRecord(node.fields) ? node.fields : null;
  const nodeType = isString(node.type) ? node.type : "";

  switch (nodeType) {
    case "upload": {
      out.refusals.push({
        path,
        message: "Rich text links media as a reference, never as an upload.",
      });
      break;
    }

    case "relationship": {
      const id = idOf(node.value);

      if (node.relationTo !== "media" || id === null) {
        out.refusals.push({
          path,
          message: "Rich text may reference only this organization's media.",
        });
      } else {
        out.references.push({ path, relationTo: "media", id });
      }

      break;
    }

    case "link":
    case "autolink": {
      const doc = fields?.doc;

      if (
        fields?.linkType === "internal" ||
        (doc !== undefined && doc !== null)
      ) {
        const id = isJsonBodyRecord(doc) ? idOf(doc.value) : null;

        if (
          !isJsonBodyRecord(doc) ||
          doc.relationTo !== "pages" ||
          id === null
        ) {
          out.refusals.push({
            path,
            message: "An internal link may point only at a page of this Site.",
          });
        } else {
          out.references.push({ path, relationTo: "pages", id });
        }
      }

      break;
    }

    case "block":
    case "inlineBlock": {
      out.refusals.push({
        path,
        message: "This rich-text element is not allowed.",
      });
      break;
    }

    default: {
      if ("relationTo" in node || (fields && "doc" in fields)) {
        out.refusals.push({
          path,
          message: "This rich-text reference is not allowed.",
        });
      }

      break;
    }
  }

  if (fields) {
    walkNested(fields, `${path}.fields`, out);
  }

  if (isJsonBodyArray(node.children)) {
    node.children.forEach((child, index) =>
      visitNode(child, `${path}.children.${index}`, out, walkNested),
    );
  }
}

function walkData(value: JsonBodyValue, path: string, out: Collected) {
  if (isJsonBodyArray(value)) {
    value.forEach((item, index) =>
      walkData(item, path ? `${path}.${index}` : String(index), out),
    );

    return;
  }

  if (!isJsonBodyRecord(value)) {
    return;
  }

  const lexical = isLexicalState(value);

  if (lexical) {
    visitNode(value.root, path ? `${path}.root` : "root", out, walkData);
  }

  for (const [key, item] of Object.entries(value)) {
    if (lexical && key === "root") {
      continue;
    }

    walkData(item, path ? `${path}.${key}` : key, out);
  }
}

function collectFields(
  fields: readonly Field[],
  data: JsonBodyValue,
  prefix: string,
  out: Collected,
  configBlocks: readonly BlockLike[],
) {
  const values: JsonBodyObject = isJsonBodyRecord(data) ? data : {};

  for (const field of fields) {
    const name = "name" in field && isString(field.name) ? field.name : null;

    if (!name) {
      if (field.type === "tabs") {
        for (const tab of field.tabs) {
          if ("name" in tab && isString(tab.name)) {
            collectFields(
              tab.fields,
              values[tab.name],
              `${prefix}${tab.name}.`,
              out,
              configBlocks,
            );
          } else {
            collectFields(tab.fields, values, prefix, out, configBlocks);
          }
        }
      } else if ("fields" in field && Array.isArray(field.fields)) {
        collectFields(field.fields, values, prefix, out, configBlocks);
      }

      continue;
    }

    if (prefix === "" && STAMPED_FIELDS.has(name)) {
      continue;
    }

    const value = values[name];
    const path = `${prefix}${name}`;

    switch (field.type) {
      case "relationship":
      case "upload": {
        if (isJsonBodyArray(value)) {
          value.forEach((item, index) =>
            pushRelation(out, `${path}.${index}`, field.relationTo, item),
          );
        } else {
          pushRelation(out, path, field.relationTo, value);
        }

        break;
      }

      case "array": {
        if (isJsonBodyArray(value)) {
          value.forEach((row, index) =>
            collectFields(
              field.fields,
              row,
              `${path}.${index}.`,
              out,
              configBlocks,
            ),
          );
        }

        break;
      }

      case "group": {
        collectFields(field.fields, value, `${path}.`, out, configBlocks);
        break;
      }

      case "richText": {
        if (value === null || value === undefined) {
          break;
        }

        if (!isLexicalState(value)) {
          out.refusals.push({
            path,
            message: "This rich text is not in a format Web Studio can check.",
          });
          break;
        }

        visitNode(value.root, `${path}.root`, out, walkData);
        break;
      }

      case "blocks": {
        if (isJsonBodyArray(value)) {
          value.forEach((row, index) => {
            const block = findBlock(
              field,
              isJsonBodyRecord(row) ? row.blockType : null,
              configBlocks,
            );

            if (!block) {
              out.refusals.push({
                path: `${path}.${index}`,
                message: unsupportedSection(
                  isJsonBodyRecord(row) && isString(row.blockType)
                    ? row.blockType
                    : "",
                ),
              });

              return;
            }

            collectFields(
              block.fields,
              row,
              `${path}.${index}.`,
              out,
              configBlocks,
            );
          });
        }

        break;
      }

      case "checkbox":
      case "code":
      case "collapsible":
      case "date":
      case "email":
      case "join":
      case "json":
      case "number":
      case "point":
      case "radio":
      case "row":
      case "select":
      case "slug":
      case "tabs":
      case "text":
      case "textarea":
      case "ui": {
        break;
      }

      default: {
        break;
      }
    }
  }
}

function unique<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const seen = new Set<string>();

  return items.filter((item) => {
    const key = keyOf(item);

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);

    return true;
  });
}

export function collectReferences(
  fields: readonly Field[],
  document: JsonBodyObject,
  configBlocks: readonly BlockLike[] = [],
): Collected {
  const out: Collected = { references: [], refusals: [] };
  collectFields(fields, document, "", out, configBlocks);
  const { createdBy: _createdBy, updatedBy: _updatedBy, ...content } = document;
  walkData(content, "", out);

  return {
    references: unique(
      out.references,
      (item) => `${item.path}\u0000${item.relationTo}\u0000${item.id}`,
    ),
    refusals: unique(
      out.refusals,
      (item) => `${item.path}\u0000${item.message}`,
    ),
  };
}

type Target = {
  alt?: string;
  id: string;
  tenant: string | null;
  site: string | null;
};

const targetDocSchema = z.object({
  alt: z.string().nullish(),
  id: z.union([z.string(), z.number()]).transform(String),
  tenant: z.string().nullish(),
  site: z
    .union([
      z.string(),
      z.number(),
      z.object({ id: z.union([z.string(), z.number()]) }),
    ])
    .nullish(),
});

async function readTargets(
  req: PayloadRequest,
  relationTo: FieldTarget,
  ids: string[],
  asActor: boolean,
): Promise<Map<string, Target>> {
  const found = new Map<string, Target>();
  const valid = [...new Set(ids)].filter((id) => CANONICAL_UUID.test(id));

  if (valid.length === 0) {
    return found;
  }

  const where: Where = { id: { in: valid } };
  let docs: unknown[];

  if (asActor) {
    ({ docs } = await req.payload.find({
      collection: relationTo,
      depth: 0,
      limit: 0,
      overrideAccess: false,
      pagination: false,
      req,
      user: req.user,
      where,
    }));
  } else {
    if (!isServicePortRequest(req)) {
      throw new Error(
        "The reference guard reads as the service only for a request the service port made.",
      );
    }

    docs = await serviceFind(req.payload, {
      collection: relationTo,
      depth: 0,
      req,
      where,
    });
  }

  for (const rawDoc of docs) {
    const parsed = targetDocSchema.safeParse(rawDoc);

    if (!parsed.success) {
      continue;
    }

    found.set(parsed.data.id, {
      id: parsed.data.id,
      alt: parsed.data.alt ?? undefined,
      tenant: parsed.data.tenant ?? null,
      site: idOf(parsed.data.site),
    });
  }

  return found;
}

function textFieldLabel(path: string): string | undefined {
  if (path === "content") {
    return "Body text";
  }

  const [, section, initial = "", rest = ""] = SECTION_FIELD.exec(path) ?? [];

  return section === undefined
    ? undefined
    : `Section ${Number(section) + 1} > ${initial.toUpperCase()}${rest}`;
}

export function refusalsAtTextFields(
  refusals: readonly FieldRefusal[],
): FieldRefusal[] {
  const messagesByText = new Map<string, Set<string>>();
  const elsewhere: FieldRefusal[] = [];

  for (const refusal of refusals) {
    if (!INSIDE_TEXT.test(refusal.path)) {
      elsewhere.push(refusal);
      continue;
    }

    const path = refusal.path.replace(INSIDE_TEXT, "");
    const messages = messagesByText.get(path) ?? new Set<string>();
    messages.add(refusal.message);
    messagesByText.set(path, messages);
  }

  const texts = Array.from(messagesByText, ([path, messages]) => ({
    path,
    label: textFieldLabel(path),
    message: [...messages].join(" "),
  }));

  return [...elsewhere, ...texts];
}

function textRefusalMessageFor(relationTo: FieldTarget): string {
  return relationTo === "pages"
    ? "A linked page was deleted or is not on this Site. Change the link."
    : "Media was deleted or is not in this organization. Remove it.";
}

function refusalMessageFor(relationTo: string): string {
  switch (relationTo) {
    case "site-presentations": {
      return "Choose a Site of this organization.";
    }

    case "media": {
      return "Choose media of this organization.";
    }

    case "forms": {
      return "This form is missing. Choose another form or remove this section.";
    }

    case "pages": {
      return "Choose a page of this organization's Site.";
    }

    default: {
      return "This reference is not allowed.";
    }
  }
}

function addedPictures(
  list: readonly Reference[],
  previous: readonly Reference[],
) {
  const kept = new Map<string, number>();

  for (const reference of previous) {
    if (reference.relationTo === "media") {
      kept.set(reference.id, (kept.get(reference.id) ?? 0) + 1);
    }
  }

  return list.filter(({ id }) => {
    const count = kept.get(id) ?? 0;

    if (!count) {
      return true;
    }

    kept.set(id, count - 1);

    return false;
  });
}

export async function checkReferences(
  req: PayloadRequest,
  references: readonly Reference[],
  scope: {
    tenant: string;
    site: string | null;
    asActor: boolean;
    previousPictures?: readonly Reference[];
  },
  check = checkPagePictures,
): Promise<FieldRefusal[]> {
  const refusals: FieldRefusal[] = [];
  const byCollection = new Map<FieldTarget, Reference[]>();

  for (const reference of references) {
    const list = byCollection.get(reference.relationTo) ?? [];
    list.push(reference);
    byCollection.set(reference.relationTo, list);
  }

  for (const [relationTo, list] of byCollection) {
    const targets = await readTargets(
      req,
      relationTo,
      list.map((reference) => reference.id),
      scope.asActor,
    );

    if (
      relationTo === "media" &&
      scope.asActor &&
      scope.site &&
      scope.previousPictures
    ) {
      const added = addedPictures(list, scope.previousPictures).filter(
        ({ id }) => targets.get(id)?.tenant === scope.tenant,
      );

      if (added.length) {
        const answers = await check(req, scope.site, [
          ...new Set(added.map(({ id }) => id)),
        ]).catch(() => []);

        const byId = new Map(answers.map((answer) => [answer.assetId, answer]));

        for (const { id, path } of added) {
          const answer = byId.get(id);

          if (answer?.state !== "allowed") {
            const message = pictureRefusal(
              targets.get(id)?.alt,
              answer?.reason,
            );

            refusals.push({
              path,
              message,
              label: withoutListBreaks(message),
            });
          }
        }
      }
    }

    for (const reference of list) {
      const target = targets.get(reference.id);
      const sameTenant = target !== undefined && target.tenant === scope.tenant;

      const sameSite =
        (relationTo !== "pages" && relationTo !== "forms") ||
        (scope.site !== null && target?.site === scope.site);

      if (!sameTenant || !sameSite) {
        refusals.push({
          path: reference.path,
          message: INSIDE_TEXT.test(reference.path)
            ? textRefusalMessageFor(relationTo)
            : refusalMessageFor(relationTo),
        });
      }
    }
  }

  return refusals;
}
