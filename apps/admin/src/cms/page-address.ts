import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import {
  hasReservedPagePrefix,
  isReservedPublicPageSlug,
} from "@asym/lib/cms/public-page";

import { isNumber, isString } from "../../lib/value-guards";

import type { JsonBodyObject, JsonBodyValue } from "../../lib/value-guards";

export type PageAddressNode = {
  id?: string | number | null;
  slug?: string | null;
  parentPage?: string | number | PageAddressNode | null;
  title?: string | null;
};

export type PageTrailItem = {
  id: string;
  title: string;
  path: string;
};

const MAX_DEPTH = budgetLimit("page.addressParts");
const MAX_SEGMENT_LENGTH = budgetLimit("page.addressPartCharacters");
const MAX_ADDRESS_LENGTH = budgetLimit("page.addressCharacters");
const VALID_SEGMENT_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isPageAddressRecord(
  value: JsonBodyValue | PageAddressNode | undefined,
): value is PageAddressNode | JsonBodyObject {
  return value !== null && value !== undefined && typeof value === "object";
}

function readNodeId(
  value: JsonBodyValue | PageAddressNode | undefined,
): string | null {
  if (isString(value) && value.trim().length > 0) {
    return value.trim().toLowerCase();
  }

  if (isNumber(value)) {
    return String(value);
  }

  if (isPageAddressRecord(value)) {
    return readNodeId(value.id);
  }

  return null;
}

function encodeParts(raw: string): string {
  return raw
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function normalizeParentPrefix(
  parentPath: string | null | undefined,
): { ok: true; prefix: string } | { ok: false } {
  if (!parentPath) {
    return { ok: true, prefix: "" };
  }

  const trimmed = parentPath.trim();

  if (!trimmed) {
    return { ok: true, prefix: "" };
  }

  if (trimmed === "/") {
    return { ok: false };
  }

  const stripped = trimmed.replaceAll(/^\/+|\/+$/g, "");

  if (!stripped) {
    return { ok: false };
  }

  return { ok: true, prefix: encodeParts(stripped) };
}

export function parentPrefixFromPath(
  path: string | null | undefined,
): string | null {
  const trimmed = path?.trim();

  if (!trimmed || !trimmed.startsWith("/")) {
    return null;
  }

  const lastSlash = trimmed.lastIndexOf("/");

  return lastSlash > 0 ? trimmed.slice(0, lastSlash) : "";
}

export function pageAddressFromParts(
  slug: string,
  parentPath?: string | null,
): string | null {
  const trimmed = slug.trim();

  if (!trimmed) {
    return null;
  }

  const parent = normalizeParentPrefix(parentPath);

  if (!parent.ok) {
    return null;
  }

  if (!parent.prefix && trimmed === "home") {
    return "/";
  }

  const encoded = encodeParts(trimmed);

  if (!encoded) {
    return null;
  }

  return parent.prefix ? `/${parent.prefix}/${encoded}` : `/${encoded}`;
}

function nodeLookupOf(
  pagesById?: ReadonlyMap<string, PageAddressNode>,
): ReadonlyMap<string, PageAddressNode> | null {
  if (!pagesById) {
    return null;
  }

  const normalized = new Map<string, PageAddressNode>();

  for (const [key, value] of pagesById.entries()) {
    normalized.set(key.toLowerCase(), value);
  }

  return normalized;
}

function readNodeSlug(node: PageAddressNode | JsonBodyObject): string | null {
  const raw = node.slug;

  return isString(raw) && raw.trim().length > 0 ? raw.trim() : null;
}

function readParentValue(
  node: PageAddressNode | JsonBodyObject,
): JsonBodyValue | PageAddressNode | undefined {
  return node.parentPage;
}

function resolveAncestorChainWithLookup(
  page: PageAddressNode | JsonBodyObject | undefined,
  lookup: ReadonlyMap<string, PageAddressNode> | null,
): {
  slug: string;
  ancestors: { id: string; title: string; slug: string }[];
} | null {
  if (!isPageAddressRecord(page)) {
    return null;
  }

  const ownSlug = readNodeSlug(page);

  if (!ownSlug) {
    return null;
  }

  const visited = new Set<string>();
  const ownId = readNodeId(page.id);

  if (ownId) {
    visited.add(ownId);
  }

  const ancestors: { id: string; title: string; slug: string }[] = [];
  let parentRef = readParentValue(page);

  while (parentRef !== null && parentRef !== undefined && parentRef !== "") {
    if (ancestors.length >= MAX_DEPTH) {
      return null;
    }

    let parentNode: PageAddressNode | JsonBodyObject | undefined;
    const parentId = readNodeId(parentRef);

    if (parentId && visited.has(parentId)) {
      return null;
    }

    if (isPageAddressRecord(parentRef) && readNodeSlug(parentRef) !== null) {
      parentNode = parentRef;
    } else if (parentId && lookup) {
      parentNode = lookup.get(parentId);
    }

    if (!parentNode) {
      return null;
    }

    const parentSlug = readNodeSlug(parentNode);

    if (!parentSlug || parentSlug === "home") {
      return null;
    }

    const resolvedId = readNodeId(parentNode.id) ?? parentId ?? "";

    if (resolvedId) {
      if (visited.has(resolvedId)) {
        return null;
      }

      visited.add(resolvedId);
    }

    const rawTitle = parentNode.title;

    ancestors.unshift({
      id: resolvedId,
      title:
        isString(rawTitle) && rawTitle.trim() ? rawTitle.trim() : parentSlug,
      slug: parentSlug,
    });

    parentRef = readParentValue(parentNode);
  }

  return { slug: ownSlug, ancestors };
}

function resolveAncestorChain(
  page: PageAddressNode | JsonBodyObject | undefined,
  pagesById?: ReadonlyMap<string, PageAddressNode>,
): {
  slug: string;
  ancestors: { id: string; title: string; slug: string }[];
} | null {
  return resolveAncestorChainWithLookup(page, nodeLookupOf(pagesById));
}

function addressFromChain(
  chain: {
    slug: string;
    ancestors: { id: string; title: string; slug: string }[];
  } | null,
): string | null {
  if (!chain) {
    return null;
  }

  if (chain.ancestors.length === 0) {
    return pageAddressFromParts(chain.slug);
  }

  const parentPath = `/${chain.ancestors.map((item) => encodeParts(item.slug)).join("/")}`;

  return pageAddressFromParts(chain.slug, parentPath);
}

export function resolvePageAddress(
  page: PageAddressNode | JsonBodyObject | undefined,
  pagesById?: ReadonlyMap<string, PageAddressNode>,
): string | null {
  return addressFromChain(resolveAncestorChain(page, pagesById));
}

export function buildPageAddressMap(
  pages: readonly PageAddressNode[],
): Map<string, string> {
  const byId = new Map<string, PageAddressNode>();

  for (const page of pages) {
    const id = readNodeId(page.id);

    if (id) {
      byId.set(id, page);
    }
  }

  const addresses = new Map<string, string>();

  for (const [id, page] of byId.entries()) {
    const address = addressFromChain(
      resolveAncestorChainWithLookup(page, byId),
    );

    if (address !== null) {
      addresses.set(id, address);
    }
  }

  return addresses;
}

export function resolvePageTrail(
  page: PageAddressNode | JsonBodyObject | undefined,
  pagesById?: ReadonlyMap<string, PageAddressNode>,
): PageTrailItem[] {
  const chain = resolveAncestorChain(page, pagesById);

  if (!chain || chain.ancestors.length === 0) {
    return [];
  }

  const trail: PageTrailItem[] = [];
  let currentPath = "";

  for (const ancestor of chain.ancestors) {
    const segment = encodeParts(ancestor.slug);
    currentPath = `${currentPath}/${segment}`;
    trail.push({
      id: ancestor.id,
      title: ancestor.title,
      path: currentPath,
    });
  }

  return trail;
}

export function isValidPublicPageAddress(path: string): boolean {
  if (path === "/") {
    return true;
  }

  if (!path.startsWith("/") || path.length < 2) {
    return false;
  }

  const raw = path.slice(1).toLowerCase();

  if (raw.length > MAX_ADDRESS_LENGTH) {
    return false;
  }

  const parts = raw.split("/");

  if (parts.length > MAX_DEPTH) {
    return false;
  }

  if (
    parts.some(
      (part) =>
        part.length === 0 ||
        part.length > MAX_SEGMENT_LENGTH ||
        !VALID_SEGMENT_RE.test(part),
    )
  ) {
    return false;
  }

  return !isReservedPublicPageSlug(raw) && !hasReservedPagePrefix(raw);
}
