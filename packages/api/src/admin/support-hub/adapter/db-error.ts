export class SupportHubDbError extends Error {
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "SupportHubDbError";
    this.code = code;
  }
}
