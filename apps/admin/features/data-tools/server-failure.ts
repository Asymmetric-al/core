import { reportPageLoadFailure } from "@asym/api/admin/imports-migration/page-failure";

const DATA_TOOLS_ROUTE = /^(?:\/\([^/]+\))*\/granted\/data-tools(?:\/|$)/;
const IMPORT_ADDRESS = /^[^?#]*\/data-tools\/imports\/([^/?#]+)/;

export interface FailedRequest {
  readonly path: string;
  readonly routePath: string;
}

export function reportDataToolsFailure(
  { path, routePath }: FailedRequest,
  report: (importId?: string) => void = reportPageLoadFailure,
): boolean {
  if (!DATA_TOOLS_ROUTE.test(routePath)) {
    return false;
  }

  report(IMPORT_ADDRESS.exec(path)?.[1]);

  return true;
}
