import type { RowsAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  askForRows,
  choiceForRows,
  REVIEW_WORDS,
  rowsDecided,
  rowsToDecide,
} from "@asym/api/admin/imports-migration/import-words";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useState } from "react";

import type { RowGroup } from "./import-api";
import type { Decisions } from "./use-decisions";

type Reason = NonNullable<RowsAnswer["reasons"]>[number];

type ReasonChoice = NonNullable<Reason["choices"]>[number];

function stateOf({ rows, decided, choices, nextStep }: Reason) {
  if (choices?.length === 0) {
    return nextStep;
  }

  return decided === undefined
    ? `${rowsToDecide(rows)}.`
    : rowsDecided(rows, decided);
}

export function ReasonActions({
  group,
  reasons,
  current,
  seenRevision,
  decisions,
}: {
  group: RowGroup;
  reasons: readonly Reason[];
  current: boolean;
  seenRevision: number;
  decisions: Decisions;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);

  const [asked, setAsked] = useState<{
    readonly reason: Reason;
    readonly choice: ReasonChoice;
    readonly planRevision: number;
    readonly seenRevision: number;
    readonly control: Element;
  }>();

  const idle = current && !decisions.busy;
  const offering = reasons.filter(({ choices }) => choices !== null);

  if (offering.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 text-sm">
      <h5 id={id} className="font-medium">
        {REVIEW_WORDS.byReason}
      </h5>
      <ul aria-labelledby={id} className="flex flex-col gap-3">
        {offering.map((reason) => (
          <li
            key={reason.code}
            className="flex min-w-0 flex-col gap-2 rounded-lg border p-4"
          >
            <p>
              {reason.happened}{" "}
              <span className="text-muted-foreground">{stateOf(reason)}</span>
            </p>
            {reason.address === undefined ? null : <p>{reason.address}</p>}
            {reason.choices?.length === 0 ? null : (
              <div
                role="group"
                aria-label={reason.happened}
                className="flex flex-wrap gap-2"
              >
                {(reason.choices ?? [])
                  .filter(({ rows }) => rows > 0)
                  .map((choice) => (
                    <Button
                      key={choice.choice}
                      type="button"
                      variant="outline"
                      size="multiline"
                      aria-disabled={idle ? undefined : true}
                      onClick={({ currentTarget }) => {
                        if (idle) {
                          currentTarget.focus();
                          setAsked({
                            reason,
                            choice,
                            planRevision: decisions.planRevision,
                            seenRevision,
                            control: currentTarget,
                          });
                          setOpen(true);
                        }
                      }}
                    >
                      {choiceForRows(choice.label, choice.rows)}
                    </Button>
                  ))}
              </div>
            )}
          </li>
        ))}
      </ul>
      <AlertDialog open={open} onOpenChange={setOpen}>
        {asked === undefined ? null : (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {askForRows(asked.choice.rows)}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {asked.reason.happened}{" "}
                {asked.reason.address === undefined
                  ? null
                  : `${asked.reason.address} `}
                {choiceForRows(asked.choice.label, asked.choice.rows)}.{" "}
                {REVIEW_WORDS.changeLater}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{REVIEW_WORDS.back}</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  decisions.decideReason(
                    {
                      reason: asked.reason.code,
                      choice: asked.choice.choice,
                      planRevision: asked.planRevision,
                      seenRevision: asked.seenRevision,
                    },
                    { group, control: asked.control },
                  );
                }}
              >
                {asked.choice.label}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </section>
  );
}
