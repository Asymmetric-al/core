import {
  isServeUnderPathsEnabled,
  withAppBasePath,
} from "@asym/database/document-reload";
import { readSessionSignal } from "@asym/database/supabase/server";
import { headers } from "next/headers";
import { permanentRedirect, redirect, unstable_rethrow } from "next/navigation";

import {
  ADDRESS_PREFIX_HEADER,
  isNameGenerationRefused,
  isNameTenantRefused,
  nameTenantIdOf,
  readNameGeneration,
  readNameTenantState,
} from "./request-headers";
import type { NameGenerationState, NameTenantState } from "./request-headers";
import {
  parseSubRoleAddress,
  parseTenantAddress,
  withTenantAddress,
} from "./tenant-address";

import type { AuthContext } from "./context";
import type { DocumentScope } from "@asym/database/document-scope";

export async function readServerNameTenantState(): Promise<NameTenantState> {
  if (!isServeUnderPathsEnabled()) {
    return { kind: "off" };
  }

  try {
    return readNameTenantState(await headers());
  } catch (error) {
    unstable_rethrow(error);

    return { kind: "absent" };
  }
}

export async function readAddressPrefix(): Promise<string | null> {
  const prefix = (await headers()).get(ADDRESS_PREFIX_HEADER);

  if ((await readServerNameTenantState()).kind !== "off") {
    return prefix === "" ||
      (prefix !== null && parseSubRoleAddress(prefix)?.prefix === prefix)
      ? prefix
      : null;
  }

  return prefix && parseTenantAddress(prefix)?.prefix === prefix
    ? prefix
    : null;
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
  };

  return generation.kind === "valid"
    ? { ...scope, generation: generation.generation }
    : scope;
}

export async function readServerSessionSignal(): Promise<
  string | null | undefined
> {
  try {
    return await readSessionSignal();
  } catch (error) {
    unstable_rethrow(error);

    return undefined;
  }
}

export async function readServerNameGeneration(): Promise<NameGenerationState> {
  if (!isServeUnderPathsEnabled()) {
    return { kind: "off" };
  }

  try {
    return readNameGeneration(await headers());
  } catch (error) {
    unstable_rethrow(error);

    return { kind: "absent" };
  }
}

export async function readDocumentScope(
  auth: AuthContext,
): Promise<DocumentScope | null> {
  const name = await readServerNameTenantState();

  if (isNameTenantRefused(name)) {
    throw new Error("The request carries no verified name for this dashboard.");
  }

  const generation = await readServerNameGeneration();

  if (isNameGenerationRefused(name, generation)) {
    throw new Error(
      "The request carries no verified generation for this dashboard's name.",
    );
  }

  const addressPrefix = await readAddressPrefix();

  if (name.kind === "valid" && addressPrefix !== null) {
    return {
      ...nameDocumentScope(
        auth,
        addressPrefix,
        nameTenantIdOf(name),
        generation,
      ),
      sessionSignal: await readServerSessionSignal(),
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
  };

  const sessionSignal = await readServerSessionSignal();

  return generation.kind === "valid"
    ? { ...scope, generation: generation.generation, sessionSignal }
    : { ...scope, sessionSignal };
}

export async function readPortalDocumentScope(
  auth: AuthContext,
): Promise<DocumentScope | null> {
  const name = await readServerNameTenantState();

  if (isNameTenantRefused(name)) {
    return null;
  }

  const nameTenantId = nameTenantIdOf(name);
  const { assignment } = auth;

  if (
    !auth.isAuthenticated ||
    !auth.userId ||
    !assignment ||
    assignment.membershipRole !== "donor" ||
    assignment.tenantId !== auth.tenantId ||
    (nameTenantId !== null && nameTenantId !== assignment.tenantId)
  ) {
    return null;
  }

  return {
    userId: auth.userId,
    tenantId: assignment.tenantId,
    assignmentId: assignment.assignmentId,
    addressPrefix: "",
    sessionSignal: await readServerSessionSignal(),
  };
}

export async function tenantHref(path: string): Promise<string> {
  return withTenantAddress(await readAddressPrefix(), path);
}

export async function redirectInTenant(path: string): Promise<never> {
  redirect(await tenantHref(path));
}

export async function permanentRedirectInTenant(path: string): Promise<never> {
  permanentRedirect(await tenantHref(path));
}

export async function redirectFromActionInTenant(path: string): Promise<never> {
  const target = await tenantHref(path);
  const requestHeaders = await headers();
  redirect(
    requestHeaders.has("next-action") ? target : withAppBasePath(target),
  );
}
