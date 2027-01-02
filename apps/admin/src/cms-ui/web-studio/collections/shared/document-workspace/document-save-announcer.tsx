"use client";

import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { focusHeadingIfLost, focusOn, useFocusHandoff } from "@asym/ui/hooks";
import {
  useDocumentInfo,
  useFormModified,
  useFormProcessing,
} from "@payloadcms/ui";
import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import {
  useWebStudioRefusalNotice,
  useWebStudioStaleRefusal,
} from "../../../shell/web-studio-refusal-notice";
import { useFrontEditor } from "./document-save-button";
import {
  loadedSaveKey,
  useStaleDocument,
} from "../../../shell/web-studio-loaded-save";
import { askForRetry } from "../../../shell/web-studio-save-status";
import { describeStoppedSave } from "./editor-state";
import { describeSaveProblem } from "../../../shell/web-studio-save-message";

import type { AnnounceStatus } from "@asym/ui/components/primitives/status-announcer";
import type { SaveStatus } from "../../../shell/web-studio-save-status";
import type { FocusEvent, Ref, RefObject } from "react";

const SPOKEN_WHILE_PAUSED =
  "Your latest changes are not saved. Fix the marked fields and autosave will continue.";

function PausedSaveNotice({
  message,
  attempt,
  isTrying,
  onTryAgain,
  originRef,
  ref,
}: {
  message: string;
  attempt: number;
  isTrying: boolean;
  onTryAgain: () => void;
  originRef: RefObject<HTMLElement | null>;
  ref: Ref<HTMLDivElement>;
}) {
  const rememberOrigin = ({ relatedTarget }: FocusEvent) => {
    originRef.current =
      relatedTarget instanceof HTMLElement ? relatedTarget : null;
  };

  return (
    <div
      ref={ref}
      className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-lg"
      onFocus={rememberOrigin}
    >
      <Alert variant="warning">
        <AlertDescription>
          <span key={attempt}>{message}</span>
          <Button
            type="button"
            size="sm"
            disabled={isTrying}
            focusableWhenDisabled
            onClick={onTryAgain}
          >
            {isTrying ? "Trying…" : "Try again"}
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  );
}

function SaveAdvice({
  message,
  urgent = false,
}: {
  message: string;
  urgent?: boolean;
}) {
  return (
    <Alert
      variant="destructive"
      role={urgent ? "alert" : "none"}
      data-web-studio-save-announcer=""
    >
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

function SaveFeedback({
  announce,
  message,
  recovery,
  lastRecovery,
}: {
  announce: AnnounceStatus;
  message: string | null;
  recovery: number | null;
  lastRecovery: RefObject<number | null>;
}) {
  const modified = useFormModified();
  const speech = useRef<AbortController | null>(null);

  useLayoutEffect(
    () => () => {
      speech.current?.abort();
      speech.current = null;
    },
    [],
  );

  useLayoutEffect(() => {
    if (
      !message ||
      (recovery !== null && (modified || lastRecovery.current === recovery))
    ) {
      return () => undefined;
    }

    speech.current ??= new AbortController();
    const current = speech.current;

    announce(message, current.signal, () => {
      if (recovery !== null) {
        lastRecovery.current = recovery;
      }
    });

    return () => {
      if (recovery !== null) {
        current.abort();
        speech.current = null;
      }
    };
  }, [announce, lastRecovery, message, modified, recovery]);

  return null;
}

function failingMessage(status: SaveStatus, menu: boolean, paused: boolean) {
  if (paused || status.outcome.kind === "invalid") {
    if (status.isOutcomeUnknown) {
      return describeSaveProblem({
        action: "save",
        reason: "fields",
        unconfirmed: true,
        atRisk: true,
      }).description;
    }

    return menu
      ? "Fix the marked fields and save the menu again."
      : SPOKEN_WHILE_PAUSED;
  }

  return status.outcome.kind === "retrying"
    ? describeSaveProblem({
        action: menu ? "menu" : "autosave",
        reason: status.outcome.cause,
        unconfirmed: status.isOutcomeUnknown,
        atRisk: true,
      }).description
    : null;
}

export function DocumentSaveAnnouncer({
  adviceTarget,
  isPaused,
  status,
}: {
  adviceTarget: HTMLDivElement | null;
  isPaused: boolean;
  status: SaveStatus | null;
}) {
  const { collectionSlug, id } = useDocumentInfo();
  const documentId = String(id ?? "");
  const announce = useStatusAnnouncer();
  const lastRecovery = useRef<number | null>(null);
  const active = useFrontEditor();
  const modified = useFormModified();
  const refusal = useWebStudioRefusalNotice();
  const closed = useWebStudioStaleRefusal();
  const stale = useStaleDocument();
  const processing = useFormProcessing();
  const originRef = useRef<HTMLElement | null>(null);
  const visible = active && !refusal && !closed && !stale && status !== null;

  const notice = useFocusHandoff((from) => {
    if (!visible || status.outcome.kind === "paused") {
      return true;
    }

    if (processing) {
      return false;
    }

    return (
      focusOn(originRef.current) ||
      focusHeadingIfLost(from.closest("[data-web-studio-native-document]"))
    );
  });

  if (!visible) {
    return null;
  }

  const { outcome, spoken } = status;

  if (outcome.kind === "paused" && documentId) {
    return (
      <PausedSaveNotice
        message={
          describeSaveProblem({
            action: "autosave",
            reason: "paused",
            unconfirmed: status.isOutcomeUnknown,
            atRisk: modified,
          }).description
        }
        ref={notice}
        originRef={originRef}
        attempt={status.lastExplicit}
        isTrying={status.inFlight.size > 0}
        onTryAgain={() => askForRetry(loadedSaveKey("pages", documentId))}
      />
    );
  }

  if (outcome.kind === "ended" || outcome.kind === "stopped") {
    const advice = describeStoppedSave({
      modified,
      saveOutcome: outcome,
      saveOutcomeUnknown: status.isOutcomeUnknown,
    });

    return outcome.noticed || !adviceTarget || !advice
      ? null
      : createPortal(
          <SaveAdvice
            key={status.lastExplicit}
            urgent
            message={advice.announcement}
          />,
          adviceTarget,
        );
  }

  if (spoken === "nothing") {
    return null;
  }

  const recovered = spoken === "recovered";

  const message = recovered
    ? "Your changes are saved."
    : failingMessage(status, collectionSlug === "navigation", isPaused);

  return (
    <>
      <SaveFeedback
        key={status.lastExplicit}
        announce={announce}
        recovery={recovered ? status.decidedBy : null}
        lastRecovery={lastRecovery}
        message={message}
      />
      {adviceTarget && message && !recovered
        ? createPortal(<SaveAdvice message={message} />, adviceTarget)
        : null}
    </>
  );
}
