export class RefusalError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "RefusalError";
    this.code = code;
  }
}
