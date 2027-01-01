import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  COLUMN_WORDS,
  STEP_WORDS,
  VALUE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import {
  getDocumentScope,
  useFixedDocumentScope,
} from "@asym/database/document-scope";
import type { DocumentScope } from "@asym/database/document-scope";
import { registerUnsavedWork } from "@asym/database/unsaved-work";
import { useCallback, useEffect, useState } from "react";

import {
  askBeforeUnload,
  CHOICE_STEPS,
  columnsSaves,
  modeSaves,
  rowSaves,
  valueSaves,
} from "./choice-saves";
import type {
  ChoiceSave,
  ChoiceStep,
  EarlierChoices,
  LeftChoices,
  StepChoices,
  UnsavedChoices,
} from "./choice-saves";
import type { DecidedColumn } from "./column-decisions";
import { canMatchValues } from "./kept-step";
import type { KeptStep } from "./kept-step";
import type { OwnPicks } from "./own-picks";
import { isSignedOut } from "./polling";

const NONE: StepChoices = {
  finished: [],
  due: [],
  changedMeanwhile: false,
  isApart: false,
  hasWork: false,
};

export type ClosedSteps = Readonly<Partial<Record<ChoiceStep, string>>>;

export function closedSteps(view: ImportAnswer): ClosedSteps {
  if (view.hidden) {
    return { values: STEP_WORDS.showToSave, review: STEP_WORDS.showToSave };
  }

  const why =
    view.check?.state === "running" ? COLUMN_WORDS.checking : VALUE_WORDS.first;

  return {
    ...(!canMatchValues(view) && { values: why }),
    ...(view.plan === null && { review: why }),
  };
}

export function unsavedChoices(
  view: ImportAnswer,
  kept: KeptStep,
  picks: OwnPicks,
  decided: readonly DecidedColumn[],
  isHeld: (step: ChoiceStep) => boolean,
): UnsavedChoices {
  if (view.confirmed) {
    return { file: NONE, columns: NONE, values: NONE, review: NONE };
  }

  const closed = closedSteps(view);
  const { row, columns, apart, keepsApart, resetsEdits } = kept;
  const needsTick = columns?.mapping.hasEdits === true && !resetsEdits;

  const choicesOf = (
    step: ChoiceStep,
    finished: readonly ChoiceSave[],
    changedMeanwhile: boolean,
    waits: boolean,
  ) => ({
    finished,
    changedMeanwhile,
    due:
      waits || changedMeanwhile || isHeld(step)
        ? []
        : finished.filter(({ isRefused }) => !isRefused),
  });

  const picked = (
    step: "review" | "values",
    finished: readonly ChoiceSave[],
    changedMeanwhile: boolean,
  ) => ({
    ...choicesOf(step, finished, changedMeanwhile, closed[step] !== undefined),
    isApart: false,
    hasWork: finished.length > 0,
  });

  return {
    file: {
      ...choicesOf(
        "file",
        rowSaves(kept),
        row?.changedMeanwhile === true,
        false,
      ),
      isApart: row?.apart !== undefined,
      closeApart: row?.apart && row.closeApart,
      hasWork: row?.unsaved !== undefined || row?.keepsApart === true,
    },
    columns: {
      ...choicesOf(
        "columns",
        columnsSaves(kept, decided, view.prepared?.sources),
        columns?.changedMeanwhile === true,
        needsTick,
      ),
      isApart: apart !== undefined,
      closeApart: apart && kept.closeApart,
      hasWork:
        columns?.waiting !== undefined ||
        keepsApart ||
        decided.some(({ typed }) => typed.trim() !== ""),
    },
    values: picked("values", valueSaves(picks), false),
    review: picked(
      "review",
      modeSaves(picks, view.plan?.revision ?? 0),
      picks.modes.changedMeanwhile,
    ),
  };
}

export const stuckSteps = (choices: UnsavedChoices): readonly ChoiceStep[] =>
  CHOICE_STEPS.filter((step) => {
    const { finished, due } = choices[step];

    return finished.length > due.length;
  });

interface Waiting {
  readonly importId: string;
  readonly person: DocumentScope | null;
  readonly earlier: EarlierChoices | undefined;
}

export function useEarlierChoices(importId: string) {
  const person = useFixedDocumentScope();
  const [waiting, setWaiting] = useState<Waiting>();
  const earlier = waiting?.earlier;
  const asks = earlier?.isUnsaved === true;

  if (
    waiting !== undefined &&
    (waiting.importId !== importId ||
      (waiting.person !== null && waiting.person !== person))
  ) {
    setWaiting(undefined);
  }

  useEffect(() => (asks ? askBeforeUnload() : undefined), [asks]);
  useEffect(() => registerUnsavedWork(() => earlier !== undefined), [earlier]);

  const keep = useCallback(
    (error: Error | null, left: LeftChoices | undefined) => {
      if (error === null || !isSignedOut(error)) {
        setWaiting(undefined);
      } else if (left !== undefined) {
        const signedIn = getDocumentScope();

        if (signedIn === null) {
          left.onTaken();
        }

        setWaiting({
          importId,
          person: signedIn,
          earlier: signedIn === null ? undefined : { ...left, error },
        });
      }
    },
    [importId],
  );

  const forget = useCallback(() => {
    setWaiting(undefined);
  }, []);

  return {
    earlier,
    isLost: waiting !== undefined && earlier === undefined,
    keep,
    forget,
  };
}
