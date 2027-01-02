"use client";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { Input } from "@asym/ui/components/shadcn/input";
import { Item } from "@asym/ui/components/shadcn/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { focusIsLost, focusOn, useLoadRetry } from "@asym/ui/hooks";
import { cn } from "@asym/ui/lib/utils";
import { useConfig } from "@payloadcms/ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FolderInput,
  MoreHorizontal,
} from "lucide-react";
import { formatAdminURL } from "payload/shared";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { z } from "zod";

import { runDetached } from "../../../../../lib/detached";
import { pageAddressFromParts } from "../../../../cms/page-address";
import {
  PAGE_PUBLICATION_QUERY_KEY,
  PagePublicationBadge,
  PagePublicationContext,
  usePagePublication,
} from "../../collections/shared/list-workspace/page-publication";
import { Link } from "../../routing";
import { useStudioSites } from "../../sites/studio-sites";
import {
  buildPageTree,
  orderMatches,
  searchPageTree,
  moveSibling,
} from "../shared/page-tree-model";
import { useSitePageOrders, useSitePages } from "../shared/use-site-pages";
import { MovePageDialog } from "./MovePageDialog";
import { PagePositionDialog } from "./PagePositionDialog";

import type { MovePageResult } from "./MovePageDialog";
import type {
  PageTreeNode,
  SiblingMove,
  SitePageSummary,
  SubmittedOrder,
} from "../shared/page-tree-model";
import type { ComponentProps, ReactElement, ReactNode, RefObject } from "react";

type StructureLinkProps = Omit<ComponentProps<"a">, "href"> & { href: string };

type StructureLinkRenderer = (props: StructureLinkProps) => ReactElement;

function defaultLinkRenderer({ href, children, ...props }: StructureLinkProps) {
  return (
    <a href={href} {...props}>
      {children}
    </a>
  );
}

const LEVEL_PAGE_SIZE = budgetLimit("studio.listRows");
const EMPTY_NODES: readonly PageTreeNode[] = [];
const EMPTY_PAGES: readonly SitePageSummary[] = [];
const EMPTY_POSITIONS: ReadonlyMap<string, number> = new Map();

const reorderResponseSchema = z.object({
  positions: z.record(z.string(), z.number()).optional(),
  error: z.string().optional(),
});

function canMoveNode(node: PageTreeNode): boolean {
  const isHome = node.slug.trim() === "home" && node.parentPage === null;

  return !isHome && (node.family === "standard" || node.family === "article");
}

function defaultExpandedIds(nodes: readonly PageTreeNode[]): Set<string> {
  const expanded = new Set<string>();

  for (const node of nodes) {
    if (node.children.length > 0) {
      expanded.add(node.id);
    }
  }

  return expanded;
}

function clampLevelPage(rawPage: number, nodeCount: number): number {
  const totalPages = Math.max(1, Math.ceil(nodeCount / LEVEL_PAGE_SIZE));

  return Math.min(Math.max(0, rawPage), totalPages - 1);
}

function collectVisiblePages(
  nodes: readonly PageTreeNode[],
  expanded: ReadonlySet<string>,
  levelPages: ReadonlyMap<string, number>,
  parentKey: string,
): PageTreeNode[] {
  const pageIndex = clampLevelPage(
    levelPages.get(parentKey) ?? 0,
    nodes.length,
  );

  const start = pageIndex * LEVEL_PAGE_SIZE;
  const slice = nodes.slice(start, start + LEVEL_PAGE_SIZE);
  const visible: PageTreeNode[] = [];

  for (const node of slice) {
    visible.push(node);

    if (node.children.length > 0 && expanded.has(node.id)) {
      visible.push(
        ...collectVisiblePages(node.children, expanded, levelPages, node.id),
      );
    }
  }

  return visible;
}

function locateNodeInTree(
  nodes: readonly PageTreeNode[],
  targetId: string,
  parentKey = "__root__",
  ancestors: readonly string[] = [],
  pagesByLevel: readonly [string, number][] = [],
): {
  ancestorIds: string[];
  levelPageEntries: [string, number][];
} | null {
  const needle = targetId.trim().toLowerCase();

  for (const [index, node] of nodes.entries()) {
    const pageIndex = Math.floor(index / LEVEL_PAGE_SIZE);

    const nextLevels: [string, number][] = [
      ...pagesByLevel,
      [parentKey, pageIndex],
    ];

    if (node.id.trim().toLowerCase() === needle) {
      return {
        ancestorIds: [...ancestors],
        levelPageEntries: nextLevels,
      };
    }

    if (node.children.length > 0) {
      const found = locateNodeInTree(
        node.children,
        targetId,
        node.id,
        [...ancestors, node.id],
        nextLevels,
      );

      if (found) {
        return found;
      }
    }
  }

  return null;
}

function levelNavLabel(direction: "Previous" | "Next", count: number): string {
  if (count <= 0) {
    return direction;
  }

  return count === 1 ? `${direction} 1 page` : `${direction} ${count} pages`;
}

function pageRange(start: number, end: number, count: number) {
  return `Showing ${start}–${end} of ${count} pages`;
}

function turnPage(
  first: RefObject<HTMLAnchorElement | null>,
  change: () => void,
) {
  flushSync(change);
  focusOn(first.current);
}

type StructureLevelProps = {
  firstLink?: RefObject<HTMLAnchorElement | null>;
  levels?: ReadonlyMap<string | null, readonly PageTreeNode[]>;
  nodes: readonly PageTreeNode[];
  parentId: string | null;
  parentTitle?: string | null;
  listId?: string;
  depth: number;
  expanded: ReadonlySet<string>;
  levelPages: ReadonlyMap<string, number>;
  reordering: boolean;
  onToggleExpand: (pageId: string) => void;
  onChangeLevelPage: (
    parentKey: string,
    nextPage: number,
    message: string,
  ) => void;
  onMovePage: (page: PageTreeNode, trigger: HTMLElement | null) => void;
  onReorder: (
    parentId: string | null,
    siblingIds: readonly string[],
    page: PageTreeNode,
    direction: SiblingMove,
  ) => void;
  renderLink: StructureLinkRenderer;
};

const CheckStructureFocus = createContext<(() => void) | null>(null);

function StructureLevel({
  firstLink: rootLink,
  levels,
  nodes,
  parentId,
  parentTitle = null,
  listId,
  depth,
  expanded,
  levelPages,
  reordering,
  onToggleExpand,
  onChangeLevelPage,
  onMovePage,
  onReorder,
  renderLink,
}: StructureLevelProps) {
  const [position, setPosition] = useState<{
    page: PageTreeNode;
    placement: "before" | "after";
  } | null>(null);

  const checkFocus = useContext(CheckStructureFocus);
  const localLink = useRef<HTMLAnchorElement>(null);
  const firstLink = rootLink ?? localLink;

  const publication = useContext(PagePublicationContext);
  const parentKey = parentId ?? "__root__";
  const currentPage = levelPages.get(parentKey) ?? 0;
  const totalPages = Math.max(1, Math.ceil(nodes.length / LEVEL_PAGE_SIZE));
  const safePage = clampLevelPage(currentPage, nodes.length);
  const start = safePage * LEVEL_PAGE_SIZE;
  const end = Math.min(nodes.length, start + LEVEL_PAGE_SIZE);
  const slice = nodes.slice(start, end);
  const siblings = levels?.get(parentId) ?? nodes;
  const siblingIds = siblings.map((node) => node.id);

  function closePosition() {
    setPosition(null);
    checkFocus?.();
  }

  function changePage(next: number) {
    const offset = next * LEVEL_PAGE_SIZE;

    const range = pageRange(
      offset + 1,
      Math.min(offset + LEVEL_PAGE_SIZE, nodes.length),
      nodes.length,
    );

    const message = parentTitle
      ? `Pages below ${parentTitle}. ${range}`
      : range;

    turnPage(firstLink, () => onChangeLevelPage(parentKey, next, message));
  }

  const prevCount = Math.min(LEVEL_PAGE_SIZE, start);
  const nextCount = Math.min(LEVEL_PAGE_SIZE, nodes.length - end);

  return (
    <div
      data-level=""
      className={cn(depth > 0 && "mt-1 border-l pl-3 sm:pl-5")}
    >
      <ul id={listId} className="m-0 flex list-none flex-col gap-1 p-0">
        {slice.map((node) => {
          const hasChildren = node.children.length > 0;
          const isExpanded = hasChildren && expanded.has(node.id);
          const childrenListId = `page-tree-children-${node.id}`;
          const isFirst = node.id === siblingIds.at(0);
          const isLast = node.id === siblingIds.at(-1);
          const movable = canMoveNode(node);

          return (
            <li key={node.id} data-page-id={node.id} className="min-w-0">
              <Item variant="outline" size="sm" render={<div />}>
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {hasChildren ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-expanded={isExpanded}
                      aria-controls={childrenListId}
                      aria-label={`${isExpanded ? "Collapse" : "Expand"} pages below ${node.title}`}
                      onClick={() => onToggleExpand(node.id)}
                    >
                      {isExpanded ? (
                        <ChevronDown aria-hidden="true" className="size-4" />
                      ) : (
                        <ChevronRight aria-hidden="true" className="size-4" />
                      )}
                    </Button>
                  ) : (
                    <span
                      aria-hidden="true"
                      className="inline-block size-8 shrink-0"
                    />
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    {renderLink({
                      ref: node === slice[0] ? firstLink : undefined,
                      href: `/web-studio/collections/pages/${encodeURIComponent(node.id)}`,
                      className:
                        "text-sm font-medium text-foreground underline-offset-4 wrap-anywhere hover:underline",
                      children: node.title,
                    })}
                    {(() => {
                      const nodeId = node.id.toLowerCase();

                      const nodeParentId =
                        node.parentPage?.trim().toLowerCase() ?? null;

                      const livePath = publication?.paths?.[nodeId] ?? null;

                      const parentLivePath = nodeParentId
                        ? (publication?.paths?.[nodeParentId] ?? null)
                        : null;

                      const parentLabel = parentTitle
                        ? `“${parentTitle}”`
                        : "parent page";

                      if (livePath) {
                        let planned: string | null = null;
                        let parentNeedsPublishing = false;

                        if (!nodeParentId) {
                          planned = pageAddressFromParts(node.slug, null);
                        } else if (parentLivePath) {
                          planned = pageAddressFromParts(
                            node.slug,
                            parentLivePath,
                          );
                        } else if (publication?.status === "ready") {
                          const state = publication.states[nodeId];

                          const hasNewerDraft =
                            state === "older_version_public" ||
                            state === "older_version_shared_by_link";

                          if (
                            hasNewerDraft ||
                            livePath.slice(livePath.lastIndexOf("/") + 1) !==
                              node.slug
                          ) {
                            parentNeedsPublishing = true;
                          }
                        }

                        return (
                          <>
                            <span className="text-xs text-muted-foreground wrap-anywhere">
                              {livePath}
                            </span>
                            {planned && planned !== livePath ? (
                              <span className="text-xs text-muted-foreground wrap-anywhere">
                                After publishing: {planned}
                              </span>
                            ) : null}
                            {parentNeedsPublishing ? (
                              <span className="text-xs text-muted-foreground wrap-anywhere">
                                Publish {parentLabel} first
                              </span>
                            ) : null}
                          </>
                        );
                      }

                      if (publication && nodeParentId) {
                        if (
                          publication.status === "loading" &&
                          !(nodeParentId in publication.states)
                        ) {
                          return (
                            <span className="text-xs text-muted-foreground">
                              Checking address…
                            </span>
                          );
                        }

                        if (publication.status === "unavailable") {
                          return (
                            <span className="text-xs text-muted-foreground">
                              Address unavailable
                            </span>
                          );
                        }

                        if (parentLivePath) {
                          return (
                            <span className="text-xs text-muted-foreground wrap-anywhere">
                              {pageAddressFromParts(node.slug, parentLivePath)}
                            </span>
                          );
                        }

                        if (publication.status === "ready") {
                          return (
                            <span className="text-xs text-muted-foreground wrap-anywhere">
                              Publish {parentLabel} first
                            </span>
                          );
                        }
                      }

                      const fallbackAddress = nodeParentId
                        ? node.address
                        : (node.address ?? pageAddressFromParts(node.slug));

                      return fallbackAddress ? (
                        <span className="text-xs text-muted-foreground wrap-anywhere">
                          {fallbackAddress}
                        </span>
                      ) : null;
                    })()}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <PagePublicationBadge id={node.id} />
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          id={`page-actions-${node.id}`}
                          aria-label={`Actions for ${node.title}`}
                        >
                          <MoreHorizontal
                            aria-hidden="true"
                            className="size-4"
                          />
                        </Button>
                      }
                    />
                    <DropdownMenuContent data-page-id={node.id} align="end">
                      <DropdownMenuGroup>
                        {movable ? (
                          <DropdownMenuItem
                            onClick={() =>
                              onMovePage(
                                node,
                                document.activeElement instanceof HTMLElement
                                  ? document.activeElement
                                  : null,
                              )
                            }
                          >
                            <FolderInput
                              aria-hidden="true"
                              className="size-4"
                            />
                            Move page…
                          </DropdownMenuItem>
                        ) : null}
                        <DropdownMenuItem
                          disabled={isFirst || reordering}
                          onClick={() =>
                            onReorder(parentId, siblingIds, node, "up")
                          }
                        >
                          <ArrowUp aria-hidden="true" className="size-4" />
                          Move up
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={isLast || reordering}
                          onClick={() =>
                            onReorder(parentId, siblingIds, node, "down")
                          }
                        >
                          <ArrowDown aria-hidden="true" className="size-4" />
                          Move down
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={siblings.length < 2 || reordering}
                          onClick={() =>
                            setPosition({ page: node, placement: "before" })
                          }
                        >
                          Move before…
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={siblings.length < 2 || reordering}
                          onClick={() =>
                            setPosition({ page: node, placement: "after" })
                          }
                        >
                          Move after…
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          render={({ children, ...itemProps }) =>
                            renderLink({
                              ...itemProps,
                              href: `/web-studio/collections/pages/${encodeURIComponent(node.id)}`,
                              children,
                            })
                          }
                        >
                          <ExternalLink aria-hidden="true" className="size-4" />
                          Open
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </Item>
              {hasChildren && isExpanded ? (
                <StructureLevel
                  levels={levels}
                  nodes={node.children}
                  parentId={node.id}
                  parentTitle={node.title}
                  listId={childrenListId}
                  depth={depth + 1}
                  expanded={expanded}
                  levelPages={levelPages}
                  reordering={reordering}
                  onToggleExpand={onToggleExpand}
                  onChangeLevelPage={onChangeLevelPage}
                  onMovePage={onMovePage}
                  onReorder={onReorder}
                  renderLink={renderLink}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
      {position ? (
        <PagePositionDialog
          {...position}
          siblings={siblings}
          disabled={reordering}
          onClose={closePosition}
          onChoose={(sibling) => {
            closePosition();
            onReorder(parentId, siblingIds, position.page, {
              placement: position.placement,
              sibling,
            });
          }}
        />
      ) : null}
      {nodes.length > LEVEL_PAGE_SIZE ? (
        <div
          data-pager=""
          className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted-foreground"
        >
          <span>{pageRange(start + 1, end, nodes.length)}</span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={safePage === 0}
              focusableWhenDisabled
              onClick={() => changePage(safePage - 1)}
            >
              {levelNavLabel("Previous", prevCount)}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={safePage >= totalPages - 1}
              focusableWhenDisabled
              onClick={() => changePage(safePage + 1)}
            >
              {levelNavLabel("Next", nextCount)}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function StructureNotice({
  children,
  loading = false,
}: {
  children: string;
  loading?: boolean;
}) {
  return (
    <Card>
      <CardContent>
        <div
          role={loading ? "status" : undefined}
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          {loading ? <Spinner /> : null}
          {children}
        </div>
      </CardContent>
    </Card>
  );
}

type TreeLayout = {
  expanded?: ReadonlySet<string>;
  levels: ReadonlyMap<string, number>;
};

const INITIAL_LAYOUT: TreeLayout = { levels: EMPTY_POSITIONS };

export type PageStructureListProps = {
  initialLayout?: TreeLayout;
  onLayoutChange?: (layout: TreeLayout) => void;
  pages: readonly SitePageSummary[];
  positions: ReadonlyMap<string, number>;
  reveal?: { pageId: string };
  onNavigate?: () => void;
  reordering?: boolean;
  onMovePage: (page: PageTreeNode, trigger: HTMLElement | null) => void;
  onReorder: (
    parentId: string | null,
    siblingIds: readonly string[],
    page: PageTreeNode,
    direction: SiblingMove,
  ) => void;
  renderLink?: StructureLinkRenderer;
  onVisibleChange?: (visible: readonly PageTreeNode[]) => void;
};

export function PageStructureList({
  pages,
  positions,
  initialLayout = INITIAL_LAYOUT,
  onLayoutChange,
  reveal,
  onNavigate,
  reordering = false,
  onMovePage,
  onReorder,
  renderLink = defaultLinkRenderer,
  onVisibleChange,
}: PageStructureListProps) {
  const roots = useMemo(
    () => buildPageTree(pages, positions),
    [pages, positions],
  );

  const [layout, setLayout] = useState(initialLayout);

  useEffect(() => {
    onLayoutChange?.(layout);
  }, [layout, onLayoutChange]);

  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const announce = useStatusAnnouncer();
  const result = useMemo(() => searchPageTree(roots, query), [roots, query]);
  const [searchPage, setSearchPage] = useState(0);
  const firstResult = useRef<HTMLAnchorElement>(null);
  const [levelStatus, setLevelStatus] = useState<{ message: string }>();

  function changeSearchPage(next: number) {
    onNavigate?.();
    turnPage(firstResult, () => setSearchPage(next));
  }

  const [searchExpanded, setSearchExpanded] = useState<Set<string> | null>(
    null,
  );

  useEffect(() => {
    if (input === query) {
      return () => undefined;
    }

    const timer = window.setTimeout(() => {
      setQuery(input);
      setSearchExpanded(null);
      setSearchPage(0);
    }, 200);

    return () => window.clearTimeout(timer);
  }, [input, query]);

  const levelPages = result ? EMPTY_POSITIONS : layout.levels;

  const index = Math.min(
    searchPage,
    Math.max(0, (result?.batches.length ?? 0) - 1),
  );

  const batch = result?.batches[index];
  const nodes = result ? (batch?.nodes ?? EMPTY_NODES) : roots;
  const count = result?.count ?? 0;

  const summary =
    count === 0
      ? "No matching titles or draft addresses"
      : `${count} ${count === 1 ? "page" : "pages"} found`;

  const range =
    batch && result.batches.length > 1
      ? pageRange(batch.start, batch.end, count)
      : "";

  const searchStatus = result ? range || summary : "";

  useEffect(() => {
    const controller = new AbortController();
    announce(searchStatus || levelStatus?.message || "", controller.signal);

    return () => controller.abort();
  }, [announce, levelStatus, searchStatus]);

  function changeQuery(value: string) {
    onNavigate?.();
    setLevelStatus(undefined);
    setInput(value);

    if (!value) {
      setQuery("");
    }
  }

  const expanded = useMemo(
    () =>
      result
        ? (searchExpanded ?? result.expanded)
        : (layout.expanded ?? defaultExpandedIds(roots)),
    [layout.expanded, roots, result, searchExpanded],
  );

  const visible = useMemo(
    () => collectVisiblePages(nodes, expanded, levelPages, "__root__"),
    [expanded, levelPages, nodes],
  );

  const [handled, setHandled] = useState(reveal);

  if (reveal && reveal !== handled) {
    const { pageId } = reveal;
    const location = locateNodeInTree(nodes, pageId);

    if (!location && result && locateNodeInTree(roots, pageId)) {
      const target = result.batches.findIndex((part) =>
        locateNodeInTree(part.nodes, pageId),
      );

      if (target === -1) {
        setInput("");
        setQuery("");
      } else {
        setSearchPage(target);
      }
    } else {
      setHandled(reveal);

      if (location) {
        const next = new Set([...expanded, ...location.ancestorIds]);

        if (result) {
          setSearchExpanded(next);
        } else {
          setLayout({
            expanded: next,
            levels: new Map([...levelPages, ...location.levelPageEntries]),
          });
        }
      }
    }
  }

  useEffect(() => {
    onVisibleChange?.(visible);
  }, [onVisibleChange, visible]);

  function toggleExpand(pageId: string) {
    onNavigate?.();
    const next = new Set(expanded);

    if (next.has(pageId)) {
      next.delete(pageId);
    } else {
      next.add(pageId);
    }

    if (result) {
      setSearchExpanded(next);
    } else {
      setLayout({ ...layout, expanded: next });
    }
  }

  function changeLevelPage(
    parentKey: string,
    nextPage: number,
    message: string,
  ) {
    onNavigate?.();
    setLevelStatus({ message });

    setLayout({
      ...layout,
      levels: new Map(levelPages).set(parentKey, nextPage),
    });
  }

  if (roots.length === 0) {
    return <StructureNotice>No pages on this website yet.</StructureNotice>;
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full max-w-sm">
          <Input
            ref={searchInput}
            type="search"
            aria-label="Search page structure"
            placeholder="Search by title or draft address"
            aria-description="Search by title or draft address"
            value={input}
            onChange={(event) => changeQuery(event.target.value)}
          />
        </div>
        {input ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              changeQuery("");
              searchInput.current?.focus();
            }}
          >
            Clear search
          </Button>
        ) : null}
        {result ? (
          <span className="text-sm text-muted-foreground">{summary}</span>
        ) : null}
      </div>
      <StructureLevel
        firstLink={firstResult}
        levels={result?.levels}
        nodes={nodes}
        parentId={null}
        depth={0}
        expanded={expanded}
        levelPages={levelPages}
        reordering={reordering}
        onToggleExpand={toggleExpand}
        onChangeLevelPage={changeLevelPage}
        onMovePage={onMovePage}
        onReorder={onReorder}
        renderLink={renderLink}
      />
      {range && batch ? (
        <div
          data-pager=""
          className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
        >
          <span>{range}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!index}
            focusableWhenDisabled
            onClick={() => changeSearchPage(index - 1)}
          >
            Previous results
          </Button>
          {batch.end < count ? (
            <span>{count - batch.end} remaining</span>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={batch.end >= count}
            focusableWhenDisabled
            onClick={() => changeSearchPage(index + 1)}
          >
            Next results
          </Button>
        </div>
      ) : null}
    </>
  );
}

function actions(pageId: string) {
  return document.querySelector<HTMLButtonElement>(
    `#page-actions-${CSS.escape(pageId)}`,
  );
}

function keyboardPlace(target: HTMLElement, dialogPageId?: string) {
  const owner = target.closest<HTMLElement>("[data-page-id], [data-pager]");
  const pageId = owner?.dataset.pageId ?? dialogPageId;
  const trigger = pageId ? actions(pageId) : null;
  const levels: { list: Element; index: number }[] = [];
  let row = trigger?.closest("li");

  if (owner?.hasAttribute("data-pager")) {
    const level = owner.closest("[data-level]") ?? owner.previousElementSibling;
    const list = level?.querySelector("ul");

    if (list) {
      levels.push({ list, index: 0 });
      row = list.parentElement?.closest("li");
    }
  }

  while (row?.parentElement) {
    const list = row.parentElement;
    levels.push({ list, index: [...list.children].indexOf(row) });
    row = list.parentElement?.closest("li");
  }

  return {
    pageId,
    trigger,
    dialog: target.closest<HTMLElement>('[role="dialog"]'),
    returnId:
      target.closest<HTMLElement>("[data-return-page]")?.dataset.returnPage,
    levels,
  };
}

function replacement({ levels }: ReturnType<typeof keyboardPlace>) {
  for (const { list, index } of levels) {
    if (list.isConnected && list.children.length) {
      return list.children[
        Math.min(index, list.children.length - 1)
      ]?.querySelector("a");
    }
  }

  return null;
}

type OrderConfirmation = {
  message: string;
  visit: AbortSignal | undefined;
  finish: () => void;
};

type SiteNotices = {
  pendingOrder?: (SubmittedOrder & { confirmation: OrderConfirmation }) | null;
  moveNotice?: MovePageResult | null;
  reorderError?: { message: string; readAt?: number } | null;
};

export function PageStructureWorkspace() {
  const {
    config: {
      routes: { api },
    },
  } = useConfig();

  const queryClient = useQueryClient();
  const announce = useStatusAnnouncer();
  const sites = useStudioSites();
  const siteSelectId = useId();
  const [chosenSiteId, setChosenSiteId] = useState("");
  const [movingPage, setMovingPage] = useState<SitePageSummary | null>(null);
  const [moveChosenParent, setMoveChosenParent] = useState<string | null>(null);

  const [notices, setNotices] = useState<Map<string, SiteNotices>>(
    () => new Map(),
  );

  const [reordering, setReordering] = useState(false);
  const [confirmation, setConfirmation] = useState<OrderConfirmation>();
  const [visibleNodes, setVisibleNodes] = useState<readonly PageTreeNode[]>([]);

  const [layout, setLayout] = useState(INITIAL_LAYOUT);
  const [reveal, setReveal] = useState<{ pageId: string }>();
  const place = useRef<ReturnType<typeof keyboardPlace> | null>(null);

  const lastChange = useRef<{ pageId: string; kind: "move" | "order" } | null>(
    null,
  );

  const loadErrorRef = useRef<HTMLDivElement>(null);
  const reorderErrorRef = useRef<HTMLDivElement>(null);
  const structureRef = useRef<HTMLDivElement>(null);
  const moveNoticeRef = useRef<HTMLDivElement>(null);

  const siteList = sites.data ?? [];

  const activeSiteId =
    (siteList.some((site) => site.id === chosenSiteId) ? chosenSiteId : "") ||
    siteList.at(0)?.id ||
    null;

  const siteVisit = useRef<{ id: string | null; signal: AbortSignal } | null>(
    null,
  );

  useLayoutEffect(() => {
    const visit = new AbortController();
    siteVisit.current = { id: activeSiteId, signal: visit.signal };

    return () => visit.abort();
  }, [activeSiteId]);

  const sitePages = useSitePages(activeSiteId);
  const siteOrders = useSitePageOrders(activeSiteId);

  const { moveNotice, reorderError, pendingOrder } =
    (activeSiteId ? notices.get(activeSiteId) : undefined) ?? {};

  function updateNotices(change: SiteNotices) {
    if (activeSiteId) {
      setNotices((current) =>
        new Map(current).set(activeSiteId, {
          ...current.get(activeSiteId),
          ...change,
        }),
      );
    }
  }

  const orderReady =
    !sitePages.isFetching &&
    !siteOrders.isPending &&
    !siteOrders.isError &&
    !siteOrders.isFetching &&
    siteOrders.data !== undefined;

  if (
    reorderError &&
    orderReady &&
    !reordering &&
    reorderError.readAt === undefined
  ) {
    updateNotices({
      reorderError: { ...reorderError, readAt: sitePages.dataUpdatedAt },
    });
  }

  const reload = useLoadRetry({
    error: sites.error ?? sitePages.error ?? siteOrders.error,
    loading: sites.isFetching || sitePages.isFetching || siteOrders.isFetching,
    onRetry: () =>
      sites.isError
        ? sites.refetch()
        : Promise.all([
            ...(pendingOrder ? [] : [sites.refetch()]),
            sitePages.refetch(),
            siteOrders.refetch(),
          ]),
    landing: () => null,
    resetKey: activeSiteId,
  });

  function announceAction(message: string) {
    const visit = siteVisit.current;

    if (visit?.id === activeSiteId) {
      announce("");
      announce(message, visit.signal);
    }
  }

  const publicationRows = useMemo(() => {
    const rows = new Map<string, string | null>();

    for (const node of visibleNodes) {
      rows.set(node.id.toLowerCase(), node.updatedAt || null);
    }

    if (movingPage) {
      const movingId = movingPage.id.toLowerCase();

      if (!rows.has(movingId)) {
        rows.set(movingId, movingPage.updatedAt || null);
      }

      const initialParent = movingPage.parentPage?.trim().toLowerCase();

      if (initialParent && !rows.has(initialParent)) {
        rows.set(initialParent, null);
      }
    }

    const extraParent = moveChosenParent?.trim().toLowerCase();

    if (extraParent && !rows.has(extraParent)) {
      rows.set(extraParent, null);
    }

    return [...rows.entries()].map(([id, updatedAt]) => ({ id, updatedAt }));
  }, [moveChosenParent, movingPage, visibleNodes]);

  const publication = usePagePublication(publicationRows);

  const focusFrame = useRef<number | null>(null);

  const cancelFocusCheck = useCallback(() => {
    if (focusFrame.current !== null) {
      cancelAnimationFrame(focusFrame.current);
      focusFrame.current = null;
    }
  }, []);

  const checkFocus = useCallback(() => {
    cancelFocusCheck();
    const lost = place.current;

    if (!lost) {
      return;
    }

    focusFrame.current = requestAnimationFrame(() => {
      focusFrame.current = null;

      if (place.current !== lost || !focusIsLost()) {
        return;
      }

      const change = lastChange.current;

      const search = structureRef.current?.querySelector<HTMLInputElement>(
        'input[type="search"]',
      );

      const result =
        change && change.pageId === lost.pageId
          ? (actions(change.pageId) ??
            (change.kind === "move"
              ? moveNoticeRef.current
              : reorderErrorRef.current) ??
            structureRef.current)
          : null;

      focusOn(
        (lost.dialog?.isConnected ? lost.dialog : null) ??
          loadErrorRef.current ??
          result ??
          (lost.returnId ? actions(lost.returnId) : null) ??
          (lost.trigger?.isConnected ? lost.trigger : null) ??
          replacement(lost) ??
          (search?.value ? search : structureRef.current),
      );
    });
  }, [cancelFocusCheck]);

  useLayoutEffect(() => {
    checkFocus();

    return cancelFocusCheck;
  });

  function cancelReveal() {
    lastChange.current = null;
  }

  function beginChange(pageId: string, kind: "move" | "order") {
    const change = { pageId, kind };
    lastChange.current = change;

    return () => {
      const current = place.current;

      if (
        lastChange.current === change &&
        (!current || current.pageId === pageId)
      ) {
        setReveal(change);
      }
    };
  }

  if (
    pendingOrder &&
    !reordering &&
    orderReady &&
    sitePages.isSuccess &&
    siteOrders.isSuccess
  ) {
    const matches = orderMatches(pendingOrder, sitePages.data, siteOrders.data);

    updateNotices({
      pendingOrder: null,
      reorderError: matches
        ? null
        : {
            message:
              "Couldn’t confirm the new order. This is the order right now.",
            readAt: sitePages.dataUpdatedAt,
          },
    });

    if (matches) {
      setConfirmation(pendingOrder.confirmation);
    }
  }

  useLayoutEffect(() => {
    if (confirmation && !confirmation.visit?.aborted) {
      announce("");
      announce(confirmation.message, confirmation.visit);
      confirmation.finish();
    }
  }, [announce, confirmation]);

  async function handleReorder(
    parentId: string | null,
    siblingIds: readonly string[],
    page: PageTreeNode,
    direction: SiblingMove,
  ) {
    if (!activeSiteId || reordering || !orderReady) {
      return;
    }

    const nextOrder = moveSibling(siblingIds, page.id, direction);

    if (!nextOrder) {
      return;
    }

    const finish = beginChange(page.id, "order");
    const visit = siteVisit.current?.signal;

    const message =
      direction === "up" || direction === "down"
        ? `“${page.title}” moved ${direction}.`
        : `“${page.title}” moved ${direction.placement} “${direction.sibling.title}”.`;

    setReordering(true);
    updateNotices({ reorderError: null });

    try {
      const response = await fetch(
        formatAdminURL({ apiRoute: api, path: "/web-studio/page-order" }),
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            siteId: activeSiteId,
            parentPage: parentId,
            pages: nextOrder.map((id) => ({
              id,
              position: siteOrders.data?.get(id.toLowerCase()) ?? null,
            })),
          }),
        },
      ).catch(() => null);

      const error =
        response && !response.ok
          ? reorderResponseSchema
              .safeParse(await response.json().catch(() => null))
              .data?.error?.trim()
          : undefined;

      const uncertain =
        !response ||
        [408, 425, 429].includes(response.status) ||
        (response.status >= 500 && !(response.status === 503 && error));

      const here = siteVisit.current?.id === activeSiteId;

      if (uncertain) {
        updateNotices({
          pendingOrder: {
            parentId,
            pageId: page.id,
            ids: nextOrder,
            confirmation: { message, visit, finish },
          },
        });
      } else if (!response.ok) {
        updateNotices({
          reorderError: {
            message: error || "Couldn’t save the new order. Try again.",
          },
        });
      } else if (here) {
        await siteOrders.refetch();
        announceAction(message);
        finish();
      }

      if (here && (uncertain || response?.status === 409)) {
        await Promise.all([sitePages.refetch(), siteOrders.refetch()]);
      }
    } finally {
      setReordering(false);
    }
  }

  async function handleMoved(result: MovePageResult) {
    setMovingPage(null);
    updateNotices({ reorderError: null, moveNotice: result });
    announceAction(result.message);

    const finish = beginChange(result.page.id, "move");

    runDetached(
      queryClient.invalidateQueries({ queryKey: PAGE_PUBLICATION_QUERY_KEY }),
    );
    await sitePages.refetch();
    finish();
  }

  function renderStructure(content: ReactNode) {
    return (
      <div
        ref={structureRef}
        onFocusCapture={(event) => {
          if (lastChange.current === reveal) {
            cancelReveal();
          }

          if (place.current?.dialog?.contains(event.target)) {
            return;
          }

          place.current = keyboardPlace(
            event.target,
            event.currentTarget.contains(event.target)
              ? undefined
              : movingPage?.id,
          );
        }}
        onBlurCapture={(event) => {
          const dialog = place.current?.dialog;

          if (
            document.activeElement === event.target ||
            (event.relatedTarget instanceof Node &&
              dialog?.contains(event.relatedTarget))
          ) {
            return;
          }

          if (!event.relatedTarget && dialog) {
            checkFocus();
          } else {
            place.current = null;
          }
        }}
        role="group"
        aria-label="Page structure"
        tabIndex={-1}
        className="flex flex-col gap-4"
      >
        {!sites.isError && siteList.length > 1 && activeSiteId ? (
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor={siteSelectId}
              className="text-sm font-medium text-foreground"
            >
              Website
            </label>
            <div className="w-full max-w-64">
              <Select
                value={activeSiteId}
                onValueChange={(value) => {
                  if (value) {
                    cancelReveal();
                    setLayout(INITIAL_LAYOUT);
                    setChosenSiteId(value);
                  }
                }}
              >
                <SelectTrigger id={siteSelectId} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {siteList.map((site) => (
                    <SelectItem key={site.id} value={site.id}>
                      {site.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        ) : null}
        <CheckStructureFocus value={checkFocus}>{content}</CheckStructureFocus>
      </div>
    );
  }

  if (reload.error) {
    if (movingPage) {
      setMovingPage(null);
      setMoveChosenParent(null);
    }

    return renderStructure(
      <div key="load-error">
        <Alert variant="destructive" ref={loadErrorRef} tabIndex={-1}>
          <AlertDescription>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {pendingOrder
                  ? "Couldn’t check the saved order. The page order may be out of date."
                  : "Couldn’t load the page structure."}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={reload.retry}
                disabled={reload.retrying}
                focusableWhenDisabled
              >
                {reload.retrying ? "Loading…" : "Try again"}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      </div>,
    );
  }

  if (sites.isSuccess && siteList.length === 0) {
    return renderStructure(
      <StructureNotice>
        This organization has no website in Web Studio yet.
      </StructureNotice>,
    );
  }

  if (sites.isPending || sitePages.isPending || siteOrders.isPending) {
    return renderStructure(
      <StructureNotice loading>Loading page structure…</StructureNotice>,
    );
  }

  return renderStructure(
    <>
      {moveNotice ? (
        <Alert
          ref={moveNoticeRef}
          data-return-page={moveNotice.page.id}
          role="region"
          aria-label="Move result"
          tabIndex={-1}
        >
          <AlertDescription>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="wrap-anywhere">{moveNotice.message}</span>
              <div className="flex items-center gap-2">
                <Link
                  href={`/web-studio/collections/pages/${encodeURIComponent(moveNotice.page.id)}`}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  Open page
                </Link>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => updateNotices({ moveNotice: null })}
                >
                  Dismiss
                </Button>
              </div>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
      {reorderError &&
      (reorderError.readAt === undefined ||
        reorderError.readAt === sitePages.dataUpdatedAt) ? (
        <Alert ref={reorderErrorRef} tabIndex={-1} variant="destructive">
          <AlertDescription>{reorderError.message}</AlertDescription>
        </Alert>
      ) : null}
      <PagePublicationContext value={publication}>
        <PageStructureList
          key={activeSiteId}
          pages={sitePages.data ?? EMPTY_PAGES}
          positions={siteOrders.data ?? EMPTY_POSITIONS}
          initialLayout={layout}
          onLayoutChange={setLayout}
          onNavigate={cancelReveal}
          reveal={reveal}
          reordering={reordering || !orderReady}
          onMovePage={(page) => {
            cancelReveal();
            setMoveChosenParent(page.parentPage);
            setMovingPage(page);
          }}
          onReorder={(parentId, siblingIds, page, direction) =>
            runDetached(handleReorder(parentId, siblingIds, page, direction))
          }
          renderLink={({ href, ...linkProps }) => (
            <Link href={href} {...linkProps} />
          )}
          onVisibleChange={setVisibleNodes}
        />
      </PagePublicationContext>
      {movingPage ? (
        <MovePageDialog
          open
          apiRoute={api}
          page={movingPage}
          pages={sitePages.data ?? []}
          publication={publication}
          onChosenParentChange={setMoveChosenParent}
          onReloadList={() => {
            runDetached(sitePages.refetch());
          }}
          onMoved={(result) => {
            setMoveChosenParent(null);
            runDetached(handleMoved(result));
          }}
          onClose={() => {
            setMoveChosenParent(null);
            setMovingPage(null);
          }}
        />
      ) : null}
    </>,
  );
}
