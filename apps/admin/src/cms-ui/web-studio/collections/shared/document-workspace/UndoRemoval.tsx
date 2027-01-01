import { focusIsLost } from "@asym/ui/hooks";
import { useEffect, useId, useRef } from "react";

import { EditButton } from "./held-document";

export function UndoRemoval({
  label,
  message,
  onUndo,
  removalId,
}: {
  label: string;
  message: string;
  onUndo: () => void;
  removalId: string | undefined;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const offered = useRef<string>(undefined);
  const statusId = useId();

  useEffect(() => {
    if (!removalId) {
      return;
    }

    if (removalId !== offered.current || focusIsLost()) {
      button.current?.focus();
    }

    offered.current = removalId;
  }, [removalId]);

  return (
    <div className={removalId ? "flex items-center gap-2 py-2" : undefined}>
      <span role="status" aria-label={label} className="text-sm">
        <span id={statusId}>{removalId ? message : null}</span>
      </span>
      {removalId && (
        <EditButton
          ref={button}
          aria-describedby={statusId}
          variant="outline"
          size="sm"
          onClick={() => {
            offered.current = undefined;
            onUndo();
          }}
        >
          Undo removal
        </EditButton>
      )}
    </div>
  );
}
