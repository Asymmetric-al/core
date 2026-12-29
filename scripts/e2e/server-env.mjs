import {
  loopbackDatabaseUrl,
  loopbackHttpUrl,
} from "../cms/lib/local-data.mjs";

const RUNTIME_NAMES = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LANGUAGE",
  "TZ",
  "TERM",
  "COLORTERM",
  "FORCE_COLOR",
  "NO_COLOR",
  "CI",
  "NODE_ENV",
  "NODE_OPTIONS",
  "NODE_EXTRA_CA_CERTS",
  "NEXT_TELEMETRY_DISABLED",
  "BUN_INSTALL",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "USERPROFILE",
  "USERNAME",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
]);

const RUNTIME_PREFIXES = ["LC_", "XDG_"];

const APP_SETTING_NAMES = new Set([
  "SKIP_ENV_VALIDATION",
  "ASYM_USE_CI_ENV_DEFAULTS",
  "ASYM_E2E_AUTH_SURFACE",
  "E2E_AUTH_BYPASS",
  "E2E_AUTH_TENANT_ID",
  "E2E_AUTH_SECRET",
  "E2E_AUTH_ALLOWED_SUPABASE_REFS",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_APP_URL",
  "NEXT_PUBLIC_DONOR_URL",
  "NEXT_PUBLIC_SITE_URL",
  "DONOR_APP_URL",
  "CMS_BASE_URL",
  "CMS_LOCAL_DEFAULT_TENANT_SLUG",
  "CMS_WEB_STUDIO_NATIVE_MEDIA",
  "CMS_WEB_STUDIO_NATIVE_NAVIGATION",
  "CMS_WEB_STUDIO_NATIVE_PAGES",
  "PAYLOAD_SECRET",
  "PAYLOAD_DISABLE_SCHEMA_PUSH",
  "PAYLOAD_DATABASE_POOL_MAX",
  "ALLOW_DEMO_ACCOUNTS",
  "DEMO_ONLY_LOGIN",
  "DEMO_ADMIN_EMAIL",
  "DEMO_DONOR_EMAIL",
  "DEMO_MISSIONARY_EMAIL",
  "DEMO_DELIVERY_EMAIL",
  "DEMO_MACHINERY_EMAIL",
  "DEMO_TICKETING_EMAIL",
  "DEMO_PASSWORD",
  "EVE_BASE_URL",
  "PLAYWRIGHT_BASE_URL",
  "PLAYWRIGHT_PORT",
]);

const LOCAL_STACK_KEYS = new Set([
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_SECRET_KEY",
]);

const TEST_RUN_NAMES = new Set([
  "DEBUG",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "GITHUB_ACTIONS",
  "GITHUB_STEP_SUMMARY",
  "RUNNER_TEMP",
  "PSQL_BIN",
  "PWDEBUG",
  "SKIP_E2E_AUTH",
]);

const TEST_RUN_PREFIXES = [
  "PLAYWRIGHT_",
  "E2E_",
  "AUTH_MAIL_",
  "CMS_LOCAL_",
  "GIVING_PROOF_",
  "GUEST_GIVING_",
  "MEMBER_COMMENTS_",
  "N2_ON_",
  "PUBLIC_RELEASE_",
  "STAFF_IDLE_E2E_",
];

const startsWithOneOf = (name, prefixes) =>
  prefixes.some((prefix) => name.startsWith(prefix));

const isRuntimeName = (name) => {
  const known = name.toUpperCase();

  return RUNTIME_NAMES.has(known) || startsWithOneOf(known, RUNTIME_PREFIXES);
};

const isTestRunName = (name) =>
  TEST_RUN_NAMES.has(name) || startsWithOneOf(name, TEST_RUN_PREFIXES);

const admitted = (ambient, admits) =>
  Object.fromEntries(Object.entries(ambient).filter(([name]) => admits(name)));

const withoutUnset = (env) =>
  Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== undefined),
  );

/**
 * @param {string | undefined} url A Postgres address, or nothing.
 * @returns {string | undefined} The address when it is on this machine.
 */
export function localDatabase(url) {
  return loopbackDatabaseUrl(url, "") || undefined;
}

/**
 * @param {Readonly<Record<string, string | undefined>>} [ambient] The environment to read.
 * @returns {Record<string, string>} The apps' own test settings in it, and its Payload database when that is on this machine.
 */
export function appSettings(ambient = process.env) {
  return withoutUnset({
    ...admitted(ambient, (name) => APP_SETTING_NAMES.has(name)),
    PAYLOAD_DATABASE_URI: localDatabase(ambient.PAYLOAD_DATABASE_URI),
  });
}

/**
 * @param {Readonly<Record<string, string | undefined>>} [ambient] The environment to read.
 * @returns {Record<string, string>} Its Supabase keys when its Supabase is on this machine, and otherwise nothing.
 */
export function localStackKeys(ambient = process.env) {
  return loopbackHttpUrl(ambient.NEXT_PUBLIC_SUPABASE_URL, "")
    ? withoutUnset(admitted(ambient, (name) => LOCAL_STACK_KEYS.has(name)))
    : {};
}

export function localStackStorageKey(ambient = process.env) {
  return localStackKeys(ambient).SUPABASE_SERVICE_ROLE_KEY;
}

/**
 * @param {Readonly<Record<string, string | undefined>>} [values] What the server is given by name.
 * @param {Readonly<Record<string, string | undefined>>} [ambient] The environment to take the runtime's names from.
 * @returns {Record<string, string>} The whole environment of a server a script starts.
 */
export function serverEnv(values = {}, ambient = process.env) {
  return withoutUnset({ ...admitted(ambient, isRuntimeName), ...values });
}

/**
 * @param {readonly string[]} names The names to pass beside the apps' own test settings.
 * @param {Readonly<Record<string, string | undefined>>} [ambient] The environment to take them from.
 * @returns {Record<string, string>} The whole environment of an app server.
 */
export function appServerEnv(names, ambient = process.env) {
  return serverEnv(
    {
      ...appSettings(ambient),
      ...admitted(ambient, (name) => names.includes(name)),
    },
    ambient,
  );
}

/**
 * Only the server needs a non-listening address to prevent Payload's local
 * fallback. Playwright uses the presence of a database to select CMS cases.
 * @param {Readonly<Record<string, string>>} env The selected fixture settings.
 * @returns {Record<string, string>} The settings to pass to the app.
 */
export function stubAppEnv(env) {
  return {
    ...env,
    PAYLOAD_DATABASE_URI:
      env.PAYLOAD_DATABASE_URI || "postgresql://127.0.0.1:1/staff_idle_fixture",
  };
}

/**
 * @param {Readonly<Record<string, string | undefined>>} [values] What the run is given by name.
 * @param {Readonly<Record<string, string | undefined>>} [ambient] The environment to take the run's settings from.
 * @returns {Record<string, string>} The whole environment of a Playwright process a runner starts.
 */
export function testRunEnv(values = {}, ambient = process.env) {
  return serverEnv(
    { ...appSettings(ambient), ...admitted(ambient, isTestRunName), ...values },
    ambient,
  );
}

/**
 * @param {Readonly<Record<string, string | undefined>>} [values] What the server is given by name.
 * @param {Readonly<Record<string, string | undefined>>} [ambient] The environment Playwright adds under the server's own.
 * @returns {Record<string, string>} A `webServer.env`: the server's environment, with every other ambient name unset.
 */
export function playwrightServerEnv(values = {}, ambient = process.env) {
  return {
    ...Object.fromEntries(
      Object.keys(ambient).map((name) => [name, undefined]),
    ),
    ...serverEnv(values, ambient),
  };
}
