import { redactDiagnosticText } from "../document-cutover/redaction";

const IDENTIFIER_PATTERN =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const OPAQUE_VALUE_PATTERN = /[\w+/=-]{24,}/g;

export function rejectedUpload(cause: unknown) {
  return { data: null, error: cause };
}

function isSerializedAnswer(message: string): boolean {
  try {
    JSON.parse(message);

    return true;
  } catch {
    return false;
  }
}

function cleanedMessage(
  message: string,
  signed: { stagingPath: string; token: string },
): string {
  if (isSerializedAnswer(message)) {
    return "Unrecognized storage answer";
  }

  return redactDiagnosticText(
    message
      .replaceAll(signed.token, "[redacted-credential]")
      .replaceAll(signed.stagingPath, "[redacted-path]")
      .replaceAll(IDENTIFIER_PATTERN, "[redacted-id]")
      .replaceAll(OPAQUE_VALUE_PATTERN, "[redacted-value]"),
  );
}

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
    errorMessage: cleanedMessage(message, signed),
  });
}
