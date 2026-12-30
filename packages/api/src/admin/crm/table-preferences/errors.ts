import { ApiHttpError } from "../../../shared/http-errors";

const WRITE_REFUSED =
  "You do not have permission to change CRM table preferences.";

export function isInsufficientPrivilegeError(
  error: { code?: string } | null,
): boolean {
  return error?.code === "42501";
}

export function assertPreferenceWriteAllowed(
  error: { code?: string; message?: string } | null,
): void {
  if (isInsufficientPrivilegeError(error)) {
    if (error?.message === "view_sharing_unavailable") {
      throw new ApiHttpError(
        403,
        "Sharing views isn't available.",
        undefined,
        error.message,
      );
    }

    throw new ApiHttpError(403, WRITE_REFUSED);
  }
}
