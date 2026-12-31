import {
  accountTenantIdOf,
  readAccountTenantState,
} from "@asym/auth/request-headers";

export type AccountOrganization = {
  readonly account_organization?: string | null;
};

export function accountOrganizationOf(request: Request): AccountOrganization {
  const account = readAccountTenantState(request.headers);

  return account.kind === "absent"
    ? {}
    : { account_organization: accountTenantIdOf(account) };
}
