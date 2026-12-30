import {
  isServeUnderPathsEnabled,
  withAppBasePath,
} from "@asym/database/document-reload";
import { readSessionSignal } from "@asym/database/supabase/server";
import { headers } from "next/headers";
import { permanentRedirect, redirect, unstable_rethrow } from "next/navigation";

import { isDonorAccountZoneSet } from "./donor-account-zone";
import {
  accountTenantIdOf,
  ADDRESS_PREFIX_HEADER,
  isNameGenerationRefused,
  isNameTenantRefused,
  nameTenantIdOf,
  readAccountTenantState,
  readNameGeneration,
  readNameTenantState,
} from "./request-headers";
import type {
  AccountTenantState,
  NameGenerationState,
  NameTenantState,
  RequestHeaderReader,
} from "./request-headers";
import {
  parseSubRoleAddress,
  parseTenantAddress,
  withTenantAddress,
} from "./tenant-address";

import type { AuthContext } from "./context";
import type { DocumentScope } from "@asym/database/document-scope";

export interface TenantRequestHeaders extends RequestHeaderReader {
  readonly has: (name: string) => boolean;
}

export interface TenantServerPorts {
  readonly headers: () => Promise<TenantRequestHeaders>;
  readonly readSessionSignal: () => Promise<string | null>;
}

export interface TenantServerReader {
  readonly readServerNameTenantState: () => Promise<NameTenantState>;
  readonly readAddressPrefix: () => Promise<string | null>;
  readonly readServerSessionSignal: () => Promise<string | null | undefined>;
  readonly readServerNameGeneration: () => Promise<NameGenerationState>;
  readonly readDocumentScope: (
    auth: AuthContext,
  ) => Promise<DocumentScope | null>;
  readonly readPortalDocumentScope: (
    auth: AuthContext,
  ) => Promise<DocumentScope | null>;
  readonly tenantHref: (path: string) => Promise<string>;
  readonly redirectInTenant: (path: string) => Promise<never>;
  readonly permanentRedirectInTenant: (path: string) => Promise<never>;
  readonly redirectFromActionInTenant: (path: string) => Promise<never>;
}

const NEXT_REQUEST_PORTS: TenantServerPorts = {
  headers: async () => await headers(),
  readSessionSignal: async () => await readSessionSignal(),
};

async function nameTenantStateOf(
  ports: TenantServerPorts,
): Promise<NameTenantState> {
  if (!isServeUnderPathsEnabled()) {
    return { kind: "off" };
  }

  try {
    return readNameTenantState(await ports.headers());
  } catch (error) {
    unstable_rethrow(error);

    return { kind: "absent" };
  }
}

async function accountTenantStateOf(
  ports: TenantServerPorts,
): Promise<AccountTenantState> {
  if (!isDonorAccountZoneSet()) {
    return { kind: "absent" };
  }

  try {
    return readAccountTenantState(await ports.headers());
  } catch (error) {
    unstable_rethrow(error);

    return { kind: "invalid" };
  }
}

async function addressPrefixOf(
  ports: TenantServerPorts,
): Promise<string | null> {
  const prefix = (await ports.headers()).get(ADDRESS_PREFIX_HEADER);

  if ((await nameTenantStateOf(ports)).kind !== "off") {
    return prefix === "" ||
      (prefix !== null && parseSubRoleAddress(prefix)?.prefix === prefix)
      ? prefix
      : null;
  }

  return prefix && parseTenantAddress(prefix)?.prefix === prefix
    ? prefix
    : null;
}

export function administratorScope(assignment: {
  isTenantAdmin: boolean;
}): Pick<DocumentScope, "isTenantAdmin"> {
  return assignment.isTenantAdmin ? { isTenantAdmin: true } : {};
}

function nameDocumentScope(
  auth: AuthContext,
  addressPrefix: string,
  nameTenantId: string | null,
  generation: NameGenerationState,
): DocumentScope {
  const named =
    addressPrefix === "" ? null : parseSubRoleAddress(addressPrefix);

  const subRole = named === null ? null : named.subRole;

  const { assignment } = auth;

  if (
    (addressPrefix !== "" && named === null) ||
    nameTenantId === null ||
    !auth.isAuthenticated ||
    !auth.userId ||
    !assignment ||
    assignment.tenantId !== nameTenantId ||
    auth.tenantId !== nameTenantId ||
    (subRole !== null && assignment.staffRole !== subRole)
  ) {
    throw new Error(
      `The resolved assignment does not match the page address "${addressPrefix}".`,
    );
  }

  const scope = {
    userId: auth.userId,
    tenantId: nameTenantId,
    assignmentId: assignment.assignmentId,
    addressPrefix,
    ...administratorScope(assignment),
  };

  return generation.kind === "valid"
    ? { ...scope, generation: generation.generation }
    : scope;
}

async function sessionSignalOf(
  ports: TenantServerPorts,
): Promise<string | null | undefined> {
  try {
    return await ports.readSessionSignal();
  } catch (error) {
    unstable_rethrow(error);

    return undefined;
  }
}

async function nameGenerationOf(
  ports: TenantServerPorts,
): Promise<NameGenerationState> {
  if (!isServeUnderPathsEnabled()) {
    return { kind: "off" };
  }

  try {
    return readNameGeneration(await ports.headers());
  } catch (error) {
    unstable_rethrow(error);

    return { kind: "absent" };
  }
}

async function documentScopeOf(
  ports: TenantServerPorts,
  auth: AuthContext,
): Promise<DocumentScope | null> {
  const name = await nameTenantStateOf(ports);

  if (isNameTenantRefused(name)) {
    throw new Error("The request carries no verified name for this dashboard.");
  }

  const generation = await nameGenerationOf(ports);

  if (isNameGenerationRefused(name, generation)) {
    throw new Error(
      "The request carries no verified generation for this dashboard's name.",
    );
  }

  const addressPrefix = await addressPrefixOf(ports);

  if (name.kind === "valid" && addressPrefix !== null) {
    return {
      ...nameDocumentScope(
        auth,
        addressPrefix,
        nameTenantIdOf(name),
        generation,
      ),
      sessionSignal: await sessionSignalOf(ports),
    };
  }

  if (!addressPrefix) {
    return null;
  }

  const address = parseTenantAddress(addressPrefix);

  if (address === null) {
    throw new Error(
      `The resolved assignment does not match the page address "${addressPrefix}".`,
    );
  }

  const { tenantId, subRole } = address;
  const { assignment } = auth;
  const nameTenantId = nameTenantIdOf(name);

  if (
    !auth.isAuthenticated ||
    !auth.userId ||
    !assignment ||
    assignment.tenantId !== tenantId ||
    auth.tenantId !== tenantId ||
    (nameTenantId !== null && nameTenantId !== tenantId) ||
    (subRole !== null && assignment.staffRole !== subRole)
  ) {
    throw new Error(
      `The resolved assignment does not match the page address "${addressPrefix}".`,
    );
  }

  const scope = {
    userId: auth.userId,
    tenantId,
    assignmentId: assignment.assignmentId,
    addressPrefix,
    ...administratorScope(assignment),
  };

  const sessionSignal = await sessionSignalOf(ports);

  return generation.kind === "valid"
    ? { ...scope, generation: generation.generation, sessionSignal }
    : { ...scope, sessionSignal };
}

async function portalDocumentScopeOf(
  ports: TenantServerPorts,
  auth: AuthContext,
): Promise<DocumentScope | null> {
  const name = await nameTenantStateOf(ports);

  const account = await accountTenantStateOf(ports);

  if (isNameTenantRefused(name) || account.kind === "invalid") {
    return null;
  }

  const nameTenantId = nameTenantIdOf(name);
  const accountTenantId = accountTenantIdOf(account);
  const { assignment } = auth;

  if (
    !auth.isAuthenticated ||
    !auth.userId ||
    !assignment ||
    assignment.membershipRole !== "donor" ||
    assignment.tenantId !== auth.tenantId ||
    (nameTenantId !== null && nameTenantId !== assignment.tenantId) ||
    (accountTenantId !== null && accountTenantId !== assignment.tenantId)
  ) {
    return null;
  }

  return {
    userId: auth.userId,
    tenantId: assignment.tenantId,
    assignmentId: assignment.assignmentId,
    addressPrefix: "",
    sessionSignal: await sessionSignalOf(ports),
  };
}

async function tenantHrefOf(
  ports: TenantServerPorts,
  path: string,
): Promise<string> {
  return withTenantAddress(await addressPrefixOf(ports), path);
}

async function actionRedirectOf(
  ports: TenantServerPorts,
  path: string,
): Promise<never> {
  const target = await tenantHrefOf(ports, path);
  const requestHeaders = await ports.headers();
  redirect(
    requestHeaders.has("next-action") ? target : withAppBasePath(target),
  );
}

export function createTenantServerReader(
  ports: TenantServerPorts,
): TenantServerReader {
  return {
    readServerNameTenantState: async () => await nameTenantStateOf(ports),
    readAddressPrefix: async () => await addressPrefixOf(ports),
    readServerSessionSignal: async () => await sessionSignalOf(ports),
    readServerNameGeneration: async () => await nameGenerationOf(ports),
    readDocumentScope: async (auth) => await documentScopeOf(ports, auth),
    readPortalDocumentScope: async (auth) =>
      await portalDocumentScopeOf(ports, auth),
    tenantHref: async (path) => await tenantHrefOf(ports, path),
    redirectInTenant: async (path) => {
      redirect(await tenantHrefOf(ports, path));
    },
    permanentRedirectInTenant: async (path) => {
      permanentRedirect(await tenantHrefOf(ports, path));
    },
    redirectFromActionInTenant: async (path) =>
      await actionRedirectOf(ports, path),
  };
}

export async function readServerNameTenantState(): Promise<NameTenantState> {
  return await nameTenantStateOf(NEXT_REQUEST_PORTS);
}

export async function readServerAccountTenantState(): Promise<AccountTenantState> {
  return await accountTenantStateOf(NEXT_REQUEST_PORTS);
}

export async function readAddressPrefix(): Promise<string | null> {
  return await addressPrefixOf(NEXT_REQUEST_PORTS);
}

export async function readServerSessionSignal(): Promise<
  string | null | undefined
> {
  return await sessionSignalOf(NEXT_REQUEST_PORTS);
}

export async function readServerNameGeneration(): Promise<NameGenerationState> {
  return await nameGenerationOf(NEXT_REQUEST_PORTS);
}

export async function readDocumentScope(
  auth: AuthContext,
): Promise<DocumentScope | null> {
  return await documentScopeOf(NEXT_REQUEST_PORTS, auth);
}

export async function readPortalDocumentScope(
  auth: AuthContext,
): Promise<DocumentScope | null> {
  return await portalDocumentScopeOf(NEXT_REQUEST_PORTS, auth);
}

export async function tenantHref(path: string): Promise<string> {
  return await tenantHrefOf(NEXT_REQUEST_PORTS, path);
}

export async function redirectInTenant(path: string): Promise<never> {
  redirect(await tenantHref(path));
}

export async function permanentRedirectInTenant(path: string): Promise<never> {
  permanentRedirect(await tenantHref(path));
}

export async function redirectFromActionInTenant(path: string): Promise<never> {
  return await actionRedirectOf(NEXT_REQUEST_PORTS, path);
}
