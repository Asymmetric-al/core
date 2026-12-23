"use client";

import { describeStoppedSave } from "./editor-state";

import type { SaveStatus } from "../../../shell/web-studio-save-status";

const SPOKEN: Record<SaveStatus["spoken"], string> = {
  failing: "Your latest changes are not saved. We'll keep trying.",
  nothing: "",
  recovered: "Your changes are saved.",
  stopped: "",
};

export function DocumentSaveAnnouncer({
  status,
}: {
  status: SaveStatus | null;
}) {
  const outcome = status?.outcome;

  const alert =
    outcome &&
    (outcome.kind === "ended" || outcome.kind === "stopped") &&
    !outcome.noticed
      ? describeStoppedSave({ saveOutcome: outcome })
      : null;

  return (
    <div data-web-studio-save-announcer="" className="sr-only">
      <p role="status">{SPOKEN[status?.spoken ?? "nothing"]}</p>
      {alert ? (
        <p role="alert">Your latest changes are not saved. {alert}</p>
      ) : null}
    </div>
  );
}
