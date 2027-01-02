"use client";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { TenantLink } from "@asym/auth/tenant-navigation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@asym/ui/components/shadcn/input-group";
import { Item, ItemContent } from "@asym/ui/components/shadcn/item";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { SearchIcon } from "lucide-react";
import { formatAdminURL } from "payload/shared";
import { useCallback, useRef } from "react";
import { z } from "zod";

import type { RefCallback, RefObject } from "react";

const SUMMARY_ROW_LIMIT = 5;

const branchRowSchema = z.object({
  pageId: z.string(),
  title: z.string(),
  oldPath: z.string(),
  newPath: z.string(),
  blocker: z.string().nullable().catch(null),
});

const branchReviewSchema = z.object({
  prepared: z.int().nonnegative().optional(),
  changed: z.boolean().optional(),
  search: z.string().optional(),
  offset: z.int().nonnegative().optional(),
  path: z.string(),
  rootBlocker: z.string().nullable().catch(null),
  count: z.number().int().nonnegative(),
  matches: z.number().int().nonnegative(),
  blockerCount: z.number().int().nonnegative(),
  tooLarge: z.boolean(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  rows: z.array(branchRowSchema),
});

const branchErrorSchema = z.object({
  error: z.string().min(1).optional().catch(undefined),
  errors: z
    .array(z.object({ message: z.string().min(1).optional().catch(undefined) }))
    .optional()
    .catch(undefined),
});

export type BranchReviewRow = z.infer<typeof branchRowSchema>;

export type BranchReviewData = z.infer<typeof branchReviewSchema>;

export type BranchReviewOutcome =
  | { ok: true; review: BranchReviewData }
  | { ok: false; status: number; error: string };

export async function fetchPageBranchReview({
  apiRoute,
  siteId,
  docId,
  search = null,
  offset = 0,
  signal,
}: {
  apiRoute: string;
  siteId: string;
  docId: string;
  search?: string | null;
  offset?: number;
  signal?: AbortSignal;
}): Promise<BranchReviewOutcome> {
  const params = new URLSearchParams({
    siteId,
    docId,
    offset: String(offset),
    prepares: "1",
  });

  if (search === null) {
    params.set("resume", "1");
  } else if (search) {
    params.set("search", search);
  }

  try {
    const response = await fetch(
      formatAdminURL({
        apiRoute,
        path: `/web-studio/page-branch?${params}`,
      }),
      {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        signal,
      },
    );

    const raw: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      const parsedError = branchErrorSchema.safeParse(raw).data;

      return {
        ok: false,
        status: response.status,
        error:
          parsedError?.error ??
          parsedError?.errors?.at(0)?.message ??
          "We couldn’t check which pages move with this one. Try again.",
      };
    }

    const parsed = branchReviewSchema.safeParse(raw);

    if (!parsed.success) {
      return {
        ok: false,
        status: 500,
        error: "We couldn’t check which pages move with this one. Try again.",
      };
    }

    return { ok: true, review: parsed.data };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "We couldn’t check which pages move with this one. Try again.",
    };
  }
}

const progressSchema = z.object({ prepared: z.int().nonnegative() });

export async function prepareBranchBatch({
  apiRoute,
  siteId,
  docId,
  search,
  offset,
  review,
  signal,
}: {
  apiRoute: string;
  siteId: string;
  docId: string;
  search: string;
  offset: number;
  review: BranchReviewData;
  signal: AbortSignal;
}): Promise<BranchReviewOutcome> {
  const error =
    "We couldn’t finish preparing these pages. Try again to continue.";

  try {
    const response = await fetch(
      formatAdminURL({ apiRoute, path: "/web-studio/prepare-branch" }),
      {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          siteId,
          docId,
          path: review.path,
          digest: review.digest,
          prepared: review.prepared,
          search,
          offset,
        }),
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(budgetLimit("publish.branchRequestTime")),
        ]),
      },
    );

    const raw: unknown = await response.json();

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: branchErrorSchema.safeParse(raw).data?.error ?? error,
      };
    }

    const { prepared } = progressSchema.parse(raw);

    if (
      prepared > review.count ||
      (prepared < review.count && prepared <= (review.prepared ?? 0))
    ) {
      return { ok: false, status: 503, error };
    }

    return { ok: true, review: { ...review, prepared, search, offset } };
  } catch {
    return { ok: false, status: 0, error };
  }
}

export function preparationMessage(
  prepared: number,
  count: number,
  stopped = false,
) {
  const pages = `${prepared.toLocaleString("en-US")} of ${count.toLocaleString("en-US")} pages`;

  if (stopped) {
    return `${pages} are prepared.`;
  }

  return prepared === count
    ? "All pages are ready to publish."
    : `Preparing ${pages}. You can close this window and come back.`;
}

export function describeOlderList(
  wantedSearch: string | null,
  wantedOffset: number,
  shown: { search: string; offset: number },
) {
  if (wantedSearch === null) {
    return null;
  }

  if (wantedSearch !== shown.search) {
    return "Your newest search couldn’t be read. This list is from before it.";
  }

  return wantedOffset === shown.offset
    ? null
    : "That part of the list couldn’t be read. This is the part from before.";
}

export function BranchReviewPanel({
  currentPath,
  loading,
  error,
  retrying,
  failedRetries,
  failureView,
  retryRef,
  review,
  showAll,
  search,
  listSearch,
  offset,
  disabled,
  onSearchChange,
  onOffsetChange,
  onShowAll,
  onRetry,
}: {
  currentPath: string | null;
  loading: boolean;
  error: string | null;
  retrying: boolean;
  failedRetries: number;
  failureView: RefCallback<HTMLElement>;
  retryRef: RefObject<HTMLButtonElement | null>;
  review: BranchReviewData | null;
  showAll: boolean;
  search: string;
  listSearch: string;
  offset: number;
  disabled: boolean;
  onSearchChange: (next: string) => void;
  onOffsetChange: (nextOffset: number) => void;
  onShowAll: () => void;
  onRetry: () => void;
}) {
  const focusOnExpand = useRef(false);

  const focusSearch = useCallback((input: HTMLInputElement | null) => {
    if (input && focusOnExpand.current) {
      focusOnExpand.current = false;
      input.focus();
    }
  }, []);

  if (loading && !review && !error && !showAll) {
    return (
      <div
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <Spinner aria-hidden="true" />
        Checking pages below this one…
      </div>
    );
  }

  const checking = retrying && !review;

  const failure = error ? (
    <Alert
      variant={checking ? "default" : "destructive"}
      role="group"
      ref={failureView}
    >
      {checking ? null : <AlertTitle>Couldn’t check moving pages</AlertTitle>}
      <AlertDescription>
        {checking ? null : (
          <p key={failedRetries} role="alert">
            {error}
          </p>
        )}
        <span className={checking ? undefined : "sr-only"} role="status">
          {checking ? "Checking pages below this one…" : null}
          {retrying && !checking ? "Checking…" : null}
        </span>
        <Button
          ref={retryRef}
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || retrying}
          focusableWhenDisabled
          onClick={onRetry}
        >
          {retrying ? "Checking…" : "Check again"}
        </Button>
      </AlertDescription>
    </Alert>
  ) : null;

  const pageSize = budgetLimit("publish.branchReviewRows");
  const count = review?.count ?? 0;
  const rows = review?.rows ?? [];
  const shownRows = showAll ? rows : rows.slice(0, SUMMARY_ROW_LIMIT);

  const canTurn = !disabled && !loading && showAll && search === listSearch;
  const hasPrevious = canTurn && offset > 0;
  const hasNext = canTurn && offset + rows.length < (review?.matches ?? 0);

  const tooLargeLimit = Math.max(1, count - 1).toLocaleString("en-US");

  let headline = `${count} pages below it move with it`;

  if (review?.tooLarge) {
    headline = `More than ${tooLargeLimit} pages below it move with it`;
  } else if (count === 1) {
    headline = "1 page below it moves with it";
  }

  return (
    <div className="flex flex-col gap-3">
      {review?.path && !review.rootBlocker ? (
        <dl className="flex flex-col gap-1 text-sm">
          {currentPath ? (
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <dt className="text-muted-foreground">Live now</dt>
              <dd className="min-w-0 wrap-anywhere">{currentPath}</dd>
            </div>
          ) : null}
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <dt className="text-muted-foreground">After publishing</dt>
            <dd className="min-w-0 wrap-anywhere">{review.path}</dd>
          </div>
        </dl>
      ) : null}
      {review?.rootBlocker ? (
        <Alert variant="destructive">
          <AlertTitle>This page can’t move yet</AlertTitle>
          <AlertDescription>{review.rootBlocker}</AlertDescription>
        </Alert>
      ) : null}
      {review?.tooLarge && !review.rootBlocker ? (
        <Alert variant="destructive">
          <AlertTitle>Too many pages move at once</AlertTitle>
          <AlertDescription>
            More than {tooLargeLimit} pages move at once. Move smaller branches
            separately before publishing this change.
          </AlertDescription>
        </Alert>
      ) : null}
      {count > 0 || error || (loading && showAll) ? (
        <section
          aria-label="Pages below this page"
          className="flex min-w-0 flex-col gap-2"
        >
          {count > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-foreground">{headline}</p>
              {!showAll && count > SUMMARY_ROW_LIMIT ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() => {
                    focusOnExpand.current = true;
                    onShowAll();
                  }}
                >
                  View all
                </Button>
              ) : null}
            </div>
          ) : null}
          {review?.prepared !== undefined &&
          !review.blockerCount &&
          !review.rootBlocker ? (
            <p className="text-sm text-muted-foreground">
              {preparationMessage(
                review.prepared,
                review.count,
                error !== null,
              )}
            </p>
          ) : null}
          {review && review.blockerCount > 0 ? (
            <p className="text-xs font-medium text-destructive">
              {review.blockerCount === 1
                ? "1 page can’t move yet. Open it, fix what its note says, publish it, then check again."
                : `${review.blockerCount} pages can’t move yet. Open each page, fix what its note says, publish it, then check again.`}
            </p>
          ) : null}
          {showAll ? (
            <InputGroup>
              <InputGroupAddon align="inline-start">
                <SearchIcon aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                ref={focusSearch}
                maxLength={budgetLimit("publish.branchSearchCharacters")}
                value={search}
                disabled={disabled}
                aria-label="Search affected pages"
                placeholder="Search by title or address…"
                onChange={(event) => onSearchChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                  }
                }}
              />
            </InputGroup>
          ) : null}
          {loading && !error ? (
            <div
              role="status"
              className="flex items-center gap-2 text-xs text-muted-foreground"
            >
              <Spinner aria-hidden="true" />
              Updating list…
            </div>
          ) : null}
          {failure}
          {shownRows.length > 0 ? (
            <ul className="m-0 flex min-w-0 max-h-60 list-none flex-col gap-2 overflow-y-auto p-0">
              {shownRows.map((row) => (
                <li key={row.pageId}>
                  <Item variant="outline" size="sm" render={<div />}>
                    <ItemContent>
                      <TenantLink
                        href={`/web-studio/collections/pages/${encodeURIComponent(row.pageId)}`}
                        className="font-medium text-foreground underline-offset-4 wrap-anywhere hover:underline"
                      >
                        {row.title}
                      </TenantLink>
                      <span className="text-xs text-muted-foreground wrap-anywhere">
                        {row.oldPath} → {row.newPath}
                      </span>
                      {row.blocker ? (
                        <span className="text-xs text-destructive wrap-anywhere">
                          {row.blocker}
                        </span>
                      ) : null}
                    </ItemContent>
                  </Item>
                </li>
              ))}
            </ul>
          ) : null}
          {review && shownRows.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {listSearch.trim()
                ? `No pages match “${listSearch.trim()}”.`
                : "No moving pages to list."}
            </p>
          ) : null}
          {showAll && review && review.matches > pageSize ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
              <span>
                Showing {offset + 1}–
                {Math.min(review.matches, offset + review.rows.length)} of{" "}
                {review.matches} pages
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!hasPrevious}
                  focusableWhenDisabled
                  onClick={() => onOffsetChange(Math.max(0, offset - pageSize))}
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!hasNext}
                  focusableWhenDisabled
                  onClick={() => onOffsetChange(offset + pageSize)}
                >
                  Next
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
