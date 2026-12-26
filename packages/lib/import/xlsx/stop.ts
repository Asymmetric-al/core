import type { ImportWorkbookErrorCode } from "./types";

export class WorkbookStopError extends Error {
  override readonly name = "WorkbookStopError";
  readonly code: ImportWorkbookErrorCode;

  constructor(code: ImportWorkbookErrorCode) {
    super(code);
    this.code = code;
  }
}
