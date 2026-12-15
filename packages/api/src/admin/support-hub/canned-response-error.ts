export class SupportCannedResponseError extends Error {
  readonly status: number;

  constructor(message: string, status = 422) {
    super(message);
    this.name = "SupportCannedResponseError";
    this.status = status;
  }
}
