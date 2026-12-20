import {
  databaseUrlRoutingOverrides,
  isLoopbackDatabaseUrl,
} from "@asym/env/database-url";
import { isProtectedDeployment } from "@asym/env/target-env";

export const DEFAULT_LOCAL_PAYLOAD_DATABASE_URL =
  "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

// Payload reads only its own run-time connection. The Core migration string
// (SUPABASE_DB_URL) and the CMS migration string are never a fallback (NA-04).
const PAYLOAD_DATABASE_ENV_KEYS = ["PAYLOAD_DATABASE_URI"] as const;

/** The only role a protected deployment may connect as (plan 7.2). */
export const PAYLOAD_RUNTIME_DATABASE_ROLE = "cms_runtime";

/** Held only by the release job's CMS migration step (plan 7.2, 7.4). */
export const PAYLOAD_MIGRATION_DATABASE_ENV_KEY =
  "PAYLOAD_MIGRATION_DATABASE_URI";

const DEFAULT_HOSTED_PAYLOAD_DATABASE_POOL_MAX = 2;
const DEFAULT_HOSTED_PAYLOAD_DATABASE_POOL_IDLE_TIMEOUT_MS = 5000;
const DEFAULT_HOSTED_PAYLOAD_DATABASE_POOL_CONNECTION_TIMEOUT_MS = 5000;
const MIN_PAYLOAD_DATABASE_POOL_MAX = 2;
const DIRECT_SUPABASE_HOST_RE = /^db\.[a-z0-9]+\.supabase\.co$/i;
const SUPAVISOR_POOLER_HOST_RE = /(?:^|\.)pooler\.supabase\.com$/i;

type PayloadDatabaseEnvKey = (typeof PAYLOAD_DATABASE_ENV_KEYS)[number];

type PayloadDatabaseEnv = Partial<
  Record<
    | PayloadDatabaseEnvKey
    | typeof PAYLOAD_MIGRATION_DATABASE_ENV_KEY
    | "NODE_ENV"
    | "PAYLOAD_DATABASE_POOL_MAX"
    | "PAYLOAD_DATABASE_SSL_CA"
    | "VERCEL"
    | "VERCEL_ENV"
    | "VERCEL_TARGET_ENV",
    string
  >
>;

export type PayloadDatabaseConfigIssueCode =
  | "migration-credential-in-runtime"
  | "missing-protected-database-url"
  | "invalid-protected-database-url"
  | "database-url-routing-override"
  | "non-runtime-database-role"
  | "non-runtime-session-role"
  | "session-role-query-failed"
  | "session-role-query-timeout"
  | "direct-supabase-host"
  | "supavisor-ssl-mode";

export type PayloadDatabaseSource = PayloadDatabaseEnvKey | "default-local";

export type PayloadDatabaseConfigIssue = {
  code: PayloadDatabaseConfigIssueCode;
  message: string;
};

type PayloadDatabaseConfig = {
  connectionString: string;
  /**
   * Passed to the Postgres adapter. Payload otherwise answers a missing
   * database by connecting to `postgres` and running CREATE DATABASE and
   * CREATE SCHEMA, a schema change no runtime may attempt (plan 7.3).
   */
  disableCreateDatabase: true;
  host: string | null;
  isDefaultLocal: boolean;
  isDirectSupabaseHost: boolean;
  isProtectedDeployment: boolean;
  isSupavisorPoolerHost: boolean;
  isVercelRuntime: boolean;
  issue: PayloadDatabaseConfigIssue | null;
  /** The database role the connection logs in as, without a pooler's project suffix. */
  loginRole: string | null;
  pool: PayloadDatabasePoolOptions;
  sslMode: string | null;
  source: PayloadDatabaseSource;
  warning: string | null;
};

export type PayloadDatabasePoolOptions = {
  connectionString: string;
  ssl?: { ca: string; rejectUnauthorized: true };
  connectionTimeoutMillis?: number;
  idleTimeoutMillis?: number;
  max?: number;
  onConnect?: (client: PayloadDatabaseSessionClient) => Promise<void>;
};

export type PayloadDatabaseSessionRoleRow = {
  current_user?: string | null;
  session_user?: string | null;
};

export type PayloadDatabaseSessionClient = {
  query: (text: string) => Promise<{
    rows: readonly PayloadDatabaseSessionRoleRow[];
  }>;
};

export class PayloadDatabaseConfigurationError extends Error {
  readonly code: PayloadDatabaseConfigIssueCode;
  readonly statusCode = 503;

  constructor(
    issue: PayloadDatabaseConfigIssue,
    options?: { cause?: unknown },
  ) {
    super(issue.message, options);
    this.name = "PayloadDatabaseConfigurationError";
    this.code = issue.code;
  }
}

const PAYLOAD_SESSION_ROLE_QUERY = "select current_user, session_user";

export const PAYLOAD_SESSION_ROLE_CHECK_TIMEOUT_MS = 5000;

const NAMED_SESSION_ROLES: ReadonlySet<string> = new Set([
  "anon",
  "authenticated",
  "authenticator",
  "cms_owner",
  "cms_runtime",
  "document_cutover_reader",
  "postgres",
  "service_role",
  "supabase_admin",
  "tenant_guard",
]);

const SESSION_ROLE_REMEDY = `Check that PAYLOAD_DATABASE_URI is the ${PAYLOAD_RUNTIME_DATABASE_ROLE} Supavisor session pooler URL and that its database answers.`;

const SESSION_ROLE_QUERY_FAILED: PayloadDatabaseConfigIssue = {
  code: "session-role-query-failed",
  message: `Payload could not read its database session's role, so Web Studio does not serve on it. ${SESSION_ROLE_REMEDY}`,
};

const SESSION_ROLE_QUERY_TIMEOUT: PayloadDatabaseConfigIssue = {
  code: "session-role-query-timeout",
  message: `Payload's database session did not answer its role check within ${PAYLOAD_SESSION_ROLE_CHECK_TIMEOUT_MS / 1000} seconds, so Web Studio does not serve on it. ${SESSION_ROLE_REMEDY}`,
};

const SESSION_ROLE_REFUSAL_TAIL = `, not ${PAYLOAD_RUNTIME_DATABASE_ROLE}, so Web Studio does not serve on it. Set PAYLOAD_DATABASE_URI to the ${PAYLOAD_RUNTIME_DATABASE_ROLE} Supavisor session pooler URL, with no option that changes the session role.`;

export type PayloadSessionRoleIssueCode =
  | "non-runtime-session-role"
  | "session-role-query-failed"
  | "session-role-query-timeout";

const SESSION_ROLE_ISSUE_TEXT: readonly [
  PayloadSessionRoleIssueCode,
  string,
][] = [
  ["non-runtime-session-role", SESSION_ROLE_REFUSAL_TAIL],
  ["session-role-query-failed", SESSION_ROLE_QUERY_FAILED.message],
  ["session-role-query-timeout", SESSION_ROLE_QUERY_TIMEOUT.message],
];

export function payloadSessionRoleIssueCodeOf(
  cause: unknown,
): PayloadSessionRoleIssueCode | null {
  let current = cause;

  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const { message } = current;

    const found = SESSION_ROLE_ISSUE_TEXT.find(([, text]) =>
      message.includes(text),
    );

    if (found) {
      return found[0];
    }

    current = current.cause;
  }

  return null;
}

type SessionRoleQueryOutcome =
  | { kind: "rows"; rows: readonly PayloadDatabaseSessionRoleRow[] }
  | { kind: "failed" }
  | { kind: "timeout" };

function namedSessionRole(value: string | null | undefined) {
  return value !== null && value !== undefined && NAMED_SESSION_ROLES.has(value)
    ? value
    : "another role";
}

async function readSessionRoles(
  client: PayloadDatabaseSessionClient,
): Promise<readonly PayloadDatabaseSessionRoleRow[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<SessionRoleQueryOutcome>((resolve) => {
    timer = setTimeout(
      () => resolve({ kind: "timeout" }),
      PAYLOAD_SESSION_ROLE_CHECK_TIMEOUT_MS,
    );
  });

  const queryPromise: Promise<SessionRoleQueryOutcome> = (async () => {
    try {
      const result = await client.query(PAYLOAD_SESSION_ROLE_QUERY);

      return {
        kind: "rows",
        rows: Array.isArray(result?.rows) ? result.rows : [],
      };
    } catch {
      return { kind: "failed" };
    }
  })();

  const outcome = await Promise.race([queryPromise, timeoutPromise]);

  if (timer !== undefined) {
    clearTimeout(timer);
  }

  if (outcome.kind === "timeout") {
    throw new PayloadDatabaseConfigurationError(SESSION_ROLE_QUERY_TIMEOUT);
  }

  if (outcome.kind === "failed") {
    throw new PayloadDatabaseConfigurationError(SESSION_ROLE_QUERY_FAILED);
  }

  return outcome.rows;
}

export async function requirePayloadRuntimeSession(
  client: PayloadDatabaseSessionClient,
): Promise<void> {
  const rows = await readSessionRoles(client);
  const currentUser = rows[0]?.current_user;
  const sessionUser = rows[0]?.session_user;

  if (
    currentUser === PAYLOAD_RUNTIME_DATABASE_ROLE &&
    sessionUser === PAYLOAD_RUNTIME_DATABASE_ROLE
  ) {
    return;
  }

  throw new PayloadDatabaseConfigurationError({
    code: "non-runtime-session-role",
    message: `Payload's database session runs as ${namedSessionRole(currentUser)} (login ${namedSessionRole(sessionUser)})${SESSION_ROLE_REFUSAL_TAIL}`,
  });
}

function firstNonEmptyEnv(env: PayloadDatabaseEnv) {
  for (const key of PAYLOAD_DATABASE_ENV_KEYS) {
    const value = env[key];

    if (value !== undefined && value.trim().length > 0) {
      return {
        key,
        value: value.trim(),
      };
    }
  }

  return null;
}

export function isProtectedPayloadDeployment(
  env: PayloadDatabaseEnv = process.env,
) {
  return isProtectedDeployment(env);
}

export function isVercelPayloadRuntime(env: PayloadDatabaseEnv = process.env) {
  return Boolean(env.VERCEL || env.VERCEL_ENV || env.VERCEL_TARGET_ENV);
}

export function getConnectionHost(connectionString: string | null) {
  if (!connectionString) {
    return null;
  }

  try {
    return new URL(connectionString).hostname;
  } catch {
    return null;
  }
}

function getConnectionSslModes(connectionString: string | null): string[] {
  if (!connectionString) {
    return [];
  }

  try {
    return new URL(connectionString).searchParams.getAll("sslmode");
  } catch {
    return [];
  }
}

export function isDirectSupabaseDatabaseHost(hostname: string | null) {
  return Boolean(hostname && DIRECT_SUPABASE_HOST_RE.test(hostname));
}

export function isSupavisorPoolerHost(hostname: string | null) {
  return Boolean(hostname && SUPAVISOR_POOLER_HOST_RE.test(hostname));
}

/**
 * The role a connection logs in as. Supavisor pooler usernames carry the
 * project after a dot (`cms_runtime.<project-ref>`); that suffix is dropped.
 */
export function getConnectionLoginRole(connectionString: string | null) {
  if (!connectionString) {
    return null;
  }

  try {
    const url = new URL(connectionString);
    const username = decodeURIComponent(url.username);

    if (!username) {
      return null;
    }

    return isSupavisorPoolerHost(url.hostname)
      ? username.replace(/\.[a-z0-9]+$/i, "")
      : username;
  } catch {
    return null;
  }
}

function parsePayloadDatabasePoolMax(value: string | undefined) {
  if (!value || value.trim().length === 0) {
    return null;
  }

  const parsedValue = Number(value);

  if (!Number.isInteger(parsedValue)) {
    return null;
  }

  if (parsedValue < MIN_PAYLOAD_DATABASE_POOL_MAX) {
    return MIN_PAYLOAD_DATABASE_POOL_MAX;
  }

  return parsedValue;
}

function getPayloadDatabasePoolWarning(input: {
  configuredPoolMax: string | undefined;
}) {
  const configuredPoolMax = input.configuredPoolMax?.trim();

  if (!configuredPoolMax) {
    return null;
  }

  const parsedValue = Number(configuredPoolMax);

  if (!Number.isInteger(parsedValue)) {
    return `[payload] Ignoring PAYLOAD_DATABASE_POOL_MAX because it is not an integer. Hosted Web Studio deployments will use ${DEFAULT_HOSTED_PAYLOAD_DATABASE_POOL_MAX}.`;
  }

  if (parsedValue < MIN_PAYLOAD_DATABASE_POOL_MAX) {
    return `[payload] PAYLOAD_DATABASE_POOL_MAX must be at least ${MIN_PAYLOAD_DATABASE_POOL_MAX}: a Payload update or delete holds one connection for its transaction and runs its document-lock check on a second. Using ${MIN_PAYLOAD_DATABASE_POOL_MAX}.`;
  }

  return null;
}

function resolveVerifiedDatabaseConnection(input: {
  connectionString: string;
  ca: string | undefined;
}): PayloadDatabasePoolOptions {
  if (input.ca === undefined || input.ca === "") {
    return { connectionString: input.connectionString };
  }

  const fail = (message: string): never => {
    throw new PayloadDatabaseConfigurationError({
      code: "supavisor-ssl-mode",
      message,
    });
  };

  if (!input.ca.trim()) {
    return fail(
      "PAYLOAD_DATABASE_SSL_CA must contain a non-empty CA certificate.",
    );
  }

  let url: URL;

  try {
    url = new URL(input.connectionString);
  } catch {
    return fail("Payload CA verification requires a valid Postgres URL.");
  }

  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    return fail("Payload CA verification requires a valid Postgres URL.");
  }

  const modes = url.searchParams.getAll("sslmode");

  if (modes.length !== 1 || modes[0] !== "verify-full") {
    return fail(
      "PAYLOAD_DATABASE_SSL_CA requires exactly one sslmode=verify-full.",
    );
  }

  for (const option of [
    "ssl",
    "sslrootcert",
    "sslcert",
    "sslkey",
    "uselibpqcompat",
  ]) {
    if (url.searchParams.has(option)) {
      return fail(
        "PAYLOAD_DATABASE_SSL_CA cannot be combined with URI SSL overrides.",
      );
    }
  }

  // pg's URI SSL parsing replaces the entire ssl object. Remove the verified
  // mode after validation so it cannot discard the supplied CA.
  url.searchParams.delete("sslmode");

  return {
    connectionString: url.toString(),
    ssl: { ca: input.ca, rejectUnauthorized: true },
  };
}

function resolvePayloadDatabasePoolOptions(input: {
  connectionString: string;
  env: PayloadDatabaseEnv;
  isProtectedDeployment: boolean;
  isVercelRuntime: boolean;
}): PayloadDatabasePoolOptions {
  const configuredPoolMax = parsePayloadDatabasePoolMax(
    input.env.PAYLOAD_DATABASE_POOL_MAX,
  );

  const shouldBoundPool =
    configuredPoolMax !== null ||
    input.isProtectedDeployment ||
    input.isVercelRuntime;

  const connection = resolveVerifiedDatabaseConnection({
    connectionString: input.connectionString,
    ca: input.env.PAYLOAD_DATABASE_SSL_CA,
  });

  if (!shouldBoundPool) {
    return connection;
  }

  const options: PayloadDatabasePoolOptions = {
    ...connection,
    connectionTimeoutMillis:
      DEFAULT_HOSTED_PAYLOAD_DATABASE_POOL_CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: DEFAULT_HOSTED_PAYLOAD_DATABASE_POOL_IDLE_TIMEOUT_MS,
    max: configuredPoolMax ?? DEFAULT_HOSTED_PAYLOAD_DATABASE_POOL_MAX,
  };

  if (input.isProtectedDeployment) {
    options.onConnect = requirePayloadRuntimeSession;
  }

  return options;
}

function combineWarnings(...warnings: (null | string)[]) {
  const filteredWarnings = warnings.filter((warning): warning is string =>
    Boolean(warning),
  );

  if (filteredWarnings.length === 0) {
    return null;
  }

  return filteredWarnings.join(" ");
}

/** Whether the URL's query overrides the host, port, database or login its authority names. */
function hasRoutingOverride(connectionString: string) {
  try {
    return databaseUrlRoutingOverrides(connectionString).length > 0;
  } catch {
    return false;
  }
}

function getPayloadDatabaseConfigurationIssue(input: {
  hasMigrationCredential: boolean;
  hasRoutingOverride: boolean;
  hasSingleVerifyFullSslMode: boolean;
  host: string | null;
  isDefaultLocal: boolean;
  isDirectSupabaseHost: boolean;
  isLoopbackHost: boolean;
  isProtectedDeployment: boolean;
  source: PayloadDatabaseSource;
  hasVerifiedCa: boolean;
  loginRole: string | null;
}): PayloadDatabaseConfigIssue | null {
  if (!input.isProtectedDeployment) {
    return null;
  }

  if (input.hasMigrationCredential) {
    return {
      code: "migration-credential-in-runtime",
      message: `${PAYLOAD_MIGRATION_DATABASE_ENV_KEY} is set on this protected deployment. Only the release job's CMS migration step may hold the migration connection; remove it from the application environment before opening Web Studio.`,
    };
  }

  if (input.isDefaultLocal) {
    return {
      code: "missing-protected-database-url",
      message:
        "Payload database configuration is missing for this protected deployment. Set PAYLOAD_DATABASE_URI on the admin Vercel project to the cms_runtime Supavisor session pooler Postgres URL before opening Web Studio.",
    };
  }

  if (!input.host) {
    return {
      code: "invalid-protected-database-url",
      message: `Payload database configuration from ${input.source} is not a valid Postgres URL. Replace it with the Supavisor session pooler Postgres URL before opening Web Studio.`,
    };
  }

  // node-postgres follows the query's host and user over the URL's own, so
  // the role and host checks below hold only for a URL without them.
  if (input.hasRoutingOverride) {
    return {
      code: "database-url-routing-override",
      message: `Payload database configuration from ${input.source} sets the host, port, database or user in its query, which would replace the ones the URL names. Remove those query parameters from the ${PAYLOAD_RUNTIME_DATABASE_ROLE} Supavisor session pooler URL before opening Web Studio.`,
    };
  }

  if (input.loginRole !== PAYLOAD_RUNTIME_DATABASE_ROLE) {
    return {
      code: "non-runtime-database-role",
      message: `Payload must connect as ${PAYLOAD_RUNTIME_DATABASE_ROLE} in this protected deployment. Set PAYLOAD_DATABASE_URI to the ${PAYLOAD_RUNTIME_DATABASE_ROLE} Supavisor session pooler URL (user ${PAYLOAD_RUNTIME_DATABASE_ROLE}.<project-ref>) before opening Web Studio.`,
    };
  }

  if (input.isDirectSupabaseHost) {
    return {
      code: "direct-supabase-host",
      message: `Payload database configuration points at Supabase direct database host ${input.host}. Vercel cannot reliably resolve or reach that IPv6-only host; set PAYLOAD_DATABASE_URI to the Supavisor session pooler Postgres URL before opening Web Studio.`,
    };
  }

  if (
    !input.isLoopbackHost &&
    !(input.hasSingleVerifyFullSslMode && input.hasVerifiedCa)
  ) {
    return {
      code: "supavisor-ssl-mode",
      message:
        "Payload database configuration targets a non-loopback host on a protected deployment. Use exactly one sslmode=verify-full with PAYLOAD_DATABASE_SSL_CA from Supabase Database settings for server verification.",
    };
  }

  return null;
}

function getPayloadDatabaseConfigurationWarning(input: {
  isDefaultLocal: boolean;
  isDirectSupabaseHost: boolean;
  issue: PayloadDatabaseConfigIssue | null;
  nodeEnv: string | undefined;
}) {
  if (input.issue) {
    return `[payload] ${input.issue.message}`;
  }

  if (input.isDefaultLocal && input.nodeEnv === "development") {
    return "[payload] No PAYLOAD_DATABASE_URI found; using default local Postgres at 127.0.0.1:54322. Web Studio needs a reachable DB (supabase start, or set PAYLOAD_DATABASE_URI).";
  }

  if (input.isDirectSupabaseHost) {
    return "[payload] Payload is configured with a Supabase direct database host. IPv4-only hosts such as Vercel should use the Supavisor session pooler URL in PAYLOAD_DATABASE_URI.";
  }

  return null;
}

export function resolvePayloadDatabaseConfig(
  env: PayloadDatabaseEnv = process.env,
): PayloadDatabaseConfig {
  const selectedEnv = firstNonEmptyEnv(env);

  const connectionString =
    selectedEnv?.value ?? DEFAULT_LOCAL_PAYLOAD_DATABASE_URL;

  const source = selectedEnv?.key ?? "default-local";
  const host = getConnectionHost(connectionString);
  const sslModes = getConnectionSslModes(connectionString);
  const sslMode = sslModes.length === 1 ? (sslModes[0] ?? null) : null;

  const hasSingleVerifyFullSslMode =
    sslModes.length === 1 && sslModes[0] === "verify-full";

  const isDefaultLocal = !selectedEnv;
  const isDirectSupabaseHost = isDirectSupabaseDatabaseHost(host);
  const isLoopbackHost = isLoopbackDatabaseUrl(connectionString);
  const protectedDeployment = isProtectedPayloadDeployment(env);
  const isSupavisorPoolerDatabaseHost = isSupavisorPoolerHost(host);
  const isVercelRuntime = isVercelPayloadRuntime(env);
  const loginRole = getConnectionLoginRole(connectionString);

  const issue = getPayloadDatabaseConfigurationIssue({
    hasMigrationCredential: Boolean(
      env[PAYLOAD_MIGRATION_DATABASE_ENV_KEY]?.trim(),
    ),
    hasRoutingOverride: hasRoutingOverride(connectionString),
    hasSingleVerifyFullSslMode,
    host,
    isDefaultLocal,
    isDirectSupabaseHost,
    isLoopbackHost,
    isProtectedDeployment: protectedDeployment,
    source,
    hasVerifiedCa: Boolean(env.PAYLOAD_DATABASE_SSL_CA?.trim()),
    loginRole,
  });

  const pool = resolvePayloadDatabasePoolOptions({
    connectionString,
    env,
    isProtectedDeployment: protectedDeployment,
    isVercelRuntime,
  });

  const warning = combineWarnings(
    getPayloadDatabaseConfigurationWarning({
      isDefaultLocal,
      isDirectSupabaseHost,
      issue,
      nodeEnv: env.NODE_ENV,
    }),
    getPayloadDatabasePoolWarning({
      configuredPoolMax: env.PAYLOAD_DATABASE_POOL_MAX,
    }),
  );

  return {
    connectionString,
    disableCreateDatabase: true,
    host,
    isDefaultLocal,
    isDirectSupabaseHost,
    isProtectedDeployment: protectedDeployment,
    isSupavisorPoolerHost: isSupavisorPoolerDatabaseHost,
    isVercelRuntime,
    issue,
    loginRole,
    pool,
    sslMode,
    source,
    warning,
  };
}

export function assertPayloadDatabaseConfiguration(
  config = resolvePayloadDatabaseConfig(),
) {
  if (config.issue) {
    throw new PayloadDatabaseConfigurationError(config.issue);
  }

  return config;
}
