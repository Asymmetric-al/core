"use client";

import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { useDocumentInfo } from "@payloadcms/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { loadedSaveKey } from "../../../shell/web-studio-loaded-save";
import { askForRetry } from "../../../shell/web-studio-save-status";
import { describeStoppedSave, SAVE_PAUSED_MESSAGE } from "./editor-state";

import type { SaveStatus } from "../../../shell/web-studio-save-status";
import type { FocusEvent } from "react";

const SPOKEN: Record<SaveStatus["spoken"], string> = {
  failing: "Your latest changes are not saved. We'll keep trying.",
  nothing: "",
  recovered: "Your changes are saved.",
  stopped: "",
};

const SPOKEN_WHILE_PAUSED =
  "Your latest changes are not saved. Fix the marked fields and autosave will continue.";

function PausedSaveNotice({
  isTrying,
  onTryAgain,
}: {
  isTrying: boolean;
  onTryAgain: () => void;
}) {
  const notice = useRef<HTMLDivElement>(null);
  const cameFrom = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const shown = notice.current;
    const origin = cameFrom;

    return () => {
      if (shown?.contains(document.activeElement)) {
        origin.current?.focus();
      }
    };
  }, []);

  const rememberOrigin = ({ relatedTarget }: FocusEvent) => {
    if (relatedTarget instanceof HTMLElement) {
      cameFrom.current = relatedTarget;
    }
  };

  return (
    <div
      ref={notice}
      className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-lg"
      onFocus={rememberOrigin}
    >
      <Alert variant="warning">
        <AlertDescription>
          {SAVE_PAUSED_MESSAGE}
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

function MenuSaveFailure({ invalid }: { invalid: boolean }) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const afterFormUpdates = window.setTimeout(() => setReady(true), 500);

    return () => window.clearTimeout(afterFormUpdates);
  }, []);

  if (!ready) {
    return null;
  }

  return invalid
    ? "Fix the marked fields and save the menu again."
    : "We couldn’t confirm your changes. Check your connection and save the menu again.";
}

export function DocumentSaveAnnouncer({
  isPaused,
  status,
}: {
  isPaused: boolean;
  status: SaveStatus | null;
}) {
  const { collectionSlug, id } = useDocumentInfo();
  const documentId = String(id ?? "");
  const outcome = status?.outcome;
  const spoken = status?.spoken ?? "nothing";

  const autosaveFailure = isPaused ? SPOKEN_WHILE_PAUSED : SPOKEN.failing;

  const failing =
    collectionSlug === "navigation" ? (
      <MenuSaveFailure invalid={outcome?.kind === "invalid"} />
    ) : (
      autosaveFailure
    );

  const alert =
    outcome &&
    (outcome.kind === "ended" || outcome.kind === "stopped") &&
    !outcome.noticed
      ? describeStoppedSave({ saveOutcome: outcome })
      : null;

  return (
    <>
      {status?.outcome.kind === "paused" && documentId ? (
        <PausedSaveNotice
          isTrying={status.inFlight.size > 0}
          onTryAgain={() => askForRetry(loadedSaveKey("pages", documentId))}
        />
      ) : null}
      <div data-web-studio-save-announcer="" className="sr-only">
        <div role="status" aria-live="polite" aria-atomic="true">
          <p>
            {spoken === "failing" ? failing : SPOKEN[spoken]}
            <br />
          </p>
        </div>
        {alert ? (
          <p role="alert">Your latest changes are not saved. {alert}</p>
        ) : null}
      </div>
    </>
  );
}
