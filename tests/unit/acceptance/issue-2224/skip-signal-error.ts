export class SkipSignalError extends Error {
  override name = "SkipSignalError";
  reason: string;
  constructor(reason: string) {
    super(`skipped: ${reason}`);
    this.reason = reason;
  }
}
