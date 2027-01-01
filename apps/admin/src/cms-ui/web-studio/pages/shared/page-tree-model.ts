import { budgetLimit } from "@asym/lib/cms/capacity-profile";

import {
  hasReservedPagePrefix,
  isReservedPublicPageSlug,
} from "@asym/lib/cms/public-page";

import {
  buildPageAddressMap,
  isValidPublicPageAddress,
  pageAddressFromParts,
  parentPrefixFromPath,
} from "../../../../cms/page-address";

export type SitePageSummary = {
  id: string;
  title: string;
  untitled?: true;
  slug: string;
  family: string;
  parentPage: string | null;
  updatedAt: string;
  position?: number | null;
};

export type EligibleParentOption = {
  id: string;
  title: string;
  slug: string;
  address: string;
  depth: number;
};

export type IneligibleParentOption = {
  id: string;
  title: string;
  slug: string;
  address: string | null;
  reason: string;
};

const MAX_TREE_DEPTH = budgetLimit("page.addressParts");
const MAX_ADDRESS_LENGTH = budgetLimit("page.addressCharacters");

function normalizeId(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  const trimmed = value.trim().toLowerCase();

  return trimmed.length > 0 ? trimmed : null;
}

function childrenMapOf(
  pages: readonly SitePageSummary[],
): Map<string, SitePageSummary[]> {
  const map = new Map<string, SitePageSummary[]>();

  for (const page of pages) {
    const parentId = normalizeId(page.parentPage);

    if (parentId) {
      const group = map.get(parentId) ?? [];
      group.push(page);
      map.set(parentId, group);
    }
  }

  return map;
}

function descendantInfoOf(
  subjectId: string | null,
  pages: readonly SitePageSummary[],
) {
  const descendants = new Set<string>();

  if (!subjectId) {
    return { descendants, subtreeHeight: 1, maxSubtreePathLength: 1 };
  }

  const subject = pages.find((page) => normalizeId(page.id) === subjectId);
  const rootSlugLength = Math.max(1, subject?.slug.trim().length ?? 1);
  const childrenByParent = childrenMapOf(pages);
  const visited = new Set<string>([subjectId]);

  const queue: { id: string; level: number; pathLength: number }[] = [
    { id: subjectId, level: 1, pathLength: rootSlugLength },
  ];

  let maxLevel = 1;
  let maxPathLength = rootSlugLength;

  for (const current of queue) {
    if (current.level > maxLevel) {
      maxLevel = current.level;
    }

    if (current.pathLength > maxPathLength) {
      maxPathLength = current.pathLength;
    }

    const children = childrenByParent.get(current.id) ?? [];

    for (const child of children) {
      const childId = normalizeId(child.id);

      if (childId && !visited.has(childId)) {
        visited.add(childId);
        descendants.add(childId);
        const childSlugLength = Math.max(1, child.slug.trim().length);
        queue.push({
          id: childId,
          level: current.level + 1,
          pathLength: current.pathLength + 1 + childSlugLength,
        });
      }
    }
  }

  return {
    descendants,
    subtreeHeight: maxLevel,
    maxSubtreePathLength: maxPathLength,
  };
}

function depthOfAddress(address: string | null): number {
  if (!address || address === "/") {
    return 1;
  }

  return address.split("/").filter(Boolean).length;
}

export function matchesQuery(
  page: SitePageSummary,
  address: string | null,
  needle: string,
): boolean {
  if (!needle) {
    return true;
  }

  const haystacks = [page.title, page.slug, address ?? ""];

  return haystacks.some((value) => value.toLowerCase().includes(needle));
}

function ineligibilityReason({
  page,
  pageId,
  subjectId,
  descendants,
  subtreeHeight,
  maxSubtreePathLength,
  address,
}: {
  page: SitePageSummary;
  pageId: string;
  subjectId: string | null;
  descendants: ReadonlySet<string>;
  subtreeHeight: number;
  maxSubtreePathLength: number;
  address: string | null;
}): string | null {
  if (subjectId && pageId === subjectId) {
    return "A page can’t be placed below itself.";
  }

  if (descendants.has(pageId)) {
    return "This page is already below the page you’re moving.";
  }

  if (page.slug.trim() === "home" && !normalizeId(page.parentPage)) {
    return "The home page can’t have pages below it.";
  }

  if (page.family === "article") {
    return "Articles can’t have pages below them.";
  }

  if (page.family === "missionary") {
    return "Missionary pages can’t have pages below them.";
  }

  if (page.family === "project") {
    return "Fund pages can’t have pages below them.";
  }

  if (page.family !== "standard") {
    return "Only ordinary pages can have pages below them.";
  }

  if (!address) {
    return "This page doesn’t have a valid address yet.";
  }

  const below = `${address.slice(1)}/a`;

  if (isReservedPublicPageSlug(below) || hasReservedPagePrefix(below)) {
    return "Pages can’t be placed below this reserved address.";
  }

  if (!isValidPublicPageAddress(address)) {
    return "This page doesn’t have a valid address yet.";
  }

  const depth = depthOfAddress(address);

  if (depth + subtreeHeight > MAX_TREE_DEPTH) {
    return `This would go deeper than ${MAX_TREE_DEPTH} levels.`;
  }

  const parentLength = address.slice(1).length;

  if (parentLength + 1 + maxSubtreePathLength > MAX_ADDRESS_LENGTH) {
    return `This would make the web address longer than ${MAX_ADDRESS_LENGTH} characters.`;
  }

  return null;
}

export function evaluateParentChoices({
  pages,
  subjectId,
  search = "",
}: {
  pages: readonly SitePageSummary[];
  subjectId?: string | null;
  search?: string;
}) {
  const normalizedSubject = normalizeId(subjectId);
  const addresses = buildPageAddressMap(pages);
  const needle = search.trim().toLowerCase();

  const { descendants, subtreeHeight, maxSubtreePathLength } = descendantInfoOf(
    normalizedSubject,
    pages,
  );

  const eligible: EligibleParentOption[] = [];
  const ineligible: IneligibleParentOption[] = [];

  for (const page of pages) {
    const pageId = normalizeId(page.id);

    if (!pageId) {
      continue;
    }

    const address = addresses.get(pageId) ?? null;

    if (!matchesQuery(page, address, needle)) {
      continue;
    }

    const reason = ineligibilityReason({
      page,
      pageId,
      subjectId: normalizedSubject,
      descendants,
      subtreeHeight,
      maxSubtreePathLength,
      address,
    });

    if (reason) {
      ineligible.push({
        id: page.id,
        title: page.title.trim() || page.slug,
        slug: page.slug,
        address,
        reason,
      });
    } else if (address) {
      eligible.push({
        id: page.id,
        title: page.title.trim() || page.slug,
        slug: page.slug,
        address,
        depth: depthOfAddress(address),
      });
    }
  }

  eligible.sort(
    (left, right) =>
      left.address.localeCompare(right.address) ||
      left.title.localeCompare(right.title),
  );

  ineligible.sort(
    (left, right) =>
      (left.address ?? "").localeCompare(right.address ?? "") ||
      left.title.localeCompare(right.title),
  );

  return { eligible, ineligible };
}

export function describePageAddressChange({
  slug,
  parentPage,
  savedParentPage,
  pages,
  livePath,
  plannedPath,
  modified,
  parentPublicationStatus,
  parentLivePath,
  pagesLoading = false,
  pagesError = false,
}: {
  slug: string;
  parentPage: string | null;
  savedParentPage?: string | null;
  pages: readonly SitePageSummary[];
  livePath?: string | null;
  plannedPath?: string | null;
  modified?: boolean;
  parentPublicationStatus?: "idle" | "loading" | "ready" | "unavailable";
  parentLivePath?: string | null;
  pagesLoading?: boolean;
  pagesError?: boolean;
}) {
  const normalizedLive = livePath?.trim() || null;
  const normalizedPlanned = plannedPath?.trim() || null;
  const parentId = normalizeId(parentPage);
  const trimmedSlug = slug.trim();

  if (!trimmedSlug) {
    return {
      draftAddress: null,
      livePath: normalizedLive,
      afterPublishing: null,
      isChanging: false,
      parentNeedsPublishing: false,
      loading: false,
      unavailable: false,
      summaryText: normalizedLive
        ? `Live now: ${normalizedLive}`
        : "Enter an address part to see the web address.",
    };
  }

  let afterPublishing: string | null = null;
  let parentNeedsPublishing = false;

  if (parentId) {
    const parentChanged =
      savedParentPage !== undefined &&
      normalizeId(savedParentPage) !== parentId;

    if (!parentChanged && normalizedPlanned) {
      if (modified) {
        const plannedPrefix = parentPrefixFromPath(normalizedPlanned);

        if (parentPublicationStatus === "ready" && !parentLivePath) {
          const candidate = pageAddressFromParts(trimmedSlug, plannedPrefix);

          if (candidate === normalizedPlanned) {
            afterPublishing = normalizedPlanned;
          } else {
            parentNeedsPublishing = true;
          }
        } else {
          const effectivePrefix = parentLivePath ?? plannedPrefix;
          afterPublishing = pageAddressFromParts(trimmedSlug, effectivePrefix);
        }
      } else {
        afterPublishing = normalizedPlanned;
      }
    } else if (
      parentPublicationStatus === "loading" ||
      (parentPublicationStatus === undefined && pagesLoading)
    ) {
      return {
        draftAddress: null,
        livePath: normalizedLive,
        afterPublishing: null,
        isChanging: false,
        parentNeedsPublishing: false,
        loading: true,
        unavailable: false,
        summaryText: normalizedLive
          ? `Live now: ${normalizedLive}. Checking the full address…`
          : "Checking the full address…",
      };
    } else if (
      parentPublicationStatus === "unavailable" ||
      (parentPublicationStatus === undefined && pagesError)
    ) {
      return {
        draftAddress: null,
        livePath: normalizedLive,
        afterPublishing: null,
        isChanging: false,
        parentNeedsPublishing: false,
        loading: false,
        unavailable: true,
        summaryText: normalizedLive
          ? `Live now: ${normalizedLive}. Couldn’t check the full address.`
          : "Couldn’t check the full address.",
      };
    } else if (parentPublicationStatus === "ready") {
      if (parentLivePath) {
        afterPublishing = pageAddressFromParts(trimmedSlug, parentLivePath);
      } else {
        parentNeedsPublishing = true;
      }
    } else if (parentLivePath === undefined) {
      const addresses = buildPageAddressMap(pages);
      const parentAddress = addresses.get(parentId) ?? null;

      afterPublishing = parentAddress
        ? pageAddressFromParts(trimmedSlug, parentAddress)
        : null;
    } else if (parentLivePath) {
      afterPublishing = pageAddressFromParts(trimmedSlug, parentLivePath);
    } else {
      parentNeedsPublishing = true;
    }
  } else {
    afterPublishing = pageAddressFromParts(trimmedSlug);
  }

  if (parentNeedsPublishing) {
    const parentDoc = pages.find((page) => normalizeId(page.id) === parentId);
    const parentTitle = parentDoc?.title.trim() || parentDoc?.slug || null;
    const parentLabel = parentTitle ? `“${parentTitle}”` : "the parent page";

    return {
      draftAddress: null,
      livePath: normalizedLive,
      afterPublishing: null,
      isChanging: false,
      parentNeedsPublishing: true,
      loading: false,
      unavailable: false,
      summaryText: normalizedLive
        ? `Live now: ${normalizedLive}. Publish ${parentLabel} first to publish a new address.`
        : `Publish ${parentLabel} first to publish this page.`,
    };
  }

  const isChanging = Boolean(
    normalizedLive && afterPublishing && afterPublishing !== normalizedLive,
  );

  if (isChanging && normalizedLive && afterPublishing) {
    return {
      draftAddress: afterPublishing,
      livePath: normalizedLive,
      afterPublishing,
      isChanging: true,
      parentNeedsPublishing: false,
      loading: false,
      unavailable: false,
      summaryText: `Live now: ${normalizedLive}. After publishing: ${afterPublishing}.`,
    };
  }

  if (afterPublishing) {
    return {
      draftAddress: afterPublishing,
      livePath: normalizedLive,
      afterPublishing,
      isChanging: false,
      parentNeedsPublishing: false,
      loading: false,
      unavailable: false,
      summaryText: `Web address: ${afterPublishing}`,
    };
  }

  if (normalizedLive) {
    return {
      draftAddress: null,
      livePath: normalizedLive,
      afterPublishing: null,
      isChanging: false,
      parentNeedsPublishing: false,
      loading: false,
      unavailable: false,
      summaryText: `Live now: ${normalizedLive}`,
    };
  }

  return {
    draftAddress: null,
    livePath: null,
    afterPublishing: null,
    isChanging: false,
    parentNeedsPublishing: false,
    loading: false,
    unavailable: false,
    summaryText: parentId
      ? "Couldn’t check the full address."
      : "Enter an address part to see the web address.",
  };
}

export type PageTreeNode = SitePageSummary & {
  address: string | null;
  children: PageTreeNode[];
  depth: number;
};

function positionOf(
  page: SitePageSummary,
  positions: ReadonlyMap<string, number>,
): number {
  const id = normalizeId(page.id);
  const fromMap = id ? positions.get(id) : undefined;

  if (fromMap !== undefined) {
    return fromMap;
  }

  return page.position ?? Number.MAX_SAFE_INTEGER;
}

function isHomePage(page: SitePageSummary): boolean {
  return page.slug.trim() === "home" && !normalizeId(page.parentPage);
}

function compareSiblings(
  left: SitePageSummary,
  right: SitePageSummary,
  positions: ReadonlyMap<string, number>,
): number {
  const posDiff = positionOf(left, positions) - positionOf(right, positions);

  if (posDiff !== 0) {
    return posDiff;
  }

  const homeDiff = Number(isHomePage(right)) - Number(isHomePage(left));

  if (homeDiff !== 0) {
    return homeDiff;
  }

  return (
    left.title.localeCompare(right.title, "en") ||
    left.slug.localeCompare(right.slug, "en") ||
    left.id.localeCompare(right.id)
  );
}

export type SubmittedOrder = {
  parentId: string | null;
  pageId: string;
  ids: readonly string[];
};

export function orderMatches(
  sent: SubmittedOrder,
  pages: readonly SitePageSummary[],
  positions: ReadonlyMap<string, number>,
): boolean {
  const parent = normalizeId(sent.parentId);

  const siblings = new Map<string, SitePageSummary>();

  for (const page of pages) {
    if (normalizeId(page.parentPage) === parent) {
      siblings.set(page.id, page);
    }
  }

  if (!siblings.has(sent.pageId)) {
    return false;
  }

  let previous: SitePageSummary | undefined;

  for (const id of sent.ids) {
    const current = siblings.get(id);

    if (current) {
      if (previous && compareSiblings(previous, current, positions) > 0) {
        return false;
      }

      previous = current;
    }
  }

  return true;
}

export function buildPageTree(
  pages: readonly SitePageSummary[],
  positions: ReadonlyMap<string, number> = new Map(),
): PageTreeNode[] {
  const normalizedPositions = new Map<string, number>();

  for (const [id, position] of positions.entries()) {
    normalizedPositions.set(id.trim().toLowerCase(), position);
  }

  const addresses = buildPageAddressMap(pages);
  const byId = new Map<string, SitePageSummary>();

  for (const page of pages) {
    const id = normalizeId(page.id);

    if (id) {
      byId.set(id, page);
    }
  }

  const byParent = new Map<string | null, SitePageSummary[]>();

  for (const page of pages) {
    const rawParent = normalizeId(page.parentPage);
    const parentId = rawParent && byId.has(rawParent) ? rawParent : null;
    const group = byParent.get(parentId) ?? [];
    group.push(page);
    byParent.set(parentId, group);
  }

  const visited = new Set<string>();

  function buildLevel(parentId: string | null, depth: number): PageTreeNode[] {
    const siblings = [...(byParent.get(parentId) ?? [])].sort((left, right) =>
      compareSiblings(left, right, normalizedPositions),
    );

    const nodes: PageTreeNode[] = [];

    for (const page of siblings) {
      const id = normalizeId(page.id);

      if (!id || visited.has(id)) {
        continue;
      }

      visited.add(id);

      nodes.push({
        ...page,
        address: addresses.get(id) ?? null,
        depth,
        children: buildLevel(id, depth + 1),
      });
    }

    return nodes;
  }

  return buildLevel(null, 0);
}

export function searchPageTree(roots: readonly PageTreeNode[], query: string) {
  const needle = query.trim().toLowerCase();

  if (!needle) {
    return null;
  }

  const limit = budgetLimit("studio.listRows");
  const expanded = new Set<string>();
  const levels = new Map<string | null, readonly PageTreeNode[]>();
  const batches: { nodes: PageTreeNode[]; start: number; end: number }[] = [];
  const included = new Map<string, PageTreeNode>();
  let count = 0;

  function addMatch(path: PageTreeNode[]) {
    let batch = batches.at(-1);
    const additions = path.filter((node) => !included.has(node.id));

    if (!batch || included.size + additions.length > limit) {
      batch = { nodes: [], start: count + 1, end: count };
      batches.push(batch);
      included.clear();
    }

    let children = batch.nodes;

    for (const node of path) {
      let copy = included.get(node.id);

      if (!copy) {
        copy = { ...node, children: [] };
        included.set(node.id, copy);
        children.push(copy);
      }

      children = copy.children;
    }

    count += 1;
    batch.end = count;
  }

  function visit(nodes: readonly PageTreeNode[], ancestors: PageTreeNode[]) {
    levels.set(ancestors.at(-1)?.id ?? null, nodes);

    for (const node of nodes) {
      const path = [...ancestors, node];

      if (matchesQuery(node, node.address, needle)) {
        addMatch(path);
      }

      if (node.children.length) {
        expanded.add(node.id);
        visit(node.children, path);
      }
    }
  }

  visit(roots, []);

  return { batches, expanded, levels, count };
}

export type SiblingMove =
  | "up"
  | "down"
  | {
      placement: "before" | "after";
      sibling: PageTreeNode;
    };

export function moveSibling(
  siblingIds: readonly string[],
  pageId: string,
  move: SiblingMove,
): string[] | null {
  const index = siblingIds.indexOf(pageId);

  if (index === -1) {
    return null;
  }

  const order = [...siblingIds];
  order.splice(index, 1);
  let destination: number;

  if (move === "up" || move === "down") {
    destination = move === "up" ? index - 1 : index + 1;
  } else {
    const anchor = order.indexOf(move.sibling.id);

    if (anchor === -1) {
      return null;
    }

    destination = move.placement === "before" ? anchor : anchor + 1;
  }

  if (destination < 0 || destination > order.length || destination === index) {
    return null;
  }

  order.splice(destination, 0, pageId);

  return order;
}
