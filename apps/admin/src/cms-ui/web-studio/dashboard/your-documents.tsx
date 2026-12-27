"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@asym/ui/components/shadcn/tabs";
import {
  ListAccessRefusalError,
  readLoadFailure,
  useListLoadOptions,
} from "@asym/database/load-failure";
import { useAuth, useConfig, useServerFunctions } from "@payloadcms/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  FileText,
  History,
  Pin,
  PinOff,
  RotateCw,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { z } from "zod";

import { runDetached } from "../../../../lib/detached";
import { isString } from "../../../../lib/value-guards";
import { webStudioRefusalFromDigest } from "../../../cms/auth/web-studio-refusal";
import {
  WEB_STUDIO_UNAVAILABLE_DIGEST,
  WebStudioServerFunctionUnavailableError,
} from "../../../cms/web-studio-server-function-unavailable-error";
import {
  WEB_STUDIO_COLLECTION_CONFIGS,
  isWebStudioCollectionSlug,
} from "../collections/config";
import {
  PagePublicationBadge,
  PagePublicationProvider,
} from "../collections/shared/list-workspace/page-publication";
import {
  DASHBOARD_DOCUMENTS_QUERY_KEY,
  pinnedDocumentKey,
  pinnedDocumentsURL,
  updatePinnedDocument,
} from "../preferences/pinned-documents";
import { Link } from "../routing";
import {
  DASHBOARD_DOCUMENTS_PAGE_SIZE,
  dashboardDocumentsPageSchema,
} from "./dashboard-documents";

import type {
  DashboardDocument,
  DashboardDocumentPages,
  DocumentsTab,
} from "./dashboard-documents";

const QUERY_KEY = DASHBOARD_DOCUMENTS_QUERY_KEY;
const SAVE_ERROR = "Pins couldn't be updated. Try again.";
const documentsTabSchema = z.enum(["pinned", "recents"]);

function studioConfigFor(slug: string) {
  return isWebStudioCollectionSlug(slug)
    ? WEB_STUDIO_COLLECTION_CONFIGS[slug]
    : null;
}

function collectionLabel(document: DashboardDocument): string {
  return (
    studioConfigFor(document.collectionSlug)?.titlePlural ??
    document.typeLabel ??
    document.collectionSlug
  );
}

function DocumentIcon({ slug }: { slug: string }) {
  const Icon = studioConfigFor(slug)?.icon ?? FileText;

  return <Icon aria-hidden="true" className="size-4 text-muted-foreground" />;
}

function DocumentStatusBadge({ document }: { document: DashboardDocument }) {
  if (document.collectionSlug === "pages") {
    return <PagePublicationBadge id={String(document.id)} />;
  }

  if (document.isChanged) {
    return <Badge variant="warning">Changed</Badge>;
  }

  if (document.isDraft) {
    return <Badge variant="info">Draft</Badge>;
  }

  if (document.statusLabel) {
    return <Badge variant="success">Published</Badge>;
  }

  return null;
}

function DocumentMeta({ document }: { document: DashboardDocument }) {
  return (
    <ItemDescription>
      {collectionLabel(document)}
      {document.dateLabel && document.dateTime ? (
        <>
          <span aria-hidden="true"> · </span>
          <time dateTime={document.dateTime}>{document.dateLabel}</time>
        </>
      ) : null}
    </ItemDescription>
  );
}

function useDashboardDocuments(
  tab: DocumentsTab,
  page: number,
  initialPages?: DashboardDocumentPages,
) {
  const { serverFunction } = useServerFunctions();
  const { user } = useAuth();
  const initialPagesRef = useRef(initialPages);

  const withdrawInitialPages = useCallback(() => {
    initialPagesRef.current = undefined;
  }, []);

  const query = useQuery({
    ...useListLoadOptions(QUERY_KEY),
    queryKey: [...QUERY_KEY, tab, page],
    enabled: Boolean(user),
    initialData: page === 1 ? () => initialPagesRef.current?.[tab] : undefined,
    queryFn: async () => {
      try {
        const raw = await serverFunction({
          name: "get-activity-widget-docs",
          args: { limit: DASHBOARD_DOCUMENTS_PAGE_SIZE, page, type: tab },
        });

        return dashboardDocumentsPageSchema.parse(raw);
      } catch (error) {
        if (
          error instanceof Error &&
          "digest" in error &&
          isString(error.digest)
        ) {
          if (error.digest === WEB_STUDIO_UNAVAILABLE_DIGEST) {
            throw new WebStudioServerFunctionUnavailableError();
          }

          if (webStudioRefusalFromDigest(error.digest)) {
            withdrawInitialPages();
            throw new ListAccessRefusalError("Document access was refused.", {
              cause: error,
            });
          }
        }

        throw error;
      }
    },
    // Keep this tab's last page on screen while the next one loads, so the
    // pager keeps focus and its live region; never another tab's documents.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[QUERY_KEY.length] === tab ? previous : undefined,
  });

  useEffect(() => {
    if (query.error instanceof ListAccessRefusalError) {
      withdrawInitialPages();
    } else if (initialPagesRef.current?.[tab]) {
      initialPagesRef.current = {
        ...initialPagesRef.current,
        [tab]: undefined,
      };
    }
  }, [query.error, tab, withdrawInitialPages]);

  return query;
}

function DocumentsSkeleton() {
  return (
    <ul aria-hidden="true" className="flex flex-col gap-2">
      {Array.from({ length: 3 }, (_, index) => (
        <li key={index} className="flex items-center gap-3 py-2">
          <Skeleton className="size-4" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </li>
      ))}
    </ul>
  );
}

function DocumentsError({
  busy,
  onRetry,
}: {
  busy: boolean;
  onRetry: () => void;
}) {
  return (
    <div role="alert" className="rounded-lg border border-dashed">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <AlertCircle aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>Couldn&apos;t load documents</EmptyTitle>
          <EmptyDescription>Check your connection and retry.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            focusableWhenDisabled
            onClick={onRetry}
          >
            <RotateCw aria-hidden="true" />
            Retry
          </Button>
        </EmptyContent>
      </Empty>
    </div>
  );
}

function RefreshNotice({
  busy,
  onRetry,
}: {
  busy: boolean;
  onRetry: () => void;
}) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 rounded-md border border-dashed p-3 text-sm text-muted-foreground"
    >
      <AlertCircle
        aria-hidden="true"
        className="size-4 shrink-0 text-destructive"
      />
      <p className="flex-1">
        These are your last loaded documents. They may be out of date.
      </p>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        focusableWhenDisabled
        onClick={onRetry}
      >
        <RotateCw aria-hidden="true" />
        Retry
      </Button>
    </div>
  );
}

/** The last page that has documents; 1 when there are none. */
function lastPage(totalDocs: number) {
  return Math.max(1, Math.ceil(totalDocs / DASHBOARD_DOCUMENTS_PAGE_SIZE));
}

function DocumentsPager({
  page,
  totalDocs,
  disabled,
  onPageChange,
}: {
  page: number;
  totalDocs: number;
  disabled: boolean;
  onPageChange: (page: number) => void;
}) {
  // A page past the end still shows the pager, so Previous stays reachable.
  const totalPages = Math.max(lastPage(totalDocs), page);

  if (totalPages <= 1) {
    return null;
  }

  return (
    <div className="flex items-center justify-end gap-1">
      <p
        aria-live="polite"
        className="me-1 text-xs text-muted-foreground tabular-nums"
      >
        Page {page} of {totalPages}
      </p>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Previous page"
        disabled={disabled || page <= 1}
        focusableWhenDisabled
        onClick={() => onPageChange(page - 1)}
      >
        <ChevronLeft aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Next page"
        disabled={disabled || page >= totalPages}
        focusableWhenDisabled
        onClick={() => onPageChange(page + 1)}
      >
        <ChevronRight aria-hidden="true" />
      </Button>
    </div>
  );
}

function PinnedList({
  documents,
  disabled,
  onUnpin,
}: {
  documents: DashboardDocument[];
  disabled: boolean;
  onUnpin: (document: DashboardDocument) => void;
}) {
  return (
    <ul aria-label="Pinned documents" className="-mx-4 flex flex-col divide-y">
      {documents.map((document) => (
        <li key={pinnedDocumentKey(document)}>
          {/* A plain div: the <li> is the list item, and the row holds two
              controls (open, unpin), so it cannot be one link. */}
          <Item size="sm" render={<div />}>
            <ItemMedia>
              <DocumentIcon slug={document.collectionSlug} />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="w-full">
                <Link
                  href={document.href}
                  className="truncate underline-offset-4 hover:underline"
                >
                  {document.title}
                </Link>
              </ItemTitle>
              <DocumentMeta document={document} />
            </ItemContent>
            <ItemActions>
              <DocumentStatusBadge document={document} />
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Unpin ${document.title}`}
                data-unpin=""
                disabled={disabled}
                focusableWhenDisabled
                onClick={() => onUnpin(document)}
              >
                <PinOff aria-hidden="true" />
              </Button>
            </ItemActions>
          </Item>
        </li>
      ))}
    </ul>
  );
}

function RecentlyViewedList({ documents }: { documents: DashboardDocument[] }) {
  return (
    <ul
      aria-label="Recently viewed documents"
      className="-mx-4 flex flex-col divide-y"
    >
      {documents.map((document) => (
        <li key={pinnedDocumentKey(document)} className="flex">
          <Item
            size="sm"
            className="w-full"
            render={<Link href={document.href} />}
          >
            <ItemMedia>
              <DocumentIcon slug={document.collectionSlug} />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="w-full">
                <span className="truncate">{document.title}</span>
              </ItemTitle>
              <DocumentMeta document={document} />
            </ItemContent>
            <ItemActions>
              <DocumentStatusBadge document={document} />
            </ItemActions>
          </Item>
        </li>
      ))}
    </ul>
  );
}

function TabBody({
  tab,
  query,
  saving,
  onUnpin,
  onPageChange,
}: {
  tab: DocumentsTab;
  query: ReturnType<typeof useDashboardDocuments>;
  saving: boolean;
  onUnpin: (document: DashboardDocument) => void;
  onPageChange: (page: number) => void;
}) {
  const { blocking, retained } = readLoadFailure(query.error, {
    hasRows: query.data !== undefined,
  });

  // A retry after a failed load shows no data of its own: keep the error, so
  // the pressed Retry keeps focus until the retry settles.
  const retrying =
    query.isFetching &&
    query.errorUpdateCount > 0 &&
    (query.isPending || query.isPlaceholderData);

  if (blocking || retrying) {
    return (
      <DocumentsError
        busy={query.isFetching}
        onRetry={() => {
          runDetached(query.refetch());
        }}
      />
    );
  }

  if (!query.data) {
    return <DocumentsSkeleton />;
  }

  const { items, page, totalDocs } = query.data;

  const notice = retained ? (
    <RefreshNotice
      busy={query.isFetching}
      onRetry={() => {
        runDetached(query.refetch({ cancelRefetch: false }));
      }}
    />
  ) : null;

  // One short line: an empty personal list should not push Collections down.
  if (items.length === 0 && totalDocs === 0) {
    const Icon = tab === "pinned" ? Pin : History;

    return (
      <>
        {notice}
        <div
          data-slot="your-documents-empty"
          className="flex items-start gap-3 rounded-lg border border-dashed p-3 text-sm"
        >
          <Icon
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          />
          <p className="flex flex-col gap-0.5">
            <span className="font-medium text-foreground">
              {tab === "pinned" ? "No pinned documents" : "Nothing viewed yet"}
            </span>
            <span className="text-muted-foreground">
              {tab === "pinned"
                ? "Open a document and choose Pin to keep it here."
                : "Documents you open will show up here."}
            </span>
          </p>
        </div>
      </>
    );
  }

  let listContent = <RecentlyViewedList documents={items} />;

  if (items.length === 0) {
    // A page past the end while earlier pages still have documents
    // (another session unpinned them): the pager keeps them reachable.
    listContent = (
      <p className="text-sm text-muted-foreground">
        No documents on this page.
      </p>
    );
  } else if (tab === "pinned") {
    listContent = (
      <PinnedList
        documents={items}
        disabled={saving || query.isPlaceholderData}
        onUnpin={onUnpin}
      />
    );
  }

  // The pager keeps its place in every branch, so changing pages never
  // remounts the button that was pressed.
  return (
    <div aria-busy={query.isFetching} className="flex flex-col gap-3">
      {notice}
      <PagePublicationProvider
        pages={items.flatMap(({ id, collectionSlug, dateTime }) =>
          collectionSlug === "pages"
            ? [{ id: String(id), updatedAt: dateTime ?? null }]
            : [],
        )}
      >
        {listContent}
      </PagePublicationProvider>
      <DocumentsPager
        page={page}
        totalDocs={totalDocs}
        disabled={query.isFetching || saving}
        onPageChange={onPageChange}
      />
    </div>
  );
}

type FocusedControl = {
  element: HTMLElement;
  page: number | undefined;
  row: number | null;
};

function focusAfterRemoval(
  panel: HTMLElement,
  lost: FocusedControl,
  page: number | undefined,
) {
  const unpins = [...panel.querySelectorAll<HTMLElement>("[data-unpin]")];

  let target = panel.querySelector<HTMLElement>('[role="alert"] button');

  if (!target && lost.row !== null && unpins.length > 0) {
    const movedBack =
      page !== undefined && lost.page !== undefined && page < lost.page;

    target =
      unpins[
        movedBack ? unpins.length - 1 : Math.min(lost.row, unpins.length - 1)
      ] ?? null;
  }

  (target ?? panel.querySelector<HTMLElement>("a[href]") ?? panel).focus();
}

/**
 * Payload's per-user "Pinned" and "Recently viewed" dashboard lists in the
 * Studio's own card. Documents come from Payload's `get-activity-widget-docs`
 * server function (access-checked, with draft/changed status) and pins live
 * in Payload's `pinned-documents` preference, shared with its stock widget.
 * Documents are pinned from their workspace header (`DocumentPinToggle`).
 */
export function YourDocuments({
  initialPages,
}: {
  initialPages?: DashboardDocumentPages;
}) {
  const headingId = useId();
  const queryClient = useQueryClient();

  const {
    config: { routes, serverURL },
  } = useConfig();

  const pinsURL = pinnedDocumentsURL({ apiRoute: routes.api, serverURL });
  const [tab, setTab] = useState<DocumentsTab>("pinned");

  const [pages, setPages] = useState<Record<DocumentsTab, number>>({
    pinned: 1,
    recents: 1,
  });

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [status, setStatus] = useState("");

  const query = useDashboardDocuments(tab, pages[tab], initialPages);

  const shownPage = query.data?.page;
  const shownPageRef = useRef(shownPage);
  const sectionRef = useRef<HTMLElement>(null);
  const focused = useRef<FocusedControl | null>(null);

  useEffect(() => {
    shownPageRef.current = shownPage;
  }, [shownPage]);

  useEffect(() => {
    const section = sectionRef.current;

    if (!section) {
      return () => undefined;
    }

    const handleFocusIn = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement)) {
        return;
      }

      const row = [...section.querySelectorAll("[data-unpin]")].indexOf(
        event.target,
      );

      focused.current = {
        element: event.target,
        page: shownPageRef.current,
        row: row === -1 ? null : row,
      };
    };

    const handleFocusOut = (event: FocusEvent) => {
      const element = event.target;

      if (!(element instanceof HTMLElement)) {
        return;
      }

      // Removing the focused element can fire blur too; only a real move
      // away, with the element still on the page, forgets it.
      queueMicrotask(() => {
        if (element.isConnected && focused.current?.element === element) {
          focused.current = null;
        }
      });
    };

    section.addEventListener("focusin", handleFocusIn);
    section.addEventListener("focusout", handleFocusOut);

    return () => {
      section.removeEventListener("focusin", handleFocusIn);
      section.removeEventListener("focusout", handleFocusOut);
    };
  }, []);

  useLayoutEffect(() => {
    const lost = focused.current;

    if (!lost || lost.element.isConnected) {
      return;
    }

    focused.current = null;
    const { activeElement, body } = lost.element.ownerDocument;

    if (activeElement && activeElement !== body) {
      return;
    }

    const panel =
      sectionRef.current?.querySelector<HTMLElement>('[role="tabpanel"]');

    if (panel) {
      focusAfterRemoval(panel, lost, shownPage);
    }
  });

  const unpin = async (document: DashboardDocument) => {
    if (saving) {
      return;
    }

    setSaving(true);
    setSaveError(null);
    setStatus("");

    try {
      await updatePinnedDocument({ document, shouldPin: false, url: pinsURL });
      setStatus(`Unpinned ${document.title}`);
      // Unpinning the only document on a later page empties that page; show
      // the page before it, which still has pins.
      const shown = query.data;

      if (shown?.items.length === 1 && pages.pinned > 1) {
        const remaining = shown.totalDocs - 1;
        setPages((currentPages) => ({
          ...currentPages,
          pinned: Math.min(currentPages.pinned - 1, lastPage(remaining)),
        }));
      }

      await queryClient.invalidateQueries({
        queryKey: [...QUERY_KEY, "pinned"],
      });
    } catch {
      setSaveError(SAVE_ERROR);
    } finally {
      setSaving(false);
    }
  };

  const tabBody = (
    <TabBody
      tab={tab}
      query={query}
      saving={saving}
      onUnpin={(document) => {
        runDetached(unpin(document));
      }}
      onPageChange={(page) =>
        setPages((currentPages) => ({ ...currentPages, [tab]: page }))
      }
    />
  );

  return (
    <section ref={sectionRef} aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 id={headingId}>Your documents</h2>
          </CardTitle>
          <CardDescription>
            Pinned and recently viewed, just for you.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs
            value={tab}
            onValueChange={(value) => {
              setSaveError(null);
              setStatus("");
              const parsed = documentsTabSchema.safeParse(value);

              if (parsed.success) {
                setTab(parsed.data);
              }
            }}
          >
            <TabsList aria-labelledby={headingId}>
              <TabsTrigger value="pinned">Pinned</TabsTrigger>
              <TabsTrigger value="recents">Recently viewed</TabsTrigger>
            </TabsList>
            <TabsContent key={tab} value={tab}>
              {tabBody}
            </TabsContent>
          </Tabs>
          {saveError ? (
            <p role="alert" className="pt-3 text-sm text-destructive">
              {saveError}
            </p>
          ) : null}
          <p role="status" className="sr-only">
            {status}
          </p>
        </CardContent>
      </Card>
    </section>
  );
}
