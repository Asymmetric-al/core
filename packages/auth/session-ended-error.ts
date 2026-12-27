export class SessionEndedError extends Error {
  constructor() {
    super("Unauthorized");
    this.name = "SessionEndedError";
  }
}
