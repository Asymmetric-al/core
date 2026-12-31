import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";

import { CHOICE_STEPS, columnsSaves, rowSaves } from "./choice-saves";
import type {
  ChoiceSave,
  ChoiceStep,
  StepChoices,
  UnsavedChoices,
} from "./choice-saves";
import type { DecidedColumn } from "./column-decisions";
import type { KeptStep } from "./kept-step";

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
