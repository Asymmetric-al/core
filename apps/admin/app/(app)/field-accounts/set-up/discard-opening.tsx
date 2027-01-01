"use client";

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
import { useRef, useState } from "react";
import type { RefObject } from "react";

import { ProblemSummary } from "../problem-summary";
import { discardOpening } from "./set-up-api";
import { useOpeningCommand } from "./use-opening-command";

import type { Discarding, LatestOpening } from "./set-up-api";
import type { Answered } from "./use-opening-command";

export const DISCARD_TITLES = {
  refused: "It wasn’t discarded",
  unknown: "It may have been discarded",
};

const isDiscarded = (opening: LatestOpening, { expectedVersion }: Discarding) =>
  opening?.state === "withdrawn" && opening.version === expectedVersion + 1;

function Question({
  change,
  opener,
  onClose,
  onSaved,
  onRefused,
}: Answered & {
  change: Discarding;
  opener: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const isAnswered = useRef(false);

  const { save, error, isPending } = useOpeningCommand<Discarding>(
    discardOpening,
    isDiscarded,
  );

  const discard = () =>
    save(change, {
      onSaved: (saved) => {
        isAnswered.current = true;
        onSaved(saved);
      },
      onRefused: (failure) => {
        isAnswered.current = true;
        onClose();
        onRefused(failure);
      },
    });

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !isPending) {
          onClose();
        }
      }}
    >
      <AlertDialogContent
        scrollable
        finalFocus={() => (isAnswered.current ? false : opener.current)}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Discard this opening?</AlertDialogTitle>
          <AlertDialogDescription>
            After that, no opening is prepared. Nothing else changes, and you
            can prepare a new one.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ProblemSummary failure={error} titles={DISCARD_TITLES} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>Keep it</AlertDialogCancel>
          <Button disabled={isPending} focusableWhenDisabled onClick={discard}>
            {isPending ? "Discarding…" : "Discard"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function DiscardOpening({
  change,
  disabled,
  onAsk,
  onSaved,
  onRefused,
}: Answered & {
  change: Discarding;
  disabled: boolean;
  onAsk: () => void;
}) {
  const opener = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState(false);

  return (
    <>
      <Button
        ref={opener}
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => {
          onAsk();
          setAsking(true);
        }}
      >
        Discard this opening
      </Button>
      {asking ? (
        <Question
          change={change}
          opener={opener}
          onClose={() => setAsking(false)}
          onSaved={onSaved}
          onRefused={onRefused}
        />
      ) : null}
    </>
  );
}
