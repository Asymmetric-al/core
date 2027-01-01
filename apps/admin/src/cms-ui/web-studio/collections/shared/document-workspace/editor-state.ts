import { z } from "zod";

import { isNumber, isString } from "../../../../../../lib/value-guards";
import { LOST_ANSWER_MESSAGE } from "../../../../../cms/stale-document";
import {
  givingOffLabel,
  NOT_SHOWN_LABEL,
  UNCHECKED_LABEL,
} from "../page-publication-badge";

import type {
  SaveFailureCause,
  SaveOutcome,
  SaveStopReason,
} from "../../../shell/web-studio-save-status";
import type { JsonBodyObject } from "../../../../../../lib/value-guards";
import type { PageVisibility } from "@asym/api/cms/publish/page-publication";

export function documentIdFromData(
  data: JsonBodyObject | null | undefined,
): string | null {
  return isString(data?.id) || isNumber(data?.id) ? String(data.id) : null;
}

export type UploadStatus = "failed" | "idle" | "uploading";

export type CoreReleaseHeadState = {
  status: "live" | "withdrawn";
  visibility?: PageVisibility;
  reach?: "listed" | "link_only" | null;
  sourceVersionId?: string | null;
  sourceUpdatedAt?: string | null;
  withdrawalCause?: "manual" | "worker_restriction" | null;
};

export type CoreReleaseHeadStatus =
  | "idle"
  | "loading"
  | "ready"
  | "unavailable";

export type NativeDocumentPrimaryStateInput = {
  backgroundProcessing: boolean;
  coreHead?: CoreReleaseHeadState | null;
  coreHeadStatus?: CoreReleaseHeadStatus;
  documentId: string | null;
  documentIsLocked: boolean;
  hasDrafts: boolean;
  isTrashed: boolean;
  isValid: boolean;
  modified: boolean;
  mostRecentVersionIsAutosaved: boolean;
  processing: boolean;
  saveOutcome?: SaveOutcome;
  saveOutcomeUnknown?: boolean;
  saveRefused?: boolean;
  status: unknown;
  submitted: boolean;
  uploadStatus?: UploadStatus;
};

export type NativeDocumentStateTone =
  | "danger"
  | "info"
  | "muted"
  | "success"
  | "warning";

export type NativeDocumentPrimaryState = {
  description: string;
  label: string;
  tone: NativeDocumentStateTone;
};

type NativeDocumentStateItem = NativeDocumentPrimaryState & {
  id: "autosave" | "editing" | "preview" | "publication";
};

type NativeDocumentStateItemsInput = NativeDocumentPrimaryStateInput & {
  currentVersionId?: string | null;
  currentUpdatedAt?: string | null;
  hasPublishedDoc: boolean;
  previewSupported: boolean;
  previewURL: string | null;
  unpublishedVersionCount: number;
};

const primitiveIdSchema = z.union([z.string(), z.number()]);

const editorIdentitySchema = z.union([
  primitiveIdSchema,
  z.object({ id: primitiveIdSchema }),
]);

export function isLockedByAnotherEditor({
  currentEditor,
  documentIsLocked,
  userId,
}: {
  currentEditor: unknown;
  documentIsLocked: boolean;
  userId: unknown;
}): boolean {
  if (!documentIsLocked) {
    return false;
  }

  const parsedEditor = editorIdentitySchema.safeParse(currentEditor);
  const parsedUser = primitiveIdSchema.safeParse(userId);

  if (!parsedEditor.success || !parsedUser.success) {
    return true;
  }

  const editorId =
    isString(parsedEditor.data) || isNumber(parsedEditor.data)
      ? parsedEditor.data
      : parsedEditor.data.id;

  return String(editorId) !== String(parsedUser.data);
}

type PublicVersion = "newer" | "older" | "same";

function comparePublicSave(
  current: string | null | undefined,
  published: string | null | undefined,
): PublicVersion | null {
  if (!current || !published) {
    return null;
  }

  const currentMs = Date.parse(current);
  const publishedMs = Date.parse(published);

  if (Number.isNaN(currentMs) || Number.isNaN(publishedMs)) {
    return current === published ? "same" : "older";
  }

  if (currentMs === publishedMs) {
    return "same";
  }

  return publishedMs > currentMs ? "newer" : "older";
}

type PublicationHeadInput = Pick<
  NativeDocumentPrimaryStateInput,
  "coreHead" | "coreHeadStatus" | "hasDrafts"
> & {
  currentUpdatedAt?: string | null;
  currentVersionId?: string | null;
};

function comparePublicVersion(
  input: PublicationHeadInput,
  coreHead: CoreReleaseHeadState,
): PublicVersion {
  const save = comparePublicSave(
    input.currentUpdatedAt,
    coreHead.sourceUpdatedAt,
  );

  if (save === "newer" || save === "older") {
    return save;
  }

  if (!input.hasDrafts) {
    return "same";
  }

  const { currentVersionId } = input;
  const { sourceVersionId } = coreHead;

  if (currentVersionId && sourceVersionId) {
    return currentVersionId === sourceVersionId ? "same" : "older";
  }

  return save ?? "older";
}

function describeLiveRelease(
  input: PublicationHeadInput,
  coreHead: CoreReleaseHeadState,
): NativeDocumentPrimaryState {
  const publicVersion = comparePublicVersion(input, coreHead);

  if (publicVersion === "newer") {
    return {
      description:
        "The website can show a version saved after the one open here. Reload to see it.",
      label: "Newer version public",
      tone: "warning",
    };
  }

  if (publicVersion === "older") {
    return {
      description:
        "The website can show the last published version. Publish to share these changes.",
      label: "Older version public",
      tone: "warning",
    };
  }

  if (coreHead.reach === "link_only") {
    return {
      description:
        "People with the link can open this published version. It is hidden from listings and search.",
      label: "Shared by link",
      tone: "success",
    };
  }

  return {
    description:
      "The organization's website can show this version. Only editors see drafts.",
    label: "Public",
    tone: "success",
  };
}

function describeWhatVisitorsGet(
  live: NativeDocumentPrimaryState,
  visibility: PageVisibility | undefined,
): NativeDocumentPrimaryState {
  if (visibility === "giving_off") {
    return {
      description: `${live.description} Visitors can’t give everywhere on this page right now.`,
      label: givingOffLabel(live.label),
      tone: "warning",
    };
  }

  if (visibility === "not_shown") {
    return {
      description:
        "This page is published, but visitors get “Page not found”. Check that its website has an active web address and that everyone it names may be published.",
      label: NOT_SHOWN_LABEL,
      tone: "warning",
    };
  }

  if (visibility === "unchecked") {
    return {
      description:
        "This page is published. We couldn’t check whether visitors can see it. Reload to try again.",
      label: UNCHECKED_LABEL,
      tone: "warning",
    };
  }

  return live;
}

function resolveConfirmedPublicationState(
  input: PublicationHeadInput,
): NativeDocumentPrimaryState {
  if (input.coreHead?.status === "live") {
    return describeWhatVisitorsGet(
      describeLiveRelease(input, input.coreHead),
      input.coreHead.visibility,
    );
  }

  if (input.coreHead?.status === "withdrawn") {
    if (input.coreHead.withdrawalCause === "worker_restriction") {
      return {
        description:
          "Withdrawn automatically because a person it names may no longer be published. If that has changed, publish it again. If not, remove or update that reference first.",
        label: "Withdrawn automatically",
        tone: "warning",
      };
    }

    return {
      description:
        "This document was withdrawn from the website. Publish again to make it live.",
      label: "Withdrawn",
      tone: "info",
    };
  }

  return {
    description: "The website can't show this until it is published.",
    label: "Editors only",
    tone: "info",
  };
}

function resolvePublicationDecision(
  input: PublicationHeadInput,
):
  | { kind: "confirmed"; state: NativeDocumentPrimaryState }
  | { kind: "direct"; state: NativeDocumentPrimaryState }
  | { kind: "loading"; state: NativeDocumentPrimaryState }
  | { kind: "unavailable"; state: NativeDocumentPrimaryState }
  | { kind: "unconfirmed"; state: NativeDocumentPrimaryState } {
  if (!input.hasDrafts && input.coreHead === undefined) {
    return {
      kind: "direct",
      state: {
        description: "This collection saves without draft or publish versions.",
        label: "Direct save",
        tone: "muted",
      },
    };
  }

  if (input.coreHeadStatus === "unavailable") {
    if (input.coreHead) {
      const lastConfirmed = resolveConfirmedPublicationState(input);

      return {
        kind: "unconfirmed",
        state: {
          description: `Could not confirm the current publication state. Last confirmed: ${lastConfirmed.label}. Retry to check.`,
          label: "Publication state unconfirmed",
          tone: "warning",
        },
      };
    }

    return {
      kind: "unavailable",
      state: {
        description:
          "Could not read whether this document is live on the website. Retry to check.",
        label: "Publication state unavailable",
        tone: "warning",
      },
    };
  }

  if (!input.coreHead && input.coreHeadStatus === "loading") {
    return {
      kind: "loading",
      state: {
        description: "Reading whether this document is live on the website.",
        label: "Checking publication state",
        tone: "muted",
      },
    };
  }

  return {
    kind: "confirmed",
    state: resolveConfirmedPublicationState(input),
  };
}

function resolvePublicationState(
  input: NativeDocumentStateItemsInput,
): NativeDocumentPrimaryState {
  return resolvePublicationDecision(input).state;
}

const KEEP_THEN_RELOAD = "Copy anything you want to keep, then reload.";
const SAVE_AGAIN = "Save again to keep them.";

const STOP_REASON_TEXT: Record<SaveStopReason, string> = {
  access: "You don't have access to save this.",
  locked: "Someone else is editing this.",
  missing: "This is no longer here.",
  organization: "This page belongs to another organization.",
  refused: "The server refused this save.",
  session: "Your session ended before your latest changes were saved.",
  stale: "Autosave stopped because a newer version was saved somewhere else.",
  too_large: "This is too large to save.",
  website: "This page is for a website that isn't open now.",
};

type SaveStateInput = Pick<
  NativeDocumentPrimaryStateInput,
  | "hasDrafts"
  | "isValid"
  | "saveOutcome"
  | "saveOutcomeUnknown"
  | "saveRefused"
  | "submitted"
>;

export function describeStoppedSave({
  saveOutcome,
  saveOutcomeUnknown,
  saveRefused,
}: Pick<SaveStateInput, "saveOutcome" | "saveOutcomeUnknown" | "saveRefused">):
  | string
  | null {
  if (saveOutcome?.kind === "ended") {
    return saveOutcomeUnknown
      ? "We couldn’t confirm the save. Your session has ended. Sign in again, then save again."
      : `Your session has ended. ${KEEP_THEN_RELOAD}`;
  }

  if (saveOutcome?.kind !== "stopped" && !saveRefused) {
    return null;
  }

  const reason = saveOutcome?.kind === "stopped" ? saveOutcome.reason : "stale";

  if (reason === "stale" && saveOutcomeUnknown) {
    return LOST_ANSWER_MESSAGE;
  }

  if (saveOutcomeUnknown) {
    return reason === "session"
      ? "We couldn’t confirm the save. Your session ended. Save again to check it."
      : `We couldn’t confirm the save. ${STOP_REASON_TEXT[reason]} Keep this page open and save again when you can.`;
  }

  return `${STOP_REASON_TEXT[reason]} ${reason === "session" ? SAVE_AGAIN : KEEP_THEN_RELOAD}`;
}

export function needsFixes({
  isValid,
  saveOutcome,
  submitted,
}: Pick<SaveStateInput, "isValid" | "saveOutcome" | "submitted">): boolean {
  return (submitted && !isValid) || saveOutcome?.kind === "invalid";
}

export const UNCONFIRMED_FIELDS_MESSAGE =
  "We couldn’t confirm the save. Fix the marked fields so we can check it.";

export const SAVE_PAUSED_MESSAGE =
  "We couldn’t confirm your save. Autosave is paused. Keep this page open.";

export function retryMessage(
  cause: SaveFailureCause,
  editor: "page" | "menu" | "manual",
) {
  if (editor === "page") {
    const reason =
      cause === "connection" ? "Check your connection." : "The server is busy.";

    return `We couldn’t confirm the save. ${reason} We'll keep trying. Keep this page open.`;
  }

  const subject = editor === "menu" ? " the menu" : "";

  return cause === "connection"
    ? `We couldn’t confirm the save. Check your connection and save${subject} again.`
    : `We couldn’t confirm the save. The server is busy. Save${subject} again in a moment.`;
}

function describeFailingSave(input: SaveStateInput): string | null {
  if (needsFixes(input)) {
    return null;
  }

  if (input.saveOutcome?.kind === "paused") {
    return SAVE_PAUSED_MESSAGE;
  }

  if (input.saveOutcome?.kind !== "retrying") {
    return null;
  }

  return retryMessage(
    input.saveOutcome.cause,
    input.hasDrafts ? "page" : "manual",
  );
}

function resolveAutosaveState(
  input: NativeDocumentStateItemsInput,
): NativeDocumentPrimaryState {
  if (!input.hasDrafts) {
    return {
      description: "Autosave is not configured for this collection.",
      label: "Off",
      tone: "muted",
    };
  }

  const stopped = describeStoppedSave(input);

  if (stopped) {
    return { description: stopped, label: "Stopped", tone: "danger" };
  }

  const failing = describeFailingSave(input);

  if (failing) {
    return {
      description: failing,
      label: input.saveOutcomeUnknown ? "Save unconfirmed" : "Not saved",
      tone: "danger",
    };
  }

  if (needsFixes(input)) {
    return {
      description: "Fix the marked fields and autosave will continue.",
      label: "Paused",
      tone: "warning",
    };
  }

  if (!input.documentId) {
    return {
      description: "Save a draft once to turn on autosave.",
      label: "Not started",
      tone: "muted",
    };
  }

  if (input.backgroundProcessing) {
    return {
      description: "Saving a draft while you keep editing.",
      label: "Saving",
      tone: "info",
    };
  }

  if (input.modified) {
    return {
      description: "Your latest changes will save in a moment.",
      label: "Waiting",
      tone: "info",
    };
  }

  if (input.mostRecentVersionIsAutosaved) {
    return {
      description: "The most recent private version was autosaved.",
      label: "Saved",
      tone: "success",
    };
  }

  return {
    description: "Draft autosave is enabled for this collection.",
    label: "On",
    tone: "success",
  };
}

function resolvePreviewState(
  input: NativeDocumentStateItemsInput,
): NativeDocumentPrimaryState {
  if (!input.previewSupported) {
    return {
      description: "Preview is not available for this collection.",
      label: "No preview",
      tone: "muted",
    };
  }

  if (!input.documentId || !input.previewURL) {
    return {
      description: "Save the document before opening its private preview.",
      label: "Save first",
      tone: "warning",
    };
  }

  return {
    description:
      "Preview is available only to signed-in editors with access to this document.",
    label: "Private preview",
    tone: "success",
  };
}

export function resolveNativeDocumentPrimaryState(
  input: NativeDocumentPrimaryStateInput,
): NativeDocumentPrimaryState {
  const stopped = describeStoppedSave(input);

  if (stopped) {
    return {
      description:
        input.saveRefused && !input.saveOutcomeUnknown
          ? `A newer version was saved somewhere else after you opened this. ${KEEP_THEN_RELOAD}`
          : stopped,
      label: input.saveOutcomeUnknown ? "Save unconfirmed" : "Not saved",
      tone: "danger",
    };
  }

  if (input.documentIsLocked) {
    return {
      description: "Another editor is active on this document.",
      label: "Locked",
      tone: "warning",
    };
  }

  if (input.isTrashed) {
    return {
      description: "This document is in trash and should not be edited.",
      label: "In trash",
      tone: "danger",
    };
  }

  if (input.uploadStatus === "failed") {
    return {
      description: "The latest upload could not be saved. Try again.",
      label: "Upload failed",
      tone: "danger",
    };
  }

  if (input.uploadStatus === "uploading") {
    return {
      description: "Media for this document is still uploading.",
      label: "Uploading",
      tone: "info",
    };
  }

  if (input.processing) {
    return {
      description: "Checking fields and saving this document.",
      label: "Saving",
      tone: "info",
    };
  }

  const failing = describeFailingSave(input);

  if (failing) {
    return {
      description: failing,
      label: input.saveOutcomeUnknown ? "Save unconfirmed" : "Not saved",
      tone: "danger",
    };
  }

  if (input.backgroundProcessing) {
    return {
      description: "Saving a draft in the background.",
      label: "Autosaving",
      tone: "info",
    };
  }

  if (needsFixes(input)) {
    return {
      description: input.saveOutcomeUnknown
        ? UNCONFIRMED_FIELDS_MESSAGE
        : "Some fields need fixing before this can save.",
      label: input.saveOutcomeUnknown ? "Save unconfirmed" : "Needs fixes",
      tone: "danger",
    };
  }

  if (input.modified) {
    return {
      description: "Your latest changes have not been saved yet.",
      label: "Unsaved changes",
      tone: "warning",
    };
  }

  if (input.hasDrafts && input.mostRecentVersionIsAutosaved) {
    return {
      description: "The latest draft was saved automatically.",
      label: "Autosaved draft",
      tone: "success",
    };
  }

  if (!input.documentId) {
    return {
      description: "Save a draft before previewing or publishing.",
      label: "New document",
      tone: "muted",
    };
  }

  const publication = resolvePublicationDecision(input);

  if (
    publication.kind === "unconfirmed" ||
    publication.kind === "unavailable"
  ) {
    return publication.state;
  }

  if (publication.kind === "confirmed" && input.coreHead?.status === "live") {
    if ((input.coreHead.visibility ?? "shown") !== "shown") {
      return publication.state;
    }

    return {
      description: "This document has a live release on the website.",
      label: "Published",
      tone: "success",
    };
  }

  if (input.hasDrafts) {
    return {
      description: "The latest saved version is a draft.",
      label: "Draft saved",
      tone: "info",
    };
  }

  return {
    description: "Your document is saved.",
    label: "Saved",
    tone: "success",
  };
}

export function buildNativeDocumentStateItems(
  input: NativeDocumentStateItemsInput,
): NativeDocumentStateItem[] {
  const primary = resolveNativeDocumentPrimaryState(input);
  const publicationState = resolvePublicationState(input);
  const autosaveState = resolveAutosaveState(input);
  const previewState = resolvePreviewState(input);

  return [
    { id: "editing", ...primary },
    { id: "publication", ...publicationState },
    { id: "autosave", ...autosaveState },
    { id: "preview", ...previewState },
  ];
}

export function glanceNativeDocumentStateItems(
  items: NativeDocumentStateItem[],
): NativeDocumentStateItem[] {
  return items.filter((item) => {
    if (item.id === "editing") {
      return false;
    }

    if (item.id === "publication") {
      return item.tone !== "muted";
    }

    return item.tone === "warning" || item.tone === "danger";
  });
}

export function documentHeading({
  title,
  documentId,
  singular,
}: {
  title: string | undefined;
  documentId: string | null | undefined;
  singular: string;
}): string {
  const id = documentId ?? "";

  if (title && title !== id) {
    return title;
  }

  return id ? `Untitled (${id})` : `Untitled ${singular.toLowerCase()}`;
}
