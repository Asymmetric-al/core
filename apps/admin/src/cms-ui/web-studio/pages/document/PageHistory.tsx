"use client";

import { WEB_STUDIO_API_PATH, WEB_STUDIO_PATH } from "@asym/auth/web-studio";
import { reloadDocument } from "@asym/database/document-reload";
import { MISSING_FORM } from "@asym/lib/cms/public-form";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { Badge } from "@asym/ui/components/shadcn/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from "@asym/ui/components/shadcn/dialog";
import { Item, ItemContent } from "@asym/ui/components/shadcn/item";
import { useLoadRetry } from "@asym/ui/hooks";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import { PageConflict } from "./PageConflict";
import { runDetached } from "../../../../../lib/detached";
import {
  loadDocument,
  reloadWebStudioDocument,
} from "../../../../cms/web-studio-document-load";
import {
  isWebStudioRefusal,
  WEB_STUDIO_REFUSAL_HEADER,
} from "../../../../cms/auth/web-studio-refusal";
import { historyNameInSentence } from "../../../../cms/page-history-name";
import { useWebStudioRefusalNotice } from "../../shell/web-studio-refusal-notice";
import { saveAdvice } from "../../shell/web-studio-save-message";
import {
  readSaveStatus,
  saveRetryDelay,
  saveStopReason,
  showMenuRestore,
  useSaveStatus,
} from "../../shell/web-studio-save-status";
import {
  PAGE_OPEN_IN_ANOTHER_TAB,
  sameInstant,
  staleDocumentAnswer,
} from "../../../../cms/stale-document";
import { Link, usePathname } from "../../routing";
import {
  reportMenuRestore,
  versionsDocumentId,
} from "../../shell/web-studio-document-save";
import {
  loadedSaveKey,
  readLoadedSave,
} from "../../shell/web-studio-loaded-save";
import {
  usePageComparison,
  PageColumn,
  ComparisonGuide,
} from "./page-comparison";

import type { InfiniteData } from "@tanstack/react-query";

const entry = z.object({
  id: z.guid(),
  title: z.string(),
  cause: z.string(),
  schema: z.string().optional(),
  summary: z.string().optional(),
  by: z.string().nullable(),
  savedAt: z.iso.datetime(),
  published: z.boolean(),
  live: z.boolean(),
  current: z.boolean(),
});

const historyAnswer = z.object({
  entries: z.array(entry),
  before: z.string().min(1).nullish(),
  current: z.looseObject({ updatedAt: z.iso.datetime() }),
  selected: z.record(z.string(), z.unknown()).nullable(),
  publicationKnown: z.boolean(),
  liveBeforeHistory: z.boolean().optional(),
});

const savedTime = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "long",
});

const documentUrl = (id: string) =>
  `${WEB_STUDIO_PATH}/collections/pages/${id}`;

function SavedEntry({ item }: { item: z.infer<typeof entry> }) {
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {item.cause === "Saved" && item.by ? null : (
          <span className="font-medium">{item.cause}</span>
        )}
        {item.by ? (
          <span className="text-muted-foreground">
            Saved by {historyNameInSentence(item.by)}
          </span>
        ) : null}
        {item.current ? <Badge variant="secondary">Current draft</Badge> : null}
        {item.published ? <Badge variant="outline">Published</Badge> : null}
        {item.live ? <Badge>Live now</Badge> : null}
      </div>
      <p className="wrap-anywhere">{item.title}</p>
      {item.summary ? <p className="text-sm">{item.summary}</p> : null}
      {item.schema ? (
        <p className="text-sm text-muted-foreground">{item.schema}</p>
      ) : null}
      <time className="text-sm text-muted-foreground" dateTime={item.savedAt}>
        {savedTime.format(new Date(item.savedAt))}
      </time>
    </div>
  );
}

const refusal = z.object({
  errors: z.array(
    z.object({
      data: z
        .object({
          errors: z.array(
            z.object({ message: z.string(), path: z.string().optional() }),
          ),
        })
        .nullish(),
    }),
  ),
});

const linkLabel = z.object({ label: z.string().trim().min(1).optional() });

const menuLinks = z.object({
  items: z.array(linkLabel.extend({ links: z.array(linkLabel).nullish() })),
});

type Selection = NonNullable<z.infer<typeof historyAnswer>["selected"]>;

function menuLinkProblem(
  selected: Selection,
  path: string | undefined,
  message: string | undefined,
) {
  const match = /^items\.(\d+)(?:\.links\.(\d+))?(?:\.|$)/.exec(path ?? "");

  if (!match) {
    return (
      message ?? "This version contains a link that can no longer be restored."
    );
  }

  const index = Number(match[1]);
  const child = match[2] === undefined ? null : Number(match[2]);
  const item = menuLinks.safeParse(selected).data?.items[index];
  const link = child === null ? item : item?.links?.[child];

  const position =
    child === null ? String(index + 1) : `${index + 1}.${child + 1}`;

  const name = link?.label ? ` “${link.label}”` : "";

  return `Link ${position}${name} prevents this restore. ${message ?? "Its destination is no longer available."}`;
}

const NEWER_MENU =
  "A newer version of this menu was saved. Reload before restoring.";

function ReloadMenu() {
  return (
    <Button type="button" variant="outline" onClick={reloadDocument}>
      Reload
    </Button>
  );
}

async function restoreProblem(
  response: Response,
  menu: boolean,
  selected: Selection,
  { busy, unconfirmed }: { busy: boolean; unconfirmed: boolean },
) {
  const message = saveAdvice({
    action: "restore",
    atRisk: false,
    reason: busy ? "server" : saveStopReason(response.status),
    unconfirmed,
  });

  if (unconfirmed || busy) {
    return message;
  }

  if (response.status === 400) {
    const result = refusal.safeParse((await readJsonBody(response)).body);
    const issue = result.data?.errors[0]?.data?.errors[0];
    const field = issue?.message;

    if (menu) {
      return menuLinkProblem(selected, issue?.path, field);
    }

    return field === MISSING_FORM
      ? field
      : "This version needs changes before it can be restored. Check its sections and links.";
  }

  if (response.status === 423) {
    return menu
      ? "Someone else is editing this menu. Wait until they finish, then try again."
      : "Someone else is editing this page. Wait until they finish, then try again.";
  }

  if (response.status === 409) {
    const conflict = staleDocumentAnswer.parse(
      (await readJsonBody(response)).body,
    );

    if (conflict?.code === "editing_moved") {
      return menu
        ? "Editing moved to another tab. Reload before restoring a version."
        : PAGE_OPEN_IN_ANOTHER_TAB;
    }

    return menu && conflict?.code === "stale_document"
      ? NEWER_MENU
      : "The draft has changed. Reload and compare again before restoring.";
  }

  if (response.status === 403 || response.status === 404) {
    return "This version is no longer available to you.";
  }

  if (response.status === 401) {
    return "Sign in again to restore this version.";
  }

  return message;
}

function focusReload(button: HTMLButtonElement | null) {
  button?.focus();
}

type MenuActions = {
  select: (id?: string) => void;
  problem?: string;
  problemRef: React.RefObject<HTMLParagraphElement | null>;
};

function RestoreDraft({
  selected,
  title,
  id,
  version,
  savedAt,
  menu,
  disabled,
}: {
  menu?: MenuActions;
  selected: Selection;
  title: string;
  disabled: boolean;
  id: string;
  version: string;
  savedAt: string;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  const key = loadedSaveKey(menu ? "navigation" : "pages", id);
  const openRefusal = useWebStudioRefusalNotice();
  const status = useSaveStatus(key);

  const message = menu?.problem ?? error;

  if (error === openRefusal) {
    setError("");
  }

  async function restore() {
    const loaded = readLoadedSave(key);

    if (!sameInstant(loaded?.loadedAt, savedAt) || loaded?.conflict) {
      setChanged(true);

      return;
    }

    setOpen(false);
    setSaving(true);
    setError("");

    if (menu) {
      showMenuRestore(key, null);
    }

    function report(reason: string, uncertain: boolean, reloadFrom?: string) {
      if (menu) {
        reportMenuRestore(key, loaded, {
          version,
          title,
          message: reason,
          reloadFrom,
          uncertain,
        });
      } else {
        setError(reason);
      }
    }

    try {
      const response = menu
        ? await fetch(`${WEB_STUDIO_API_PATH}/navigation/${id}?depth=0`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ restoreVersion: version }),
          })
        : await fetch(
            `${WEB_STUDIO_API_PATH}/pages/versions/${version}?draft=true`,
            { method: "POST" },
          );

      if (!response.ok) {
        const result = readSaveStatus(key);
        const reason = response.headers.get(WEB_STUDIO_REFUSAL_HEADER);

        if (isWebStudioRefusal(reason)) {
          setError(reason);
        } else if (
          !readLoadedSave(key)?.conflict &&
          (menu ||
            !(result?.outcome.kind === "retrying" && result.hasUnconfirmedSave))
        ) {
          report(
            await restoreProblem(response, Boolean(menu), selected, {
              busy: result?.outcome.kind === "retrying",
              unconfirmed: Boolean(result?.hasUnconfirmedSave),
            }),
            saveRetryDelay(response.status, response.headers) !== null,
            response.status === 409 ? savedAt : undefined,
          );
        }

        return;
      }

      if (menu) {
        reportMenuRestore(key, loaded, "restored");
      } else {
        loadDocument(documentUrl(id), { replace: true });
      }
    } catch {
      report(
        saveAdvice({
          action: "restore",
          reason: "connection",
          unconfirmed: true,
          atRisk: false,
        }),
        true,
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger
          render={
            <Button
              type="button"
              disabled={saving || disabled}
              focusableWhenDisabled
            >
              {saving ? "Restoring…" : "Restore as a new draft"}
            </Button>
          }
        />
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore as a new draft?</DialogTitle>
            <DialogDescription>
              {menu ? null : "The page address stays the same. "}Your current
              draft stays in history. Visitors won’t see a change until you
              publish.
            </DialogDescription>
          </DialogHeader>
          {changed ? (
            <p role="alert" className="text-sm text-destructive">
              The draft has changed. Reload and compare again before restoring.
            </p>
          ) : null}
          <DialogFooter>
            <DialogClose render={<Button variant="outline">Cancel</Button>} />
            {changed ? (
              <Button
                ref={focusReload}
                onClick={() => reloadWebStudioDocument()}
              >
                Reload and compare
              </Button>
            ) : (
              <Button
                onClick={() => runDetached(restore())}
                disabled={saving || disabled}
              >
                Confirm
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {message ? (
        <p
          role="alert"
          ref={menu?.problemRef}
          className="text-sm text-destructive"
        >
          {isWebStudioRefusal(message)
            ? saveAdvice({
                action: "restore",
                reason: message,
                unconfirmed: Boolean(status?.hasUnconfirmedSave),
                atRisk: false,
              })
            : message}
        </p>
      ) : null}
      {message === NEWER_MENU ? <ReloadMenu /> : null}
    </div>
  );
}

function openedAction(
  list: HTMLOListElement | null,
  target: string | undefined,
) {
  return target && z.guid().safeParse(target).success
    ? list?.querySelector<HTMLElement>(`#version-${target} :is(a, button)`)
    : null;
}

function HistoryList({
  returnTo,
  entries,
  query,
  select,
  url,
}: {
  returnTo: string | undefined;
  entries: z.infer<typeof entry>[];
  query: ReturnType<typeof useHistoryQuery>;
  select: ((id: string) => void) | undefined;
  url: string;
}) {
  const hasMore = query.hasNextPage;
  const list = useRef<HTMLOListElement>(null);
  const announce = useStatusAnnouncer();
  const requestedFrom = useRef<number | null>(null);
  const total = hasMore ? "" : ` of ${entries.length}`;

  const { error, failureView, retry, retrying, failedRetries } = useLoadRetry({
    error: query.isRefetchError ? query.error : null,
    loading: query.isRefetching,
    onRetry: () => query.refetch(),
    landing: () =>
      openedAction(
        list.current,
        select ? returnTo : window.location.hash.split("#version-")[1],
      ) ??
      list.current?.querySelector<HTMLElement>("a, button") ??
      list.current,
  });

  useEffect(() => {
    const target = select
      ? returnTo
      : window.location.hash.split("#version-")[1];

    openedAction(list.current, target)?.focus();
  }, [returnTo, select]);

  useEffect(() => {
    const start = requestedFrom.current;

    if (start === null || query.isFetchingNextPage) {
      return;
    }

    requestedFrom.current = null;

    if (query.isFetchNextPageError) {
      return;
    }

    const added = entries.length - start;

    if (added > 0) {
      const noun = added === 1 ? "version" : "versions";
      announce(`Loaded ${added} older ${noun}. Showing ${entries.length}.`);
    } else if (!hasMore) {
      announce("No older versions.");
    }

    if (!hasMore && document.activeElement === document.body) {
      list.current?.children[Math.min(start, entries.length - 1)]
        ?.querySelector<HTMLElement>("a, button")
        ?.focus();
    }
  }, [
    announce,
    entries.length,
    hasMore,
    query.isFetchingNextPage,
    query.isFetchNextPageError,
  ]);

  return (
    <>
      {error ? (
        <div ref={failureView} className="flex flex-wrap items-center gap-2">
          <p key={failedRetries} role="alert">
            This list may be out of date.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={retry}
            disabled={retrying}
            focusableWhenDisabled
            aria-busy={retrying}
          >
            Try again
          </Button>
        </div>
      ) : null}
      <ol ref={list} className="grid list-none gap-2 p-0">
        {entries.map((item, index) => (
          <li key={item.id} id={`version-${item.id}`} className="min-w-0">
            <Item variant="outline" render={<div />}>
              <ItemContent>
                <SavedEntry item={item} />
              </ItemContent>
              {select ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`${item.current ? "View" : "Compare"} ${item.title}, ${savedTime.format(new Date(item.savedAt))}, entry ${index + 1}${total}`}
                  onClick={() => select(item.id)}
                >
                  {item.current ? "View" : "Compare"}
                </Button>
              ) : (
                <Link
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                  href={`${url}/${item.id}`}
                >
                  {item.current ? "View" : "Compare"}{" "}
                  <span className="sr-only">
                    {item.title}, {savedTime.format(new Date(item.savedAt))},
                    entry {index + 1}
                    {total}
                  </span>
                </Link>
              )}
            </Item>
          </li>
        ))}
      </ol>
      {query.isFetchNextPageError && !query.isFetchingNextPage ? (
        <p role="alert">We couldn’t load older versions. Try again.</p>
      ) : null}
      {query.hasNextPage ? (
        <Button
          type="button"
          className="justify-self-start"
          variant="outline"
          focusableWhenDisabled
          aria-busy={query.isFetchingNextPage}
          disabled={query.isFetching || query.isRefetchError}
          onClick={() => {
            requestedFrom.current = entries.length;
            runDetached(query.fetchNextPage());
          }}
        >
          {query.isFetchingNextPage
            ? "Loading older versions…"
            : "Show older versions"}
        </Button>
      ) : null}
    </>
  );
}

function historyKey(
  endpoint: string,
  id: string,
  menu: boolean,
  version?: string,
) {
  return ["web-studio", endpoint, id, version, menu];
}

type HistoryBatch = z.infer<typeof historyAnswer>;

async function readHistoryBatch(
  endpoint: string,
  id: string,
  menu: boolean,
  version: string | undefined,
  before: string,
  signal: AbortSignal,
) {
  const params = new URLSearchParams(menu ? { menu: id } : { page: id });

  if (version) {
    params.set("version", version);
  }

  if (before) {
    params.set("before", before);
  }

  const response = await fetch(
    `${WEB_STUDIO_API_PATH}/web-studio/${endpoint}?${params}`,
    { signal, cache: "no-store" },
  );

  if (!response.ok) {
    throw new Error("Page history unavailable");
  }

  return historyAnswer.parse((await readJsonBody(response)).body);
}

function useHistoryQuery(
  id: string,
  menu: boolean,
  version: string | undefined,
  enabled: boolean,
) {
  const endpoint = menu ? "menu-history" : "page-history";

  return useInfiniteQuery({
    enabled,
    initialPageParam: { before: "", index: 0 },
    queryKey: historyKey(endpoint, id, menu, version),
    gcTime: menu || version ? 0 : 60_000,
    staleTime: 0,
    refetchOnMount: true,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ client, queryKey, signal, pageParam }) => {
      const previous =
        client.getQueryData<InfiniteData<HistoryBatch>>(queryKey)?.pages;

      const edge =
        previous?.length === pageParam.index + 1 ? previous.at(-1) : undefined;

      const read = (before: string) =>
        readHistoryBatch(endpoint, id, menu, version, before, signal);

      const batch = await read(pageParam.before);
      const oldest = edge?.entries.at(-1)?.id;

      let lastRead = batch.entries;

      while (batch.before) {
        if (
          !oldest ||
          (edge?.before && batch.before <= edge.before) ||
          lastRead.some((item) => item.id === oldest)
        ) {
          break;
        }

        const next = await read(batch.before);

        if (next.before && next.before >= batch.before) {
          throw new Error("History cursor did not advance");
        }

        lastRead = next.entries;
        batch.entries.push(...next.entries);
        batch.before = next.before;
        batch.liveBeforeHistory = next.liveBeforeHistory;
        batch.publicationKnown &&= next.publicationKnown;
      }

      return batch;
    },
    getNextPageParam: (last, pages) =>
      last.before ? { before: last.before, index: pages.length } : null,
  });
}

function History({
  id,
  version,
  actions,
  disabled = false,
}: {
  id: string;
  version: string | undefined;
  actions?: MenuActions;
  disabled?: boolean;
}) {
  const select = actions?.select;
  const menu = Boolean(actions);
  const [returnTo, setReturnTo] = useState<string>();
  const list = useHistoryQuery(id, menu, undefined, !version);
  const comparison = useHistoryQuery(id, menu, version, Boolean(version));
  const query = version ? comparison : list;
  const first = query.data?.pages[0];

  const text = usePageComparison(
    first?.selected,
    version ? first?.current : null,
    undefined,
    menu,
  );

  if (query.isPending) {
    return <p role="status">Loading {menu ? "menu" : "page"} history…</p>;
  }

  if (!first || !query.data) {
    return (
      <div className="grid justify-items-start gap-3">
        <p role="alert">
          We couldn’t open this {menu ? "menu’s" : "page’s"} history.
        </p>
        <Button variant="outline" onClick={() => runDetached(query.refetch())}>
          Try again
        </Button>
      </div>
    );
  }

  const { current, selected } = first;

  const publicationKnown = query.data.pages.every(
    (page) => page.publicationKnown,
  );

  const publicationNotice = publicationKnown ? null : (
    <p className="text-sm text-muted-foreground">
      Publication details are unavailable right now.
    </p>
  );

  const entries = query.data.pages.flatMap((page) => page.entries);
  const chosen = entries.find((item) => item.id === version);
  const url = `${documentUrl(id)}/versions`;

  if (version && selected && chosen) {
    return (
      <>
        {select ? (
          <Button
            type="button"
            variant="outline"
            className="justify-self-start"
            onClick={() => {
              setReturnTo(version);
              select();
            }}
          >
            All versions
          </Button>
        ) : (
          <Link
            className="w-fit text-sm underline underline-offset-4"
            href={`${url}#version-${version}`}
          >
            All versions
          </Link>
        )}
        {menu ? null : (
          <h1 className="text-2xl font-semibold">Compare versions</h1>
        )}
        {publicationNotice}
        <SavedEntry item={chosen} />
        <div className="grid min-w-0 gap-4 md:grid-cols-2">
          <ComparisonGuide text={text} />
          <PageColumn
            heading="Selected version"
            loading={text.loading}
            text={text.original}
            copyText={text.copy.original}
          />
          <PageColumn
            heading="Current draft"
            loading={text.loading}
            text={text.current}
            copyText={text.copy.current}
          />
        </div>
        {chosen.current ? null : (
          <RestoreDraft
            selected={selected}
            title={chosen.title}
            menu={actions}
            disabled={disabled}
            key={version}
            id={id}
            version={version}
            savedAt={current.updatedAt}
          />
        )}
      </>
    );
  }

  return (
    <>
      {menu ? null : <h1 className="text-2xl font-semibold">Page history</h1>}
      {publicationNotice}
      {menu &&
      publicationKnown &&
      query.data.pages.at(-1)?.liveBeforeHistory &&
      !entries.some((item) => item.live) ? (
        <p>The live version is older than this history.</p>
      ) : null}
      {menu && entries.length === 0 ? (
        <p>
          History starts with the next save. Earlier versions of this menu
          weren’t kept.
        </p>
      ) : null}
      {!menu && entries.length === 0 ? <p>No saved versions yet.</p> : null}
      <HistoryList
        returnTo={returnTo}
        entries={entries}
        query={query}
        select={select}
        url={url}
      />
    </>
  );
}

export function PageHistory() {
  const path = usePathname() ?? "";
  const id = versionsDocumentId(path, "pages");
  const version = path.split("/versions/")[1]?.split("/")[0];

  return (
    <div className="mx-auto grid w-full max-w-5xl min-w-0 gap-5 px-4 py-6 sm:px-6">
      {id ? (
        <History id={id} version={version} />
      ) : (
        <p role="alert">This page is unavailable.</p>
      )}
    </div>
  );
}

type MenuStatus = {
  id: string;
  conflict?: "locked" | "editing_moved" | "stale_document";
  takeoverFailed?: boolean;
  otherTab: "takeover" | "reload" | null;
  locked: boolean;
  formDisabled: boolean;
  modified: boolean;
  saving: boolean;
};

function menuAdvice(status: MenuStatus) {
  if (status.takeoverFailed) {
    return "We couldn’t confirm who is editing this menu. Close this window and reload before restoring a version.";
  }

  if (status.conflict === "locked") {
    return "Another editor is working on this menu. Compare your changes before you reload.";
  }

  if (status.locked) {
    return "Another editor is working on this menu. Wait until they finish before restoring a version.";
  }

  if (status.conflict === "stale_document") {
    return "Compare your changes before reloading.";
  }

  if (status.otherTab === "takeover") {
    return "You’re editing this menu in another tab. Close this window and take over editing to restore a version here.";
  }

  if (status.conflict === "editing_moved" || status.otherTab) {
    return "Editing moved to another tab. Close this window and reload before restoring a version.";
  }

  if (status.saving) {
    return "Wait for the save to finish before restoring a version.";
  }

  if (status.modified) {
    return "Save your unsaved changes before restoring a version.";
  }

  return status.formDisabled ? "This menu is read-only." : null;
}

export function MenuHistory(status: MenuStatus) {
  const { id } = status;
  const advice = menuAdvice(status);
  const client = useQueryClient();
  const [version, setVersion] = useState<string>();
  const [open, setOpen] = useState(false);
  const key = loadedSaveKey("navigation", id);
  const result = useSaveStatus(key)?.menuRestore;
  const restored = result === "restored";
  const problem = result === "restored" ? null : result;

  const problemRef = useRef<HTMLParagraphElement>(null);

  const selectedProblem =
    problem && problem.version === version
      ? (problem.message ?? `“${problem.title}” wasn’t restored.`)
      : undefined;

  const [openedWithConflict, setOpenedWithConflict] = useState(false);
  const moved = !openedWithConflict && status.conflict === "editing_moved";

  const recovery =
    restored && status.modified && !status.conflict ? (
      <div role="alert" className="flex flex-wrap items-center gap-2">
        <p>
          The menu was restored as a draft. Your unsaved changes are still here.
          Compare or copy them before you reload.
        </p>
        <PageConflict collection="navigation" id={id} />
        <ReloadMenu />
      </div>
    ) : null;

  useEffect(() => {
    if (restored && !status.modified) {
      reloadWebStudioDocument();
    } else if (restored) {
      runDetached(
        client.invalidateQueries({
          queryKey: historyKey("menu-history", id, true),
          exact: true,
        }),
      );
    }
  }, [client, id, restored, status.modified]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);

        if (next) {
          setOpenedWithConflict(Boolean(status.conflict));
        } else {
          setVersion(undefined);

          if (
            selectedProblem &&
            selectedProblem !== NEWER_MENU &&
            problemRef.current
          ) {
            showMenuRestore(key, null);
          }
        }
      }}
    >
      <DialogTrigger
        render={
          <Button type="button" size="sm" variant="outline">
            Menu history
          </Button>
        }
      />
      {!open && problem ? (
        <p role="alert">
          {problem.uncertain
            ? `“${problem.title}” — `
            : `“${problem.title}” wasn’t restored. `}
          {problem.message}
        </p>
      ) : null}
      {!open && problem?.message === NEWER_MENU ? <ReloadMenu /> : null}
      {open ? null : recovery}
      <DialogContent scrollable className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>
            {version ? "Compare versions" : "Menu history"}
          </DialogTitle>
          <DialogDescription>
            {(!moved &&
              !recovery &&
              status.conflict !== "stale_document" &&
              advice) ||
              "Restoring a version creates a private draft. Visitors will still see the published menu."}
          </DialogDescription>
        </DialogHeader>
        {recovery}
        {moved ? <p role="alert">{advice}</p> : null}
        {status.conflict === "stale_document" ? (
          <div role="alert" className="flex flex-wrap items-center gap-2">
            <p>{NEWER_MENU}</p>
            <PageConflict id={id} collection="navigation" />
            <ReloadMenu />
          </div>
        ) : null}
        <History
          id={id}
          version={version}
          actions={{
            select: setVersion,
            problem:
              selectedProblem === NEWER_MENU &&
              status.conflict === "stale_document"
                ? undefined
                : selectedProblem,
            problemRef,
          }}
          disabled={Boolean(advice) || selectedProblem === NEWER_MENU}
        />
      </DialogContent>
    </Dialog>
  );
}
