import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import {
  ASSIGNMENT_HEADER,
  SCOPE_GENERATION_HEADER,
  TENANT_HEADER,
} from "@asym/database/request-scope-headers";

import { getBearerToken } from "./bearer";
import { isDonorAccountZoneSet } from "./donor-account-zone";

import type { RoleClass } from "./principal/types";

export function requestOrigin(request: Request): string | null {
  const { headers } = request;
  const nextUrl = new URL(request.url);
  const authority = headers.get("host") ?? nextUrl.host;

  if (
    !["http:", "https:"].includes(nextUrl.protocol) ||
    !/^(?:[a-z\d.-]+|\[[a-f\d:.]+\])(?::\d+)?$/i.test(authority)
  ) {
    return null;
  }

  try {
    return new URL(`${nextUrl.protocol}//${authority}`).origin;
  } catch {
    return null;
  }
}

export const STUDIO_ORIGIN_REFUSAL =
  "Web Studio only accepts changes made from Web Studio itself.";

export const UNSUPPORTED_MUTATION_TYPE = "Unsupported mutation content type.";

function originEvidence(request: Request): boolean | null {
  const { headers } = request;
  const expected = requestOrigin(request);

  if (!expected) {
    return false;
  }

  const origin = headers.get("origin");

  if (origin !== null) {
    return origin === expected;
  }

  const site = headers.get("sec-fetch-site");

  if (site !== null && site !== "same-origin") {
    return false;
  }

  const referer = headers.get("referer");

  if (referer !== null) {
    try {
      return new URL(referer).origin === expected;
    } catch {
      return false;
    }
  }

  return site === "same-origin" ? true : null;
}

export function trustedMutationSource(
  request: Request,
  signed = false,
): boolean {
  const evidence = originEvidence(request);

  if (evidence !== null) {
    return evidence;
  }

  return (
    !request.headers.has("cookie") &&
    (signed || getBearerToken(request) !== null)
  );
}

export function sameOriginReport(request: Request): boolean {
  const { headers } = request;

  if (headers.get("origin") === "null") {
    return (
      headers.get("sec-fetch-site") === "same-origin" &&
      requestOrigin(request) !== null
    );
  }

  return originEvidence(request) === true;
}

export function mutationMediaType(request: Request): string | undefined {
  return request.headers
    .get("content-type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
}

export function isSameOriginDownload(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");

  if (site !== null) {
    return site === "same-origin";
  }

  const referer = request.headers.get("referer");

  try {
    return (
      referer !== null && new URL(referer).origin === requestOrigin(request)
    );
  } catch {
    return false;
  }
}

export const ROLE_CLASS_HEADER = "x-asym-role-class";

export const PATHNAME_HEADER = "x-asym-pathname";

export {
  ASSIGNMENT_HEADER,
  SCOPE_GENERATION_HEADER,
  SCOPE_REFUSED_HEADER,
  TENANT_HEADER,
} from "@asym/database/request-scope-headers";

export const ADDRESS_PREFIX_HEADER = "x-asym-address-prefix";

export const TENANT_REWRITE_HEADER = "x-asym-tenant-rewrite";

export const NAME_TENANT_HEADER = "x-asym-name-tenant";

export const NAME_GENERATION_HEADER = "x-asym-name-generation";

export const ACCOUNT_TENANT_HEADER = "x-asym-account-tenant";

export const SITE_ID_HEADER = "x-asym-site-id";

export const RELEASE_ID_HEADER = "x-asym-release-id";

export const SITE_CHROME_STAMP_HEADER = "x-asym-site-chrome";

export const PAGE_SCOPE_HEADERS = [
  TENANT_HEADER,
  ASSIGNMENT_HEADER,
  ADDRESS_PREFIX_HEADER,
  TENANT_REWRITE_HEADER,
  NAME_TENANT_HEADER,
  NAME_GENERATION_HEADER,
  ACCOUNT_TENANT_HEADER,
  SITE_ID_HEADER,
  SCOPE_GENERATION_HEADER,
  RELEASE_ID_HEADER,
  PATHNAME_HEADER,
  SITE_CHROME_STAMP_HEADER,
] as const;

export const API_SCOPE_CLAIM_HEADERS: readonly string[] = [
  TENANT_HEADER,
  ASSIGNMENT_HEADER,
  SCOPE_GENERATION_HEADER,
];

export function stripTrustedProxyHeaders(
  headers: Headers,
  options: { keepApiScopeClaims?: boolean } = {},
): void {
  const keepApi = options.keepApiScopeClaims === true;

  for (const header of PAGE_SCOPE_HEADERS) {
    if (keepApi && API_SCOPE_CLAIM_HEADERS.includes(header)) {
      continue;
    }

    headers.delete(header);
  }
}

export interface VerifiedNameFacts {
  nameTenantId?: string;
  nameGeneration?: number;
  accountTenantId?: string;
  siteId?: string;
  releaseId?: string;
  siteChromeStamp?: string;
}

export const CORE_NAME_TENANT = "core";

export function setCoreNameHeader(headers: Headers): void {
  if (isServeUnderPathsEnabled()) {
    headers.set(NAME_TENANT_HEADER, CORE_NAME_TENANT);
  }
}

export function setVerifiedNameHeaders(
  headers: Headers,
  {
    nameTenantId,
    nameGeneration,
    accountTenantId,
    siteId,
    releaseId,
    siteChromeStamp,
  }: VerifiedNameFacts,
): void {
  if (accountTenantId) {
    headers.set(ACCOUNT_TENANT_HEADER, accountTenantId);
  }

  if (releaseId) {
    headers.set(RELEASE_ID_HEADER, releaseId);
  }

  if (siteId) {
    headers.set(SITE_ID_HEADER, siteId);
  }

  if (nameGeneration !== undefined) {
    headers.set(NAME_GENERATION_HEADER, String(nameGeneration));
  }

  if (siteChromeStamp) {
    headers.set(SITE_CHROME_STAMP_HEADER, siteChromeStamp);
  }

  if (!nameTenantId) {
    return;
  }

  headers.set(NAME_TENANT_HEADER, nameTenantId);
}

export type NameTenantState =
  | { readonly kind: "off" }
  | { readonly kind: "valid"; readonly tenantId: string }
  | { readonly kind: "absent" }
  | { readonly kind: "invalid" };

const NAME_TENANT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface RequestHeaderReader {
  readonly get: (name: string) => string | null;
}

export function readNameTenantState(
  headers: RequestHeaderReader,
): NameTenantState {
  if (!isServeUnderPathsEnabled()) {
    return { kind: "off" };
  }

  const value = headers.get(NAME_TENANT_HEADER);

  if (value === null) {
    return { kind: "absent" };
  }

  if (value === CORE_NAME_TENANT) {
    return { kind: "off" };
  }

  return NAME_TENANT_ID.test(value)
    ? { kind: "valid", tenantId: value }
    : { kind: "invalid" };
}

export function isNameTenantRefused(state: NameTenantState): boolean {
  return state.kind === "invalid" || state.kind === "absent";
}

export function nameTenantIdOf(state: NameTenantState): string | null {
  return state.kind === "valid" ? state.tenantId : null;
}

export type AccountTenantState =
  | { readonly kind: "valid"; readonly tenantId: string }
  | { readonly kind: "absent" }
  | { readonly kind: "invalid" };

export function readAccountTenantState(
  headers: RequestHeaderReader,
): AccountTenantState {
  if (!isDonorAccountZoneSet()) {
    return { kind: "absent" };
  }

  const value = headers.get(ACCOUNT_TENANT_HEADER);

  if (value === null) {
    return { kind: "absent" };
  }

  return NAME_TENANT_ID.test(value)
    ? { kind: "valid", tenantId: value }
    : { kind: "invalid" };
}

export function isSharedDonorAddress(state: AccountTenantState): boolean {
  return state.kind === "absent" && isDonorAccountZoneSet();
}

export function accountTenantIdOf(state: AccountTenantState): string | null {
  return state.kind === "valid" ? state.tenantId : null;
}

export type NameGenerationState =
  | { readonly kind: "off" }
  | { readonly kind: "valid"; readonly generation: number }
  | { readonly kind: "absent" }
  | { readonly kind: "invalid" };

const NAME_GENERATION = /^[1-9][0-9]*$/;

export function readNameGeneration(
  headers: RequestHeaderReader,
): NameGenerationState {
  if (!isServeUnderPathsEnabled()) {
    return { kind: "off" };
  }

  const value = headers.get(NAME_GENERATION_HEADER);

  if (value === null) {
    return { kind: "absent" };
  }

  if (!NAME_GENERATION.test(value)) {
    return { kind: "invalid" };
  }

  const generation = Number(value);

  return Number.isSafeInteger(generation)
    ? { kind: "valid", generation }
    : { kind: "invalid" };
}

export function isNameGenerationRefused(
  name: NameTenantState,
  generation: NameGenerationState,
): boolean {
  if (name.kind !== "valid") {
    return false;
  }

  return (
    generation.kind === "invalid" ||
    (generation.kind === "absent" && appBasePath() !== "")
  );
}

const ROLE_CLASSES: readonly RoleClass[] = ["donor", "missionary", "staff"];

export function parseRoleClass(value: string | null | undefined) {
  const normalized = value?.trim().toLowerCase();

  return ROLE_CLASSES.find((roleClass) => roleClass === normalized) ?? null;
}
