"use client";

import { readJsonBody } from "@asym/lib/http/fetch-result";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { formatAdminURL } from "payload/shared";
import { useId, useMemo, useRef, useState } from "react";
import { z } from "zod";

import { runDetached } from "../../../../../lib/detached";
import {
  buildPageAddressMap,
  pageAddressFromParts,
} from "../../../../cms/page-address";
import {
  sameInstant,
  staleDocumentAnswer,
  PAGE_OPEN_IN_ANOTHER_TAB,
  WEB_STUDIO_LOADED_AT_HEADER,
} from "../../../../cms/stale-document";
import { documentReferenceId } from "../../collections/shared/document-workspace/use-document-release-head";
import { ParentPagePicker } from "../shared/ParentPagePicker";

import type { PagePublication } from "../../collections/shared/list-workspace/page-publication";
import type { SitePageSummary } from "../shared/page-tree-model";

const MOVE_UNCONFIRMED =
  "Couldn’t save the move. Check your connection and try again.";

const serverErrorSchema = z.object({
  error: z.string().min(1).optional().catch(undefined),
  message: z.string().min(1).optional().catch(undefined),
  errors: z
    .array(
      z.object({
        message: z.string().min(1).optional().catch(undefined),
        data: z
          .object({
            errors: z
              .array(
                z.object({
                  message: z.string().min(1).optional().catch(undefined),
                }),
              )
              .optional()
              .catch(undefined),
          })
          .optional()
          .catch(undefined),
      }),
    )
    .optional()
    .catch(undefined),
});

const reconcilePageSchema = z.object({
  id: z.string().trim().min(1),
  parentPage: documentReferenceId.unwrap(),
  updatedAt: z.iso.datetime({ offset: true }),
});

const moveReceiptSchema = z.object({
  doc: reconcilePageSchema
    .pick({ id: true, parentPage: true })
    .partial({ parentPage: true }),
});

const reconcileEnvelopeSchema = z.union([
  z.object({ doc: reconcilePageSchema }).transform(({ doc }) => doc),
  reconcilePageSchema,
]);

type ServerErrorBody = z.infer<typeof serverErrorSchema>;

function readRefusalMessage(
  parsed: ServerErrorBody | undefined,
): string | null {
  if (!parsed) {
    return null;
  }

  return (
    parsed.errors?.at(0)?.data?.errors?.at(0)?.message ??
    parsed.errors?.at(0)?.message ??
    parsed.error ??
    parsed.message ??
    null
  );
}

export type MovePageResult = {
  page: SitePageSummary;
  parentPage: string | null;
  message: string;
};

export type MovePageDialogProps = {
  open: boolean;
  apiRoute: string;
  page: SitePageSummary;
  pages: readonly SitePageSummary[];
  publication?: PagePublication;
  onChosenParentChange?: (parentId: string | null) => void;
  onReloadList?: () => void;
  onMoved: (result: MovePageResult) => void;
  onClose: () => void;
};

export function MovePageDialog({
  open,
  apiRoute,
  page,
  pages,
  publication,
  onChosenParentChange,
  onReloadList,
  onMoved,
  onClose,
}: MovePageDialogProps) {
  const initialParent = page.parentPage?.trim().toLowerCase() || null;

  const [chosenParent, setChosenParent] = useState<string | null>(
    initialParent,
  );

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [staleConflict, setStaleConflict] = useState(false);
  const [needsReconcile, setNeedsReconcile] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const pickerId = useId();
  const pickerLabelId = useId();
  const addressNoteId = useId();

  const addresses = useMemo(() => buildPageAddressMap(pages), [pages]);

  const pageIdLower = page.id.trim().toLowerCase();
  const normalizedChosen = chosenParent?.trim().toLowerCase() || null;
  const unchanged = normalizedChosen === initialParent;

  const pageLivePath = publication?.paths?.[pageIdLower] ?? null;

  const initialParentDoc = useMemo(
    () =>
      initialParent
        ? (pages.find(
            (candidate) => candidate.id.trim().toLowerCase() === initialParent,
          ) ?? null)
        : null,
    [initialParent, pages],
  );

  const chosenParentDoc = useMemo(
    () =>
      normalizedChosen
        ? (pages.find(
            (candidate) =>
              candidate.id.trim().toLowerCase() === normalizedChosen,
          ) ?? null)
        : null,
    [normalizedChosen, pages],
  );

  const initialParentLivePath = initialParent
    ? (publication?.paths?.[initialParent] ?? null)
    : null;

  const chosenParentLivePath = normalizedChosen
    ? (publication?.paths?.[normalizedChosen] ?? null)
    : null;

  const initialParentTitle =
    initialParentDoc?.title.trim() || initialParentDoc?.slug || null;

  const chosenParentTitle =
    chosenParentDoc?.title.trim() || chosenParentDoc?.slug || null;

  const chosenParentKnown =
    !normalizedChosen ||
    publication?.status === "ready" ||
    Boolean(normalizedChosen && publication?.states[normalizedChosen]);

  let nextAddress: string | null = null;
  let chosenParentNeedsPublishing = false;

  if (!normalizedChosen) {
    nextAddress = pageAddressFromParts(page.slug, null);
  } else if (publication) {
    if (chosenParentLivePath) {
      nextAddress = pageAddressFromParts(page.slug, chosenParentLivePath);
    } else if (chosenParentKnown) {
      chosenParentNeedsPublishing = true;
    }
  } else {
    const fallbackParentAddress = addresses.get(normalizedChosen) ?? null;

    nextAddress = fallbackParentAddress
      ? pageAddressFromParts(page.slug, fallbackParentAddress)
      : null;
  }

  let addressDescription: string;

  if (unchanged) {
    if (pageLivePath) {
      addressDescription = `Current address: ${pageLivePath}`;
    } else if (!initialParent) {
      addressDescription = `Current address: ${pageAddressFromParts(page.slug) ?? `/${page.slug}`}`;
    } else if (publication) {
      if (initialParentLivePath) {
        addressDescription = `Current address: ${pageAddressFromParts(page.slug, initialParentLivePath) ?? ""}`;
      } else if (
        publication.status === "loading" &&
        !(initialParent in publication.states)
      ) {
        addressDescription = "Checking the current address…";
      } else if (publication.status === "unavailable") {
        addressDescription = "Couldn’t check the current address.";
      } else {
        const label = initialParentTitle
          ? `“${initialParentTitle}”`
          : "the parent page";

        addressDescription = `Publish ${label} first to publish “${page.title}”.`;
      }
    } else {
      const fallback = addresses.get(pageIdLower);
      addressDescription = fallback
        ? `Current address: ${fallback}`
        : "Couldn’t check the current address.";
    }
  } else if (chosenParentNeedsPublishing) {
    const label = chosenParentTitle
      ? `“${chosenParentTitle}”`
      : "the parent page";

    addressDescription = `Publish ${label} first before publishing “${page.title}” here.`;
  } else if (nextAddress) {
    addressDescription = `New address: ${nextAddress}`;
  } else if (publication?.status === "loading") {
    addressDescription = "Checking the new address…";
  } else {
    addressDescription = "Couldn’t check the new address.";
  }

  function buildMoveSuccessMessage(): string {
    if (chosenParentNeedsPublishing) {
      const label = chosenParentTitle
        ? `“${chosenParentTitle}”`
        : "the parent page";

      return `Moved “${page.title}” in drafts. Publish ${label} first, then publish “${page.title}”.`;
    }

    if (pageLivePath && nextAddress && nextAddress === pageLivePath) {
      return `Moved “${page.title}” back to its live address (${pageLivePath}).`;
    }

    if (pageLivePath) {
      return `Not public yet. Publish “${page.title}” to change its address.`;
    }

    if (
      publication &&
      (publication.status === "ready" || pageIdLower in publication.states)
    ) {
      return `Moved “${page.title}” in drafts. Publish “${page.title}” when it’s ready to go live.`;
    }

    return `Not public yet. Publish “${page.title}” to change its address.`;
  }

  async function reconcileLostMove(): Promise<
    | { kind: "already_moved"; updatedAt: string }
    | { kind: "stale" }
    | { kind: "retry_patch" }
    | { kind: "offline" }
  > {
    const response = await fetch(
      formatAdminURL({
        apiRoute,
        path: `/pages/${encodeURIComponent(page.id)}?draft=true&depth=0`,
      }),
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      },
    ).catch(() => null);

    if (!response || !response.ok) {
      return { kind: "offline" };
    }

    const { body } = await readJsonBody(response);
    const parsed = reconcileEnvelopeSchema.safeParse(body).data;

    if (!parsed || parsed.id.toLowerCase() !== pageIdLower) {
      return { kind: "offline" };
    }

    const serverParent = parsed.parentPage?.trim().toLowerCase() ?? null;

    if (serverParent === normalizedChosen) {
      return { kind: "already_moved", updatedAt: parsed.updatedAt };
    }

    if (!sameInstant(parsed.updatedAt, page.updatedAt)) {
      return { kind: "stale" };
    }

    return { kind: "retry_patch" };
  }

  function finishMove(savedPage: SitePageSummary) {
    setNeedsReconcile(false);
    setSaving(false);
    onMoved({
      page: savedPage,
      parentPage: chosenParent,
      message: buildMoveSuccessMessage(),
    });
  }

  async function checkPendingMove(message = MOVE_UNCONFIRMED) {
    const reconciled = await reconcileLostMove();
    setNeedsReconcile(reconciled.kind === "offline");

    if (reconciled.kind === "already_moved") {
      finishMove({
        ...page,
        parentPage: chosenParent,
        updatedAt: reconciled.updatedAt,
      });
    } else if (reconciled.kind === "stale") {
      setSaving(false);
      setStaleConflict(true);
      setError(
        "Somebody else saved this page since you opened the list. Reload the list and try again.",
      );
    } else if (reconciled.kind === "offline") {
      setSaving(false);
      setError(message);
    }

    return reconciled.kind;
  }

  async function submitMove(form: HTMLFormElement) {
    if (saving || unchanged) {
      return;
    }

    if (form.contains(document.activeElement)) {
      title.current?.focus();
    }

    setSaving(true);
    setError(null);
    setStaleConflict(false);

    if (needsReconcile && (await checkPendingMove()) !== "retry_patch") {
      return;
    }

    const headers = new Headers({
      "Content-Type": "application/json",
    });

    if (page.updatedAt) {
      headers.set(WEB_STUDIO_LOADED_AT_HEADER, page.updatedAt);
    }

    const response = await fetch(
      formatAdminURL({
        apiRoute,
        path: `/pages/${encodeURIComponent(page.id)}?draft=true&depth=0`,
      }),
      {
        method: "PATCH",
        credentials: "include",
        headers,
        body: JSON.stringify({ parentPage: chosenParent }),
      },
    ).catch(() => null);

    const body = response ? (await readJsonBody(response)).body : null;

    const refusal = readRefusalMessage(serverErrorSchema.safeParse(body).data);

    if (!response || response.ok || response.status >= 500) {
      const receipt = response?.ok
        ? moveReceiptSchema.safeParse(body).data?.doc
        : undefined;

      if (
        receipt?.id.toLowerCase() === pageIdLower &&
        (receipt.parentPage === undefined ||
          (receipt.parentPage?.toLowerCase() ?? null) === normalizedChosen)
      ) {
        finishMove(page);

        return;
      }

      const message = response?.ok
        ? MOVE_UNCONFIRMED
        : (refusal ?? MOVE_UNCONFIRMED);

      if ((await checkPendingMove(message)) === "retry_patch") {
        setSaving(false);
        setError(message);
      }

      return;
    }

    setSaving(false);

    const conflict =
      response.status === 409 ? staleDocumentAnswer.parse(body) : null;

    if (conflict?.code === "editing_moved") {
      setError(PAGE_OPEN_IN_ANOTHER_TAB);

      return;
    }

    if (conflict) {
      setStaleConflict(true);
      setError(
        "Somebody else saved this page since you opened the list. Reload the list and try again.",
      );

      return;
    }

    setError(refusal ?? "Couldn’t move this page. Try again.");
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !saving) {
          onClose();
        }
      }}
    >
      <DialogContent finalFocus={false}>
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            <span className="wrap-anywhere">Move “{page.title}”</span>
          </DialogTitle>
          <DialogDescription>
            Choose where this page should live. Moving a draft does not change
            the live website until you publish it.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            runDetached(submitMove(event.currentTarget));
          }}
        >
          <Field data-invalid={Boolean(error) || undefined}>
            <FieldLabel id={pickerLabelId} htmlFor={pickerId}>
              New parent page
            </FieldLabel>
            <ParentPagePicker
              id={pickerId}
              value={chosenParent}
              pages={pages}
              subjectId={page.id}
              disabled={saving}
              invalid={Boolean(error)}
              aria-labelledby={pickerLabelId}
              aria-describedby={addressNoteId}
              onChange={(nextParent) => {
                setChosenParent(nextParent);
                onChosenParentChange?.(nextParent);
                setError(null);
                setStaleConflict(false);
                setNeedsReconcile(false);
              }}
            />
            <FieldDescription id={addressNoteId}>
              <span className="wrap-anywhere">{addressDescription}</span>
            </FieldDescription>
          </Field>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>
                <div className="flex flex-col gap-2">
                  <span className="wrap-anywhere">{error}</span>
                  {staleConflict && onReloadList ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="self-start"
                      onClick={() => {
                        onReloadList();
                        onClose();
                      }}
                    >
                      Reload list
                    </Button>
                  ) : null}
                </div>
              </AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving || unchanged}>
              {saving ? "Moving…" : "Move page"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
