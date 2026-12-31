import {
  accountTenantIdOf,
  readAccountTenantState,
} from "@asym/auth/request-headers";

import { underDoorwayName } from "./doorway-page";
import { readOrganizationName } from "./organization-name";

export async function withDoorwayName<T>(
  request: Request,
  answer: () => Promise<T>,
  withoutName = answer,
): Promise<T> {
  const tenantId = accountTenantIdOf(readAccountTenantState(request.headers));

  if (tenantId === null) {
    return await answer();
  }

  const name = await readOrganizationName(tenantId);

  return await underDoorwayName(name, name === null ? withoutName : answer);
}
