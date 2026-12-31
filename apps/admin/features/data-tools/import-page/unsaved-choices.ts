import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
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
  rowSaves,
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
import type { KeptStep } from "./kept-step";
import { isSignedOut } from "./polling";

const NONE: StepChoices = {
  finished: [],
  due: [],
  changedMeanwhile: false,
  isApart: false,
  hasWork: false,
};

export function unsavedChoices(
  { confirmed, prepared }: ImportAnswer,
  kept: KeptStep,
  decided: readonly DecidedColumn[],
  isHeld: (step: ChoiceStep) => boolean,
): UnsavedChoices {
  if (confirmed) {
    return { file: NONE, columns: NONE };
  }

  const { row, columns, apart, resetsEdits } = kept;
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

  return {
    file: {
      ...choicesOf(
        "file",
        rowSaves(kept),
        row?.changedMeanwhile === true,
        false,
      ),
      isApart: row?.apart !== undefined,
      hasWork: row?.unsaved !== undefined || row?.apart !== undefined,
    },
    columns: {
      ...choicesOf(
        "columns",
        columnsSaves(kept, decided, prepared?.sources),
        columns?.changedMeanwhile === true,
        needsTick,
      ),
      isApart: apart !== undefined,
      hasWork:
        columns?.waiting !== undefined ||
        apart !== undefined ||
        decided.some(({ typed }) => typed.trim() !== ""),
    },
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
  const asks = earlier !== undefined && earlier.finished.length > 0;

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
