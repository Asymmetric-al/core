import {
  codePointCount,
  MAX_LABEL,
  MAX_MENU_ITEMS,
  shownText,
  UNSHOWABLE,
} from "@asym/lib/cms/public-menu";
import { readPublicLinkAddress } from "@asym/lib/payments/checkout-designations";

import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../../lib/value-guards";

import { idOf } from "./reference-id";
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

export const WRITE_VISIBLE_TEXT = "Write the text visitors see.";

export function menuLengthProblem(count: number): string | null {
  return count > MAX_MENU_ITEMS
    ? `A menu shows at most ${MAX_MENU_ITEMS} links. Remove some.`
    : null;
}

export function menuLabelProblem(label: string | null): string | null {
  if (shownText(label, MAX_LABEL) !== null) {
    return null;
  }

  const trimmed = label?.trim() ?? "";

  if (codePointCount(trimmed) > MAX_LABEL) {
    return `Use ${MAX_LABEL} characters or fewer.`;
  }

  return UNSHOWABLE.test(trimmed)
    ? "This text has a hidden character, such as a line break. Type it again."
    : WRITE_VISIBLE_TEXT;
}

export function createMenuRepeatCheck(): (
  destination: string | null,
  index: number,
) => string | null {
  const firstIndexes = new Map<string, number>();

  return (destination, index) => {
    if (destination === null) {
      return null;
    }

    const first = firstIndexes.get(destination);

    if (first === undefined) {
      firstIndexes.set(destination, index);

      return null;
    }

    return `${navigationLinkLabel(first)} already points here. Remove one.`;
  };
}

export const navigationItemsRule: DocumentRule = ({ merged }) => {
  const refusals: FieldRefusal[] = [];
  const items = isJsonBodyArray(merged.items) ? merged.items : [];
  const tooLong = menuLengthProblem(items.length);
  const repeatProblem = createMenuRepeatCheck();

  if (tooLong) {
    refusals.push({ path: "items", label: "Items", message: tooLong });
  }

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

      return;
    }

    const labelProblem = menuLabelProblem(name ?? null);

    if (labelProblem) {
      refusals.push({
        path: `${path}.label`,
        label: navigationLinkLabel(index, { name, field: "Label" }),
        message: labelProblem,
      });
    }

    const address = isString(href) ? readPublicLinkAddress(href) : null;
    const repeat = repeatProblem(hasPage ? idOf(row.page) : address, index);

    if (repeat) {
      refusals.push({
        path: hasPage ? `${path}.page` : `${path}.href`,
        label: navigationLinkLabel(index, { name }),
        message: repeat,
      });
    }
  });

  return refusals;
};
