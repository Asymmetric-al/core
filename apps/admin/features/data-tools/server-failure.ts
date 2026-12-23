import { reportPageLoadFailure } from "@asym/api/admin/imports-migration/page-failure";

const DATA_TOOLS_ADDRESS = /\/data-tools(?:\/(?:imports\/([^/?#]+))?|[?#]|$)/;

export function reportDataToolsFailure(
  address: string,
  report: (importId?: string) => void = reportPageLoadFailure,
): boolean {
  const matched = DATA_TOOLS_ADDRESS.exec(address);

  if (matched === null) {
    return false;
  }

  report(matched[1]);

  return true;
}
