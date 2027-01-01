import { ValidationError } from "payload";

import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../../lib/value-guards";
import type { JsonBodyValue } from "../../../lib/value-guards";

import type { PayloadRequest } from "payload";

export type FieldRefusal = { path: string; message: string; label?: string };

const TOAST_ITEM_SEPARATOR = ",";
const NAVIGATION_LINK_PAGE = /^items\.(\d+)\.page$/;

export function withoutListBreaks(label: string): string {
  return label
    .split(TOAST_ITEM_SEPARATOR)
    .map((part) => part.trim())
    .join(" ");
}

export function navigationLinkLabel(
  index: number,
  { name, field }: { name?: string; field?: string } = {},
): string {
  const link = `Link ${index + 1}`;
  const label = name?.trim();

  const named =
    label && !label.includes(TOAST_ITEM_SEPARATOR)
      ? `${link} ("${label}")`
      : link;

  return field ? `${named} > ${field}` : named;
}

function withNavigationLabel(
  refusal: FieldRefusal,
  items: JsonBodyValue,
): FieldRefusal {
  const child = /^items\.(\d+)\.links\.(\d+)\.page$/.exec(refusal.path);

  if (!refusal.label && child && isJsonBodyArray(items)) {
    const group = items[Number(child[1])];

    if (isJsonBodyRecord(group) && isString(group.label)) {
      const name = group.label.trim().replaceAll(",", " ");

      return {
        ...refusal,
        label: `Link ${Number(child[2]) + 1} in “${name}” > Page`,
      };
    }
  }

  const index = NAVIGATION_LINK_PAGE.exec(refusal.path)?.[1];

  return refusal.label === undefined && index !== undefined
    ? {
        ...refusal,
        label: navigationLinkLabel(Number(index), { field: "Page" }),
      }
    : refusal;
}

export function refuse(
  req: PayloadRequest,
  collection: string,
  refusals: FieldRefusal[],
  items?: JsonBodyValue,
): never {
  const errors =
    collection === "navigation"
      ? refusals.map((refusal) => withNavigationLabel(refusal, items))
      : refusals;

  throw new ValidationError({ collection, errors }, req.t);
}
