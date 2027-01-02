"use client";

import { budgetLimit, safeLimit } from "@asym/lib/cms/capacity-profile";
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
import { useLoadRetry } from "@asym/ui/hooks";
import { Globe, Undo2 } from "lucide-react";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import { z } from "zod";

import { runDetached } from "../../../../../../lib/detached";
import { loadedSaveKey } from "../../../shell/web-studio-loaded-save";
import {
  isAnswerMissing,
  isSaveUnsettled,
  useSaveStatus,
} from "../../../shell/web-studio-save-status";
import { FORM_PUBLICATION_REFUSAL } from "../../../../../cms/form-placement";
import { isValidPublicPageAddress } from "../../../../../cms/page-address";
import { readInstant } from "../../../../../cms/stale-document";

import type { Replacement } from "./address-target";
import { WithdrawalChoice } from "./address-target";
import {
  BranchReviewPanel,
  describeOlderList,
  fetchPageBranchReview,
  prepareBranchBatch,
  preparationMessage,
} from "./BranchReviewSection";
import { DocumentParentBlocker } from "./document-subtitle";

import type {
  BranchReviewData,
  BranchReviewOutcome,
} from "./BranchReviewSection";
import type { createPublishNotice } from "./publish-notice";
import {
  checkConfirmation,
  checkMovedRelease,
  submitConfirmation,
  rememberQuestion,
  recoverQuestion,
  readMenuRelease,
  withinConfirmationWindow,
} from "./release-confirmation";
import type { SaveStatus } from "../../../shell/web-studio-save-status";
import type {
  Question,
  Confirmation,
  ConfirmationOutcome,
} from "./release-confirmation";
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
  publishNotice: ReturnType<typeof createPublishNotice>;
  parentBlockingMessage?: string | null;
  onAccessDenied?: () => void;
  onCheckAddress: () => Promise<{ isError: boolean }>;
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

type LinkingDocument = "page" | "menu";

const describeEmptyGivingList = (document: LinkingDocument) =>
  `This ${document} links to “Support our ministry” on the home page, but no gift to the organization can be made there right now. Check that the home page is published, an organization fund is open and giving is set up, or change the link.`;

export const EMPTY_GIVING_LIST_MESSAGE = describeEmptyGivingList("page");

const LINKED_PAGES = new Intl.ListFormat("en", { type: "conjunction" });

function isReservedAddress(path: string): boolean {
  return path !== "/" && !isValidPublicPageAddress(path);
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

  const [state, them, pages, links] =
    paths.length === 1
      ? ["isn’t", "it", "that page", "the link"]
      : ["aren’t", "them", "those pages", "the links"];

  const advice =
    document === "menu"
      ? `Visitors can’t open ${them} from this menu. Change ${links} or publish ${pages}.`
      : `Visitors will see “Page not found” there. Publish ${pages} or change ${links}.`;

  const corrected = paths.flatMap((path) =>
    path === path.toLowerCase() ? [] : [path.toLowerCase()],
  );

  const spelling =
    corrected.length > 0
      ? ` Page addresses have no capital letters, so write ${LINKED_PAGES.format(corrected)}.`
      : "";

  return `This ${document} links to ${names}, which ${state} published. ${advice}${spelling}`;
}

function describeReplacedMenuLinks(paths: readonly string[]): string {
  const names = nameLinkedPages(paths);

  return paths.length === 1
    ? `The link to ${names} won’t show in this menu until that page is published again. Publish it or link to another page.`
    : `The links to ${names} won’t show in this menu until those pages are published again. Publish them or link to other pages.`;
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

  const [state, them, pages, links] =
    hidden.length === 1
      ? ["is", "it", "that page", "the link"]
      : ["are", "them", "those pages", "the links"];

  const result =
    document === "menu"
      ? `they can’t open ${them} from this menu`
      : "they will see “Page not found” there";

  return (
    <Alert variant="warning">
      <AlertDescription>
        <span className="wrap-anywhere">
          {`This ${document} links to ${nameLinkedPages(hidden)}, which ${state} published but not showing to visitors, so ${result}. Open ${pages} in Web Studio to see why, or change ${links}.`}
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

function ScopedPublishControls({
  scope,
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
  publishNotice,
  parentBlockingMessage,
  onAccessDenied,
  onCheckAddress,
  onChanged,
}: DocumentPublishControlsProps & { scope: string }) {
  const contextParentBlocker = useContext(DocumentParentBlocker);

  const saveStatus = useSaveStatus(
    loadedSaveKey(docKind === "page" ? "pages" : "navigation", docId),
  );

  const [publishOpen, setPublishOpen] = useState(false);
  const [replacement, setReplacement] = useState<Replacement>(null);
  const [withdrawOpen, setWithdrawOpen] = useState(false);

  const [reach, setReach] = useState<ReachChoice>(
    headState.orgDefaultReach ? "default" : "",
  );

  const [pairedNavId, setPairedNavId] = useState<string>("none");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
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

  const [openedRelease, setOpenedRelease] = useState<string | null>(null);
  const [menuRelease, setMenuRelease] = useState<string | null>();
  const [menuLoading, setMenuLoading] = useState(false);

  const [branchState, setBranchState] = useState<{
    key: string;
    review: BranchReviewData | null;
    digest: string | null;
    target: string;
    search: string;
    offset: number;
    error: string | null;
  } | null>(null);

  const announcedReady = useRef<string | null>(null);
  const [branchChange, setBranchChange] = useState<string | null>(null);
  const [branchShowAll, setBranchShowAll] = useState(false);
  const [branchSearch, setBranchSearch] = useState<string | null>(null);
  const [branchOffset, setBranchOffset] = useState(0);
  const [branchRefreshKey, setBranchRefreshKey] = useState(0);
  const [notice, setNotice] = useState("");
  const [uncertain, setUncertain] = useState<Question | null>(null);
  const [isAnswerLost, setAnswerLost] = useState(false);

  const [checkedRelease, setCheckedRelease] = useState<{
    id: string;
    moved: boolean | null;
  }>();

  const [blocked, setBlocked] = useState(false);
  const attempt = useRef<Confirmation | null>(null);
  const priorQuestion = useRef<Question | null>(null);
  const receiptRead = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const asksForPage = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  const menuRead = useRef<AbortController | null>(null);
  const announce = useStatusAnnouncer();
  const target = { apiRoute, siteId, docKind };

  const branchTarget = JSON.stringify([
    headState.confirmationScope,
    apiRoute,
    siteId,
    docId,
    headState.plannedPath,
    latestVersionId,
    headState.latestVersionUpdatedAt,
  ]);

  function restartBranchReview(message: string) {
    const search =
      branchState?.target === branchTarget &&
      branchState.review?.prepared !== undefined
        ? (branchSearch ?? branchState.search)
        : null;

    setBranchChange(message);
    announcedReady.current = null;
    setBranchState(null);
    setBranchShowAll(search !== null);
    setBranchSearch(search);
    setBranchOffset(0);
    setBranchRefreshKey((current) => current + 1);
  }

  const finish = (
    result: ConfirmationOutcome,
    saved: Question,
    fromRead = false,
  ) => {
    publishNotice.hide();
    setBusy(false);
    setProgress("");
    setAnswerLost(result.kind === "unknown");
    submitting.current = false;

    if (
      result.kind !== "refused" ||
      !priorQuestion.current ||
      !withinConfirmationWindow(priorQuestion.current)
    ) {
      priorQuestion.current = null;
    }

    if (result.kind === "unknown") {
      setUncertain(saved);

      return;
    }

    const isStillOpen = result.kind === "unchecked" && result.keepQuestion;

    if (!isStillOpen) {
      rememberQuestion(scope, priorQuestion.current);
    }

    setUncertain(isStillOpen ? saved : null);
    attempt.current = null;

    const denied =
      result.kind !== "confirmed" &&
      (result.status === 401 || result.status === 403);

    if (denied) {
      onAccessDenied?.();
    }

    if (result.kind !== "refused" || fromRead) {
      setPublishOpen(false);
      setWithdrawOpen(false);
      onChanged();

      if (result.kind !== "unchecked") {
        setNotice(result.message);
        announce(result.message);
      } else if (result.message) {
        publishNotice.show(result.message);
      }

      return;
    }

    if (
      result.status === 409 &&
      result.code === "branch_changed" &&
      !saved.withdrawal
    ) {
      onChanged();
      restartBranchReview(result.message);

      return;
    }

    asksForPage.current =
      saved.withdrawal &&
      Boolean(saved.replacementReleaseId) &&
      result.status === 409 &&
      result.code === "destination_changed";

    if (asksForPage.current) {
      setReplacement(undefined);
    } else if (
      denied ||
      result.status === 404 ||
      (result.status === 409 && result.code !== "busy")
    ) {
      onChanged();
      setBlocked(true);
    }

    if (saved.withdrawal) {
      setWithdrawError(result.message);
    } else {
      setError(result.message);
    }
  };

  const readBack = async (saved: Question, lifetimeSignal: AbortSignal) => {
    const controller = new AbortController();
    receiptRead.current = controller;
    const signal = AbortSignal.any([lifetimeSignal, controller.signal]);
    submitting.current = true;
    setBusy(true);
    setUncertain(saved);
    const outcome = await checkConfirmation(target, saved, signal);

    if (!signal.aborted) {
      receiptRead.current = null;
      finish(outcome, saved, true);
    }
  };

  const recover = useEffectEvent(readBack);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    publishNotice.hide();
    const saved = recoverQuestion(scope);

    if (saved) {
      queueMicrotask(() => {
        if (!controller.signal.aborted) {
          runDetached(recover(saved, controller.signal));
        }
      });
    }

    return () => {
      controller.abort();
      menuRead.current?.abort();
    };
  }, [publishNotice, scope]);

  const publishRefusal = useRef<HTMLDivElement | null>(null);

  const focusRefusal = useCallback((node: HTMLDivElement | null) => {
    publishRefusal.current = node;
    node?.focus();
  }, []);

  const focusWithdrawalRefusal = useCallback((node: HTMLDivElement | null) => {
    if (!asksForPage.current) {
      node?.focus();
    }
  }, []);

  const focusRetry = useCallback(
    (button: HTMLButtonElement | null) => {
      if (uncertain && !busy) {
        button?.focus();
      }
    },
    [uncertain, busy],
  );

  const submit = async (request: Confirmation) => {
    const signal = lifetime.current?.signal;

    if (!signal || submitting.current || signal.aborted) {
      return;
    }

    const earlier = priorQuestion.current;

    const repeatsWithdrawal =
      request.saved.withdrawal &&
      earlier?.withdrawal === true &&
      earlier.requestKey === request.saved.requestKey;

    const command = {
      ...request,
      saved: {
        ...request.saved,
        ...(repeatsWithdrawal && {
          earlierReplacements: [
            earlier.replacementReleaseId ?? null,
            ...(earlier.earlierReplacements ?? []),
          ],
        }),
        time: Date.now(),
      },
    };

    submitting.current = true;
    attempt.current = command;
    rememberQuestion(scope, command.saved);
    setBusy(true);
    setUncertain(null);
    setError(null);
    setBranchChange(null);
    setWithdrawError(null);
    setNotice("");
    announce("");

    const result = await submitConfirmation(target, command, signal, {
      retry: Boolean(uncertain) || repeatsWithdrawal,
      onSlow: () => {
        if (signal.aborted) {
          return;
        }

        const message = command.saved.withdrawal
          ? "Still withdrawing. This can take a moment."
          : "Still publishing. This can take a moment.";

        setProgress(message);
        announce(message);
      },
    });

    if (!signal.aborted) {
      finish(result, command.saved);
    }
  };

  const chooseMenu = async (id: string) => {
    menuRead.current?.abort();
    setPairedNavId(id);
    setMenuRelease(undefined);
    setMenuLoading(id !== "none");

    if (id === "none") {
      return;
    }

    const controller = new AbortController();
    menuRead.current = controller;

    const release = await readMenuRelease(
      target,
      id,
      locale,
      controller.signal,
    );

    if (!controller.signal.aborted) {
      setMenuRelease(release);
      setMenuLoading(false);
    }
  };

  const pairedNav =
    docKind === "page"
      ? (headState.siteNavigations.find(({ id }) => id === pairedNavId) ?? null)
      : null;

  const menuStatus = useSaveStatus(
    pairedNav ? loadedSaveKey("navigation", pairedNav.id) : null,
  );

  const hold = describeHold(
    saveStatus,
    modified,
    pairedNav && { label: pairedNav.label, status: menuStatus },
  );

  const isLive = headState.head?.status === "live";
  const liveReleaseId = isLive ? (headState.head?.releaseId ?? null) : null;
  const hasPlannedAddress = Boolean(headState.plannedPath);

  const addressBlocker =
    docKind === "page" && !hasPlannedAddress
      ? headState.addressBlockingMessage
      : undefined;

  const draftParentBlocker =
    headState.head === null
      ? (parentBlockingMessage ?? contextParentBlocker ?? null)
      : null;

  const parentBlocker =
    docKind === "page" && !hasPlannedAddress && !addressBlocker
      ? (headState.parentBlockingMessage ?? draftParentBlocker)
      : null;

  const addressUnavailable =
    docKind === "page" &&
    headState.head !== null &&
    !hasPlannedAddress &&
    !addressBlocker &&
    parentBlocker === null;

  const publishTitle = useRef<HTMLHeadingElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);

  const { failureView, ...addressCheck } = useLoadRetry({
    error: addressUnavailable,
    loading: false,
    onRetry: onCheckAddress,
    retryRef: checkButton,
    landing: () => publishTitle.current,
    resetKey: publishOpen,
  });

  const isAddressChangingLive =
    docKind === "page" &&
    isLive &&
    hasPlannedAddress &&
    (Boolean(headState.addressChanging) ||
      headState.plannedPath !== headState.head?.path);

  const isReturningWithdrawn =
    docKind === "page" &&
    headState.head?.status === "withdrawn" &&
    hasPlannedAddress;

  const selectedReach = reach === "default" ? headState.orgDefaultReach : reach;

  const reachChosen =
    selectedReach === "listed" || selectedReach === "link_only";

  const oldLinksFollow =
    headState.oldLinksCanFollow &&
    (headState.head?.reach === "link_only" || selectedReach === "listed");

  const releaseChanged =
    withdrawOpen &&
    confirmedReleaseId !== null &&
    liveReleaseId !== confirmedReleaseId;

  const needsCheck =
    releaseChanged && docKind === "page" && liveReleaseId !== null;

  useEffect(() => {
    const controller = new AbortController();

    const check = async () => {
      if (!needsCheck || !confirmedReleaseId || !liveReleaseId) {
        return;
      }

      const moved = await checkMovedRelease(
        apiRoute,
        siteId,
        confirmedReleaseId,
        controller.signal,
      );

      if (!controller.signal.aborted) {
        setCheckedRelease({
          id: liveReleaseId,
          moved: moved === undefined ? null : moved === liveReleaseId,
        });
      }
    };

    runDetached(check());

    return () => controller.abort();
  }, [apiRoute, siteId, confirmedReleaseId, liveReleaseId, needsCheck]);

  const changeMessage = liveReleaseId
    ? "A newer version went live while this was open"
    : "This release is no longer live";

  const showReleaseChange =
    releaseChanged &&
    (!needsCheck ||
      (checkedRelease?.id === liveReleaseId && !checkedRelease.moved));

  const withdrawDisabled =
    busy ||
    blocked ||
    !headAvailable ||
    !liveReleaseId ||
    !confirmedReleaseId ||
    replacement === undefined;

  const latestSave =
    docKind === "page"
      ? compareLatestSave(pageUpdatedAt, headState.latestVersionUpdatedAt)
      : "same";

  const returnToForm = useRef(false);
  const { formSection } = headState;

  const missingTarget =
    Boolean(addressBlocker) ||
    addressUnavailable ||
    formSection !== undefined ||
    parentBlocker !== null ||
    (docKind === "page" && !latestVersionId) ||
    latestSave !== "same" ||
    (docKind === "navigation" && !navigationUpdatedAt);

  const needsBranchReview =
    publishOpen &&
    !uncertain &&
    formSection === undefined &&
    !modified &&
    !isSaveUnsettled(saveStatus) &&
    latestSave === "same" &&
    (isAddressChangingLive || isReturningWithdrawn);

  const branchQueryKey = needsBranchReview
    ? JSON.stringify([
        branchTarget,
        branchSearch,
        branchOffset,
        branchRefreshKey,
      ])
    : null;

  const acceptBranchAnswer = useEffectEvent(
    (
      key: string,
      outcome: BranchReviewOutcome,
      previous: BranchReviewData | null = null,
    ) => {
      if (key !== branchQueryKey) {
        return false;
      }

      if (!outcome.ok && previous && previous.prepared === previous.count) {
        return false;
      }

      if (!outcome.ok && !previous && branchState?.target === branchTarget) {
        setBranchState({
          ...branchState,
          key,
          error: [
            describeOlderList(branchSearch, branchOffset, branchState),
            outcome.error,
          ]
            .filter(Boolean)
            .join(" "),
        });

        return true;
      }

      const digest = previous?.digest ?? branchState?.digest;

      if (outcome.ok && digest && digest !== outcome.review.digest) {
        restartBranchReview(
          "The website changed while you were looking. Check the list again.",
        );

        return false;
      }

      if (outcome.ok && outcome.review.changed) {
        setBranchChange(
          "The website changed or your review ended. Check the updated list before publishing.",
        );
      }

      const review = outcome.ok ? outcome.review : previous;

      setBranchState({
        key,
        target: branchTarget,
        search: branchSearch ?? review?.search ?? "",
        offset: branchSearch === null ? (review?.offset ?? 0) : branchOffset,
        digest: outcome.ok ? outcome.review.digest : (digest ?? null),
        review,
        error: outcome.ok ? null : outcome.error,
      });

      return true;
    },
  );

  useEffect(() => {
    if (!branchQueryKey || busy) {
      return () => undefined;
    }

    const controller = new AbortController();

    async function load(key: string) {
      let outcome = await fetchPageBranchReview({
        apiRoute,
        siteId,
        docId,
        search: branchSearch,
        offset: branchOffset,
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(budgetLimit("publish.branchRequestTime")),
        ]),
      });

      if (
        controller.signal.aborted ||
        !acceptBranchAnswer(key, outcome) ||
        !outcome.ok
      ) {
        return;
      }

      const search = branchSearch ?? outcome.review.search ?? "";

      const offset =
        branchSearch === null ? (outcome.review.offset ?? 0) : branchOffset;

      let initial = true;

      while (
        outcome.ok &&
        outcome.review.prepared !== undefined &&
        !outcome.review.rootBlocker &&
        !outcome.review.blockerCount &&
        !outcome.review.tooLarge
      ) {
        const { prepared, count, digest } = outcome.review;

        if (prepared === count) {
          if (announcedReady.current !== digest) {
            announce(
              preparationMessage(prepared, count),
              controller.signal,
              () => {
                announcedReady.current = digest;
              },
            );
          }
        } else {
          announcedReady.current = null;

          if (initial && branchSearch === null) {
            announce(preparationMessage(prepared, count), controller.signal);
          }
        }

        initial = false;

        if (
          prepared === count &&
          search === outcome.review.search &&
          offset === outcome.review.offset
        ) {
          return;
        }

        const previous = outcome.review;

        outcome = await prepareBranchBatch({
          apiRoute,
          siteId,
          docId,
          search,
          offset,
          review: previous,
          signal: controller.signal,
        });

        if (
          controller.signal.aborted ||
          !acceptBranchAnswer(key, outcome, previous)
        ) {
          return;
        }
      }
    }

    const timer = branchSearch
      ? setTimeout(() => runDetached(load(branchQueryKey)), 300)
      : undefined;

    if (!branchSearch) {
      runDetached(load(branchQueryKey));
    }

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    announce,
    apiRoute,
    branchOffset,
    branchQueryKey,
    branchSearch,
    busy,
    docId,
    siteId,
  ]);

  const branchCurrent =
    branchQueryKey !== null && branchState?.key === branchQueryKey;

  const branchLoading = needsBranchReview && !branchCurrent;

  const branchReview =
    needsBranchReview && branchState?.target === branchTarget
      ? branchState.review
      : null;

  const branchError = branchCurrent ? branchState.error : null;
  const branchCheckButton = useRef<HTMLButtonElement>(null);

  const { failureView: branchFailureView, ...branchCheck } = useLoadRetry({
    error: branchError,
    loading: branchLoading,
    onRetry: () => setBranchRefreshKey((current) => current + 1),
    retryRef: branchCheckButton,
    landing: () => publishTitle.current,
    resetKey: branchTarget,
  });

  const branchBlocked =
    needsBranchReview &&
    (branchLoading ||
      Boolean(branchError) ||
      !branchReview ||
      Boolean(branchReview.rootBlocker) ||
      (branchReview.prepared !== undefined &&
        branchReview.prepared !== branchReview.count) ||
      branchReview.blockerCount > 0 ||
      branchReview.tooLarge);

  let rootChanges = 0;

  if (branchReview && isLive) {
    rootChanges = Number(branchReview.path !== headState.head?.path);
  } else if (branchReview && isReturningWithdrawn && branchReview.count > 0) {
    rootChanges = 1;
  }

  const changedAddressCount =
    needsBranchReview && branchReview ? rootChanges + branchReview.count : 0;

  const resetPublish = () => {
    setReach(headState.orgDefaultReach ? "default" : "");
    menuRead.current?.abort();
    setPairedNavId("none");
    setMenuLoading(false);
    setMenuRelease(undefined);
    announcedReady.current = null;
    setBranchState(null);
    setBranchChange(null);
    setBranchShowAll(false);
    setBranchSearch(null);
    setBranchOffset(0);
    setError(null);
  };

  const resetWithdraw = () => {
    setReplacement(null);
    setReason("");
    setWithdrawError(null);
    setReasonError(null);
  };

  const menuUnavailable =
    pairedNavId !== "none" &&
    (menuRelease === undefined ||
      !headState.siteNavigations.some((menu) => menu.id === pairedNavId));

  const handlePublish = async () => {
    if (uncertain && attempt.current) {
      await submit(attempt.current);

      return;
    }

    if (
      busy ||
      blocked ||
      branchBlocked ||
      hold !== null ||
      menuUnavailable ||
      missingTarget
    ) {
      return;
    }

    let resolvedReach: "listed" | "link_only" | null = "listed";

    if (docKind === "page") {
      if (!reach) {
        setError("Choose a visibility reach before publishing.");
        publishRefusal.current?.focus();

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

      const versionUpdatedAt =
        pageUpdatedAt ?? headState.latestVersionUpdatedAt;

      payload.page = {
        docId,
        versionId: latestVersionId,
        ...(versionUpdatedAt ? { versionUpdatedAt } : undefined),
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

    const requestKey = crypto.randomUUID();
    await submit({
      saved: { requestKey, withdrawal: false, time: Date.now() },
      page: Boolean(payload.page),
      menu: Boolean(payload.navigation),
      body: JSON.stringify({
        ...payload,
        requestKey,
        ...(needsBranchReview && branchReview
          ? { branchDigest: branchReview.digest }
          : undefined),
        expected: {
          pageReleaseId: docKind === "page" ? openedRelease : null,
          navigationReleaseId:
            docKind === "navigation" ? openedRelease : (menuRelease ?? null),
        },
      }),
    });
  };

  const handleWithdraw = async () => {
    if (uncertain && attempt.current) {
      await submit(attempt.current);

      return;
    }

    if (withdrawDisabled || !confirmedReleaseId) {
      return;
    }

    const trimmed = reason.trim();

    if (!trimmed) {
      setReasonError("Enter a reason for withdrawing this document.");

      return;
    }

    setReasonError(null);
    await submit({
      saved: {
        requestKey: confirmedReleaseId,
        withdrawal: true,
        replacementReleaseId: replacement?.releaseId,
        time: Date.now(),
      },
      page: false,
      menu: false,
      body: JSON.stringify({
        siteId,
        docKind,
        docId,
        locale,
        reason: trimmed,
        expectedReleaseId: confirmedReleaseId,
        replacementReleaseId: replacement?.releaseId,
      }),
    });
  };

  const checkOnly = !publishOpen && !withdrawOpen ? uncertain : null;

  let unknownMessage = uncertain?.withdrawal
    ? "We couldn't confirm whether this was withdrawn. Check your connection, then try again. A newer version won't be withdrawn."
    : "We couldn't confirm whether this was published. Check your connection, then try again. It won't be published twice.";

  if (checkOnly) {
    unknownMessage = checkOnly.withdrawal
      ? "We couldn't confirm this withdrawal. Check again in a moment. The request can take up to five minutes."
      : "We couldn't confirm this publication. Check again in a moment. The request can take up to five minutes.";
  }

  const progressNotice = progress ? (
    <span className="text-sm text-muted-foreground">{progress}</span>
  ) : null;

  const retryNotice =
    uncertain && isAnswerLost && !busy ? (
      <Alert variant="warning">
        <AlertDescription>{unknownMessage}</AlertDescription>
      </Alert>
    ) : null;

  const toggleWithdrawal = (next: boolean) => {
    if (busy && !checkOnly) {
      return;
    }

    if (next) {
      receiptRead.current?.abort();
      receiptRead.current = null;
      submitting.current = false;
      setBusy(false);
      priorQuestion.current = checkOnly;
      setUncertain(null);
      resetWithdraw();
      setBlocked(false);
      setNotice("");
    } else if (priorQuestion.current) {
      setUncertain(priorQuestion.current);
      setAnswerLost(true);
      priorQuestion.current = null;
    }

    attempt.current = null;
    setCheckedRelease(undefined);
    setConfirmedReleaseId(next ? liveReleaseId : null);
    setWithdrawOpen(next);
  };

  let publishLabel = "Publish now";

  if (uncertain) {
    publishLabel = "Try again";
  } else if (changedAddressCount > 1) {
    publishLabel = `Publish and change ${changedAddressCount} addresses`;
  }

  const withdrawLabel = uncertain ? "Try again" : "Withdraw now";
  const linkingDocument = docKind === "page" ? "page" : "menu";
  const visibleError = error ?? (needsBranchReview ? null : branchChange);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {notice ? (
        <span className="text-sm text-foreground">{notice}</span>
      ) : null}
      <Dialog
        open={publishOpen}
        onOpenChange={(next) => {
          if (busy) {
            return;
          }

          if (next) {
            resetPublish();
            setBlocked(false);
            setOpenedRelease(liveReleaseId);
            setNotice("");
          }

          attempt.current = null;
          setPublishOpen(next);
        }}
      >
        {checkOnly ? (
          <>
            {retryNotice}
            <Button
              ref={focusRetry}
              size="sm"
              disabled={busy}
              onClick={() => {
                const signal = lifetime.current?.signal;

                if (signal && !submitting.current) {
                  runDetached(readBack(checkOnly, signal));
                }
              }}
            >
              {busy ? "Checking…" : "Check again"}
            </Button>
          </>
        ) : (
          <DialogTrigger
            render={
              <Button size="sm" disabled={busy || (isLive && !liveReleaseId)}>
                <Globe aria-hidden="true" />
                Publish
              </Button>
            }
          />
        )}
        <DialogContent
          scrollable
          finalFocus={() => {
            if (!returnToForm.current || formSection === undefined) {
              return true;
            }

            returnToForm.current = false;

            return (
              document
                .querySelector(`[id$="layout-row-${formSection}"]`)
                ?.querySelector<HTMLElement>("button, input, textarea") ?? true
            );
          }}
        >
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
              <DialogTitle ref={publishTitle} tabIndex={-1}>
                {docKind === "page" ? "Publish page" : "Publish navigation"}
              </DialogTitle>
              <DialogDescription>
                {docKind === "page"
                  ? "Publish the latest saved version of this page."
                  : "Publish the latest saved version of this menu."}
                {isAddressChangingLive &&
                reachChosen &&
                headState.oldLinksCanFollow !== undefined ? (
                  <span aria-live="polite" className="block">
                    {oldLinksFollow
                      ? "Old links will keep working automatically."
                      : "Old links to this page will stop working."}
                  </span>
                ) : null}
              </DialogDescription>
            </DialogHeader>
            {needsBranchReview && branchChange ? (
              <Alert>
                <AlertTitle>Review the updated addresses</AlertTitle>
                <AlertDescription>{branchChange}</AlertDescription>
              </Alert>
            ) : null}
            {needsBranchReview ? (
              <BranchReviewPanel
                currentPath={isLive ? (headState.head?.path ?? null) : null}
                loading={branchLoading}
                error={branchLoading ? branchCheck.error : branchError}
                retrying={branchCheck.retrying}
                failedRetries={branchCheck.failedRetries}
                failureView={branchFailureView}
                retryRef={branchCheckButton}
                review={branchReview}
                showAll={branchShowAll || branchReview?.prepared !== undefined}
                search={branchSearch ?? branchReview?.search ?? ""}
                listSearch={branchState?.search ?? ""}
                offset={branchState?.offset ?? 0}
                disabled={busy || Boolean(uncertain)}
                onSearchChange={(next) => {
                  setBranchSearch(next);
                  setBranchRefreshKey((current) => current + 1);
                  setBranchOffset(0);
                }}
                onOffsetChange={(next) => {
                  setBranchSearch(branchSearch ?? branchReview?.search ?? "");
                  setBranchRefreshKey((current) => current + 1);
                  setBranchOffset(next);
                }}
                onShowAll={() => {
                  setBranchShowAll(true);
                  setBranchOffset(0);
                }}
                onRetry={branchCheck.retry}
              />
            ) : null}
            {addressBlocker ? (
              <Alert variant="destructive">
                <AlertTitle>This page can’t be published yet</AlertTitle>
                <AlertDescription>{addressBlocker}</AlertDescription>
              </Alert>
            ) : null}
            {addressCheck.error ? (
              <Alert variant="destructive" role="group" ref={failureView}>
                <AlertDescription>
                  <p key={addressCheck.failedRetries} role="alert">
                    We couldn’t check this page’s web address.
                  </p>
                  <span className="sr-only" role="status">
                    {addressCheck.retrying ? "Checking…" : null}
                  </span>
                  <Button
                    ref={checkButton}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={addressCheck.retrying}
                    focusableWhenDisabled
                    onClick={addressCheck.retry}
                  >
                    {addressCheck.retrying ? "Checking…" : "Check again"}
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}
            {parentBlocker ? (
              <Alert variant="destructive">
                <AlertTitle>Publish the parent page first</AlertTitle>
                <AlertDescription>{parentBlocker}</AlertDescription>
              </Alert>
            ) : null}
            {formSection === undefined ? null : (
              <Alert>
                <AlertTitle>Keep this page as a draft</AlertTitle>
                <AlertDescription>
                  {FORM_PUBLICATION_REFUSAL}
                  <DialogClose
                    render={<Button type="button" variant="outline" />}
                    onClick={() => {
                      returnToForm.current = true;
                    }}
                  >
                    Go to form
                  </DialogClose>
                </AlertDescription>
              </Alert>
            )}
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
                        disabled={busy || Boolean(uncertain)}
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
                      disabled={busy || Boolean(uncertain)}
                    />
                    <Label htmlFor={listedRadioId}>
                      Listed — this public page can appear in menus
                    </Label>
                  </div>
                  <div className="flex items-start gap-2">
                    <RadioGroupItem
                      id={linkOnlyRadioId}
                      value="link_only"
                      disabled={busy || Boolean(uncertain)}
                    />
                    <Label htmlFor={linkOnlyRadioId}>
                      Link only — anyone with the link can open this public
                      page. We ask search engines not to list it.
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
                  onValueChange={(value) =>
                    runDetached(chooseMenu(value ?? "none"))
                  }
                  disabled={busy || Boolean(uncertain)}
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
            {menuUnavailable ? (
              <Alert>
                <AlertDescription>
                  {menuLoading ? (
                    "Checking the published menu…"
                  ) : (
                    <>
                      We couldn’t check which menu is published.
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => runDetached(chooseMenu(pairedNavId))}
                      >
                        Check again
                      </Button>
                    </>
                  )}
                </AlertDescription>
              </Alert>
            ) : null}
            {headState.missingPagePaths === undefined ||
            (parentBlocker !== null &&
              headState.missingPagePaths === null) ? null : (
              <MissingPagesNotice
                document={linkingDocument}
                missing={headState.missingPagePaths}
              />
            )}
            {headState.replacedMenuPaths &&
            headState.replacedMenuPaths.length > 0 ? (
              <Alert variant="warning">
                <AlertDescription>
                  <span className="wrap-anywhere">
                    {describeReplacedMenuLinks(headState.replacedMenuPaths)}
                  </span>
                </AlertDescription>
              </Alert>
            ) : null}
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
            {publishOpen ? retryNotice : null}
            {visibleError ? (
              <Alert variant="destructive" tabIndex={-1} ref={focusRefusal}>
                <AlertTitle>Publishing could not finish</AlertTitle>
                <AlertDescription>{visibleError}</AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              {progressNotice}
              <DialogClose
                disabled={busy}
                render={<Button type="button" variant="outline" />}
              >
                Cancel
              </DialogClose>
              <Button
                type="submit"
                aria-describedby={nameCheckHelpId}
                ref={focusRetry}
                disabled={
                  busy ||
                  (!uncertain &&
                    (blocked ||
                      branchBlocked ||
                      hold !== null ||
                      menuUnavailable ||
                      missingTarget))
                }
              >
                {busy ? <Spinner aria-hidden="true" /> : null}
                {busy ? "Publishing…" : publishLabel}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {(isLive && headAvailable) || withdrawOpen ? (
        <Dialog open={withdrawOpen} onOpenChange={toggleWithdrawal}>
          <DialogTrigger
            render={
              <Button variant="outline" size="sm" disabled={busy && !checkOnly}>
                <Undo2 aria-hidden="true" />
                Withdraw
              </Button>
            }
          />
          <DialogContent scrollable>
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
                <DialogTitle>Withdraw from the website</DialogTitle>
                <DialogDescription>
                  Remove the live release from the public website. Your draft
                  stays in Web Studio.
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-2">
                <Label htmlFor={reasonId}>Reason</Label>
                <Textarea
                  id={reasonId}
                  value={reason}
                  maxLength={safeLimit("publish.reasonCharacters")}
                  disabled={busy || Boolean(uncertain)}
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
              {docKind === "page" ? (
                <WithdrawalChoice
                  available={Boolean(
                    headState.canReplace &&
                    headState.head?.visibility !== "not_shown",
                  )}
                  apiRoute={apiRoute}
                  siteId={siteId}
                  docId={docId}
                  disabled={busy || Boolean(uncertain)}
                  value={replacement}
                  onChange={(next) => {
                    setReplacement(next);

                    if (!blocked) {
                      setWithdrawError(null);
                    }
                  }}
                />
              ) : null}
              {headAvailable ? null : (
                <Alert>
                  <AlertTitle>Publication state unconfirmed</AlertTitle>
                  <AlertDescription>
                    Close this dialog and retry the publication check before
                    withdrawing.
                  </AlertDescription>
                </Alert>
              )}
              {headAvailable && showReleaseChange ? (
                <Alert>
                  <AlertTitle>
                    {needsCheck && checkedRelease?.moved === null
                      ? "The live release changed. Check the current version."
                      : changeMessage}
                  </AlertTitle>
                  <AlertDescription>
                    Withdraw names the release you opened this on, so it will
                    not withdraw a different one. Close this and review the
                    current release first.
                  </AlertDescription>
                </Alert>
              ) : null}
              {withdrawOpen ? retryNotice : null}
              {withdrawError ? (
                <Alert
                  variant="destructive"
                  tabIndex={-1}
                  ref={focusWithdrawalRefusal}
                >
                  <AlertTitle>Withdrawal could not finish</AlertTitle>
                  <AlertDescription>{withdrawError}</AlertDescription>
                </Alert>
              ) : null}
              <DialogFooter>
                {progressNotice}
                <DialogClose
                  disabled={busy}
                  render={<Button type="button" variant="outline" />}
                >
                  Cancel
                </DialogClose>
                <Button
                  type="submit"
                  variant="destructive"
                  ref={focusRetry}
                  disabled={busy || (!uncertain && withdrawDisabled)}
                >
                  {busy ? <Spinner aria-hidden="true" /> : null}
                  {busy ? "Withdrawing…" : withdrawLabel}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

export function DocumentPublishControls(props: DocumentPublishControlsProps) {
  const { headState, siteId, docKind, docId, locale } = props;

  const scope = [
    "web-studio-confirmation",
    headState.confirmationScope,
    siteId,
    docKind,
    docId,
    locale,
  ].join(":");

  return headState.canPublish ? (
    <ScopedPublishControls
      key={scope}
      {...props}
      scope={headState.confirmationScope?.trim() ? scope : ""}
    />
  ) : null;
}
