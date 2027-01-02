"use client";

import { reloadDocument } from "@asym/database/document-reload";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { focusOn, useFocusHandoff } from "@asym/ui/hooks";
import {
  useDocumentDrawerContext,
  useDocumentInfo,
  useForm,
  useModal,
  useRouter,
} from "@payloadcms/ui";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { runDetached } from "../../../../../../lib/detached";
import {
  DOCUMENT_NAMES,
  isSavedLater,
  noLongerHere,
  STALE_DOCUMENT_CODE,
} from "../../../../../cms/stale-document";
import { PageConflict } from "../../../pages/document/PageConflict";
import { ViewerDate } from "../../../shell/viewer-date";
import {
  EDITING_TIME_LIMIT_MS,
  lookAtEditing,
  takeOverEditing,
} from "../../../shell/web-studio-editing";
import {
  afterPendingSave,
  hasTaken,
  isElsewhere,
  isGone,
  loadedSaveKey,
  noteNewerVersion,
  readLoadedSave,
  resumeEditing,
} from "../../../shell/web-studio-loaded-save";
import { KEEP_THEN_RELOAD } from "../../../shell/web-studio-save-message";
import { runWithin } from "../../../shell/web-studio-save-request";
import { deleteWindowOf } from "./held-delete";
import { useAreFieldsOpen } from "./held-document";
import { useEditingLook } from "./use-editing-look";

import type { Editing } from "../../../../../cms/editor-calls";
import type { EditedDocument } from "../../../shell/web-studio-editing";
import type { LoadedSave } from "../../../shell/web-studio-loaded-save";
import type { DocumentText } from "./document-page-data";
import type { RefObject } from "react";

type EditingState = Editing["state"] | LoadedSave["heldBy"];

type Attempt = {
  readonly busy: string | null;
  readonly editing: Editing | null;
  readonly problem: string;
};

const MOST_TRIES = 3;
const LOST = "We couldn’t confirm the change. Try again.";
const FIRST_FIELD = 'input:is([name="title"], [name="label"], [name="alt"])';
const TIME = { hour: "numeric", minute: "2-digit" } as const;

function isNewerDraft(
  savedAt: string | undefined,
  loaded: LoadedSave | null,
  hasWords: boolean,
) {
  const mayBeMine = hasWords && Boolean(loaded?.requests?.unconfirmed);

  return !mayBeMine && isSavedLater(savedAt, loaded?.loadedAt);
}

const isSameEditor = (first: Editing | null, second: Editing | null) =>
  first?.state === second?.state && first?.holder === second?.holder;

function whoEdits(
  state: EditingState,
  email: string | null | undefined,
  name: string,
) {
  if (state === "gone") {
    return noLongerHere(name);
  }

  if (state === "another") {
    return `${email ?? "Someone else"} is editing this ${name}.`;
  }

  return state === "another_tab"
    ? `You’re editing this ${name} in another tab.`
    : `Nobody else is editing this ${name} now.`;
}

function whatHappens(state: EditingState, canTakeOver: boolean) {
  if (state === "another_tab") {
    return canTakeOver
      ? ["If you take over, that tab can no longer save."]
      : [];
  }

  return state === "another"
    ? [
        "You can read it here.",
        ...(canTakeOver ? ["If you take over, they can no longer save."] : []),
      ]
    : [];
}

function whatIsUnsaved(
  state: EditingState,
  hasWords: boolean,
  mustReload: boolean,
) {
  if (state === "gone") {
    return [hasWords ? KEEP_THEN_RELOAD : "Reload to continue."];
  }

  if (mustReload) {
    return hasWords
      ? [
          "A newer version was saved. Compare or copy your changes, then reload.",
        ]
      : ["A newer version was saved. Reload to edit it."];
  }

  return hasWords
    ? ["Your unsaved changes are still here, in this tab only."]
    : [];
}

export function EditingNotice({
  edited,
  hasWords,
  isSending,
  loaded,
  place,
  savesByItself,
  textRef,
}: {
  edited: EditedDocument;
  hasWords: boolean;
  isSending: boolean;
  loaded: LoadedSave | null;
  place: HTMLElement | null;
  savesByItself: boolean;
  textRef: RefObject<DocumentText>;
}) {
  const { formRef, submit } = useForm();

  const {
    hasSavePermission,
    setDocumentIsLocked,
    setMostRecentVersionIsAutosaved,
  } = useDocumentInfo();

  const isInDrawer = Boolean(useDocumentDrawerContext().drawerSlug);
  const router = useRouter();
  const announce = useStatusAnnouncer();
  const textId = useId();
  const notice = useRef<HTMLDivElement>(null);
  const hasKeyboard = useRef(false);
  const said = useRef("");
  const leaving = useRef<AbortController>(null);

  const [attempt, setAttempt] = useState<Attempt>({
    busy: null,
    editing: null,
    problem: "",
  });

  const isTaking = attempt.busy !== null;
  const name = DOCUMENT_NAMES[edited.collection];
  const key = loadedSaveKey(edited.collection, edited.id);
  const isHeld = loaded?.isHeld ?? false;
  const editing = loaded?.editing ?? null;
  const state = editing?.state ?? loaded?.heldBy ?? "another";
  const isFree = state === "mine" || state === "nobody";

  const isOpening =
    isHeld &&
    isFree &&
    !hasWords &&
    !isInDrawer &&
    !isTaking &&
    Boolean(loaded?.opensByItself);

  const hasFailed = useEditingLook({
    edited,
    isOpening,
    isTaking,
    loaded,
    savesByItself,
  });

  const isSettled = editing !== null || hasFailed || state !== "another";

  const isNewer =
    !isSending && isNewerDraft(editing?.savedAt, loaded, hasWords);

  const mustReload = state === "gone" || ((hasWords || isInDrawer) && isNewer);

  const mustSayNewer =
    isNewer && hasWords && !isHeld && !savesByItself && !loaded?.conflict;

  const canTakeOver = Boolean(hasSavePermission) && !mustReload;
  const who = whoEdits(state, editing?.email, name);

  const more = [
    ...(editing === null && hasFailed && state === "another"
      ? ["We’ll check who it is again in 30 seconds."]
      : []),
    ...whatHappens(state, canTakeOver),
    ...whatIsUnsaved(state, hasWords, mustReload),
  ].join(" ");

  const text = `${who} ${more}`.trim();

  const areFieldsOpen = useAreFieldsOpen();
  const deleteWindow = deleteWindowOf(edited.id);
  const isDeleteOpen = useModal().isModalOpen(deleteWindow);

  const frame = useFocusHandoff(
    () =>
      areFieldsOpen &&
      !isTaking &&
      focusOn(formRef.current?.querySelector<HTMLElement>(FIRST_FIELD)),
  );

  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;

    return () => {
      controller.abort();
      said.current = "";
      announce("");
    };
  }, [announce]);

  useEffect(() => {
    const follow = ({ target }: FocusEvent) => {
      hasKeyboard.current =
        target instanceof Node &&
        [
          formRef.current,
          notice.current,
          document.querySelector(`#${deleteWindow}`),
        ].some((part) => part?.contains(target));
    };

    document.addEventListener("focusin", follow);

    return () => document.removeEventListener("focusin", follow);
  }, [deleteWindow, formRef]);

  useEffect(() => {
    if (mustSayNewer && editing) {
      noteNewerVersion(key, {
        ...edited,
        code: STALE_DOCUMENT_CODE,
        loadedAt: loaded?.loadedAt ?? null,
        savedAt: editing.savedAt,
      });
    }
  }, [edited, editing, key, loaded?.loadedAt, mustSayNewer]);

  useEffect(() => {
    if (!isHeld) {
      if (said.current && !isTaking) {
        announce(`You can edit this ${name} now.`);
      }

      said.current = "";
    }

    if (
      !isHeld ||
      !isSettled ||
      isTaking ||
      isDeleteOpen ||
      said.current === text
    ) {
      return () => undefined;
    }

    const timer = setTimeout(() => {
      said.current = text;

      if (
        hasKeyboard.current &&
        !isOpening &&
        !notice.current?.contains(document.activeElement)
      ) {
        focusOn(notice.current);
      } else {
        announce(text);
      }
    }, 0);

    return () => clearTimeout(timer);
  }, [
    announce,
    isDeleteOpen,
    isHeld,
    isOpening,
    isSettled,
    isTaking,
    name,
    text,
  ]);

  if (!isHeld || !place) {
    return null;
  }

  async function resume(
    found: Editing,
    isNewerNow: (savedAt: string) => boolean,
    signal: AbortSignal,
  ): Promise<string> {
    let now = found;

    while (!isElsewhere(now) && isNewerNow(now.savedAt)) {
      router.refresh();

      const again = (await hasTaken(key, now.savedAt, signal))
        ? await lookAtEditing(edited, signal)
        : null;

      if (!again) {
        return LOST;
      }

      now = again;
    }

    if (!isElsewhere(now)) {
      resumeEditing(key, now);
    }

    return "";
  }

  async function transfer(signal: AbortSignal): Promise<string> {
    let problem = LOST;

    for (let tries = 0; tries < MOST_TRIES; tries += 1) {
      const now = await lookAtEditing(edited, signal);
      const hasOwnWords = textRef.current.isModified;

      const isNewerNow = (savedAt: string) =>
        isNewerDraft(savedAt, readLoadedSave(key), hasOwnWords);

      if (!now) {
        return LOST;
      }

      const isSomebodyNew = editing
        ? !isSameEditor(now, editing)
        : state === "another_tab" && now.state === "another";

      if (
        (isNewerNow(now.savedAt) && (hasOwnWords || isInDrawer)) ||
        (isElsewhere(now) && isSomebodyNew)
      ) {
        return "";
      }

      let mine: Editing | "changed" | null = now;

      if (isElsewhere(now)) {
        setDocumentIsLocked?.(true);
        mine = await takeOverEditing(edited, now, signal);
      }

      if (mine !== null && mine !== "changed") {
        if (mine !== now) {
          setMostRecentVersionIsAutosaved(false);
        }

        return await resume(mine, isNewerNow, signal);
      }

      problem = mine
        ? `${now.email ?? "Someone else"} is saving right now. Try again in a moment.`
        : LOST;
    }

    return problem;
  }

  async function takeOver() {
    const signal = leaving.current?.signal;
    const busy = isFree ? "Checking…" : "Taking over…";
    setAttempt({ busy, editing, problem: "" });
    announce(busy);

    const answer =
      (await runWithin(signal, EDITING_TIME_LIMIT_MS, (limit) =>
        afterPendingSave(key, () => transfer(limit)),
      )) ?? LOST;

    const problem = isGone(key) ? "" : answer;
    const isMine = () => readLoadedSave(key)?.isHeld === false;

    if (
      isMine() &&
      edited.collection === "navigation" &&
      textRef.current.isModified
    ) {
      await submit({ disableSuccessStatus: true });
    }

    setAttempt({
      busy: null,
      editing: readLoadedSave(key)?.editing ?? null,
      problem: signal?.aborted ? "" : problem,
    });

    if (signal?.aborted) {
      return;
    }

    if (problem) {
      announce(problem);
    } else if (isMine()) {
      announce(`You can edit this ${name} now.`);
    } else {
      said.current = "";
    }
  }

  const problem = isSameEditor(attempt.editing, editing) ? attempt.problem : "";

  return createPortal(
    <div ref={frame}>
      <Alert
        ref={notice}
        variant="warning"
        role="group"
        tabIndex={-1}
        aria-labelledby={textId}
      >
        <AlertDescription>
          <p id={textId}>
            {who}
            {editing?.state === "another" && editing.lastActivity ? (
              <>
                {" "}
                Last activity:{" "}
                <ViewerDate value={editing.lastActivity} options={TIME} />.
              </>
            ) : null}
            {more ? ` ${more}` : null}
            {problem ? ` ${problem}` : null}
          </p>
          <div className="mt-2 flex flex-wrap gap-2 empty:hidden">
            {canTakeOver ? (
              <Button
                type="button"
                size="sm"
                focusableWhenDisabled
                aria-busy={isTaking}
                disabled={isTaking}
                onClick={({ currentTarget }) => {
                  currentTarget.focus();
                  runDetached(takeOver());
                }}
              >
                {attempt.busy ??
                  (isFree ? "Continue editing" : "Take over editing")}
              </Button>
            ) : null}
            {hasWords && state !== "gone" ? <PageConflict {...edited} /> : null}
            {mustReload ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={reloadDocument}
              >
                Reload
              </Button>
            ) : null}
          </div>
        </AlertDescription>
      </Alert>
    </div>,
    place,
  );
}
