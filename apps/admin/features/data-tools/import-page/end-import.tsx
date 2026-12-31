import {
  END_BUSY,
  RESULT_WORDS,
  resumeNote,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId } from "react";

import { endImport, resumeImport } from "./import-api";
import type { StepProps } from "./step-props";

export function RunAction({ view, busy, change }: StepProps) {
  const id = useId();
  const { id: importId, revision: expectedRevision, end, resume } = view;

  const action = resume
    ? {
        wish: "resume" as const,
        label: RESULT_WORDS.resume,
        note: resumeNote(resume.remaining),
      }
    : end;

  if (action === null) {
    return null;
  }

  const { wish, label, note } = action;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Button
        type="button"
        variant="outline"
        size="multiline"
        aria-describedby={id}
        aria-disabled={busy ? true : undefined}
        aria-busy={busy ? true : undefined}
        data-disabled={busy ? "" : undefined}
        onClick={() => {
          if (!busy) {
            change({
              same: `run/${wish}/${expectedRevision}`,
              requiresRun: wish === "resume",
              carryOut: async (operationId) =>
                wish === "resume"
                  ? await resumeImport({
                      importId,
                      expectedRevision,
                      operationId: operationId(0),
                    })
                  : await endImport(importId, wish, operationId(0)),
            });
          }
        }}
      >
        {busy ? END_BUSY[wish] : label}
      </Button>
      <p id={id} className="min-w-0 text-sm text-muted-foreground">
        {note}
      </p>
    </div>
  );
}
