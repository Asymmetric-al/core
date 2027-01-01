import { budgetLimit } from "./capacity-profile";
import { z } from "zod";

import { readPublicLinkAddress } from "../payments/checkout-designations";

export const MENU_NAMES = { primary: "Main menu", footer: "Footer menu" };

export type MenuPurpose = keyof typeof MENU_NAMES;

export const MENU_LIMIT = {
  primary: budgetLimit("menu.primaryItems"),
  footer: budgetLimit("menu.footerItems"),
};

export const GROUP_LIMIT = budgetLimit("menu.groupLinks");
export const LINK_LIMIT = budgetLimit("menu.links");

export const SITE_DESTINATIONS = [
  { label: "Home", value: "/" },
  { label: "Giving", value: "/#support-our-ministry" },
  { label: "Privacy", value: "/privacy" },
  { label: "Terms", value: "/terms" },
  { label: "Cookies", value: "/cookies" },
];

export type PublicMenuLink = {
  label: string;
  href: string;
  opensInNewTab?: true;
  prominent?: true;
};

export type PublicMenuItem =
  | PublicMenuLink
  | { label: string; items: readonly PublicMenuLink[] };

export const MAX_LABEL = budgetLimit("menu.labelCharacters");
export const MAX_MENU_ITEMS = budgetLimit("menu.olderPrimaryItems");
export const UNSHOWABLE = /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u;

export function codePointCount(value: string): number {
  let count = 0;

  for (
    let index = 0;
    index < value.length;
    index += (value.codePointAt(index) ?? 0) > 65_535 ? 2 : 1
  ) {
    count += 1;
  }

  return count;
}

export function shownText(
  value: string | null,
  maxLength: number,
): string | null {
  const trimmed = value?.trim() ?? "";

  if (trimmed === "") {
    return null;
  }

  if (codePointCount(trimmed) > maxLength || UNSHOWABLE.test(trimmed)) {
    return null;
  }

  return trimmed;
}

const wholeHttps = /^https:\/\/[^/?#@\\]+(?:[/?#]|$)/i;
const userInAddress = /^https:\/\/[^/?#\\]*@/i;
const forbidden = /[\p{Cc}\s\\]/u;

export function isSafeExternalHref(href: string): boolean {
  return (
    wholeHttps.test(href) &&
    !forbidden.test(href) &&
    readPublicLinkAddress(href) !== null
  );
}

export const WRITE_VISIBLE_TEXT = "Write the text visitors see.";

export const PAGE_DELETED =
  "This page was deleted. Choose another one or remove this link.";

function menuLabelProblem(label: string): string | null {
  if (shownText(label, MAX_LABEL) !== null) {
    return null;
  }

  if (codePointCount(label) > MAX_LABEL) {
    return `Use ${MAX_LABEL} characters or fewer.`;
  }

  return UNSHOWABLE.test(label)
    ? "This text has a hidden character, such as a line break. Type it again."
    : WRITE_VISIBLE_TEXT;
}

type MenuInput =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly MenuInput[]
  | { readonly [key: string]: MenuInput };

const present = (value: ReturnType<typeof menuRow.parse>[string]) =>
  value !== null && value !== undefined;

const text = z.string();
const menuRow = z.record(z.string(), z.unknown());
const rows = z.array(z.unknown());

const pageId = z.union([
  z.string(),
  z.object({ id: z.string() }).transform((page) => page.id),
]);

export type DraftLink = {
  label: string;
  page: string | null;
  href: string | null;
  openInNewTab: boolean;
  prominent: boolean;
  position: string;
};

type DraftItem = DraftLink | { label: string; items: DraftLink[] };

type MenuProblem = { path: string; label: string; message: string };

function savedWithoutPage(items: MenuInput, id: string) {
  const saved = rows.safeParse(items).data ?? [];

  return saved.some((item) => {
    const row = menuRow.safeParse(item).data;

    const links =
      row?.kind === "group" ? rows.safeParse(row.links).data : [item];

    return links?.some((candidate) => {
      const link = menuRow.safeParse(candidate).data;

      return (
        link?.id === id &&
        link.page === null &&
        !text.safeParse(link.href).data?.trim() &&
        !text.safeParse(link.sitePath).data
      );
    });
  });
}

export function menuLimit(purpose: MenuPurpose, previousCount: number) {
  return purpose === "primary"
    ? Math.min(MAX_MENU_ITEMS, Math.max(MENU_LIMIT.primary, previousCount))
    : MENU_LIMIT.footer;
}

export function checkMenu(
  purposeValue: MenuInput,
  values: MenuInput,
  previousCount = 0,
  savedItems?: MenuInput,
) {
  const purpose: MenuPurpose = purposeValue === "footer" ? "footer" : "primary";
  const problems: MenuProblem[] = [];
  const items: DraftItem[] = [];
  const input = rows.safeParse(values);

  const limit = menuLimit(purpose, previousCount);

  const destinations = new Map<string, string>();
  let button = false;
  let count = 0;

  if (purposeValue !== undefined && purposeValue !== purpose) {
    problems.push({
      label: "Menu",
      path: "purpose",
      message: "Choose Main menu or Footer menu.",
    });
  }

  if (!input.success || input.data.length === 0) {
    problems.push({
      label: "Items",
      path: "items",
      message: "Add at least one link.",
    });
  } else if (input.data.length > limit) {
    problems.push({
      label: "Items",
      path: "items",
      message:
        limit === MAX_MENU_ITEMS
          ? `A menu shows at most ${MAX_MENU_ITEMS} links. Remove some.`
          : `Keep up to ${limit} items at the top of this menu.`,
    });
  }

  function visit(
    raw: ReturnType<typeof rows.parse>[number],
    index: number,
    parent?: { path: string; label: string },
  ): DraftItem | null {
    const row = menuRow.safeParse(raw).data ?? {};
    const group = row.kind === "group";
    const path = parent ? `${parent.path}.links.${index}` : `items.${index}`;
    const label = text.safeParse(row.label).data?.trim() ?? "";

    const position = parent
      ? `Link ${index + 1} in “${parent.label.replaceAll(",", " ")}”`
      : `${group ? "Group" : "Link"} ${index + 1}`;

    const name =
      label && !label.includes(",") ? `${position} ("${label}")` : position;

    function problem(field: string, message: string, fieldName?: string) {
      problems.push({
        path: `${path}.${field}`,
        label: fieldName ? `${name} > ${fieldName}` : name,
        message,
      });

      return null;
    }

    if (
      (group && parent) ||
      (!group && row.kind !== undefined && row.kind !== "link")
    ) {
      return problem(
        "kind",
        parent
          ? "Only links can go inside a group."
          : "Choose a link or a group.",
      );
    }

    const prominent = row.prominent === true;

    if (prominent && (parent || group || purpose === "footer" || button)) {
      return problem(
        "prominent",
        "Only one link at the top of the main menu can be a button.",
      );
    }

    button ||= prominent;

    if (present(row.items)) {
      return problem("links", "Use the links of a single group.");
    }

    const children = rows.safeParse(row.links);
    const typed = text.safeParse(row.href).data?.trim();
    const href = typed === undefined ? row.href : typed || null;

    const fields = [
      present(row.page) ? "page" : null,
      present(href) ? "href" : null,
      present(row.sitePath) && row.sitePath !== "" ? "sitePath" : null,
    ].filter((field) => field !== null);

    const field = fields.at(-1);

    if (group && field) {
      return problem(
        field,
        "Remove this destination. A group only has a label and links.",
      );
    }

    if (!group && fields.length !== 1) {
      const id = text.safeParse(row.id).data;

      return problem(
        field ?? "page",
        !field && id && row.page === null && savedWithoutPage(savedItems, id)
          ? PAGE_DELETED
          : "Choose one page, website destination or web address.",
      );
    }

    if (
      field === "href" &&
      !isSafeExternalHref(text.safeParse(href).data ?? "")
    ) {
      return problem(
        "href",
        userInAddress.test(text.safeParse(href).data ?? "")
          ? "Remove the user name from this address."
          : "Enter a full web address starting with https://.",
        "Web address",
      );
    }

    if (
      field === "sitePath" &&
      !SITE_DESTINATIONS.some((entry) => entry.value === row.sitePath)
    ) {
      return problem("sitePath", "Choose a destination on this website.");
    }

    const labelError = menuLabelProblem(label);

    if (labelError) {
      return problem("label", labelError, "Label");
    }

    if (group) {
      if (
        !children.success ||
        children.data.length < 1 ||
        children.data.length > GROUP_LIMIT
      ) {
        return problem("links", `Put 1 to ${GROUP_LIMIT} links in this group.`);
      }

      const links: DraftLink[] = [];
      children.data.forEach((child, i) => {
        const entry = visit(child, i, { path, label });

        if (entry && "page" in entry) {
          links.push(entry);
        }
      });

      return { label, items: links };
    }

    if (present(row.links) && (!children.success || children.data.length > 0)) {
      return problem("links", "A link cannot contain other links.");
    }

    const page = pageId.safeParse(row.page).data?.toLowerCase() ?? null;

    const address =
      text.safeParse(href).data ?? text.safeParse(row.sitePath).data ?? null;

    const key = page ?? readPublicLinkAddress(address);

    if (!key) {
      return problem("page", "Choose a page of this website.");
    }

    const first = destinations.get(key);

    if (!prominent && first) {
      return problem(
        field ?? "page",
        `${first} already points here. Remove one.`,
      );
    }

    if (!prominent) {
      destinations.set(key, position);
    }

    count += 1;

    return {
      label,
      page,
      href: address,
      prominent,
      openInNewTab: field === "href" && row.openInNewTab === true,
      position,
    };
  }

  input.data?.slice(0, MAX_MENU_ITEMS).forEach((value, i) => {
    const entry = visit(value, i);

    if (entry) {
      items.push(entry);
    }
  });

  if (count > LINK_LIMIT) {
    problems.push({
      label: "Items",
      path: "items",
      message: `A menu can have up to ${LINK_LIMIT} links.`,
    });
  }

  return { purpose, items, problems };
}
