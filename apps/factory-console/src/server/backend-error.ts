export class BackendError extends Error {
  status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.name = "BackendError";
    this.status = status;
  }
}
