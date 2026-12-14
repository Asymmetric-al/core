import { z } from "zod";

import type { ControlAction, IssueSummary, ScopeDoc } from "../lib/factory";

export const FILTER_SELECTION = z.array(z.string());

export function selectionIncludes(
  selection: z.infer<typeof FILTER_SELECTION> | undefined,
  value: string,
) {
  return (
    selection === undefined ||
    selection.length === 0 ||
    selection.includes(value)
  );
}

export function controlValue(row: IssueSummary) {
  return row.control ?? "none";
}

export function scopeAction(
  {
    issues,
    endState,
    owner,
  }: { issues: number[]; endState: ScopeDoc["endState"]; owner: string },
  note: string,
): ControlAction {
  const action: Extract<ControlAction, { kind: "scope" }> = {
    kind: "scope",
    issues,
    endState,
    owner,
  };

  if (note) {
    action.note = note;
  }

  return action;
}
