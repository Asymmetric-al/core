import { CLIPBOARD_RESET_COOKIE } from "./clipboard-reset";
import { readAccountTenantState } from "./request-headers";
import { WEB_STUDIO_TENANT_COOKIE } from "./web-studio";

const OWN_NAMES = {
  asym_doorway_csrf: "doorway-csrf",
  asym_landing: "doorway-landing",
  "asym-entry-site": "entry-site",
  "asym-entry-gift": "entry-gift",
} as const;

const NOT_THERE = new Set<string>([
  CLIPBOARD_RESET_COOKIE,
  WEB_STUDIO_TENANT_COOKIE,
]);

export type CoreCookieName = keyof typeof OWN_NAMES;

const isCoreCookieName = (name: string): name is CoreCookieName =>
  Object.hasOwn(OWN_NAMES, name);

export const CORE_COOKIE_NAMES =
  Object.keys(OWN_NAMES).filter(isCoreCookieName);

type AccountRequest = { headers: { get: (name: string) => string | null } };

const isOwnAddress = ({ headers }: AccountRequest): boolean =>
  readAccountTenantState(headers).kind !== "absent";

export const ownCookieName = (
  request: AccountRequest,
  name: CoreCookieName,
): string => (isOwnAddress(request) ? OWN_NAMES[name] : name);

export function withOwnCookieNames<T extends Response>(
  request: AccountRequest,
  response: T,
): T {
  if (!isOwnAddress(request)) {
    return response;
  }

  const lines = response.headers.getSetCookie();

  if (lines.length === 0) {
    return response;
  }

  response.headers.delete("set-cookie");

  for (const line of lines) {
    const end = line.indexOf("=");
    const name = line.slice(0, end);

    if (!NOT_THERE.has(name)) {
      response.headers.append(
        "set-cookie",
        isCoreCookieName(name) ? `${OWN_NAMES[name]}${line.slice(end)}` : line,
      );
    }
  }

  return response;
}

export const ownCookieRoute =
  <Rest extends unknown[], T extends Response>(
    handle: (request: Request, ...rest: Rest) => Promise<T>,
  ) =>
  async (request: Request, ...rest: Rest): Promise<T> =>
    withOwnCookieNames(request, await handle(request, ...rest));
