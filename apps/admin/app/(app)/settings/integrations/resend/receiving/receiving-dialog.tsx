import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";

import { ReceivingProblem } from "./receiving-parts";
import type { ReceivingAct, ReceivingQuestion } from "./receiving-words";
import type { Receiving } from "./use-receiving";

export function ReceivingDialog({
  question,
  stale,
  isOpen,
  receiving,
  onEnd,
  onCancel,
  finalFocus,
}: {
  question: ReceivingQuestion;
  stale: boolean;
  isOpen: boolean;
  receiving: Receiving;
  onEnd: () => void;
  onCancel: () => void;
  finalFocus: () => HTMLElement | boolean | null;
}) {
  const isMine = (act: ReceivingAct) =>
    act.kind === "change" && act.change === question.act.change;

  const isActing = receiving.isActing(isMine);

  return (
    <AlertDialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !isActing) {
          onCancel();
        }
      }}
    >
      <AlertDialogContent scrollable finalFocus={finalFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{question.title}</AlertDialogTitle>
          <AlertDialogDescription render={<div />}>
            <div className="flex flex-col gap-2 wrap-anywhere">
              {question.lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ReceivingProblem
          text={
            stale
              ? "Receiving changed. Cancel this request. Review the new details before confirming again."
              : receiving.problemOf(isMine)
          }
        />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isActing}>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            focusableWhenDisabled
            disabled={receiving.isBusy || stale}
            aria-busy={isActing}
            onClick={() =>
              receiving.run(question.act, (end) => {
                if (end !== "refused") {
                  onEnd();
                }
              })
            }
          >
            {isActing ? question.confirming : question.confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
