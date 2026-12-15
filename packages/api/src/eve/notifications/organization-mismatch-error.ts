export class EveOrganizationMismatchError extends Error {
  constructor(message?: string) {
    super(message);
    this.name = "EveOrganizationMismatchError";
  }
}
