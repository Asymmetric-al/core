import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { END_BUSY } from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId } from "react";

import { endImport } from "./import-api";
import type { StepProps } from "./step-props";

export function EndImport({
  importId,
  end,
  busy,
  change,
}: Omit<StepProps, "view"> & {
  importId: string;
  end: NonNullable<ImportAnswer["end"]>;
}) {
  const id = useId();
  const { wish, label, note } = end;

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
              same: `end/${wish}`,
              carryOut: async (operationId) =>
                await endImport(importId, wish, operationId(0)),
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
