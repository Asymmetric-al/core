import { getAuthContext } from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import type { TenantPageRequest } from "@asym/auth/middleware";
import { decodedOnce } from "@asym/auth/tenant-address";

import { bindDataTools } from "@/features/data-tools/bindings";

import type { BindDataTools, ReadCookie } from "./binding-types";
import { openDataTools } from "./open-data-tools";
import type { OpenedDataTools } from "./open-data-tools";
import { requestCookie } from "./request-cookie";
import { DATA_TOOLS_TABS } from "./tabs";

export const GRANTED_PAGES = "/granted";
export const UNKNOWN_PAGE = "/_unknown-page";

const ROOT = "/data-tools";

const isInside = (pathname: string, root: string) =>
  pathname === root || pathname.startsWith(`${root}/`);

const withoutTrailingSlash = (pathname: string) =>
  pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;

async function isKnown(
  pathname: string,
  { area, binding, subject }: OpenedDataTools,
): Promise<boolean> {
  const tabs = [...DATA_TOOLS_TABS, ...(binding.addedTabs ?? [])];

  if (pathname === ROOT || tabs.some(({ href }) => href === pathname)) {
    return true;
  }

  const importId = /^\/data-tools\/imports\/([^/]+)$/.exec(pathname)?.[1];

  if (importId === undefined) {
    return false;
  }

  try {
    return (await area.findImport(subject, importId)) !== undefined;
  } catch {
    return true;
  }
}

export async function resolveDataToolsPage({
  pathname,
  readAuth,
  readCookie,
  bind = bindDataTools,
}: {
  readonly pathname: string;
  readonly readAuth: () => Promise<AuthContext>;
  readonly readCookie: ReadCookie;
  readonly bind?: BindDataTools;
}): Promise<string> {
  if (isInside(decodedOnce(pathname), GRANTED_PAGES)) {
    return UNKNOWN_PAGE;
  }

  if (!isInside(pathname, ROOT) || (await bind(readCookie)) === null) {
    return pathname;
  }

  const opened = await openDataTools(await readAuth(), readCookie, bind);
  const address = withoutTrailingSlash(pathname);

  return opened !== null &&
    (opened.decision.state === "no_access" || (await isKnown(address, opened)))
    ? `${GRANTED_PAGES}${address}`
    : pathname;
}

export async function dataToolsPage(
  { pathname, request }: TenantPageRequest,
  bind?: BindDataTools,
): Promise<string> {
  return await resolveDataToolsPage({
    pathname,
    readAuth: async () =>
      await getAuthContext(request, {
        roleClass: "staff",
        allowAbsentScopeGeneration: true,
      }),
    readCookie: requestCookie(request),
    bind,
  });
}
