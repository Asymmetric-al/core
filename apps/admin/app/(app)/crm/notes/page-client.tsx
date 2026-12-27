"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  isCrmNoteOutcomeUnknown,
  useAdminCrmNotesGrid,
} from "@asym/database/hooks";
import { useIsMobile } from "@asym/lib/hooks/use-mobile";
import {
  DataGridPanel,
  DataGridRowPrimary,
  DataGridSearch,
  DataGridToolbarSpacer,
  DataGridViewOptions,
  dataGridFeatures,
  useTable,
  DataGridSortSelect,
} from "@asym/ui/components/data-grid-panel";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Item,
  ItemContent,
  ItemDescription,
} from "@asym/ui/components/shadcn/item";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import {
  AlertTriangle,
  ArrowLeft,
  FileText,
  Network,
  Plus,
  SearchX,
  ShieldAlert,
  X,
} from "lucide-react";
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";

import {
  CRM_NOTE_COLUMN_TIERS,
  CRM_NOTE_FILL_COLUMN_ID,
  CrmNoteLinkedRecord,
  CrmNoteRestrictedBadge,
  CrmNoteVisibility,
  getCrmNoteColumns,
} from "./columns";
import {
  CrmDataSources,
  CrmRefreshButton,
  CrmSkipLink,
  crmPanelError,
  crmRefreshNotice,
  isCrmPermissionError,
  formatCrmDate,
} from "../crm-display";
import { crmVirtualOptions, useCrmVirtualAllowance } from "../crm-virtual";
import { useCrmGridLayout } from "../use-crm-grid-layout";
import { runDetached } from "../../_lib/route-guards";

import type { CrmNoteRow } from "@asym/database/hooks";
import type { DataGridRow } from "@asym/ui/components/data-grid-panel";
import type { SubmitEvent } from "react";

import {
  CRM_NOTES_PAGE_META,
  CRM_PAGE_META,
} from "@/components/table-page-meta";

/** Estimated note row height (title plus a two-line preview). */
const NOTE_ROW_HEIGHT = 68;

/** Server sort choices for phones, where the table headers are not shown. */
const CRM_NOTE_SORT_LABELS = {
  "updatedAt:desc": "Updated: newest",
  "updatedAt:asc": "Updated: oldest",
  "title:asc": "Title: A–Z",
  "title:desc": "Title: Z–A",
} satisfies Record<string, string>;

const TITLE_MAX = 160;
const NOTE_SAVE_TOAST_ID = "crm-note-save";
const NOTE_TITLE_FIELD_ID = "crm-note-title";

/** The notes list's box: the "Skip to notes" link's target. */
const CRM_NOTES_LIST_ID = "crm-notes-list";
const BODY_MAX = 10_000;

function CrmNoteMobileRow({
  note,
  onOpen,
}: {
  note: CrmNoteRow;
  onOpen: (note: CrmNoteRow) => void;
}) {
  return (
    // The title control stretches over the card, so the whole card opens it.
    <div className="relative rounded-md transition-colors hover:bg-accent/40 has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
      <Item variant="outline" size="sm" render={<div />}>
        <ItemContent className="min-w-0">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <DataGridRowPrimary
              className="after:absolute after:inset-0"
              onClick={() => onOpen(note)}
            >
              <span className="text-sm font-medium wrap-anywhere whitespace-normal">
                {note.title}
              </span>
            </DataGridRowPrimary>
            <CrmNoteRestrictedBadge note={note} />
          </div>
          <ItemDescription>{note.bodyPreview}</ItemDescription>
          {/* The linked record has its own line (wrapping to two), so a long
              name is not cut off after the author and date. */}
          {note.linkedRecordLabel ? (
            <p className="line-clamp-2 text-xs wrap-break-word text-muted-foreground">
              {`Linked to ${note.linkedRecordLabel}`}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {note.authorName || "Mission Control"} ·{" "}
            {formatCrmDate(note.updatedAt) ?? "—"}
          </p>
        </ItemContent>
      </Item>
    </div>
  );
}

function CrmNotesCount({
  count,
  searching,
  updating,
}: {
  count: number;
  searching: boolean;
  updating: boolean;
}) {
  if (updating) {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Updating notes…
      </p>
    );
  }

  if (count === 0) {
    return null;
  }

  return (
    <p className="text-xs text-muted-foreground tabular-nums">
      {`${count} ${count === 1 ? "note" : "notes"}${
        searching ? " match this search" : ""
      }`}
    </p>
  );
}

function CrmNoteDialog({
  note,
  onClose,
}: {
  note: CrmNoteRow | null;
  onClose: () => void;
}) {
  // A long note opens at its title, not scrolled to the Close button.
  const headerRef = useRef<HTMLDivElement>(null);

  return (
    <Dialog
      open={note !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      {note ? (
        // The title, author, linked record and Close stay pinned while a
        // long note (up to 10,000 characters) scrolls between them.
        <DialogContent
          scrollable
          // The pinned header holds the close button: the dialog's own one
          // would scroll away with the note.
          showCloseButton={false}
          initialFocus={headerRef}
          className="sm:max-w-lg"
        >
          <div
            ref={headerRef}
            tabIndex={-1}
            data-slot="crm-note-dialog-header"
            className="sticky -top-6 z-10 -mx-6 -mt-6 flex flex-col gap-4 border-b bg-background px-6 pt-6 pb-4 outline-none"
          >
            <div className="flex items-start gap-2">
              <DialogHeader className="min-w-0 flex-1">
                <DialogTitle>{note.title}</DialogTitle>
                <DialogDescription>
                  {note.authorName || "Mission Control"} · Updated{" "}
                  {formatCrmDate(note.updatedAt) ?? "—"}
                </DialogDescription>
              </DialogHeader>
              <DialogClose
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Close"
                    className="-me-3 -mt-3 shrink-0"
                  />
                }
              >
                <X aria-hidden="true" />
              </DialogClose>
            </div>
            <dl className="grid grid-cols-2 gap-4 rounded-lg border px-4 py-3">
              <div className="flex min-w-0 flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Linked record</dt>
                <dd className="text-sm">
                  <CrmNoteLinkedRecord note={note} />
                </dd>
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Visibility</dt>
                <dd className="text-sm">
                  <CrmNoteVisibility note={note} />
                </dd>
              </div>
            </dl>
          </div>
          <p className="text-sm leading-relaxed whitespace-pre-wrap text-foreground">
            {note.body || note.bodyPreview}
          </p>
          {/* The negative inset cancels the dialog's padding, so the row sits
              flush with its bottom edge. */}
          <div
            data-slot="crm-note-dialog-footer"
            className="sticky -bottom-6 z-10 -mx-6 -mb-6 border-t bg-background px-6 pt-4 pb-6"
          >
            <DialogFooter showCloseButton />
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

/**
 * Why notes cannot be written right now, or null when they can. The server
 * still authorizes every save; this only keeps the page from offering a form
 * that cannot work. A failed read that is not an access denial keeps writing
 * on, since the save may still succeed.
 */
function crmNoteWriteBlocker(input: {
  configured: boolean;
  missing: readonly string[];
  isLoading: boolean;
  hasNotes: boolean;
  tableError: Error | null | undefined;
}): string | null {
  if (!input.configured || input.missing.length > 0) {
    return "CRM notes are not available in this environment.";
  }

  if (isCrmPermissionError(input.tableError)) {
    return "You need staff CRM access to add notes.";
  }

  if (input.isLoading && !input.hasNotes && !input.tableError) {
    return "Checking your CRM access…";
  }

  return null;
}

/** The muted "(required)" after a field label; the input says it too. */
function RequiredMark() {
  return (
    <span aria-hidden="true" className="font-normal text-muted-foreground">
      (required)
    </span>
  );
}

function crmNoteInputBlocker(title: string, body: string): string | null {
  if (!title.trim()) {
    return body.trim()
      ? "Add a title to save."
      : "Add a title and note to save.";
  }

  return body.trim() ? null : "Add the note body to save.";
}

function isRefreshError(
  result: { isError?: boolean } | null | undefined,
): boolean {
  return Boolean(result?.isError);
}

function CrmNoteComposer({
  clearPendingNote,
  createNote,
  isCreatingNote,
  onRefresh,
  writeBlocker,
}: {
  clearPendingNote?: () => void;
  createNote: ReturnType<typeof useAdminCrmNotesGrid>["createNote"];
  isCreatingNote: boolean;
  onRefresh: ReturnType<typeof useAdminCrmNotesGrid>["onRefresh"];
  writeBlocker: string | null;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");

  const [unconfirmed, setUnconfirmed] = useState<{
    message: string;
    readFailed: boolean;
  } | null>(null);

  const [isRefreshingAfterUnconfirmed, setIsRefreshingAfterUnconfirmed] =
    useState(false);

  const saveBlocker = writeBlocker ?? crmNoteInputBlocker(title, body);
  const saveHintId = useId();
  const locked = isCreatingNote || unconfirmed !== null;

  const saveHint =
    saveBlocker ??
    (unconfirmed
      ? "Check the notes list before trying again or clearing this draft."
      : "Staff with CRM access in your organization can read this note as soon as you save it.");

  const formRef = useRef<HTMLFormElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const refreshButtonRef = useRef<HTMLButtonElement>(null);
  const clearButtonRef = useRef<HTMLButtonElement>(null);
  const parkedRef = useRef(false);
  const unconfirmedRef = useRef(unconfirmed);
  const refreshSeqRef = useRef(0);
  const restoreRefreshFocusRef = useRef(false);
  const saveDisabled = !!saveBlocker || isCreatingNote;

  let submitLabel = "Save note";

  if (isCreatingNote) {
    submitLabel = "Saving...";
  } else if (unconfirmed) {
    submitLabel = "Try again";
  }

  // A disabled submit button drops focus to the page, so focus waits on the
  // busy form, then goes to Save, or to Title once a saved note clears it.
  // Only parked focus moves on: Safari focuses the form on a button click.
  useLayoutEffect(() => {
    const save = saveRef.current;

    if (saveDisabled && document.activeElement === save) {
      if (isCreatingNote) {
        formRef.current?.focus({ preventScroll: true });
        parkedRef.current = true;
      } else {
        // A blocked composer disables Title too.
        (writeBlocker ? formRef.current : titleRef.current)?.focus();
      }

      return;
    }

    if (isCreatingNote || !parkedRef.current) {
      return;
    }

    parkedRef.current = false;

    if (document.activeElement !== formRef.current) {
      return;
    }

    (saveDisabled ? titleRef.current : save)?.focus();
  }, [isCreatingNote, saveDisabled, writeBlocker]);

  useLayoutEffect(() => {
    if (
      !restoreRefreshFocusRef.current ||
      !unconfirmed ||
      unconfirmed.readFailed
    ) {
      return;
    }

    restoreRefreshFocusRef.current = false;

    if (isCreatingNote) {
      formRef.current?.focus({ preventScroll: true });

      return;
    }

    (saveDisabled ? clearButtonRef.current : saveRef.current)?.focus();
  }, [isCreatingNote, saveDisabled, unconfirmed]);

  async function refreshAfterUnconfirmed() {
    const seq = refreshSeqRef.current + 1;
    refreshSeqRef.current = seq;
    setIsRefreshingAfterUnconfirmed(true);

    try {
      const failed = isRefreshError(await onRefresh());

      if (refreshSeqRef.current !== seq) {
        return;
      }

      setIsRefreshingAfterUnconfirmed(false);

      if (!failed && document.activeElement === refreshButtonRef.current) {
        restoreRefreshFocusRef.current = true;
      }

      setUnconfirmed((prev) => (prev ? { ...prev, readFailed: failed } : prev));
    } catch {
      if (refreshSeqRef.current !== seq) {
        return;
      }

      setIsRefreshingAfterUnconfirmed(false);
      setUnconfirmed((prev) => (prev ? { ...prev, readFailed: true } : prev));
    }
  }

  function clearAfterCheck() {
    if (isCreatingNote) {
      return;
    }

    refreshSeqRef.current += 1;
    restoreRefreshFocusRef.current = false;
    setIsRefreshingAfterUnconfirmed(false);
    unconfirmedRef.current = null;
    setUnconfirmed(null);
    clearPendingNote?.();
    setTitle("");
    setBody("");
    toast.dismiss(NOTE_SAVE_TOAST_ID);
    (writeBlocker ? formRef.current : titleRef.current)?.focus();
  }

  async function submitNote() {
    if (saveDisabled) {
      return;
    }

    try {
      await createNote({
        body,
        title,
      });
      refreshSeqRef.current += 1;
      restoreRefreshFocusRef.current = false;
      setIsRefreshingAfterUnconfirmed(false);
      unconfirmedRef.current = null;
      setUnconfirmed(null);
      setBody("");
      setTitle("");
      toast.success("CRM note saved", {
        id: NOTE_SAVE_TOAST_ID,
        description: "Everyone with CRM access can read it now.",
      });
    } catch (error) {
      if (isCrmNoteOutcomeUnknown(error)) {
        const nextUnconfirmed = { message: error.message, readFailed: false };
        unconfirmedRef.current = nextUnconfirmed;
        setUnconfirmed(nextUnconfirmed);
        runDetached(refreshAfterUnconfirmed());
        toast.error("CRM note may have been saved", {
          id: NOTE_SAVE_TOAST_ID,
          description: error.message,
        });

        return;
      }

      if (unconfirmedRef.current !== null) {
        toast.error("CRM note may have been saved", {
          id: NOTE_SAVE_TOAST_ID,
          description:
            error instanceof Error ? error.message : "Unexpected CRM error.",
        });

        return;
      }

      toast.error("CRM note was not saved", {
        id: NOTE_SAVE_TOAST_ID,
        description:
          error instanceof Error ? error.message : "Unexpected CRM error.",
      });
    }
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    runDetached(submitNote());
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>New note</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form
          ref={formRef}
          tabIndex={-1}
          aria-busy={isCreatingNote}
          className="flex flex-col gap-4 outline-none"
          onSubmit={handleSubmit}
        >
          {unconfirmed ? (
            <Alert variant="destructive">
              <AlertTriangle aria-hidden="true" className="size-4" />
              <AlertTitle>CRM note may have been saved</AlertTitle>
              <AlertDescription>
                <p>{unconfirmed.message}</p>
                {unconfirmed.readFailed ? (
                  <p>
                    The notes list couldn’t be refreshed either, so this note is
                    still not confirmed.
                  </p>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-2">
                  {unconfirmed.readFailed ? (
                    <Button
                      ref={refreshButtonRef}
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isRefreshingAfterUnconfirmed}
                      focusableWhenDisabled={isRefreshingAfterUnconfirmed}
                      onClick={() => runDetached(refreshAfterUnconfirmed())}
                    >
                      {isRefreshingAfterUnconfirmed ? <Spinner /> : null}
                      {isRefreshingAfterUnconfirmed
                        ? "Refreshing..."
                        : "Refresh notes"}
                    </Button>
                  ) : null}
                  <Button
                    ref={clearButtonRef}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isCreatingNote}
                    onClick={clearAfterCheck}
                  >
                    Clear draft
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          ) : null}
          <FieldGroup>
            <Field data-disabled={writeBlocker ? true : undefined}>
              <FieldLabel htmlFor={NOTE_TITLE_FIELD_ID}>
                Title <RequiredMark />
              </FieldLabel>
              <Input
                ref={titleRef}
                id={NOTE_TITLE_FIELD_ID}
                required
                readOnly={locked}
                disabled={!!writeBlocker}
                maxLength={TITLE_MAX}
                aria-describedby="crm-note-title-count"
                value={title}
                onChange={(event) => {
                  if (!locked) {
                    setTitle(event.target.value);
                  }
                }}
              />
              <FieldDescription id="crm-note-title-count">
                {title.length.toLocaleString()} / {TITLE_MAX.toLocaleString()}{" "}
                characters
              </FieldDescription>
            </Field>
            <Field data-disabled={writeBlocker ? true : undefined}>
              <FieldLabel htmlFor="crm-note-body">
                Body <RequiredMark />
              </FieldLabel>
              <Textarea
                id="crm-note-body"
                required
                readOnly={locked}
                disabled={!!writeBlocker}
                rows={6}
                maxLength={BODY_MAX}
                aria-describedby="crm-note-body-count"
                value={body}
                onChange={(event) => {
                  if (!locked) {
                    setBody(event.target.value);
                  }
                }}
              />
              <FieldDescription id="crm-note-body-count">
                {body.length.toLocaleString()} / {BODY_MAX.toLocaleString()}{" "}
                characters
              </FieldDescription>
            </Field>
          </FieldGroup>
          <div className="flex flex-col gap-2">
            <Button
              ref={saveRef}
              type="submit"
              className="w-full"
              disabled={saveDisabled}
              focusableWhenDisabled={isCreatingNote}
              aria-describedby={saveHintId}
            >
              {isCreatingNote ? <Spinner /> : null}
              {submitLabel}
            </Button>
            <p id={saveHintId} className="text-sm text-muted-foreground">
              {saveHint}
            </p>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

const NO_NOTES: CrmNoteRow[] = [];

export function CrmNotesWorkspace({
  grid,
}: {
  grid: ReturnType<typeof useAdminCrmNotesGrid>;
}) {
  const {
    clearPendingNote,
    configured,
    createNote,
    dataUpdatedAt,
    hasMore,
    isCreatingNote,
    isFetchingMore,
    isLoading,
    isUpdating,
    listKey,
    loadMore,
    missing,
    mode,
    notes: loadedRows,
    hasIncompleteRows,
    onRefresh,
    onRetry,
    onSearchChange,
    onSortingChange,
    search,
    sorting,
    refreshError,
    tableError: queryError,
    totalCount,
  } = grid;

  const notes = hasIncompleteRows ? NO_NOTES : loadedRows;

  const tableError =
    queryError ??
    (hasIncompleteRows
      ? new Error("The note list is incomplete. Retry to load it again.")
      : null);

  const isMobile = useIsMobile();

  const writeBlocker = crmNoteWriteBlocker({
    configured,
    hasNotes: notes.length > 0,
    isLoading,
    missing,
    tableError,
  });

  const [openNote, setOpenNoteState] = useState<CrmNoteRow | null>(null);

  // A save toast lingers a few seconds; on phones it would sit over the
  // bottom of the note just opened, so opening a note clears it.
  const setOpenNote = useCallback((note: CrmNoteRow | null) => {
    if (note) {
      toast.dismiss(NOTE_SAVE_TOAST_ID);
    }

    setOpenNoteState(note);
  }, []);

  const columns = useMemo(
    () => getCrmNoteColumns({ onOpenNote: setOpenNote }),
    [setOpenNote],
  );

  const { panelRef, columnVisibility, columnSizing, onColumnVisibilityChange } =
    useCrmGridLayout({
      columns,
      fillColumnId: CRM_NOTE_FILL_COLUMN_ID,
      tiers: CRM_NOTE_COLUMN_TIERS,
    });

  const virtualAllowance = useCrmVirtualAllowance(panelRef);

  const table = useTable({
    features: dataGridFeatures,
    data: notes,
    columns,
    getRowId: (row) => row.id,
    state: { sorting, columnVisibility, columnSizing },
    onSortingChange,
    onColumnVisibilityChange,
    manualSorting: true,
    // The notes hook pages by cursor; show every loaded note.
    manualPagination: true,
  });

  const searching = search.trim().length > 0;

  const searchBox = (
    <DataGridSearch
      label="Search CRM notes"
      placeholder="Search notes…"
      value={search}
      onValueChange={onSearchChange}
      className={isMobile ? "min-w-0 flex-1" : undefined}
    />
  );

  return (
    <PageShell
      title={CRM_NOTES_PAGE_META.title}
      description={CRM_NOTES_PAGE_META.description}
      density={CRM_PAGE_META.density}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {/* Below xl the composer sits after the list; jump straight to it. */}
          <Button
            size="sm"
            className="xl:hidden"
            disabled={!!writeBlocker}
            onClick={() =>
              document
                .querySelector<HTMLElement>(`#${NOTE_TITLE_FIELD_ID}`)
                ?.focus()
            }
          >
            <Plus aria-hidden="true" />
            New note
          </Button>
          <Link
            href="/crm"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <ArrowLeft aria-hidden="true" />
            CRM
          </Link>
          <Link
            href="/crm/relationships"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <Network aria-hidden="true" />
            Relationships
          </Link>
        </div>
      }
    >
      <div className="grid items-start gap-6 xl:grid-cols-3">
        <section
          aria-label="Notes list"
          className="relative flex min-w-0 flex-col gap-4 xl:col-span-2"
        >
          {/* The page actions and the toolbar put dozens of Tab stops
              before the first note. */}
          <CrmSkipLink targetId={CRM_NOTES_LIST_ID}>Skip to notes</CrmSkipLink>
          {missing.length > 0 ? (
            <Alert variant="warning">
              <ShieldAlert />
              <AlertTitle>CRM notes unavailable</AlertTitle>
              <AlertDescription>
                CRM notes are not available in this environment.
              </AlertDescription>
            </Alert>
          ) : null}

          {/* Measured so the note column can take the width the others
              leave; the skip link's target. */}
          <div
            ref={panelRef}
            id={CRM_NOTES_LIST_ID}
            tabIndex={-1}
            className="min-w-0 scroll-mt-4 outline-none"
          >
            <DataGridPanel
              table={table}
              recordCount={notes.length}
              label="CRM notes"
              isLoading={isLoading || (isUpdating && notes.length === 0)}
              tableLayout={{ width: "fixed" }}
              // Long lists scroll inside the panel and load the next page
              // near the end; phones get a "Load more" button.
              virtual={crmVirtualOptions({
                rowCount: notes.length,
                rowHeight: NOTE_ROW_HEIGHT,
                hasMore,
                isFetchingMore,
                loadMore,
                listKey,
                dataUpdatedAt,
                noun: ["note", "notes"],
                allowance: virtualAllowance,
              })}
              // An access denial reads "Access required", without a Retry.
              error={crmPanelError(tableError, {
                resource: "CRM notes",
                onRetry: () => {
                  runDetached(onRefresh());
                },
              })}
              refreshError={crmRefreshNotice(refreshError, {
                resource: "CRM notes",
                onRetry,
              })}
              empty={
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      {searching ? (
                        <SearchX aria-hidden="true" />
                      ) : (
                        <FileText aria-hidden="true" />
                      )}
                    </EmptyMedia>
                    <EmptyTitle>No CRM notes</EmptyTitle>
                    <EmptyDescription>
                      {searching
                        ? "No notes match this search."
                        : "Notes you save appear here."}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              }
              renderMobileRow={(row: DataGridRow<CrmNoteRow>) => (
                <CrmNoteMobileRow note={row.original} onOpen={setOpenNote} />
              )}
              toolbar={
                isMobile ? (
                  // Phones keep Refresh beside the search as a named icon
                  // button; the cards have no headers, so sorting follows.
                  <>
                    <div className="flex w-full min-w-0 items-center gap-2">
                      {searchBox}
                      <CrmRefreshButton
                        compact
                        refreshing={isLoading || isUpdating}
                        onRefresh={onRefresh}
                      />
                    </div>
                    <DataGridSortSelect
                      label="Sort notes"
                      options={CRM_NOTE_SORT_LABELS}
                      fallback="updatedAt:desc"
                      sorting={sorting}
                      onSortingChange={onSortingChange}
                    />
                  </>
                ) : (
                  <>
                    {searchBox}
                    <DataGridToolbarSpacer />
                    <div className="ms-auto flex items-center gap-2">
                      <CrmRefreshButton
                        refreshing={isLoading || isUpdating}
                        onRefresh={onRefresh}
                      />
                      {/* Columns only exist in the table layout. */}
                      <DataGridViewOptions table={table} />
                    </div>
                  </>
                )
              }
              // Only with something to say: an empty list ends at the card
              // edge rather than a blank footer band.
              footer={
                notes.length > 0 || !configured ? (
                  <div className="flex flex-col gap-4">
                    <CrmNotesCount
                      count={totalCount ?? notes.length}
                      searching={searching}
                      updating={isUpdating}
                    />
                    {/* Provenance only when it needs attention. */}
                    {configured ? null : (
                      <CrmDataSources mode={mode} configured={configured} />
                    )}
                  </div>
                ) : undefined
              }
            />
          </div>
        </section>

        <aside aria-label="New note" className="min-w-0">
          <CrmNoteComposer
            clearPendingNote={clearPendingNote}
            createNote={createNote}
            isCreatingNote={isCreatingNote}
            onRefresh={onRefresh}
            writeBlocker={writeBlocker}
          />
        </aside>
      </div>

      <CrmNoteDialog note={openNote} onClose={() => setOpenNote(null)} />
    </PageShell>
  );
}

export default function CrmNotesPageClient() {
  return <CrmNotesWorkspace grid={useAdminCrmNotesGrid()} />;
}
