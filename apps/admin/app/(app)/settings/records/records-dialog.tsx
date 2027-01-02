"use client";

import {
  AlertDialog,
  AlertDialogContent,
} from "@asym/ui/components/shadcn/alert-dialog";
import { useRef, useState } from "react";
import type { RefObject } from "react";

import { HoldForm } from "./hold-form";
import { PeriodForm } from "./period-form";
import {
  usePlacingHold,
  useReleasingHold,
  useSavingPeriod,
  useSavingResults,
} from "./records-api";
import { dayIn } from "./records-words";
import { ReleaseForm } from "./release-form";
import { ResultsForm } from "./results-form";

import type { PeriodRule } from "./records-words";
import type {
  RecordEntity,
  RecordHold,
  RecordKind,
} from "@asym/api/field-accounts/records/answer";

type RecordsQuestion =
  | { kind: "period"; of: PeriodRule }
  | { kind: "results"; of: RecordKind }
  | { kind: "hold" }
  | { kind: "release"; hold: RecordHold };

export type AskAboutRecords = (
  question: RecordsQuestion,
  opener: HTMLButtonElement,
) => void;

export function useRecordsDialog(
  { id: legalEntityId, kinds }: RecordEntity,
  observedAt: string,
  notice: RefObject<HTMLElement | null>,
  onSaved: (words: string) => void,
) {
  const [open, setOpen] = useState(false);

  const [asked, setAsked] = useState<{
    question: RecordsQuestion;
    count: number;
  } | null>(null);

  const opener = useRef<HTMLButtonElement | null>(null);
  const ended = useRef(false);
  const period = useSavingPeriod();
  const results = useSavingResults();
  const placing = usePlacingHold();
  const releasing = useReleasingHold();
  const all = [period, results, placing, releasing];
  const isPending = all.some((saving) => saving.isPending);

  const ask: AskAboutRecords = (question, button) => {
    opener.current = button;
    ended.current = false;

    for (const saving of all) {
      saving.reset();
    }

    setAsked((before) => ({ question, count: (before?.count ?? 0) + 1 }));
    setOpen(true);
  };

  const done = (words: string) => {
    ended.current = true;
    setOpen(false);
    onSaved(words);
  };

  function form() {
    if (!asked) {
      return null;
    }

    const { question, count } = asked;
    const shared = { legalEntityId, onSaved: done };

    if (question.kind === "period") {
      return (
        <PeriodForm key={count} {...shared} of={question.of} saving={period} />
      );
    }

    if (question.kind === "results") {
      return (
        <ResultsForm
          key={count}
          {...shared}
          kind={question.of}
          saving={results}
        />
      );
    }

    if (question.kind === "release") {
      return (
        <ReleaseForm
          key={count}
          {...shared}
          hold={question.hold}
          saving={releasing}
        />
      );
    }

    return (
      <HoldForm
        key={count}
        {...shared}
        today={dayIn(observedAt)}
        canChooseAssignment={kinds.some(
          ({ purpose, readable }) =>
            purpose === "support_assignment" && readable,
        )}
        saving={placing}
      />
    );
  }

  return {
    ask,
    dialog: (
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!isPending) {
            setOpen(next);
          }
        }}
      >
        <AlertDialogContent
          scrollable
          finalFocus={() =>
            !ended.current && opener.current?.isConnected
              ? opener.current
              : notice.current
          }
        >
          {form()}
        </AlertDialogContent>
      </AlertDialog>
    ),
  };
}
