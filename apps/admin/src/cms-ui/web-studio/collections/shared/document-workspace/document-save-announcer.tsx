"use client";

import { describeStoppedSave } from "./editor-state";

import type { SaveStatus } from "../../../shell/web-studio-save-status";

const SPOKEN: Record<SaveStatus["spoken"], string> = {
  failing: "Your latest changes are not saved. We'll keep trying.",
  nothing: "",
  recovered: "Your changes are saved.",
  stopped: "",
};

const SPOKEN_WHILE_PAUSED =
  "Your latest changes are not saved. Fix the marked fields and autosave will continue.";

export function DocumentSaveAnnouncer({
  isPaused,
  status,
}: {
  isPaused: boolean;
  status: SaveStatus | null;
}) {
  const outcome = status?.outcome;
  const spoken = status?.spoken ?? "nothing";

  const alert =
    outcome &&
    (outcome.kind === "ended" || outcome.kind === "stopped") &&
    !outcome.noticed
      ? describeStoppedSave({ saveOutcome: outcome })
      : null;

  return (
    <div data-web-studio-save-announcer="" className="sr-only">
      <p role="status">
        {spoken === "failing" && isPaused
          ? SPOKEN_WHILE_PAUSED
          : SPOKEN[spoken]}
      </p>
      {alert ? (
        <p role="alert">Your latest changes are not saved. {alert}</p>
      ) : null}
    </div>
  );
}
