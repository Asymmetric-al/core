import type { AuthContext } from "@asym/auth/context";
import { DATA_TOOLS_DESTINATION } from "@asym/config/data-tools";
import type { GrantedDestination } from "@asym/config/granted-destination";

import type { BindDataTools } from "./binding-types";
import { openDataTools } from "./open-data-tools";
import { readRequestCookie } from "./request-cookie";

export async function grantedDestinations(
  auth: AuthContext,
  bind?: BindDataTools,
): Promise<readonly GrantedDestination[]> {
  const opened = await openDataTools(auth, readRequestCookie, bind);

  return opened !== null &&
    (await opened.area.showsEntry(opened.subject, opened.decision))
    ? [DATA_TOOLS_DESTINATION]
    : [];
}
