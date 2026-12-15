import { isText } from "./guards";

export interface ProtectedAppAuthSnapshot {
  userId: string | null;
  isAuthenticated: boolean;
}

export function getProtectedAppRedirectPath(
  auth: ProtectedAppAuthSnapshot,
  loginPath: string,
): string | null {
  if (!isText(auth.userId)) {
    return loginPath;
  }

  if (!auth.isAuthenticated) {
    return "/no-access";
  }

  return null;
}
