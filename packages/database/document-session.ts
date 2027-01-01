import { browserSessionCookiePolicy, isOwnAddressMark } from "./session-cookie";
import { readSessionEnd } from "./session-end";
import type { SessionEnd } from "./session-end";

function browserCookies(): { name: string; value: string }[] {
  return document.cookie.split(";").flatMap((part) => {
    const pair = part.trim();
    const eq = pair.indexOf("=");

    return eq > 0
      ? [{ name: pair.slice(0, eq), value: pair.slice(eq + 1) }]
      : [];
  });
}

export const isOwnAddressDocument = (): boolean =>
  typeof document !== "undefined" && browserCookies().some(isOwnAddressMark);

export function readBrowserSessionSignal(): string | null | undefined {
  if (typeof document === "undefined") {
    return undefined;
  }

  const cookies = browserCookies();
  const policy = browserSessionCookiePolicy(cookies);

  if (!policy) {
    return undefined;
  }

  const signal = cookies.find(({ name }) => name === policy.signalName)?.value;

  return signal && signal !== readSessionEnd(policy, cookies)?.signal
    ? signal
    : null;
}

export function readBrowserSessionEnd(): SessionEnd | null {
  if (typeof document === "undefined") {
    return null;
  }

  const cookies = browserCookies();
  const policy = browserSessionCookiePolicy(cookies);

  return policy && readSessionEnd(policy, cookies);
}
