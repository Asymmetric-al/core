import { browserSessionCookiePolicy } from "./session-cookie";

export function readBrowserSessionSignal(): string | null | undefined {
  if (typeof document === "undefined") {
    return undefined;
  }

  const policy = browserSessionCookiePolicy();

  if (!policy) {
    return undefined;
  }

  for (const part of document.cookie.split(";")) {
    const pair = part.trim();
    const eq = pair.indexOf("=");

    if (eq <= 0 || pair.slice(0, eq) !== policy.signalName) {
      continue;
    }

    const value = pair.slice(eq + 1);

    return value || null;
  }

  return null;
}
