import type {
  ImportTargetProfile,
  ImportTextBounds,
  ImportWorkbookBounds,
} from "../text";
import { resolveProfile } from "../text/profile";
import { WorkbookStopError } from "./stop";

export interface WorkbookBounds extends ImportTextBounds {
  readonly workbook: ImportWorkbookBounds;
}

export interface WorkbookProfile {
  readonly target: ImportTargetProfile;
  readonly bounds: WorkbookBounds;
}

export interface Budget {
  readonly take: (bytes: number) => void;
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

export function createBudget({ workbook }: WorkbookBounds): Budget {
  let left = workbook.maxHeldBytes;

  return {
    take(bytes) {
      left -= bytes;

      if (left < 0) {
        throw new WorkbookStopError("tables_exceeded");
      }
    },
  };
}
