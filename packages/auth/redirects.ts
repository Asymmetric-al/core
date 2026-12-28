import type { AuthContext } from "./context";
import { isText } from "./guards";

export interface ProtectedAppAuthSnapshot {
  userId: string | null;
  isAuthenticated: boolean;
  assignmentDenial?: AuthContext["assignmentDenial"];
}

export class AccessCheckUnavailableError extends Error {
  constructor() {
    super("Your access couldn't be checked. Try again shortly.");
    this.name = "AccessCheckUnavailableError";
  }
}

export function getProtectedAppRedirectPath(
  auth: ProtectedAppAuthSnapshot,
  loginPath: string,
): string | null {
  if (!isText(auth.userId)) {
    return loginPath;
  }

  if (auth.assignmentDenial === "reader_error") {
    throw new AccessCheckUnavailableError();
  }

  if (!auth.isAuthenticated) {
    return "/no-access";
  }

  return null;
}
