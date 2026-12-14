export class WebStudioServerFunctionUnavailableError extends Error {
  constructor() {
    super(
      "Web Studio could not check your organization just now. Please try again.",
    );
    this.name = "WebStudioServerFunctionUnavailableError";
  }
}
