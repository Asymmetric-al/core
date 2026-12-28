import { redactDiagnosticText } from "../document-cutover/redaction";

const IDENTIFIER_PATTERN =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function logStagingFailure(
  lane: "care" | "donor_avatar",
  cause: unknown,
  signed: { stagingPath: string; token: string },
): void {
  const { name, message } =
    cause instanceof Error ? cause : new Error("Unknown storage failure");

  console.error("[upload] image_staging_failed", {
    lane,
    errorName: name,
    errorMessage: redactDiagnosticText(
      message
        .replaceAll(signed.token, "[redacted-credential]")
        .replaceAll(signed.stagingPath, "[redacted-path]")
        .replaceAll(IDENTIFIER_PATTERN, "[redacted-id]"),
    ),
  });
}
