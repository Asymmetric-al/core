import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useId, useRef } from "react";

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
  const statusId = useId();

  useEffect(() => {
    if (removalId) {
      button.current?.focus();
    }
  }, [removalId]);

  return (
    <div className={removalId ? "flex items-center gap-2 py-2" : undefined}>
      <span role="status" aria-label={label} className="text-sm">
        <span id={statusId}>{removalId ? message : null}</span>
      </span>
      {removalId && (
        <Button
          ref={button}
          aria-describedby={statusId}
          type="button"
          variant="outline"
          size="sm"
          onClick={onUndo}
        >
          Undo removal
        </Button>
      )}
    </div>
  );
}
