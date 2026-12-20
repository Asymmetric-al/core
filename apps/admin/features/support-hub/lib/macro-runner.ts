import type { SupportMacro } from "../types";

export function macroNeedsComposerInsert(macro: SupportMacro): boolean {
  return macro.actions.some((action) => action.kind === "send_canned_response");
}
