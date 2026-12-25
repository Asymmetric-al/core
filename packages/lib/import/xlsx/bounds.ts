import type {
  ImportTargetProfile,
  ImportTextBounds,
  ImportWorkbookBounds,
} from "../text";
import { resolveProfile } from "../text/profile";
import { WorkbookStopError } from "./stop";
import type { ImportWorkbookErrorCode } from "./types";

export interface WorkbookBounds extends ImportTextBounds {
  readonly workbook: ImportWorkbookBounds;
}

export interface WorkbookProfile {
  readonly target: ImportTargetProfile;
  readonly bounds: WorkbookBounds;
}

export interface Budget {
  readonly take: (amount: number) => void;
}

export interface SheetBudgets {
  readonly slots: Budget;
  readonly filledSlots: Budget;
  readonly text: Budget;
  readonly formulaAreas: Budget;
}

export function resolveWorkbookProfile(
  profile: ImportTargetProfile,
): WorkbookProfile {
  const target = resolveProfile(profile);
  const { workbook } = target;

  if (workbook === undefined) {
    throw new TypeError("This import profile has no limits for a workbook");
  }

  return { target, bounds: { ...target.bounds, workbook } };
}

export function createBudget(
  limit: number,
  code: ImportWorkbookErrorCode,
): Budget {
  let left = limit;

  return {
    take(amount) {
      left -= amount;

      if (left < 0) {
        throw new WorkbookStopError(code);
      }
    },
  };
}

export const createSheetBudgets = ({
  maxSlots,
  workbook,
}: WorkbookBounds): SheetBudgets => ({
  slots: createBudget(maxSlots, "slots_exceeded"),
  filledSlots: createBudget(workbook.maxFilledSlots, "slots_exceeded"),
  text: createBudget(workbook.maxTextBytes, "text_exceeded"),
  formulaAreas: createBudget(workbook.maxFormulaAreas, "tables_exceeded"),
});
