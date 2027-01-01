import { checkMenu, MENU_NAMES } from "@asym/lib/cms/public-menu";
import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../../lib/value-guards";

import { actorFind } from "../ports/actor-port";
import { lockMenuCreation, serviceFind } from "../ports/service-port";
import { CANONICAL_UUID } from "./reference-guard";
import { idOf } from "./reference-id";
import { navigationLinkLabel } from "./refusal";

import type { JsonBodyValue } from "../../../lib/value-guards";
import type { FieldRefusal } from "./refusal";
import type { DocumentRule } from "./tenant-scoped";
import type { Where } from "payload";

export {
  isSafeExternalHref,
  WRITE_VISIBLE_TEXT,
} from "@asym/lib/cms/public-menu";

export function blankAsNull(value: JsonBodyValue): JsonBodyValue {
  return isString(value) && value.trim() === "" ? null : value;
}

export function incompleteLinkRefusals(items: JsonBodyValue): FieldRefusal[] {
  if (!isJsonBodyArray(items)) {
    return [];
  }

  return items.flatMap((item, index) =>
    isJsonBodyRecord(item)
      ? []
      : [
          {
            path: `items.${index}.page`,
            label: navigationLinkLabel(index),
            message:
              "This link didn’t arrive complete, so nothing was saved. Reload the page and enter it again.",
          },
        ],
  );
}

export const navigationItemsRule: DocumentRule = ({
  merged,
  originalDoc,
  operation,
}) => {
  const previous = isJsonBodyArray(originalDoc?.items)
    ? originalDoc.items.length
    : 0;

  const { problems } = checkMenu(
    merged.purpose,
    merged.items,
    previous,
    originalDoc?.items,
  );

  if (
    operation === "update" &&
    originalDoc &&
    (originalDoc.purpose ?? "primary") !== (merged.purpose ?? "primary")
  ) {
    problems.push({
      path: "purpose",
      label: "Menu",
      message: "A menu keeps its purpose. Create a new menu instead.",
    });
  }

  if (
    operation === "update" &&
    originalDoc &&
    idOf(originalDoc.site) !== idOf(merged.site)
  ) {
    problems.push({
      path: "site",
      label: "Website",
      message: "A menu stays on its original website.",
    });
  }

  return problems;
};

export const uniqueMenuRule: DocumentRule = async ({
  merged,
  req,
  tenant,
  operation,
  asActor,
}) => {
  const site = idOf(merged.site);

  if (operation !== "create" || !site || !CANONICAL_UUID.test(site)) {
    return [];
  }

  const purpose = merged.purpose === "footer" ? "footer" : "primary";
  await lockMenuCreation(req, tenant, site, purpose);

  const where: Where = {
    and: [
      { tenant: { equals: tenant } },
      { site: { equals: site } },
      { purpose: { equals: purpose } },
    ],
  };

  const existing = asActor
    ? await actorFind(req, { collection: "navigation", where, limit: 1 })
    : await serviceFind(req.payload, { collection: "navigation", where, req });

  return existing.length > 0
    ? [
        {
          path: "purpose",
          label: "Menu",
          message: `This website already has a ${MENU_NAMES[purpose].toLowerCase()}. Open it to change it.`,
        },
      ]
    : [];
};
