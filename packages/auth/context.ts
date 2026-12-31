import { isServeUnderPathsEnabled } from "@asym/database/app-base-path";
import {
  accessTokenOfCookies,
  sessionCookieClient,
  sessionCookiePolicyForHeaders,
  sessionCookiePolicyForRequest,
} from "@asym/database/session-cookie";
import type { SessionCookieWrite } from "@asym/database/session-cookie";
import { sessionEndCookies } from "@asym/database/session-end";
import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { createServerClient, parseCookieHeader } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import type { AuthError, SupabaseClient } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";

import { getBearerToken } from "./bearer";
import { resolveAssignmentCapabilities } from "./capabilities/effective-capabilities";
import { CapabilityResolutionError } from "./capabilities/errors";
import { CAPABILITY_REGISTRY } from "./capabilities/registry";
import { DEMO_PROFILE_ID } from "./constants";
import { isDonorAccountZoneSet } from "./donor-account-zone";
import {
  assertSupabaseDatasourceAllowedForE2EBypass,
  e2eAuthCookieNamesToRead,
  getE2EAuthCookieNameForProxyHost,
  getE2EAuthCookieNameForRequest,
  isE2EAuthBypassEnabled,
  parseE2EAuthCookieValue,
} from "./e2e-auth";
import type { E2EAuthSession } from "./e2e-auth";
import { isText } from "./guards";
import { loginMailbox } from "./login-mailbox";
import type { LoginMailboxClient } from "./login-mailbox";
import {
  OrganizationNamesReadError,
  readOrganizationNames,
} from "./organization-names";
import {
  derivePrimaryRole,
  hasAnyRole,
  hasMembershipClass,
  hasRole,
  hasTenantAdministratorMembership,
} from "./permissions";
import type { AuthMembership } from "./permissions";
import {
  readActiveAssignments,
  resolveActiveAssignment,
  selectAssignment,
} from "./principal/assignment";
import { listE2EAuthAssignments } from "./principal/e2e-assignments";
import {
  createRpcAssignmentReader,
  createRpcSuspendedDonorAssignmentReader,
} from "./principal/reader";
import { shareReadInRender } from "./principal/render-reader";
import {
  cannotBeAToken,
  providerDidNotAnswer,
  rejectedUserRead,
  SessionUnavailableError,
} from "./provider-answer";
import {
  ACCOUNT_TENANT_HEADER,
  accountTenantIdOf,
  ASSIGNMENT_HEADER,
  isNameGenerationRefused,
  isNameTenantRefused,
  NAME_GENERATION_HEADER,
  NAME_TENANT_HEADER,
  nameTenantIdOf,
  parseRoleClass,
  readAccountTenantState,
  readNameGeneration,
  readNameTenantState,
  ROLE_CLASS_HEADER,
  SCOPE_GENERATION_HEADER,
  SCOPE_REFUSED_HEADER,
  TENANT_HEADER,
} from "./request-headers";
import type {
  AccountTenantState,
  NameTenantState,
  RequestHeaderReader,
} from "./request-headers";
import { SessionEndedError } from "./session-ended-error";
import { endedByTimeLimit, readStaffSession } from "./staff-session";
import type { StaffSessionState } from "./staff-session";

import type { Capability } from "./capabilities/registry";
import type {
  ActiveAssignment,
  AssignmentDenyReason,
  AssignmentReader,
  RoleClass,
} from "./principal/types";
import type { RequestScope } from "@asym/database/request-scope-headers";
import type { Database, UserRole } from "@asym/database/types";

export { AGENT_CAPABILITIES } from "./capabilities/agent-capabilities";

export type { Capability } from "./capabilities/registry";

export type { RoleClass } from "./principal/types";

export interface AuthContext {
  userId: string | null;
  email: string | null;
  tenantId: string | null;
  role: UserRole | null;
  memberships: AuthMembership[];
  assignment?: ActiveAssignment | null;
  assignmentDenial?:
    | AssignmentDenyReason
    | "no_role_class"
    | "generation_mismatch"
    | "session_ended"
    | null;
  scopeRefused?: boolean;
  profileId: string | null;
  isAuthenticated: boolean;
}

export interface AuthenticatedContext extends AuthContext {
  userId: string;
  email: string | null;
  tenantId: string;
  role: UserRole;
  memberships: AuthMembership[];
  profileId: string;
  isAuthenticated: true;
}

export interface AuthContextOptions {
  roleClass?: RoleClass;
  proposedAssignmentId?: string;
  expectedTenantId?: string;
  nameTenant?: "ignore";
  allowAbsentScopeGeneration?: true;
  tenantStatus?: "suspended";
}

export interface RequestCookieJar {
  readonly getAll: () => { name: string; value: string }[];
  readonly get: (name: string) => { value: string } | undefined;
  readonly set: (
    name: string,
    value: string,
    options: SessionCookieWrite["options"],
  ) => void;
}

export interface AuthSessionUser {
  readonly id: string;
  readonly email?: string;
}

export interface AuthUserAnswer {
  readonly data: { readonly user: AuthSessionUser | null };
  readonly error: AuthError | null;
}

export interface AuthProfileRead {
  readonly data: { readonly id: unknown } | null;
  readonly error: unknown;
}

export interface AuthSession {
  readonly getUser: (jwt?: string) => Promise<AuthUserAnswer>;
  readonly readProfile: (userId: string) => PromiseLike<AuthProfileRead>;
  readonly assignments: AssignmentReader;
  readonly suspendedDonorAssignments?: AssignmentReader;
  readonly readOrganizationNames: () => Promise<ReadonlyMap<string, string>>;
  readonly readStaffSession?: () => Promise<StaffSessionState>;
  readonly readOwnMailbox?: () => ReturnType<LoginMailboxClient["rpc"]>;
}

type SessionClientOptions = ReturnType<typeof sessionCookieClient>["options"];

interface BearerClientOptions {
  readonly auth: {
    readonly autoRefreshToken: false;
    readonly persistSession: false;
  };
  readonly global: { readonly headers: { readonly Authorization: string } };
}

export interface AuthContextPorts {
  readonly cookies: () => Promise<RequestCookieJar>;
  readonly headers: () => Promise<RequestHeaderReader>;
  readonly connection: () => Promise<void>;
  readonly openSession: (
    url: string,
    key: string,
    options: SessionClientOptions,
  ) => AuthSession;
  readonly openBearerSession: (
    url: string,
    key: string,
    options: BearerClientOptions,
  ) => AuthSession;
}

export type SignedInAssignments =
  | {
      kind: "signed_in";
      userId: string;
      assignments: readonly ActiveAssignment[];
      organizationNames: ReadonlyMap<string, string>;
    }
  | { kind: "signed_out" }
  | { kind: "unavailable" };

export interface AuthContextReader {
  readonly getAuthContext: (
    request?: Request,
    options?: AuthContextOptions,
  ) => Promise<AuthContext>;
  readonly getSignedInAssignments: () => Promise<SignedInAssignments>;
}

export function authSessionOf(client: SupabaseClient<Database>): AuthSession {
  return {
    getUser: async (...jwt: [jwt?: string]) =>
      await client.auth.getUser(...jwt),
    readProfile: async (userId) =>
      await client.from("profiles").select("id").eq("user_id", userId).single(),
    assignments: createRpcAssignmentReader(client),
    suspendedDonorAssignments: createRpcSuspendedDonorAssignmentReader(client),
    readOrganizationNames: async () => await readOrganizationNames(client),
    readStaffSession: async () => await readStaffSession(client, null),
    readOwnMailbox: () => client.rpc("own_login_mailbox"),
  };
}

const NEXT_REQUEST_PORTS: AuthContextPorts = {
  cookies: async () => await cookies(),
  headers: async () => await headers(),
  connection: async () => {
    await connection();
  },
  openSession: (url, key, options) =>
    authSessionOf(createServerClient<Database>(url, key, options)),
  openBearerSession: (url, key, options) =>
    authSessionOf(createClient<Database>(url, key, options)),
};

function bearerClientOptions(token: string): BearerClientOptions {
  return {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  };
}

export function createBearerSupabaseClient(
  token: string,
): SupabaseClient<Database> | null {
  const { url, key } = getSupabasePublicConfig();

  if (!url || !key) {
    return null;
  }

  return createClient<Database>(url, key, bearerClientOptions(token));
}

function writeSessionCookies(
  cookieStore: RequestCookieJar,
  cookiesToSet: readonly SessionCookieWrite[],
): boolean {
  try {
    for (const { name, value, options } of cookiesToSet) {
      cookieStore.set(name, value, options);
    }

    return true;
  } catch {
    return false;
  }
}

function readRequestCookies(
  request: Request,
): { name: string; value: string }[] {
  return parseCookieHeader(request.headers.get("cookie") ?? "").flatMap(
    ({ name, value }) => (value === undefined ? [] : [{ name, value }]),
  );
}

async function createAuthContextClient(
  ports: AuthContextPorts,
  request?: Request,
): Promise<AuthSession | null> {
  const { url, key } = getSupabasePublicConfig();

  if (!url || !key) {
    return null;
  }

  const bearerToken = getBearerToken(request);

  if (bearerToken) {
    return ports.openBearerSession(url, key, bearerClientOptions(bearerToken));
  }

  try {
    const cookieStore = await ports.cookies();

    if (!request) {
      await ports.connection();
    }

    const policy = sessionCookiePolicyForHeaders(await ports.headers());

    if (!policy) {
      return null;
    }

    const session = ports.openSession(
      url,
      key,
      sessionCookieClient(policy, {
        getAll: () => cookieStore.getAll(),
        setAll(cookiesToSet) {
          writeSessionCookies(cookieStore, cookiesToSet);
        },
      }).options,
    );

    return request
      ? session
      : {
          ...session,
          assignments: shareReadInRender(
            session.assignments,
            accessTokenOfCookies(policy, cookieStore.getAll()),
          ),
        };
  } catch (error) {
    unstable_rethrow(error);

    if (!request) {
      return null;
    }

    const requestCookies = readRequestCookies(request);
    const policy = sessionCookiePolicyForRequest(request);

    if (!policy) {
      return null;
    }

    return ports.openSession(
      url,
      key,
      sessionCookieClient(policy, { getAll: () => requestCookies }).options,
    );
  }
}

function createUnauthenticatedContext(): AuthContext {
  return {
    userId: null,
    email: null,
    tenantId: null,
    role: null,
    memberships: [],
    assignment: null,
    assignmentDenial: null,
    profileId: null,
    isAuthenticated: false,
  };
}

async function readE2EBypassSession(
  ports: AuthContextPorts,
  request: Request | undefined,
): Promise<E2EAuthSession | null> {
  if (!isE2EAuthBypassEnabled()) {
    return null;
  }

  assertSupabaseDatasourceAllowedForE2EBypass(getSupabasePublicConfig().url);

  const requestCookieMap = request
    ? new Map(
        readRequestCookies(request).map(({ name, value }) => [name, value]),
      )
    : null;

  const cookieStore = request ? null : await ports.cookies();

  const e2eCookieName = request
    ? getE2EAuthCookieNameForRequest(request)
    : getE2EAuthCookieNameForProxyHost((await ports.headers()).get("host"));

  const getCookieValue = (name: string): string | undefined =>
    requestCookieMap?.get(name) ?? cookieStore?.get(name)?.value;

  for (const name of e2eAuthCookieNamesToRead(e2eCookieName)) {
    const e2eSession = await parseE2EAuthCookieValue(getCookieValue(name));

    if (e2eSession) {
      return e2eSession;
    }
  }

  return null;
}

interface AssignmentNarrowing {
  roleClass: RoleClass | null;
  proposedAssignmentId?: string;
  expectedTenantId?: string;
  claimsTenant: boolean;
  tenantConflict: boolean;
  generationConflict: boolean;
  nameRefused: boolean;
  nameTenantId: string | null;
}

interface AssignmentSelection {
  roleClass: RoleClass;
  proposedAssignmentId?: string;
  expectedTenantId?: string;
  nameTenantId?: string;
}

function selection(
  narrowing: AssignmentNarrowing,
  roleClass: RoleClass,
): AssignmentSelection {
  const input: AssignmentSelection = { roleClass };

  if (narrowing.proposedAssignmentId !== undefined) {
    input.proposedAssignmentId = narrowing.proposedAssignmentId;
  }

  if (narrowing.expectedTenantId !== undefined) {
    input.expectedTenantId = narrowing.expectedTenantId;
  }

  if (narrowing.nameTenantId !== null) {
    input.nameTenantId = narrowing.nameTenantId;
  }

  return input;
}

function proposesScope(narrowing: AssignmentNarrowing): boolean {
  return narrowing.proposedAssignmentId !== undefined || narrowing.claimsTenant;
}

const SCOPE_REFUSALS: ReadonlySet<AssignmentDenyReason> = new Set([
  "not_owned_or_inactive",
  "role_class_mismatch",
  "tenant_mismatch",
  "ambiguous",
  "no_assignment",
]);

function refusesProposedScope(
  narrowing: AssignmentNarrowing,
  reason: AssignmentDenyReason,
): boolean {
  return proposesScope(narrowing) && SCOPE_REFUSALS.has(reason);
}

const HIDDEN_BY_ENDED_SESSION: ReadonlySet<AssignmentDenyReason> = new Set([
  "not_owned_or_inactive",
  "no_assignment",
]);

async function nameEndedSession(
  ports: AuthContextPorts,
  session: AuthSession,
): Promise<boolean> {
  const staffSession = await session.readStaffSession?.();

  if (!staffSession || !endedByTimeLimit(staffSession)) {
    return false;
  }

  try {
    const cookieStore = await ports.cookies();
    const policy = sessionCookiePolicyForHeaders(await ports.headers());

    const marker = policy
      ? await sessionEndCookies(policy, "expired", cookieStore.getAll())
      : [];

    return marker.length > 0 && writeSessionCookies(cookieStore, marker);
  } catch (error) {
    unstable_rethrow(error);

    return false;
  }
}

function toAuthMembership(assignment: ActiveAssignment): AuthMembership {
  return {
    tenantId: assignment.tenantId,
    role: assignment.membershipRole,
    staffRole: assignment.staffRole,
    isActive: true,
    isTenantAdmin: assignment.isTenantAdmin,
  };
}

function soleAssignment(
  pool: readonly ActiveAssignment[],
): ActiveAssignment | null {
  const [only, ...others] = pool;

  return only !== undefined && others.length === 0 ? only : null;
}

async function getE2EAuthBypassContext(
  ports: AuthContextPorts,
  request: Request | undefined,
  narrowing: AssignmentNarrowing,
): Promise<AuthContext | null> {
  if (narrowing.nameRefused) {
    return null;
  }

  const e2eSession = await readE2EBypassSession(ports, request);

  if (!e2eSession) {
    return null;
  }

  if (narrowing.tenantConflict) {
    return {
      ...createUnauthenticatedContext(),
      assignmentDenial: "tenant_mismatch",
      scopeRefused: true,
    };
  }

  if (narrowing.generationConflict) {
    return {
      ...createUnauthenticatedContext(),
      assignmentDenial: "generation_mismatch",
      scopeRefused: true,
    };
  }

  const assignments = listE2EAuthAssignments(e2eSession);
  const { roleClass } = narrowing;
  let selected: ActiveAssignment | null;
  let denial: AssignmentDenyReason = "no_assignment";

  if (roleClass) {
    const result = selectAssignment(
      assignments,
      selection(narrowing, roleClass),
    );

    selected = result.ok ? result.assignment : null;

    if (!result.ok) {
      denial = result.reason;
    }
  } else {
    selected = soleAssignment(
      narrowing.nameTenantId === null
        ? assignments
        : assignments.filter((a) => a.tenantId === narrowing.nameTenantId),
    );
  }

  if (!selected) {
    return proposesScope(narrowing)
      ? {
          ...createUnauthenticatedContext(),
          assignmentDenial: denial,
          scopeRefused: refusesProposedScope(narrowing, denial),
        }
      : null;
  }

  const memberships = [toAuthMembership(selected)];

  return {
    userId: e2eSession.userId,
    email: null,
    tenantId: selected.tenantId,
    role: derivePrimaryRole({ memberships }),
    memberships,
    assignment: selected,
    assignmentDenial: null,
    profileId: e2eSession.profileId ?? DEMO_PROFILE_ID,
    isAuthenticated: true,
  };
}

async function resolveUnauthenticatedOrE2EContext(
  ports: AuthContextPorts,
  bearerToken: string | null,
  request: Request | undefined,
  narrowing: AssignmentNarrowing,
): Promise<AuthContext> {
  if (!bearerToken) {
    const e2e = await getE2EAuthBypassContext(ports, request, narrowing);

    if (e2e) {
      return e2e;
    }
  }

  return createUnauthenticatedContext();
}

async function readRequestHeader(
  ports: AuthContextPorts,
  request: Request | undefined,
  name: string,
): Promise<string | null> {
  if (request) {
    return request.headers.get(name);
  }

  try {
    return (await ports.headers()).get(name);
  } catch (error) {
    unstable_rethrow(error);

    return null;
  }
}

async function readNameTenant(
  ports: AuthContextPorts,
  request: Request | undefined,
  options: AuthContextOptions,
): Promise<NameTenantState> {
  if (options.nameTenant === "ignore" || !isServeUnderPathsEnabled()) {
    return { kind: "off" };
  }

  const value = await readRequestHeader(ports, request, NAME_TENANT_HEADER);

  return readNameTenantState({
    get: (name) => (name === NAME_TENANT_HEADER ? value : null),
  });
}

async function readAccountTenant(
  ports: AuthContextPorts,
  request: Request | undefined,
  options: AuthContextOptions,
): Promise<AccountTenantState> {
  if (options.nameTenant === "ignore" || !isDonorAccountZoneSet()) {
    return { kind: "absent" };
  }

  const value = await readRequestHeader(ports, request, ACCOUNT_TENANT_HEADER);

  return readAccountTenantState({ get: () => value });
}

function refusesAccountTenant(
  account: AccountTenantState,
  name: NameTenantState,
  roleClass: RoleClass | null,
): boolean {
  if (account.kind === "absent") {
    return false;
  }

  return (
    account.kind === "invalid" ||
    roleClass !== "donor" ||
    (name.kind === "valid" && name.tenantId !== account.tenantId)
  );
}

async function readGenerationClaim(
  ports: AuthContextPorts,
  request: Request | undefined,
  options: AuthContextOptions,
  name: NameTenantState,
): Promise<{ refused: boolean; conflict: boolean }> {
  const trusted = await readRequestHeader(
    ports,
    request,
    NAME_GENERATION_HEADER,
  );

  const generation = readNameGeneration({
    get: (header) => (header === NAME_GENERATION_HEADER ? trusted : null),
  });

  if (isNameGenerationRefused(name, generation)) {
    return { refused: true, conflict: false };
  }

  if (generation.kind !== "valid") {
    return { refused: false, conflict: false };
  }

  const claim = await readRequestHeader(
    ports,
    request,
    SCOPE_GENERATION_HEADER,
  );

  const conflict =
    claim === null
      ? request !== undefined && options.allowAbsentScopeGeneration !== true
      : claim !== String(generation.generation);

  return { refused: false, conflict };
}

function isPresentText(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}

async function readAssignmentNarrowing(
  ports: AuthContextPorts,
  request: Request | undefined,
  options: AuthContextOptions,
): Promise<AssignmentNarrowing> {
  const roleClass =
    options.roleClass ??
    parseRoleClass(await readRequestHeader(ports, request, ROLE_CLASS_HEADER));

  const proposedAssignmentId =
    options.proposedAssignmentId ??
    (await readRequestHeader(ports, request, ASSIGNMENT_HEADER))?.trim();

  const headerTenantId = (
    await readRequestHeader(ports, request, TENANT_HEADER)
  )?.trim();

  const name = await readNameTenant(ports, request, options);
  const account = await readAccountTenant(ports, request, options);

  const accountRefused = refusesAccountTenant(account, name, roleClass);
  const nameTenantId = nameTenantIdOf(name) ?? accountTenantIdOf(account);

  if (nameTenantId === null) {
    const expectedTenantId = options.expectedTenantId ?? headerTenantId;

    const narrowing: AssignmentNarrowing = {
      roleClass,
      claimsTenant: isPresentText(expectedTenantId),
      tenantConflict: false,
      generationConflict: false,
      nameRefused: isNameTenantRefused(name) || accountRefused,
      nameTenantId: null,
    };

    if (isPresentText(proposedAssignmentId)) {
      narrowing.proposedAssignmentId = proposedAssignmentId;
    }

    if (isPresentText(expectedTenantId)) {
      narrowing.expectedTenantId = expectedTenantId;
    }

    return narrowing;
  }

  const claims = [
    options.expectedTenantId,
    isPresentText(headerTenantId) ? headerTenantId : undefined,
  ].filter((claim): claim is string => claim !== undefined);

  const generation = await readGenerationClaim(ports, request, options, name);

  const narrowing: AssignmentNarrowing = {
    roleClass,
    expectedTenantId: nameTenantId,
    claimsTenant: claims.length > 0,
    tenantConflict: claims.some((claim) => claim !== nameTenantId),
    generationConflict: generation.conflict,
    nameRefused:
      generation.refused || isNameTenantRefused(name) || accountRefused,
    nameTenantId,
  };

  if (isPresentText(proposedAssignmentId)) {
    narrowing.proposedAssignmentId = proposedAssignmentId;
  }

  return narrowing;
}

function classifyMissingUser(
  answer: { error: unknown },
  bearerToken: string | null,
) {
  if (providerDidNotAnswer(answer.error) && !cannotBeAToken(bearerToken)) {
    return "unavailable";
  }

  const failed =
    Boolean(answer.error) &&
    !(
      answer.error instanceof Error &&
      answer.error.name === "AuthSessionMissingError"
    );

  if ("rejected" in answer || failed) {
    return "signed_out";
  }

  return "absent";
}

async function readAuthContext(
  ports: AuthContextPorts,
  request: Request | undefined,
  options: AuthContextOptions,
): Promise<AuthContext> {
  const bearerToken = getBearerToken(request);
  const narrowing = await readAssignmentNarrowing(ports, request, options);
  const { roleClass } = narrowing;
  const suspended = options.tenantStatus === "suspended";

  const unauthenticated = async () =>
    suspended
      ? createUnauthenticatedContext()
      : await resolveUnauthenticatedOrE2EContext(
          ports,
          bearerToken,
          request,
          narrowing,
        );

  const session = await createAuthContextClient(ports, request);

  if (!session) {
    return await unauthenticated();
  }

  const answer = await session
    .getUser(bearerToken ?? undefined)
    .catch(rejectedUserRead);

  const {
    data: { user },
    error: userError,
  } = answer;

  if (Boolean(userError) || !user) {
    const kind = classifyMissingUser(answer, bearerToken);

    if (kind === "unavailable") {
      throw new SessionUnavailableError();
    }

    if (kind === "signed_out") {
      return createUnauthenticatedContext();
    }

    return await unauthenticated();
  }

  const email = await loginMailbox(
    {
      rpc: async () =>
        (await session.readOwnMailbox?.()) ?? { data: null, error: null },
    },
    user,
  );

  const denied = (
    profileId: string | null,
    reason: AuthContext["assignmentDenial"],
  ): AuthContext => ({
    ...createUnauthenticatedContext(),
    userId: user.id,
    email,
    profileId,
    assignmentDenial: reason,
  });

  const { data: profile, error: profileError } = await session.readProfile(
    user.id,
  );

  if (Boolean(profileError) || profile === null || !isText(profile.id)) {
    return denied(null, null);
  }

  if (!roleClass) {
    return denied(profile.id, "no_role_class");
  }

  if (narrowing.nameRefused) {
    return denied(profile.id, "no_assignment");
  }

  if (narrowing.tenantConflict) {
    return { ...denied(profile.id, "tenant_mismatch"), scopeRefused: true };
  }

  if (narrowing.generationConflict) {
    return { ...denied(profile.id, "generation_mismatch"), scopeRefused: true };
  }

  if (suspended && roleClass !== "donor") {
    return denied(profile.id, "role_class_mismatch");
  }

  const reader = suspended
    ? session.suspendedDonorAssignments
    : session.assignments;

  if (!reader) {
    return denied(profile.id, "no_assignment");
  }

  const result = await resolveActiveAssignment(
    { ...selection(narrowing, roleClass), userId: user.id },
    reader,
  );

  if (!result.ok) {
    const scopeRefused = refusesProposedScope(narrowing, result.reason);

    if (
      scopeRefused &&
      bearerToken === null &&
      roleClass === "staff" &&
      HIDDEN_BY_ENDED_SESSION.has(result.reason) &&
      (await nameEndedSession(ports, session))
    ) {
      return denied(profile.id, "session_ended");
    }

    return { ...denied(profile.id, result.reason), scopeRefused };
  }

  const memberships = [toAuthMembership(result.assignment)];

  return {
    userId: user.id,
    email,
    tenantId: result.assignment.tenantId,
    role: derivePrimaryRole({ memberships }),
    memberships,
    assignment: result.assignment,
    assignmentDenial: null,
    profileId: profile.id,
    isAuthenticated: true,
  };
}

function unreadNamesAsNull(cause: unknown): null {
  if (cause instanceof OrganizationNamesReadError) {
    return null;
  }

  throw cause;
}

async function readSignedInAssignments(
  ports: AuthContextPorts,
): Promise<SignedInAssignments> {
  const session = await createAuthContextClient(ports);

  const answer = session
    ? await session.getUser().catch(rejectedUserRead)
    : { data: { user: null }, error: null };

  const {
    data: { user },
    error,
  } = answer;

  const failed = Boolean(error);

  if (session && user && !failed) {
    const [read, organizationNames] = await Promise.all([
      readActiveAssignments(user.id, session.assignments),
      session.readOrganizationNames().catch(unreadNamesAsNull),
    ]);

    return read.ok && organizationNames
      ? {
          kind: "signed_in",
          userId: user.id,
          assignments: read.assignments,
          organizationNames,
        }
      : { kind: "unavailable" };
  }

  const kind = classifyMissingUser(answer, null);

  if (kind !== "absent") {
    return { kind };
  }

  const e2eSession = await readE2EBypassSession(ports, undefined);

  return e2eSession
    ? {
        kind: "signed_in",
        userId: e2eSession.userId,
        assignments: listE2EAuthAssignments(e2eSession),
        organizationNames: new Map(),
      }
    : { kind: "signed_out" };
}

export function createAuthContextReader(
  ports: AuthContextPorts,
): AuthContextReader {
  return {
    getAuthContext: async (request, options = {}) =>
      await readAuthContext(ports, request, options),
    getSignedInAssignments: async () => await readSignedInAssignments(ports),
  };
}

export async function getAuthContext(
  request?: Request,
  options: AuthContextOptions = {},
): Promise<AuthContext> {
  return await readAuthContext(NEXT_REQUEST_PORTS, request, options);
}

export function requestScopeOf(context: AuthContext): RequestScope | null {
  const { assignment } = context;

  if (
    !context.isAuthenticated ||
    !assignment ||
    assignment.tenantId !== context.tenantId
  ) {
    return null;
  }

  return {
    tenantId: assignment.tenantId,
    assignmentId: assignment.assignmentId,
  };
}

export async function getSignedInAssignments(): Promise<SignedInAssignments> {
  return await readSignedInAssignments(NEXT_REQUEST_PORTS);
}

export function contextCapabilities(
  context: AuthContext,
): readonly Capability[] {
  const memberships = Array.isArray(context.memberships)
    ? context.memberships
    : [];

  const [membership, ...others] = memberships;

  if (
    !context.isAuthenticated ||
    !membership ||
    others.length > 0 ||
    !membership.isActive ||
    membership.tenantId !== context.tenantId
  ) {
    return [];
  }

  try {
    return resolveAssignmentCapabilities({
      assignmentId: context.assignment?.assignmentId ?? "unbacked-assignment",
      tenantId: membership.tenantId,
      membershipRole: membership.role,
      staffRole: membership.staffRole,
      isTenantAdmin: membership.isTenantAdmin === true,
    });
  } catch (error) {
    if (error instanceof CapabilityResolutionError) {
      return [];
    }

    throw error;
  }
}

export function isCapability(name: string): name is Capability {
  return Object.hasOwn(CAPABILITY_REGISTRY, name);
}

export function hasContextCapability(
  context: AuthContext,
  capability: Capability,
): boolean {
  return contextCapabilities(context).includes(capability);
}

export function membershipHasCapability(
  membership: AuthMembership,
  capability: Capability,
): boolean {
  if (!membership.isActive) {
    return false;
  }

  try {
    return resolveAssignmentCapabilities({
      assignmentId: "member-row",
      tenantId: membership.tenantId,
      membershipRole: membership.role,
      staffRole: membership.staffRole,
      isTenantAdmin: membership.isTenantAdmin === true,
    }).includes(capability);
  } catch (error) {
    if (error instanceof CapabilityResolutionError) {
      return false;
    }

    throw error;
  }
}

type MembershipView = Pick<
  AuthContext,
  "isAuthenticated" | "memberships" | "tenantId"
>;

export function hasContextRoleClass(
  context: MembershipView,
  roleClass: RoleClass,
): boolean {
  return (
    context.isAuthenticated &&
    hasMembershipClass(context.memberships, context.tenantId, roleClass)
  );
}

export function isTenantAdministrator(context: MembershipView): boolean {
  return (
    context.isAuthenticated &&
    hasTenantAdministratorMembership(context.memberships, context.tenantId)
  );
}

export class ScopeRefusedError extends Error {
  readonly reason: string;

  constructor(reason: string | null | undefined) {
    super("Unauthorized");
    this.name = "ScopeRefusedError";
    this.reason = reason ?? "refused";
  }
}

export function authRefusal(context: AuthContext): Error {
  if (context.assignmentDenial === "session_ended") {
    return new SessionEndedError();
  }

  return context.scopeRefused
    ? new ScopeRefusedError(context.assignmentDenial)
    : new Error("Unauthorized");
}

export function requireAuth(
  context: AuthContext,
): asserts context is AuthenticatedContext {
  if (
    !context.isAuthenticated ||
    !context.userId ||
    !context.tenantId ||
    !context.role
  ) {
    throw authRefusal(context);
  }
}

export function requireRoleClass(
  context: AuthContext,
  roleClasses: readonly RoleClass[],
): asserts context is AuthenticatedContext {
  requireAuth(context);

  if (
    !roleClasses.some((roleClass) => hasContextRoleClass(context, roleClass))
  ) {
    throw new Error(
      `Forbidden: requires a ${roleClasses.join(" or ")} membership`,
    );
  }
}

export function requireTenantAdministrator(
  context: AuthContext,
): asserts context is AuthenticatedContext {
  requireAuth(context);

  if (!isTenantAdministrator(context)) {
    throw new Error("Forbidden: requires the tenant administrator");
  }
}

export function requireCapability(
  context: AuthContext,
  capability: Capability,
): asserts context is AuthenticatedContext {
  requireAuth(context);

  if (!hasContextCapability(context, capability)) {
    throw new Error(`Forbidden: requires ${capability}`);
  }
}

export function hasContextRole(context: AuthContext, role: UserRole) {
  return hasRole({ memberships: context.memberships }, role);
}

export function hasAnyContextRole(context: AuthContext, roles: UserRole[]) {
  return hasAnyRole({ memberships: context.memberships }, roles);
}

export function scopeRefusedHeaders(
  context: Pick<AuthContext, "scopeRefused" | "assignmentDenial">,
): Record<string, string> | undefined {
  return context.scopeRefused
    ? { [SCOPE_REFUSED_HEADER]: context.assignmentDenial ?? "refused" }
    : undefined;
}

export function requireRole(
  context: AuthContext,
  allowedRoles: UserRole[],
): asserts context is AuthenticatedContext {
  requireAuth(context);

  if (!hasAnyContextRole(context, allowedRoles)) {
    throw new Error(
      `Forbidden: requires one of ${allowedRoles.join(", ")} role`,
    );
  }
}
