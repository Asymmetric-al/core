"use client";

import { isReservedPublicPageSlug } from "@asym/lib/cms/public-page";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { Globe, Undo2 } from "lucide-react";
import { formatAdminURL } from "payload/shared";
import { useId, useState } from "react";
import { z } from "zod";

import { runDetached } from "../../../../../../lib/detached";
import { loadedSaveKey } from "../../../shell/web-studio-loaded-save";
import {
  isAnswerMissing,
  isSaveUnsettled,
  useSaveStatus,
} from "../../../shell/web-studio-save-status";
import { readInstant } from "../../../../../cms/stale-document";

import type { SaveStatus } from "../../../shell/web-studio-save-status";
import type { DocumentReleaseHeadPayload } from "./use-document-release-head";

export type DocumentPublishControlsProps = {
  apiRoute: string;
  docKind: "page" | "navigation";
  docId: string;
  siteId: string;
  locale: string;
  latestVersionId: string | null;
  navigationUpdatedAt: string | null;
  pageUpdatedAt?: string | null;
  modified: boolean;
  headState: DocumentReleaseHeadPayload;
  headAvailable: boolean;
  onAccessDenied?: () => void;
  onChanged: () => void;
};

type ReachChoice = "default" | "listed" | "link_only" | "";

type PublishRequestPayload = {
  siteId: string;
  locale: string;
  reach: "listed" | "link_only" | null;
  page?: { docId: string; versionId: string; versionUpdatedAt?: string };
  navigation?: { docId: string; updatedAt: string };
};

const reachOptionSchema = z.enum(["default", "listed", "link_only"]);

const publishErrorPayloadSchema = z.object({
  error: z.string().optional().catch(undefined),
  errors: z
    .array(z.object({ message: z.string().optional().catch(undefined) }))
    .optional()
    .catch(undefined),
});

async function readErrorMessage(
  response: Response,
  fallback: string,
): Promise<string> {
  const parsed = publishErrorPayloadSchema.safeParse(
    await response.json().catch(() => null),
  );

  if (!parsed.success) {
    return fallback;
  }

  if (parsed.data.error?.trim()) {
    return parsed.data.error;
  }

  const first = parsed.data.errors?.[0]?.message;

  if (first?.trim()) {
    return first;
  }

  return fallback;
}

type LinkingDocument = "page" | "menu";

const describeEmptyGivingList = (document: LinkingDocument) =>
  `This ${document} links to “Support our ministry” on the home page, but no gift to the organization can be made there right now. Check that the home page is published, an organization fund is open and giving is set up, or change the link.`;

export const EMPTY_GIVING_LIST_MESSAGE = describeEmptyGivingList("page");

const LINKED_PAGES = new Intl.ListFormat("en", { type: "conjunction" });

const PAGE_ADDRESS_RE = /^\/[a-z0-9]+(?:-[a-z0-9]+)*$/i;

function isReservedAddress(path: string): boolean {
  return (
    path !== "/" &&
    (isReservedPublicPageSlug(path) || !PAGE_ADDRESS_RE.test(path))
  );
}

const nameLinkedPages = (paths: readonly string[]) =>
  LINKED_PAGES.format(
    paths.map((path) => (path === "/" ? "the home page" : path)),
  );

function describeUnpublished(
  paths: readonly string[],
  document: LinkingDocument,
): string {
  const names = nameLinkedPages(paths);

  const [state, remedy] =
    paths.length === 1
      ? ["isn’t", "Publish that page or change the link."]
      : ["aren’t", "Publish those pages or change the links."];

  const corrected = paths.flatMap((path) =>
    path === path.toLowerCase() ? [] : [path.toLowerCase()],
  );

  const spelling =
    corrected.length > 0
      ? ` Page addresses have no capital letters, so write ${LINKED_PAGES.format(corrected)}.`
      : "";

  return `This ${document} links to ${names}, which ${state} published. Visitors will see “Page not found” there. ${remedy}${spelling}`;
}

function describeReserved(paths: readonly string[], opening: string): string {
  const [addresses, remedy] =
    paths.length === 1
      ? ["that address", "Change the link."]
      : ["those addresses", "Change the links."];

  return `${opening} links to ${LINKED_PAGES.format(paths)}. No page can have ${addresses}, so visitors will see “Page not found” there. ${remedy}`;
}

function HiddenPagesNotice({
  document,
  hidden,
}: {
  document: LinkingDocument;
  hidden: readonly string[];
}) {
  if (hidden.length === 0) {
    return null;
  }

  const [state, remedy] =
    hidden.length === 1
      ? ["is", "Open that page in Web Studio to see why, or change the link."]
      : [
          "are",
          "Open those pages in Web Studio to see why, or change the links.",
        ];

  return (
    <Alert variant="warning">
      <AlertDescription>
        <span className="wrap-anywhere">
          {`This ${document} links to ${nameLinkedPages(hidden)}, which ${state} published but not showing to visitors, so they will see “Page not found” there. ${remedy}`}
        </span>
      </AlertDescription>
    </Alert>
  );
}

function MissingPagesNotice({
  document,
  missing,
}: {
  document: LinkingDocument;
  missing: (string | null)[] | null;
}) {
  const paths = missing?.filter((path) => path !== null) ?? [];

  if (paths.length === 0) {
    return missing?.length === 0 ? null : (
      <Alert variant="warning">
        <AlertDescription>
          {`We couldn’t check whether the pages this ${document} links to are published. Check its links after you publish.`}
        </AlertDescription>
      </Alert>
    );
  }

  const unpublished = paths.filter((path) => !isReservedAddress(path));
  const reserved = paths.filter((path) => isReservedAddress(path));

  const advice = [
    unpublished.length > 0 && describeUnpublished(unpublished, document),
    reserved.length > 0 &&
      describeReserved(
        reserved,
        unpublished.length > 0 ? "It also" : `This ${document}`,
      ),
    missing?.includes(null) &&
      `We couldn’t check every link on this ${document}, so check the others after you publish.`,
  ].filter(Boolean);

  return (
    <Alert variant="warning">
      <AlertDescription>
        <span className="wrap-anywhere">{advice.join(" ")}</span>
      </AlertDescription>
    </Alert>
  );
}

function GivingListNotice({
  document,
  empty,
}: {
  document: LinkingDocument;
  empty: boolean | null;
}) {
  if (empty === false) {
    return null;
  }

  return (
    <Alert variant="warning">
      <AlertDescription>
        {empty === null
          ? `This ${document} links to “Support our ministry” on the home page. We couldn’t check whether people can give there right now.`
          : describeEmptyGivingList(document)}
      </AlertDescription>
    </Alert>
  );
}

function compareLatestSave(
  open: string | null | undefined,
  latest: string | null | undefined,
): "newer" | "older" | "same" {
  const openInstant = readInstant(open);
  const latestInstant = readInstant(latest);

  if (
    openInstant === null ||
    latestInstant === null ||
    openInstant === latestInstant
  ) {
    return "same";
  }

  return latestInstant > openInstant ? "newer" : "older";
}

const describeWait = (
  status: SaveStatus | null,
  save: string,
  publishing: string,
): string =>
  isAnswerMissing(status)
    ? `We need to confirm ${save} before ${publishing}.`
    : `Wait for ${save} to finish before ${publishing}.`;

function describeHold(
  status: SaveStatus | null,
  isModified: boolean,
  menu: { label: string; status: SaveStatus | null } | null,
): string | null {
  if (isSaveUnsettled(status)) {
    return describeWait(status, "the save", "publishing");
  }

  if (isModified) {
    return "Save your latest draft changes before publishing.";
  }

  return menu && isSaveUnsettled(menu.status)
    ? describeWait(menu.status, `the save of “${menu.label}”`, "publishing it")
    : null;
}

export function DocumentPublishControls({
  apiRoute,
  docKind,
  docId,
  siteId,
  locale,
  latestVersionId,
  navigationUpdatedAt,
  pageUpdatedAt,
  modified,
  headState,
  headAvailable,
  onAccessDenied,
  onChanged,
}: DocumentPublishControlsProps) {
  const saveStatus = useSaveStatus(
    loadedSaveKey(docKind === "page" ? "pages" : "navigation", docId),
  );

  const [publishOpen, setPublishOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);

  const [reach, setReach] = useState<ReachChoice>(
    headState.orgDefaultReach ? "default" : "",
  );

  const [pairedNavId, setPairedNavId] = useState<string>("none");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);

  const [confirmedReleaseId, setConfirmedReleaseId] = useState<string | null>(
    null,
  );

  const [reasonError, setReasonError] = useState<string | null>(null);

  const defaultRadioId = useId();
  const listedRadioId = useId();
  const linkOnlyRadioId = useId();
  const navSelectId = useId();
  const reasonId = useId();
  const reasonErrorId = useId();
  const nameCheckHelpId = useId();

  const pairedNav =
    docKind === "page"
      ? (headState.siteNavigations.find(({ id }) => id === pairedNavId) ?? null)
      : null;

  const menuStatus = useSaveStatus(
    pairedNav ? loadedSaveKey("navigation", pairedNav.id) : null,
  );

  if (!headState.canPublish) {
    return null;
  }

  const hold = describeHold(
    saveStatus,
    modified,
    pairedNav && { label: pairedNav.label, status: menuStatus },
  );

  const isLive = headState.head?.status === "live";
  const liveReleaseId = isLive ? (headState.head?.releaseId ?? null) : null;

  const liveReleaseMoved =
    withdrawOpen &&
    confirmedReleaseId !== null &&
    liveReleaseId !== confirmedReleaseId;

  const withdrawDisabled =
    busy || !headAvailable || !liveReleaseId || !confirmedReleaseId;

  const latestSave =
    docKind === "page"
      ? compareLatestSave(pageUpdatedAt, headState.latestVersionUpdatedAt)
      : "same";

  const missingTarget =
    (docKind === "page" && !latestVersionId) ||
    latestSave !== "same" ||
    (docKind === "navigation" && !navigationUpdatedAt);

  const resetPublish = () => {
    setReach(headState.orgDefaultReach ? "default" : "");
    setPairedNavId("none");
    setError(null);
  };

  const resetWithdraw = () => {
    setReason("");
    setWithdrawError(null);
    setReasonError(null);
  };

  const handlePublish = async () => {
    if (busy || hold !== null || missingTarget) {
      return;
    }

    let resolvedReach: "listed" | "link_only" | null = "listed";

    if (docKind === "page") {
      if (!reach) {
        setError("Choose a visibility reach before publishing.");

        return;
      }

      resolvedReach = reach === "default" ? null : reach;
    }

    const payload: PublishRequestPayload = {
      siteId,
      locale,
      reach: resolvedReach,
    };

    if (docKind === "page") {
      if (!latestVersionId) {
        return;
      }

      payload.page = {
        docId,
        versionId: latestVersionId,
        ...(pageUpdatedAt ? { versionUpdatedAt: pageUpdatedAt } : undefined),
      };

      if (pairedNav) {
        payload.navigation = {
          docId: pairedNav.id,
          updatedAt: pairedNav.updatedAt,
        };
      }
    } else {
      if (!navigationUpdatedAt) {
        return;
      }

      payload.navigation = { docId, updatedAt: navigationUpdatedAt };
    }

    setBusy(true);
    setError(null);

    try {
      const url = formatAdminURL({
        apiRoute,
        path: "/web-studio/publish",
      });

      const response = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        setError(
          await readErrorMessage(response, "Could not publish this document."),
        );

        return;
      }

      setPublishOpen(false);
      resetPublish();
      onChanged();
    } catch {
      setError("Could not reach the server. Check your connection and retry.");
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async () => {
    if (withdrawDisabled) {
      return;
    }

    const trimmed = reason.trim();

    if (!trimmed) {
      setReasonError("Enter a reason for withdrawing this document.");

      return;
    }

    setBusy(true);
    setReasonError(null);
    setWithdrawError(null);

    try {
      const url = formatAdminURL({
        apiRoute,
        path: "/web-studio/withdraw",
      });

      const response = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          siteId,
          docKind,
          docId,
          locale,
          reason: trimmed,
          expectedReleaseId: confirmedReleaseId,
        }),
      });

      if (!response.ok) {
        setWithdrawError(
          await readErrorMessage(response, "Could not withdraw this document."),
        );

        const denied = response.status === 401 || response.status === 403;

        if (denied) {
          onAccessDenied?.();
        }

        if (denied || response.status === 404 || response.status === 409) {
          onChanged();
        }

        return;
      }

      setWithdrawOpen(false);
      resetWithdraw();
      onChanged();
    } catch {
      setWithdrawError(
        "Could not reach the server. Check your connection and retry.",
      );
    } finally {
      setBusy(false);
    }
  };

  const linkingDocument = docKind === "page" ? "page" : "menu";

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Dialog
        open={publishOpen}
        onOpenChange={(next) => {
          if (busy) {
            return;
          }

          if (!next) {
            resetPublish();
          }

          setPublishOpen(next);
        }}
      >
        <DialogTrigger
          render={
            <Button size="sm">
              <Globe aria-hidden="true" />
              Publish
            </Button>
          }
        />
        <DialogContent scrollable>
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              event.stopPropagation();
              runDetached(handlePublish());
            }}
            className="flex flex-col gap-4"
          >
            <DialogHeader>
              <DialogTitle>
                {docKind === "page" ? "Publish page" : "Publish navigation"}
              </DialogTitle>
              <DialogDescription>
                {docKind === "page"
                  ? "Make the latest saved draft version live on this Site."
                  : "Make the latest saved navigation menu live on this Site."}
              </DialogDescription>
            </DialogHeader>
            {hold === null ? null : (
              <Alert>
                <AlertTitle>Unsaved changes</AlertTitle>
                <AlertDescription>
                  <span className="wrap-anywhere">{hold}</span>
                </AlertDescription>
              </Alert>
            )}
            {latestSave === "newer" ? (
              <Alert>
                <AlertTitle>A newer version was saved</AlertTitle>
                <AlertDescription>
                  This page was saved somewhere else after you opened it. Reload
                  to review that version before publishing.
                </AlertDescription>
              </Alert>
            ) : null}
            {latestSave === "older" ? (
              <p role="status" className="text-xs text-muted-foreground">
                Checking your latest save…
              </p>
            ) : null}
            {docKind === "page" ? (
              <fieldset className="flex flex-col gap-2">
                <legend className="text-sm font-medium">
                  Visibility reach
                </legend>
                <RadioGroup
                  value={reach}
                  onValueChange={(value) => {
                    const parsed = reachOptionSchema.safeParse(value);

                    if (parsed.success) {
                      setReach(parsed.data);
                      setError(null);
                    }
                  }}
                >
                  {headState.orgDefaultReach ? (
                    <div className="flex items-start gap-2">
                      <RadioGroupItem
                        id={defaultRadioId}
                        value="default"
                        disabled={busy}
                      />
                      <Label htmlFor={defaultRadioId}>
                        Organization default (
                        {headState.orgDefaultReach === "listed"
                          ? "Listed"
                          : "Link only"}
                        )
                      </Label>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      No organization default reach is set. Choose Listed or
                      Link only.
                    </p>
                  )}
                  <div className="flex items-start gap-2">
                    <RadioGroupItem
                      id={listedRadioId}
                      value="listed"
                      disabled={busy}
                    />
                    <Label htmlFor={listedRadioId}>
                      Listed — visible on the site and search
                    </Label>
                  </div>
                  <div className="flex items-start gap-2">
                    <RadioGroupItem
                      id={linkOnlyRadioId}
                      value="link_only"
                      disabled={busy}
                    />
                    <Label htmlFor={linkOnlyRadioId}>
                      Link only — accessible only by direct link
                    </Label>
                  </div>
                </RadioGroup>
              </fieldset>
            ) : (
              <p className="text-xs text-muted-foreground">
                Navigation menus are always published as Listed.
              </p>
            )}
            {docKind === "page" && headState.siteNavigations.length > 0 ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor={navSelectId}>
                  Publish navigation together (optional)
                </Label>
                <Select
                  items={[
                    { value: "none", label: "Don't publish navigation" },
                    ...headState.siteNavigations.map((nav) => ({
                      value: nav.id,
                      label: nav.label,
                    })),
                  ]}
                  value={pairedNavId}
                  onValueChange={(value) => setPairedNavId(value ?? "none")}
                  disabled={busy}
                >
                  <SelectTrigger id={navSelectId} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">
                      Don&apos;t publish navigation
                    </SelectItem>
                    {headState.siteNavigations.map((nav) => (
                      <SelectItem key={nav.id} value={nav.id}>
                        {nav.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {headState.missingPagePaths === undefined ? null : (
              <MissingPagesNotice
                document={linkingDocument}
                missing={headState.missingPagePaths}
              />
            )}
            <HiddenPagesNotice
              document={linkingDocument}
              hidden={headState.hiddenPagePaths ?? []}
            />
            {headState.linksToEmptyGivingList === undefined ? null : (
              <GivingListNotice
                document={linkingDocument}
                empty={headState.linksToEmptyGivingList}
              />
            )}
            <p id={nameCheckHelpId} className="text-xs text-muted-foreground">
              Name check: publishing is refused, naming the field to change,
              when this contains the name (two words or more) of a worker who
              must not be shown. It does not catch a one-word name, a name split
              across two blocks, nicknames, initials, misspellings or other
              spellings, photos, video, text inside images or files,
              descriptions of a person, pages two links away, other websites, or
              copies already kept by browsers and search engines. Check these
              yourself.
            </p>
            {error ? (
              <Alert variant="destructive">
                <AlertTitle>Publishing could not finish</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              <DialogClose
                disabled={busy}
                render={<Button type="button" variant="outline" />}
              >
                Cancel
              </DialogClose>
              <Button
                type="submit"
                aria-describedby={nameCheckHelpId}
                disabled={busy || hold !== null || missingTarget}
              >
                {busy ? <Spinner aria-hidden="true" /> : null}
                {busy ? "Publishing…" : "Publish now"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {(isLive && headAvailable) || withdrawOpen ? (
        <Dialog
          open={withdrawOpen}
          onOpenChange={(next) => {
            if (busy) {
              return;
            }

            if (!next) {
              resetWithdraw();
            }

            setConfirmedReleaseId(next ? liveReleaseId : null);
            setWithdrawOpen(next);
          }}
        >
          <DialogTrigger
            render={
              <Button variant="outline" size="sm">
                <Undo2 aria-hidden="true" />
                Withdraw
              </Button>
            }
          />
          <DialogContent>
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                event.stopPropagation();
                runDetached(handleWithdraw());
              }}
              className="flex flex-col gap-4"
            >
              <DialogHeader>
                <DialogTitle>Withdraw from site</DialogTitle>
                <DialogDescription>
                  Remove the live release from the public site. Your draft stays
                  in Web Studio.
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-2">
                <Label htmlFor={reasonId}>Reason</Label>
                <Textarea
                  id={reasonId}
                  value={reason}
                  maxLength={500}
                  disabled={busy}
                  aria-invalid={reasonError ? true : undefined}
                  aria-describedby={reasonError ? reasonErrorId : undefined}
                  onChange={(event) => {
                    setReason(event.target.value);

                    if (reasonError) {
                      setReasonError(null);
                    }
                  }}
                />
                {reasonError ? (
                  <p id={reasonErrorId} className="text-sm text-destructive">
                    {reasonError}
                  </p>
                ) : null}
              </div>
              {headAvailable ? null : (
                <Alert>
                  <AlertTitle>Publication state unconfirmed</AlertTitle>
                  <AlertDescription>
                    Close this dialog and retry the publication check before
                    withdrawing.
                  </AlertDescription>
                </Alert>
              )}
              {headAvailable && liveReleaseMoved ? (
                <Alert>
                  <AlertTitle>
                    {liveReleaseId
                      ? "A newer version went live while this was open"
                      : "This release is no longer live"}
                  </AlertTitle>
                  <AlertDescription>
                    Withdraw names the release you opened this on, so it will
                    not withdraw a different one. Close this and review the
                    current release first.
                  </AlertDescription>
                </Alert>
              ) : null}
              {withdrawError ? (
                <Alert variant="destructive">
                  <AlertTitle>Withdrawal could not finish</AlertTitle>
                  <AlertDescription>{withdrawError}</AlertDescription>
                </Alert>
              ) : null}
              <DialogFooter>
                <DialogClose
                  disabled={busy}
                  render={<Button type="button" variant="outline" />}
                >
                  Cancel
                </DialogClose>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={withdrawDisabled}
                >
                  {busy ? <Spinner aria-hidden="true" /> : null}
                  {busy ? "Withdrawing…" : "Withdraw now"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
