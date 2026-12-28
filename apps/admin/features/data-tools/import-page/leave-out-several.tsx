import type { LeftOutReason } from "@asym/api/admin/imports-migration/column-labels";
import { COLUMN_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import {
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";

import { ReasonChoice } from "./column-card";
import type { DecidedColumn } from "./column-decisions";

export function LeaveOutSeveral({
  undecided,
  onLeaveOut,
}: {
  undecided: readonly DecidedColumn[];
  onLeaveOut: (columns: readonly number[], reason: LeftOutReason) => void;
}) {
  const id = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const [reason, setReason] = useState<LeftOutReason | null>(null);
  const [isMissing, setIsMissing] = useState(false);

  const columns = undecided.flatMap(({ column: { column } }) =>
    chosen.has(column) ? [column] : [],
  );

  const leaveOut = () => {
    if (columns.length === 0 || reason === null) {
      setIsMissing(true);

      return;
    }

    setIsOpen(false);
    setChosen(new Set());
    setReason(null);
    setIsMissing(false);
    onLeaveOut(columns, reason);
  };

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen}>
      <CollapsibleTrigger
        render={
          <Button type="button" variant="outline" size="multiline">
            {COLUMN_WORDS.leaveSeveral}
            <ChevronDownIcon aria-hidden="true" data-icon="inline-end" />
          </Button>
        }
      />
      <CollapsibleContent>
        <div
          role="group"
          aria-label={COLUMN_WORDS.leaveSeveral}
          className="mt-3 flex flex-col gap-4 rounded-lg border p-4"
        >
          <FieldSet className="gap-3">
            <FieldLegend variant="label">
              {COLUMN_WORDS.whichColumns}
            </FieldLegend>
            <Button
              type="button"
              variant="outline"
              size="multiline"
              className="self-start"
              onClick={() => {
                setChosen(
                  new Set(undecided.map(({ column }) => column.column)),
                );
              }}
            >
              {COLUMN_WORDS.selectUndecided}
            </Button>
            {undecided.map(({ column: { column }, name }) => (
              <div key={column} className="flex min-w-0 items-start gap-2">
                <Checkbox
                  id={`${id}-${column}`}
                  className="mt-0.5"
                  expandTouchTarget
                  aria-describedby={isMissing ? `${id}-missing` : undefined}
                  checked={chosen.has(column)}
                  onCheckedChange={(isChosen) => {
                    const next = new Set(chosen);

                    if (isChosen) {
                      next.add(column);
                    } else {
                      next.delete(column);
                    }

                    setChosen(next);
                  }}
                />
                <FieldLabel htmlFor={`${id}-${column}`}>
                  <span className="wrap-anywhere">{name}</span>
                </FieldLabel>
              </div>
            ))}
          </FieldSet>
          <ReasonChoice
            id={`${id}-why`}
            label={COLUMN_WORDS.whyLeaveThem}
            reason={reason}
            missing={isMissing && reason === null}
            describedBy={`${id}-missing`}
            onReason={setReason}
          />
          {isMissing ? (
            <FieldError id={`${id}-missing`}>
              {COLUMN_WORDS.chooseBoth}
            </FieldError>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="multiline"
            className="self-start"
            onClick={leaveOut}
          >
            {COLUMN_WORDS.leaveThem}
          </Button>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
