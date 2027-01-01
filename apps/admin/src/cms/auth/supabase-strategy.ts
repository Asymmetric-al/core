import {
  assertSupabaseDatasourceAllowedForE2EBypass,
  getE2EAuthCookieNameForProxyHost,
  isE2EAuthBypassEnabled,
  parseE2EAuthCookieValue,
} from "@asym/auth/e2e-auth";
import {
  createRpcAssignmentReader,
  listE2EAuthAssignments,
  resolveActiveAssignment,
  shareReadInRender,
} from "@asym/auth/principal";
import type { ActiveAssignment } from "@asym/auth/principal";
import {
  providerDidNotAnswer,
  rejectedUserRead,
} from "@asym/auth/provider-answer";
import {
  ASSIGNMENT_HEADER,
  isNameGenerationRefused,
  isNameTenantRefused,
  nameTenantIdOf,
  readNameGeneration,
  readNameTenantState,
  SCOPE_GENERATION_HEADER,
  TENANT_HEADER,
} from "@asym/auth/request-headers";
import type { NameGenerationState } from "@asym/auth/request-headers";
import {
  decideWebStudioAccess,
  WEB_STUDIO_TENANT_COOKIE,
  webStudioResolveInput,
} from "@asym/auth/web-studio";
import type { WebStudioCookieState } from "@asym/auth/web-studio";
import {
  accessTokenOfCookies,
  sessionCookieClient,
  sessionCookiePolicyForHeaders,
} from "@asym/database/session-cookie";
import { createServerClient } from "@supabase/ssr";

import {
  canPublishWebStudio,
  PRINCIPAL_LINKS_SLUG,
} from "../access/tenant-context";
import { ensurePrincipalLink } from "../ports/service-port";
import type { PrincipalLinkRow } from "../ports/service-port";
import { CANONICAL_UUID } from "../tenancy/reference-guard";
import { rememberVerifiedWebsite } from "../sites-endpoint";
import { chooseStudioWebsite } from "../studio-websites";
import {
  readAssignmentWebsites,
  readServerWebsites,
} from "../website-directory";
import type { StudioDirectory } from "../website-directory";
import { readWebStudioTenantCookie } from "../web-studio-tenant-cookie";
import {
  markWebStudioRefusal,
  markWebStudioUnavailable,
  markStudioWebsitesUnavailable,
  WEB_STUDIO_CLAIM_SITE_HEADER,
} from "./web-studio-refusal";
import type { WebStudioRefusal } from "./web-studio-refusal";

import type { ServerSupabaseClient } from "@asym/database/supabase/server";
import type { Database, StaffSubrole } from "@asym/database/types";
import type { AuthStrategy, BasePayload } from "payload";

const STRATEGY_NAME = "supabase-session";
const LEGACY_E2E_AUTH_COOKIE_NAME = "asym_e2e_auth";

type PayloadAuthStore = Pick<
  BasePayload,
  "create" | "delete" | "find" | "findByID" | "update"
>;

type CmsAuthUser = PrincipalLinkRow & {
  _strategy: string;
  collection: typeof PRINCIPAL_LINKS_SLUG;
  tenantId: string;
  assignmentId: string;
  staffRole: StaffSubrole | null;
  isTenantAdmin: boolean;
  canPublish: boolean;
  siteId: string | null;
};

type SupabaseCookieClientOptions = ReturnType<
  typeof sessionCookieClient
>["options"];

function createDefaultSupabaseClient(
  supabaseUrl: string,
  supabaseKey: string,
  options: SupabaseCookieClientOptions,
): ServerSupabaseClient {
  return createServerClient<Database>(supabaseUrl, supabaseKey, options);
}

export type SupabaseStrategyDependencies = {
  readWebsites?: StudioDirectory;
  createSupabaseClient?: typeof createDefaultSupabaseClient;
  readWebStudioCookie?: (value: string | null) => Promise<WebStudioCookieState>;
};

function parseCookieHeader(
  cookieHeader: string | null,
): { name: string; value: string }[] {
  if (!cookieHeader) {
    return [];
  }

  return cookieHeader
    .split(";")
    .map((cookie) => cookie.trim())
    .filter(Boolean)
    .map((cookie) => {
      const [name, ...valueParts] = cookie.split("=");

      return {
        name,
        value: valueParts.join("="),
      };
    })
    .filter(
      (cookie): cookie is { name: string; value: string } =>
        typeof cookie.name === "string" && cookie.name.length > 0,
    );
}

function readCookieValue(
  cookies: { name: string; value: string }[],
  name: string | null,
) {
  if (!name) {
    return null;
  }

  return cookies.find((cookie) => cookie.name === name)?.value ?? null;
}

function isE2EStaffRole(role: string) {
  return role === "super_admin" || role === "admin" || role === "staff";
}

async function signInPrincipal({
  payload,
  userId,
  email,
  assignment,
  siteId,
  strategy,
}: {
  payload: PayloadAuthStore;
  userId: string;
  email: string | null;
  assignment: ActiveAssignment;
  siteId: string | null;
  strategy: string;
}): Promise<AuthenticationOutcome> {
  if (!CANONICAL_UUID.test(userId)) {
    return refused(null);
  }

  const row = await ensurePrincipalLink(payload, { userId, email });

  return {
    user: {
      ...row,
      _strategy: strategy,
      siteId,
      collection: PRINCIPAL_LINKS_SLUG,
      tenantId: assignment.tenantId,
      assignmentId: assignment.assignmentId,
      staffRole: assignment.staffRole,
      isTenantAdmin: assignment.isTenantAdmin,
      canPublish: canPublishWebStudio({
        userId,
        tenantId: assignment.tenantId,
        assignmentId: assignment.assignmentId,
        staffRole: assignment.staffRole,
        isTenantAdmin: assignment.isTenantAdmin,
      }),
    },
  };
}

/** The methods that change data. */
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Whether a REST call comes from a Web Studio document rendered for the
 * assignment this request resolved (plan 5.2). Each document sends the tenant
 * and row it was rendered for (`x-asym-tenant`, `x-asym-assignment`); once
 * the person has switched organization in another tab, they differ from the
 * cookie's and the call is refused, so an open form is never retargeted. A
 * write must name its document. A read need not, as an image or a link does
 * not, but one that names a document must name this one.
 *
 * Only a REST or GraphQL call has a request here; Payload's page renders
 * authenticate without one and act in the cookie's organization. Its server
 * functions do too, but the Payload layout checks their claims the same way
 * before Payload runs them (`web-studio-server-function.ts`; council on the
 * joined release, JC2). Nothing in Core calls Payload's GraphQL route, which
 * WP6 removes; until then every GraphQL call counts as a write, so a
 * mutation that names no document is refused.
 */
function isFromCurrentDocument(
  {
    headers,
    request,
    isGraphQL,
  }: { headers: Headers; request: CallerRequest | null; isGraphQL?: boolean },
  assignment: ActiveAssignment,
  generation: NameGenerationState,
): boolean {
  if (!request) {
    return true;
  }

  const tenantId = headers.get(TENANT_HEADER)?.trim() || null;
  const assignmentId = headers.get(ASSIGNMENT_HEADER)?.trim() || null;

  if (generation.kind === "valid") {
    return (
      headers.get(SCOPE_GENERATION_HEADER) === String(generation.generation) &&
      tenantId === assignment.tenantId &&
      assignmentId === assignment.assignmentId
    );
  }

  if (tenantId === null && assignmentId === null) {
    return (
      !isGraphQL && !WRITE_METHODS.has((request.method ?? "GET").toUpperCase())
    );
  }

  return (
    tenantId === assignment.tenantId && assignmentId === assignment.assignmentId
  );
}

function websiteMatchesDocument(
  headers: Headers,
  request: CallerRequest | null,
  siteId: string | undefined,
): boolean {
  if (!request) {
    return true;
  }

  const claimed = headers.get(WEB_STUDIO_CLAIM_SITE_HEADER);

  if (
    !headers.has(TENANT_HEADER) &&
    !headers.has(ASSIGNMENT_HEADER) &&
    claimed === null
  ) {
    return true;
  }

  return claimed === (siteId ?? null);
}

type AuthenticationOutcome =
  | { user: CmsAuthUser }
  | { user: null; refusal: WebStudioRefusal | null };

const refused = (refusal: WebStudioRefusal | null): AuthenticationOutcome => ({
  user: null,
  refusal,
});

type CallerRequest = { method?: string; url?: string };

export type WebStudioCaller =
  | {
      kind: "allow";
      userId: string;
      email: string | null;
      assignment: ActiveAssignment;
      siteId?: string;
      strategy: string;
      generation: NameGenerationState;
    }
  | { kind: "refuse"; refusal: WebStudioRefusal | null }
  | { kind: "unavailable" };

export type WebStudioCallerInput = {
  headers: Headers;
  request: CallerRequest | null;
  isGraphQL?: boolean;
};

const refuse = (refusal: WebStudioRefusal | null): WebStudioCaller => ({
  kind: "refuse",
  refusal,
});

/**
 * The E2E bypass identity, when the bypass is enabled and the request carries
 * its signed cookie: judged by the Web Studio rule over the memberships the
 * signed cookie names, exactly as a real session is over its live rows. Its
 * organization comes from the Web Studio cookie, never from the identity's
 * own default tenant. `null` when there is no bypass identity at all.
 */
async function decideE2EBypass({
  headers,
  requestCookies,
  cookie,
  request,
  isGraphQL,
}: {
  headers: Headers;
  requestCookies: { name: string; value: string }[];
  cookie: WebStudioCookieState;
  request: CallerRequest | null;
  isGraphQL?: boolean;
}): Promise<WebStudioCaller | null> {
  if (!isE2EAuthBypassEnabled()) {
    return null;
  }

  // Bind the bypass to datasource identity, not NODE_ENV: refuse to grant a
  // bypass identity unless the configured Supabase project is allowlisted.
  assertSupabaseDatasourceAllowedForE2EBypass(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
  );

  const host = headers.get("host");
  const surfaceCookieName = getE2EAuthCookieNameForProxyHost(host);

  const e2eSession =
    (await parseE2EAuthCookieValue(
      readCookieValue(requestCookies, surfaceCookieName),
    )) ??
    (await parseE2EAuthCookieValue(
      readCookieValue(requestCookies, LEGACY_E2E_AUTH_COOKIE_NAME),
    ));

  if (!e2eSession) {
    return null;
  }

  if (!isE2EStaffRole(e2eSession.role)) {
    return refuse(null);
  }

  const name = readNameTenantState(headers);
  const generation = readNameGeneration(headers);

  if (isNameTenantRefused(name) || isNameGenerationRefused(name, generation)) {
    return refuse("no_selection");
  }

  const decision = decideWebStudioAccess({
    assignments: listE2EAuthAssignments(e2eSession),
    cookie,
    nameTenantId: nameTenantIdOf(name),
  });

  if (decision.kind !== "allow") {
    return refuse("no_selection");
  }

  const { assignment } = decision;

  if (
    !isFromCurrentDocument(
      { headers, request, isGraphQL },
      assignment,
      generation,
    )
  ) {
    return refuse("scope_mismatch");
  }

  const siteId =
    cookie.kind === "selected" ? cookie.selection.siteId : undefined;

  if (
    siteId !== undefined &&
    headers.has(WEB_STUDIO_CLAIM_SITE_HEADER) &&
    !websiteMatchesDocument(headers, request, siteId)
  ) {
    return refuse("site_mismatch");
  }

  return {
    kind: "allow",
    userId: e2eSession.userId,
    email: `${e2eSession.userId}@e2e.asym.local`,
    assignment,
    ...(siteId === undefined ? undefined : { siteId }),
    strategy: `${PRINCIPAL_LINKS_SLUG}-${STRATEGY_NAME}-e2e`,
    generation,
  };
}

function requestAddress(request: CallerRequest | null): URL | null {
  try {
    return request?.url ? new URL(request.url) : null;
  } catch {
    return null;
  }
}

export function createWebStudioCallerResolver(
  dependencies: SupabaseStrategyDependencies = {},
): (input: WebStudioCallerInput) => Promise<WebStudioCaller> {
  const createSupabaseClient =
    dependencies.createSupabaseClient ?? createDefaultSupabaseClient;

  const readCookie =
    dependencies.readWebStudioCookie ?? readWebStudioTenantCookie;

  return async function resolveCaller({
    headers,
    request,
    isGraphQL,
  }: WebStudioCallerInput): Promise<WebStudioCaller> {
    const requestCookies = parseCookieHeader(headers.get("cookie"));

    // The organization Web Studio works in: the signed cookie scoped to
    // `/web-studio` (plan 5.2), a proposal the resolver checks below.
    const cookie = await readCookie(
      readCookieValue(requestCookies, WEB_STUDIO_TENANT_COOKIE),
    );

    const e2e = () =>
      decideE2EBypass({
        headers,
        requestCookies,
        cookie,
        request,
        isGraphQL,
      });

    const supabaseURL = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!supabaseURL || !supabaseAnonKey) {
      return (await e2e()) ?? refuse("no_session");
    }

    const policy = sessionCookiePolicyForHeaders(
      headers,
      requestAddress(request),
      { url: supabaseURL },
    );

    if (!policy) {
      return (await e2e()) ?? refuse("no_session");
    }

    const supabase = createSupabaseClient(
      supabaseURL,
      supabaseAnonKey,
      sessionCookieClient(policy, { getAll: () => requestCookies }).options,
    );

    const {
      data: { user: supabaseUser },
      error,
    } = await supabase.auth.getUser().catch(rejectedUserRead);

    if (!supabaseUser?.id) {
      if (providerDidNotAnswer(error)) {
        return { kind: "unavailable" };
      }

      return (await e2e()) ?? refuse("no_session");
    }

    // Web Studio acts on staff rows (plan 5.1): the row the Web Studio cookie
    // names, proposed to the same resolver every other handler uses, over the
    // caller's live memberships read on their own session through
    // `public.current_user_assignments()` (A08: `authz` is not exposed by the
    // Data API). Without a cookie, the one staff row of a person who needs no
    // choice. A forged, foreign or revoked selection, or several rows and no
    // choice, resolve nothing: there is no fallback to a first membership or
    // a profile. Its flag makes the CMS user an admin.
    const name = readNameTenantState(headers);
    const generation = readNameGeneration(headers);

    if (
      isNameTenantRefused(name) ||
      isNameGenerationRefused(name, generation)
    ) {
      return refuse("no_selection");
    }

    const resolveInput = webStudioResolveInput(cookie, nameTenantIdOf(name));

    if (!resolveInput.ok) {
      return refuse("no_selection");
    }

    const { ok: _ok, ...narrowing } = resolveInput;

    const reader = createRpcAssignmentReader(supabase);

    const resolution = await resolveActiveAssignment(
      { ...narrowing, userId: supabaseUser.id },
      request
        ? reader
        : shareReadInRender(
            reader,
            accessTokenOfCookies(policy, requestCookies),
          ),
    );

    if (!resolution.ok) {
      // Rows that could not be read are an ordinary failure, unmarked, which
      // the person can retry; only the resolver's own refusal of the row is
      // "choose an organization" (JR2's rule; last read of the first
      // release, L3).
      return resolution.reason === "reader_error"
        ? { kind: "unavailable" }
        : refuse("no_selection");
    }

    const { assignment } = resolution;

    if (
      !isFromCurrentDocument(
        { headers, request, isGraphQL },
        assignment,
        generation,
      )
    ) {
      return refuse("scope_mismatch");
    }

    const siteId =
      cookie.kind === "selected" ? cookie.selection.siteId : undefined;

    if (
      siteId !== undefined &&
      headers.has(WEB_STUDIO_CLAIM_SITE_HEADER) &&
      !websiteMatchesDocument(headers, request, siteId)
    ) {
      return refuse("site_mismatch");
    }

    return {
      kind: "allow",
      userId: supabaseUser.id,
      email: supabaseUser.email ?? null,
      assignment,
      ...(siteId === undefined ? undefined : { siteId }),
      strategy: `${PRINCIPAL_LINKS_SLUG}-${STRATEGY_NAME}`,
      generation,
    };
  };
}

export function createSupabaseAuthStrategy(
  dependencies: SupabaseStrategyDependencies = {},
): AuthStrategy {
  const resolveCaller = createWebStudioCallerResolver(dependencies);

  const authenticate: AuthStrategy["authenticate"] = async ({
    headers,
    payload,
    req,
    isGraphQL,
  }) => {
    const caller = await resolveCaller({
      headers,
      request: req ? { method: req.method, url: req.url } : null,
      isGraphQL,
    });

    if (caller.kind === "unavailable") {
      markWebStudioUnavailable(req);

      return { user: null };
    }

    if (caller.kind !== "allow") {
      if (caller.refusal) {
        markWebStudioRefusal(req, caller.refusal);
      }

      return { user: null };
    }

    const readWebsites =
      dependencies.readWebsites ??
      (req
        ? (row: ActiveAssignment) =>
            readAssignmentWebsites(row, payload, headers)
        : readServerWebsites);

    const websites = await readWebsites(caller.assignment);
    const choice = chooseStudioWebsite(websites, caller.siteId);

    if (choice.kind === "unavailable") {
      markStudioWebsitesUnavailable(req);

      return { user: null };
    }

    const siteId = choice.kind === "selected" ? choice.website.id : undefined;

    if (
      choice.kind === "choose" ||
      !websiteMatchesDocument(headers, req ?? null, siteId)
    ) {
      markWebStudioRefusal(req, "site_mismatch");

      return { user: null };
    }

    const outcome = await signInPrincipal({
      payload,
      userId: caller.userId,
      email: caller.email,
      assignment: caller.assignment,
      siteId: siteId ?? null,
      strategy: caller.strategy,
    });

    if (req && outcome.user) {
      rememberVerifiedWebsite(
        req,
        outcome.user,
        choice.kind === "selected" ? choice.website : null,
      );
    }

    if (outcome.user === null && outcome.refusal) {
      // Payload then refuses the anonymous operation; the afterError hook
      // turns that into the refusal's JSON answer (web-studio-refusal.ts).
      markWebStudioRefusal(req, outcome.refusal);
    }

    return { user: outcome.user };
  };

  return {
    name: STRATEGY_NAME,
    authenticate: async (input) => {
      try {
        return await authenticate(input);
      } catch (error) {
        markWebStudioUnavailable(input.req);
        throw error;
      }
    },
  };
}
