export const WEB_STUDIO_UNAVAILABLE_DIGEST = "ASYM_WEB_STUDIO_UNAVAILABLE";

export class WebStudioServerFunctionUnavailableError extends Error {
  readonly digest = WEB_STUDIO_UNAVAILABLE_DIGEST;
  readonly status = 503;

  constructor() {
    super(
      "Web Studio could not check your organization just now. Please try again.",
    );
    this.name = "WebStudioServerFunctionUnavailableError";
  }
}
