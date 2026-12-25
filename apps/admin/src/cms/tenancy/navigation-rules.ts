import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../../lib/value-guards";

import { navigationLinkLabel } from "./refusal";

import type { JsonBodyValue } from "../../../lib/value-guards";
import type { FieldRefusal } from "./refusal";
import type { DocumentRule } from "./tenant-scoped";

const ABSOLUTE_WITH_AUTHORITY = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;
const WEB_PROTOCOLS = new Set(["https:"]);

function hasControlOrSpace(text: string): boolean {
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;

    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }

  return false;
}

export function isSafeExternalHref(href: string): boolean {
  if (!ABSOLUTE_WITH_AUTHORITY.test(href) || hasControlOrSpace(href)) {
    return false;
  }

  let url: URL;

  try {
    url = new URL(href);
  } catch {
    return false;
  }

  return WEB_PROTOCOLS.has(url.protocol) && url.hostname !== "";
}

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

export const navigationItemsRule: DocumentRule = ({ merged }) => {
  const refusals: FieldRefusal[] = [];
  const items = isJsonBodyArray(merged.items) ? merged.items : [];

  items.forEach((item, index) => {
    const row = isJsonBodyRecord(item) ? item : null;
    const hasPage = row !== null && row.page !== null && row.page !== undefined;
    const href = blankAsNull(row?.href);
    const hasHref = href !== null && href !== undefined;
    const path = `items.${index}`;
    const name = isString(row?.label) ? row.label : undefined;

    if (hasPage === hasHref) {
      refusals.push({
        path: hasPage ? `${path}.href` : `${path}.page`,
        label: navigationLinkLabel(index, { name }),
        message:
          "Each link points at one page of this Site or one web address.",
      });

      return;
    }

    if (hasHref && (!isString(href) || !isSafeExternalHref(href))) {
      refusals.push({
        path: `${path}.href`,
        label: navigationLinkLabel(index, { name, field: "Web address" }),
        message: "Enter a full web address starting with https://.",
      });
    }
  });

  return refusals;
};
