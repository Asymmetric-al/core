const KNOWN_STORAGE_MESSAGES = [
  "new row violates row-level security policy",
  "Access denied",
  "The resource already exists",
  "The related resource does not exist",
  "The resource is locked",
  "Bucket not found",
  "Object not found",
  "The object exceeded the maximum allowed size",
  "mime type",
  "No content provided",
  "Invalid key",
  "Invalid JWT",
  "Invalid signature",
  "signature verification failed",
  "The provided token has expired",
  '"exp" claim timestamp check failed',
  "jwt expired",
  "acquiring lock timeout",
  "The connection to the database timed out",
  "The database is currently in read-only mode",
  "Internal server error",
  "fetch failed",
];

const KNOWN_ERROR_NAME =
  /^(?:Storage(?:Api|Unknown)?|Type|Syntax|Range|Abort|Timeout)?Error$/;

export function rejectedUpload(cause: unknown) {
  return {
    error: cause instanceof Error ? cause : new Error("Unknown rejection"),
  };
}

export function logStagingFailure(
  lane: "care" | "donor_avatar" | "restricted_identity",
  error: Error,
): void {
  const text = error.message.toLowerCase();
  const status = "status" in error ? error.status : null;

  console.error("[upload] image_staging_failed", {
    lane,
    errorName: KNOWN_ERROR_NAME.test(error.name) ? error.name : "Error",
    errorMessage:
      KNOWN_STORAGE_MESSAGES.find((known) =>
        text.includes(known.toLowerCase()),
      ) ?? "Unrecognized storage message",
    status: Number.isInteger(status) ? status : null,
  });
}
