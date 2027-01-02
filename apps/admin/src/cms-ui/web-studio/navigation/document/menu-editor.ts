import { isString } from "../../../../../lib/value-guards";
import { SITE_DESTINATIONS } from "@asym/lib/cms/public-menu";
import { getDataFromFormState } from "payload/shared";
import { z } from "zod";

import type { PagePublication } from "../../collections/shared/list-workspace/page-publication";
import type { FormState } from "payload";

const id = z.string().min(1);

const label = z
  .string()
  .nullish()
  .transform((value) => value ?? "");

const text = z
  .string()
  .nullish()
  .transform((value) => value ?? null);

const flag = z
  .boolean()
  .nullish()
  .transform((value) => value === true);

const linkSchema = z.object({
  id,
  label,
  kind: z.literal("link").default("link"),
  page: z.union([text, z.object({ id }).transform((doc) => doc.id)]),
  sitePath: text,
  href: text,
  openInNewTab: flag,
  prominent: flag,
});

const groupSchema = z.object({
  id,
  label,
  kind: z.literal("group"),
  links: z
    .array(linkSchema)
    .nullish()
    .transform((value) => value ?? []),
});

const menuSchema = z.array(z.union([groupSchema, linkSchema])).nullish();

export type MenuLink = z.output<typeof linkSchema>;

export type MenuGroup = Omit<z.output<typeof groupSchema>, "links"> & {
  links: readonly MenuLink[];
};

export type MenuRow = MenuLink | MenuGroup;

export type MenuPage = { id: string; title: string };

export type MenuAction =
  | "up"
  | "down"
  | "out"
  | "keep"
  | "remove"
  | "button"
  | { into: string };

export function createLink(key: string): MenuLink {
  return linkSchema.parse({ id: key });
}

export function changeDestination(
  row: MenuLink,
  choice: { page: MenuPage } | { sitePath: string } | { href: string },
): MenuLink {
  const page = "page" in choice ? choice.page : null;
  const sitePath = "sitePath" in choice ? choice.sitePath : null;

  const initial =
    page?.title ??
    SITE_DESTINATIONS.find((item) => item.value === sitePath)?.label;

  return {
    ...row,
    label: row.label.trim() ? row.label : (initial ?? ""),
    page: page?.id ?? null,
    sitePath,
    href: "href" in choice ? choice.href : null,
    openInNewTab: false,
  };
}

export function applyPageTitle(row: MenuLink, page: MenuPage) {
  return { ...row, label: page.title };
}

export function rowsFromFields(fields: FormState): MenuRow[] {
  const { items } = getDataFromFormState(fields, true);

  return items === 0 ? [] : (menuSchema.parse(items) ?? []);
}

export function fieldsWithRows(fields: FormState, items: readonly MenuRow[]) {
  const result: FormState = Object.fromEntries(
    Object.entries(fields).filter(([key]) => !key.startsWith("items.")),
  );

  function write(path: string, rows: readonly MenuRow[]) {
    result[path] = {
      ...result[path],
      rows: rows.map((row) => ({ id: row.id })),
      value: rows.length,
      valid: true,
    };

    rows.forEach((row, index) => {
      const prefix = `${path}.${index}`;

      const values =
        row.kind === "group" ? { ...createLink(row.id), ...row } : row;

      for (const [key, value] of Object.entries(values)) {
        if (
          key !== "links" &&
          (path === "items" || (key !== "kind" && key !== "prominent"))
        ) {
          result[`${prefix}.${key}`] = { value, valid: true };
        }
      }

      if (path === "items") {
        write(`${prefix}.links`, row.kind === "group" ? row.links : []);
      }
    });
  }

  write("items", items);

  return result;
}

export function menuLinks(items: readonly MenuRow[]) {
  return items.flatMap((item) => (item.kind === "group" ? item.links : [item]));
}

export function updateRow(items: readonly MenuRow[], next: MenuRow): MenuRow[] {
  return items.map((row) => {
    if (row.id === next.id) {
      return next;
    }

    return row.kind === "group" && next.kind === "link"
      ? {
          ...row,
          links: row.links.map((link) => (link.id === next.id ? next : link)),
        }
      : row;
  });
}

type Removal = {
  row: MenuRow;
  index: number;
  parent?: string;
  kept: boolean;
};

type Edit = { rows: MenuRow[]; message: string; removed?: Removal };

function insert<T>(items: readonly T[], index: number, value: T) {
  return [...items.slice(0, index), value, ...items.slice(index)];
}

function moved(rows: MenuRow[], key: string, out = false): Edit {
  const parent = rows.find(
    (row): row is MenuGroup =>
      row.kind === "group" && row.links.some((link) => link.id === key),
  );

  const siblings = parent?.links ?? rows;
  const index = siblings.findIndex((item) => item.id === key);
  const title = siblings[index]?.label || "Untitled";
  const place = `place ${index + 1} of ${siblings.length}.`;
  const level = out ? "at the top level," : "at";
  const where = parent ? `in “${parent.label || "Untitled group"}”,` : level;

  return { rows, message: `“${title}” is now ${where} ${place}` };
}

export function editMenu(
  rows: readonly MenuRow[],
  key: string,
  action: MenuAction,
): Edit {
  const items = [...rows];
  const index = items.findIndex((row) => row.id === key);
  const row = items[index];

  if (row) {
    if (action === "button" && row.kind === "link") {
      return {
        rows: rows.map((item) =>
          item.kind === "link"
            ? { ...item, prominent: item.id === key && !row.prominent }
            : item,
        ),
        message: row.prominent
          ? "Button removed."
          : `“${row.label}” is now the button.`,
      };
    }

    items.splice(index, 1);

    if (action === "remove" || action === "keep") {
      const kept = action === "keep" && row.kind === "group";

      if (kept) {
        items.splice(index, 0, ...row.links);
      }

      return {
        rows: items,
        message: kept
          ? "Group removed. Links kept."
          : `“${row.label || "Untitled"}” removed.`,
        removed: { row, index, kept },
      };
    }

    if (!isString(action) && row.kind === "link") {
      const target = items.find((item) => item.id === action.into);

      if (target?.kind === "group" && !row.prominent) {
        return moved(
          updateRow(items, { ...target, links: [...target.links, row] }),
          key,
        );
      }
    }

    if (action === "up" || action === "down") {
      return moved(insert(items, index + (action === "up" ? -1 : 1), row), key);
    }
  }

  for (const [position, parent] of rows.entries()) {
    if (parent.kind !== "group") {
      continue;
    }

    const links = [...parent.links];
    const at = links.findIndex((link) => link.id === key);

    const link = links[at];

    if (!link) {
      continue;
    }

    links.splice(at, 1);
    const next = updateRow(rows, { ...parent, links });

    if (action === "remove") {
      return {
        rows: next,
        message: `“${link.label || "Untitled"}” removed.`,
        removed: { row: link, index: at, parent: parent.id, kept: false },
      };
    }

    if (action === "out") {
      return moved(insert(next, position + 1, link), key, true);
    }

    links.splice(at + (action === "up" ? -1 : 1), 0, link);

    return moved(next, key);
  }

  return { rows: [...rows], message: "" };
}

export function restoreRemoval(
  rows: readonly MenuRow[],
  removed: Removal | undefined,
): MenuRow[] | null {
  if (!removed || rows.some((row) => row.id === removed.row.id)) {
    return null;
  }

  const { row, index, kept } = removed;

  if (removed.parent && row.kind === "link") {
    const parent = rows.find((item) => item.id === removed.parent);

    return parent?.kind === "group"
      ? updateRow(rows, { ...parent, links: insert(parent.links, index, row) })
      : null;
  }

  if (row.kind === "group" && kept) {
    const links = rows
      .slice(index, index + row.links.length)
      .filter(
        (link): link is MenuLink => link.kind === "link" && !link.prominent,
      );

    if (row.links.some((link, i) => link.id !== links[i]?.id)) {
      return null;
    }

    return [
      ...rows.slice(0, index),
      { ...row, links },
      ...rows.slice(index + links.length),
    ];
  }

  if (
    row.kind === "link" &&
    row.prominent &&
    rows.some((item) => item.kind === "link" && item.prominent)
  ) {
    return null;
  }

  return insert(rows, index, row);
}

export function isHiddenFromVisitors(
  publication: PagePublication,
  pageId: string,
) {
  const state = publication.states[pageId];

  return Boolean(
    state &&
    (state.startsWith("withdrawn") ||
      state === "shared_by_link" ||
      state === "older_version_shared_by_link" ||
      (state !== "editors_only" &&
        publication.visibility[pageId] === "not_shown")),
  );
}

export function pageWarning(publication: PagePublication, pageId: string) {
  const state = publication.states[pageId];
  const visibility = publication.visibility[pageId];

  if (publication.status === "loading") {
    return "Checking whether visitors can see this page…";
  }

  if (
    !state ||
    visibility === "unchecked" ||
    publication.status === "unavailable"
  ) {
    return "We couldn’t check whether visitors can see this page.";
  }

  if (state === "shared_by_link" || state === "older_version_shared_by_link") {
    return "Visitors don’t see this page in the menu because it is shared by link. Publish it as listed before publishing this menu.";
  }

  if (state === "editors_only") {
    return "This page isn’t live, so visitors don’t see it in the menu. Publish the page first or publish it with this menu.";
  }

  if (state === "withdrawn") {
    return "This page isn’t live because it was taken offline, so visitors don’t see it in the menu. Publish the page again first or publish it with this menu.";
  }

  if (state === "withdrawn_automatically") {
    return "This page isn’t live because a person it names may no longer be published, so visitors don’t see it in the menu. Open the page to check that person before you publish it again.";
  }

  if (visibility === "not_shown") {
    return "Visitors can’t see this page right now, so it won’t appear in the menu. Check that its website has an active web address and that everyone the page names may be published.";
  }

  return visibility
    ? null
    : "We couldn’t check whether visitors can see this page.";
}
