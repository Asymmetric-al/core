import { ApiHttpError } from "../../../shared/http-errors";

const WRITE_REFUSED =
  "You do not have permission to change CRM table preferences.";

export function isInsufficientPrivilegeError(
  error: { code?: string } | null,
): boolean {
  return error?.code === "42501";
}

export function assertPreferenceWriteAllowed(
  error: { code?: string } | null,
): void {
  if (isInsufficientPrivilegeError(error)) {
    throw new ApiHttpError(403, WRITE_REFUSED);
  }
}
