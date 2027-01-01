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
import {
  focusIsLost,
  focusOn,
  useFocusHandoff,
  useLoadRetry,
} from "@asym/ui/hooks";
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
    count: number,
  ) => void;
  onMovePage: (page: PageTreeNode, trigger: HTMLElement | null) => void;
  onReorder: (
    parentId: string | null,
    siblingIds: readonly string[],
    page: PageTreeNode,
    direction: SiblingMove,
  ) => void;
  focusPending?: () => boolean;
  registerActionTrigger?: (
    pageId: string,
    node: HTMLButtonElement | null,
  ) => void;
  renderLink: StructureLinkRenderer;
};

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
  focusPending,
  registerActionTrigger,
  renderLink,
}: StructureLevelProps) {
  const [position, setPosition] = useState<{
    page: PageTreeNode;
    placement: "before" | "after";
  } | null>(null);

  const localLink = useRef<HTMLAnchorElement>(null);
  const firstLink = rootLink ?? localLink;

  const row = useFocusHandoff(
    () => focusPending?.() || focusOn(firstLink.current),
  );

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

  function changePage(next: number) {
    turnPage(firstLink, () => onChangeLevelPage(parentKey, next, nodes.length));
  }

  const prevCount = Math.min(LEVEL_PAGE_SIZE, start);
  const nextCount = Math.min(LEVEL_PAGE_SIZE, nodes.length - end);

  return (
    <div className={cn(depth > 0 && "mt-1 border-l pl-3 sm:pl-5")}>
      <ul id={listId} className="m-0 flex list-none flex-col gap-1 p-0">
        {slice.map((node) => {
          const hasChildren = node.children.length > 0;
          const isExpanded = hasChildren && expanded.has(node.id);
          const childrenListId = `page-tree-children-${node.id}`;
          const isFirst = node.id === siblingIds.at(0);
          const isLast = node.id === siblingIds.at(-1);
          const movable = canMoveNode(node);

          return (
            <li key={node.id} ref={row} className="min-w-0">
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
                          ref={(element) =>
                            registerActionTrigger?.(node.id, element)
                          }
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
                    <DropdownMenuContent align="end">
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
                  focusPending={focusPending}
                  registerActionTrigger={registerActionTrigger}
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
          onClose={() => setPosition(null)}
          onChoose={(sibling) => {
            setPosition(null);
            onReorder(parentId, siblingIds, position.page, {
              placement: position.placement,
              sibling,
            });
          }}
        />
      ) : null}
      {nodes.length > LEVEL_PAGE_SIZE ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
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

export type PageStructureListProps = {
  pages: readonly SitePageSummary[];
  positions: ReadonlyMap<string, number>;
  revealPageId?: string;
  onNavigate?: () => void;
  onSearchChange?: () => void;
  reordering?: boolean;
  expandedOverride?: ReadonlySet<string>;
  onExpandedChange?: (next: Set<string>) => void;
  levelPagesOverride?: ReadonlyMap<string, number>;
  onChangeLevelPage?: (parentKey: string, nextPage: number) => void;
  onMovePage: (page: PageTreeNode, trigger: HTMLElement | null) => void;
  onReorder: (
    parentId: string | null,
    siblingIds: readonly string[],
    page: PageTreeNode,
    direction: SiblingMove,
  ) => void;
  focusPending?: () => boolean;
  registerActionTrigger?: (
    pageId: string,
    node: HTMLButtonElement | null,
  ) => void;
  renderLink?: StructureLinkRenderer;
  onVisibleChange?: (visible: readonly PageTreeNode[]) => void;
};

export function PageStructureList({
  pages,
  positions,
  revealPageId,
  onNavigate,
  onSearchChange,
  reordering = false,
  expandedOverride,
  onExpandedChange,
  levelPagesOverride,
  onChangeLevelPage,
  onMovePage,
  onReorder,
  focusPending,
  registerActionTrigger,
  renderLink = defaultLinkRenderer,
  onVisibleChange,
}: PageStructureListProps) {
  const roots = useMemo(
    () => buildPageTree(pages, positions),
    [pages, positions],
  );

  const [internalExpanded, setInternalExpanded] = useState<Set<string> | null>(
    null,
  );

  const [internalLevelPages, setInternalLevelPages] = useState<
    Map<string, number>
  >(() => new Map());

  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const announce = useStatusAnnouncer();
  const result = useMemo(() => searchPageTree(roots, query), [roots, query]);
  const [searchPage, setSearchPage] = useState(0);
  const firstResult = useRef<HTMLAnchorElement>(null);
  const [levelStatus, setLevelStatus] = useState("");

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

  const levelPages = result
    ? EMPTY_POSITIONS
    : (levelPagesOverride ?? internalLevelPages);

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

  const status = result ? range || summary : levelStatus;

  useEffect(() => {
    const controller = new AbortController();
    announce(status, controller.signal);

    return () => controller.abort();
  }, [announce, status]);

  function changeQuery(value: string) {
    onSearchChange?.();
    setLevelStatus("");
    setInput(value);

    if (!value) {
      setQuery("");
    }
  }

  const expanded = useMemo(
    () =>
      result
        ? (searchExpanded ?? result.expanded)
        : (expandedOverride ?? internalExpanded ?? defaultExpandedIds(roots)),
    [expandedOverride, internalExpanded, roots, result, searchExpanded],
  );

  const visible = useMemo(
    () => collectVisiblePages(nodes, expanded, levelPages, "__root__"),
    [expanded, levelPages, nodes],
  );

  if (
    result &&
    revealPageId &&
    !visible.some((page) => page.id === revealPageId)
  ) {
    const location = locateNodeInTree(nodes, revealPageId);

    if (location) {
      setSearchExpanded(new Set([...expanded, ...location.ancestorIds]));
    } else {
      const target = result.batches.findIndex((part) =>
        locateNodeInTree(part.nodes, revealPageId),
      );

      if (target === -1) {
        setInput("");
        setQuery("");
      } else {
        setSearchPage(target);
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
    } else if (onExpandedChange) {
      onExpandedChange(next);
    } else {
      setInternalExpanded(next);
    }
  }

  function changeLevelPage(parentKey: string, nextPage: number, total: number) {
    onNavigate?.();
    const start = nextPage * LEVEL_PAGE_SIZE;
    setLevelStatus(
      pageRange(start + 1, Math.min(start + LEVEL_PAGE_SIZE, total), total),
    );

    if (onChangeLevelPage) {
      onChangeLevelPage(parentKey, nextPage);

      return;
    }

    setInternalLevelPages((current) => {
      const next = new Map(current);
      next.set(parentKey, nextPage);

      return next;
    });
  }

  if (roots.length === 0) {
    return <StructureNotice>No pages on this website yet.</StructureNotice>;
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          ref={searchInput}
          type="search"
          aria-label="Search page structure"
          className="max-w-sm"
          placeholder="Search by title or draft address"
          aria-description="Search by title or draft address"
          value={input}
          onChange={(event) => changeQuery(event.target.value)}
        />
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
        focusPending={focusPending}
        registerActionTrigger={registerActionTrigger}
        renderLink={renderLink}
      />
      {range && batch ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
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

type SiteNotices = {
  moveNotice?: MovePageResult | null;
  reorderError?: string | null;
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
  const [expanded, setExpanded] = useState<Set<string> | null>(null);

  const [levelPages, setLevelPages] = useState<Map<string, number>>(
    () => new Map(),
  );

  const [visibleNodes, setVisibleNodes] = useState<readonly PageTreeNode[]>([]);

  const [pendingFocus, setPendingFocus] = useState<{
    pageId: string;
    reveal: boolean;
    fallback: "move" | "order" | "structure";
  } | null>(null);

  const lastChange = useRef<{ searchChanged: boolean } | null>(null);
  const actionTriggers = useRef(new Map<string, HTMLButtonElement | null>());
  const loadErrorRef = useRef<HTMLDivElement>(null);
  const reorderErrorRef = useRef<HTMLDivElement>(null);
  const structureRef = useRef<HTMLDivElement>(null);
  const moveNoticeRef = useRef<HTMLDivElement>(null);

  const loadedView = useFocusHandoff(() =>
    focusOn(loadErrorRef.current ?? structureRef.current),
  );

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

    return () => {
      visit.abort();
      lastChange.current = null;
    };
  }, [activeSiteId]);

  const sitePages = useSitePages(activeSiteId);
  const siteOrders = useSitePageOrders(activeSiteId);

  const { moveNotice, reorderError } =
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

  const { failureView, ...reload } = useLoadRetry({
    error: sitePages.error ?? siteOrders.error,
    loading: sites.isFetching || sitePages.isFetching || siteOrders.isFetching,
    onRetry: () =>
      Promise.all([sites.refetch(), sitePages.refetch(), siteOrders.refetch()]),
    landing: () => structureRef.current,
    resetKey: activeSiteId,
  });

  const orderReady =
    !sitePages.isFetching &&
    !siteOrders.isPending &&
    !siteOrders.isError &&
    !siteOrders.isFetching &&
    siteOrders.data !== undefined;

  function announceAction(message: string, signal: AbortSignal | undefined) {
    announce("");
    announce(message, signal);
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

  useEffect(() => {
    if (!pendingFocus) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      if (focusIsLost()) {
        const { pageId, fallback } = pendingFocus;

        const landing = {
          move: moveNoticeRef,
          order: reorderErrorRef,
          structure: structureRef,
        }[fallback];

        focusOn(
          loadErrorRef.current ??
            actionTriggers.current.get(pageId) ??
            landing.current ??
            structureRef.current,
        );
      }

      setPendingFocus(null);
    });

    return () => cancelAnimationFrame(frame);
  }, [pendingFocus]);

  function restoreTriggerFocus(pageId: string) {
    setPendingFocus({ pageId, reveal: false, fallback: "structure" });
  }

  function cancelReveal() {
    lastChange.current = null;
    setPendingFocus(null);
  }

  function openBranch(roots: readonly PageTreeNode[], pageId: string) {
    const located = locateNodeInTree(roots, pageId);

    if (!located) {
      return false;
    }

    setExpanded(
      (current) =>
        new Set([
          ...(current ?? defaultExpandedIds(roots)),
          ...located.ancestorIds,
        ]),
    );
    setLevelPages(
      (current) => new Map([...current, ...located.levelPageEntries]),
    );

    return true;
  }

  function beginChange(pageId: string, fallback: "move" | "order") {
    const change = { searchChanged: false };
    lastChange.current = change;
    setPendingFocus(null);

    return (roots?: readonly PageTreeNode[]) => {
      if (lastChange.current !== change) {
        return;
      }

      lastChange.current = null;
      const row = document.activeElement?.closest("li");

      if (
        row &&
        structureRef.current?.contains(row) &&
        !row.contains(actionTriggers.current.get(pageId) ?? null)
      ) {
        return;
      }

      const reveal = !!roots && openBranch(roots, pageId);

      if (!change.searchChanged) {
        setPendingFocus({ pageId, reveal, fallback });
      }
    };
  }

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
    const signal = siteVisit.current?.signal;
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

      if (!response) {
        updateNotices({
          reorderError:
            "Couldn’t save the new order. Check your connection and try again.",
        });

        finish();

        return;
      }

      const parsed = reorderResponseSchema.safeParse(
        await response.json().catch(() => null),
      ).data;

      const sameSite = siteVisit.current?.id === activeSiteId;

      if (!response.ok) {
        updateNotices({
          reorderError:
            parsed?.error ?? "Couldn’t save the new order. Try again.",
        });

        if (response.status === 409 && sameSite) {
          await Promise.all([sitePages.refetch(), siteOrders.refetch()]);
        }

        finish();

        return;
      }

      if (!sameSite) {
        return;
      }

      const refreshed = await siteOrders.refetch();

      const roots = buildPageTree(
        sitePages.data ?? EMPTY_PAGES,
        refreshed.data ?? EMPTY_POSITIONS,
      );

      announceAction(
        direction === "up" || direction === "down"
          ? `“${page.title}” moved ${direction}.`
          : `“${page.title}” moved ${direction.placement} “${direction.sibling.title}”.`,
        signal,
      );

      finish(refreshed.isError ? undefined : roots);
    } finally {
      setReordering(false);
    }
  }

  async function handleMoved(result: MovePageResult) {
    setMovingPage(null);
    updateNotices({ reorderError: null, moveNotice: result });
    announceAction(result.message, siteVisit.current?.signal);

    const finish = beginChange(result.page.id, "move");

    const [refreshedPages] = await Promise.all([
      sitePages.refetch(),
      queryClient.invalidateQueries({ queryKey: PAGE_PUBLICATION_QUERY_KEY }),
    ]);

    const freshRoots = buildPageTree(
      refreshedPages.data ?? EMPTY_PAGES,
      siteOrders.data ?? EMPTY_POSITIONS,
    );

    finish(refreshedPages.isError ? undefined : freshRoots);
  }

  if (sites.isPending) {
    return <StructureNotice loading>Loading page structure…</StructureNotice>;
  }

  if (sites.isError) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>Couldn’t load the page structure.</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                runDetached(sites.refetch());
              }}
            >
              Try again
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  }

  if (siteList.length === 0) {
    return (
      <StructureNotice>
        This organization has no website in Web Studio yet.
      </StructureNotice>
    );
  }

  function renderStructure(content: ReactNode) {
    return (
      <div
        ref={structureRef}
        role="group"
        aria-label="Page structure"
        tabIndex={-1}
        className="flex flex-col gap-4"
      >
        {siteList.length > 1 && activeSiteId ? (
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
                    setChosenSiteId(value);
                    setExpanded(null);
                    setLevelPages(new Map());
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
        {content}
      </div>
    );
  }

  if (!reload.error && (sitePages.isPending || siteOrders.isPending)) {
    return renderStructure(
      <StructureNotice loading>Loading page structure…</StructureNotice>,
    );
  }

  if (reload.error) {
    return renderStructure(
      <div key="load-error" ref={failureView}>
        <Alert variant="destructive" ref={loadErrorRef} tabIndex={-1}>
          <AlertDescription>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>Couldn’t load the page structure.</span>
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

  return renderStructure(
    <div className="contents" ref={loadedView}>
      {moveNotice ? (
        <Alert
          ref={moveNoticeRef}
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
                  onClick={() => {
                    const targetPageId = moveNotice.page.id;
                    updateNotices({ moveNotice: null });
                    restoreTriggerFocus(targetPageId);
                  }}
                >
                  Dismiss
                </Button>
              </div>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
      {reorderError ? (
        <Alert ref={reorderErrorRef} tabIndex={-1} variant="destructive">
          <AlertDescription>{reorderError}</AlertDescription>
        </Alert>
      ) : null}
      <PagePublicationContext value={publication}>
        <PageStructureList
          key={activeSiteId}
          pages={sitePages.data ?? EMPTY_PAGES}
          positions={siteOrders.data ?? EMPTY_POSITIONS}
          onNavigate={cancelReveal}
          onSearchChange={() => {
            if (lastChange.current) {
              lastChange.current.searchChanged = true;
            }

            setPendingFocus(null);
          }}
          revealPageId={pendingFocus?.reveal ? pendingFocus.pageId : undefined}
          reordering={reordering || !orderReady}
          expandedOverride={expanded ?? undefined}
          onExpandedChange={setExpanded}
          levelPagesOverride={levelPages}
          onChangeLevelPage={(parentKey, nextPage) => {
            setLevelPages((current) => {
              const next = new Map(current);
              next.set(parentKey, nextPage);

              return next;
            });
          }}
          onMovePage={(page) => {
            cancelReveal();
            setMoveChosenParent(page.parentPage);
            setMovingPage(page);
          }}
          onReorder={(parentId, siblingIds, page, direction) =>
            runDetached(handleReorder(parentId, siblingIds, page, direction))
          }
          focusPending={() =>
            pendingFocus !== null || lastChange.current?.searchChanged === false
          }
          registerActionTrigger={(pageId, element) => {
            if (element) {
              actionTriggers.current.set(pageId, element);
            } else {
              actionTriggers.current.delete(pageId);
            }
          }}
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
            restoreTriggerFocus(movingPage.id);
          }}
        />
      ) : null}
    </div>,
  );
}
