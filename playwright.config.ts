import path from "node:path";

import { loadEnvConfig } from "@next/env";
import { defineConfig, devices } from "@playwright/test";
import type { PlaywrightTestConfig } from "@playwright/test";

import { repositoryRoot } from "./playwright.root-dir.cjs";
import {
  appSettings,
  localStackKeys,
  playwrightServerEnv,
} from "./scripts/e2e/server-env.mjs";
import { playwrightSummaryReporters } from "./scripts/verify/failure-summary-reporter.cjs";
import { nextDevReadyURL } from "./tests/e2e/base-urls";
import {
  devServerCommand,
  getWorkerCount,
  isLocalHostname,
  normalizeLocalBaseUrl,
  reuseExistingServerFor,
  shouldReuseExistingServer,
} from "./tests/e2e/playwright-shared";

export { shouldReuseExistingServer } from "./tests/e2e/playwright-shared";

// Load root .env.local (and .env*) into process.env before the webServer env
// blocks below are computed. Without this, keys like DEMO_ADMIN_EMAIL are set
// to "" for the dev servers, which beats .env.local inside `next dev` and
// makes every demo-gated e2e test skip silently with exit 0. Shell-set vars
// always win — loadEnvConfig never overrides existing process.env keys.
// Skipped under ASYM_USE_CI_ENV_DEFAULTS (hermetic CI simulation) and under
// Vitest (unit tests import this module and must stay off live secrets).
if (process.env.ASYM_USE_CI_ENV_DEFAULTS !== "1" && !process.env.VITEST) {
  loadEnvConfig(repositoryRoot);
}

const DEFAULT_DONOR_PORT = 3005;
const DEFAULT_ADMIN_PORT = 3030;
const DEFAULT_LOCAL_HOSTNAME = "localhost";
const DEFAULT_SUPABASE_URL = "https://example.supabase.co";
const DEFAULT_SUPABASE_ANON_KEY = "example-anon-key";
const DEFAULT_E2E_AUTH_TENANT_ID = "00000000-0000-0000-0000-000000000001";

const DEFAULT_PAYLOAD_DATABASE_URI =
  "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const DEFAULT_PAYLOAD_SECRET = "playwright-secret";

const DEFAULT_PROJECT_TEST_IGNORE = Object.freeze([
  "**/missionary-account-frame.spec.ts",
  "**/upload-crop.spec.ts",
  "**/donor-giving-history.spec.ts",
  "**/mc-contributions-live-query.spec.ts",
  "**/n2-on-*.spec.ts",
  "**/public-release.spec.ts",
  "**/public-site-frames.spec.ts",
]);

const DONOR_ONLY_ADDITIONAL_TEST_IGNORE = Object.freeze([
  "**/admin-*.spec.ts",
  "**/auth-demo-admin.spec.ts",
  "**/auth-login-screen-admin.spec.ts",
  "**/auth-demo-missionary.spec.ts",
  "**/auth-login-screen-missionary.spec.ts",
  "**/boneyard-smoke.spec.ts",
  "**/cms-*.spec.ts",
  "**/cms-local-happy-path.spec.ts",
  "**/site-studio-video-tour.spec.ts",
  "**/support-hub.smoke.spec.ts",
]);

function withCiEquivalentEnvDefaults(
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  if (env.ASYM_USE_CI_ENV_DEFAULTS !== "1") {
    return { ...env };
  }

  return {
    ...env,
    SKIP_ENV_VALIDATION: env.SKIP_ENV_VALIDATION || "1",
    NEXT_PUBLIC_SUPABASE_URL:
      env.NEXT_PUBLIC_SUPABASE_URL || DEFAULT_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY:
      env.NEXT_PUBLIC_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY,
  };
}

function withPlaywrightEnvDefaults(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const nextEnv = withCiEquivalentEnvDefaults(env);

  if (nextEnv.ASYM_USE_CI_ENV_DEFAULTS === "1" && !nextEnv.E2E_AUTH_BYPASS) {
    // Must match @asym/env optionalBoolean ("true"|"false"), not "1".
    nextEnv.E2E_AUTH_BYPASS = "true";
  }

  if (nextEnv.ASYM_USE_CI_ENV_DEFAULTS === "1" && !nextEnv.E2E_AUTH_TENANT_ID) {
    nextEnv.E2E_AUTH_TENANT_ID = DEFAULT_E2E_AUTH_TENANT_ID;
  }

  return nextEnv;
}

export function resolveDonorBaseUrlEnv(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return env.PLAYWRIGHT_BASE_URL || env.QA_DONOR_BASE_URL;
}

export function resolveAdminBaseUrlEnv(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return env.PLAYWRIGHT_ADMIN_BASE_URL || env.QA_ADMIN_BASE_URL;
}

export function getDefaultProjectTestIgnore(
  includeAdminOrEnv: boolean | NodeJS.ProcessEnv = process.env,
): string[] {
  const includeAdmin =
    includeAdminOrEnv === true ||
    (includeAdminOrEnv !== false &&
      includeAdminOrEnv.PLAYWRIGHT_INCLUDE_ADMIN !== "0");

  return includeAdmin
    ? [...DEFAULT_PROJECT_TEST_IGNORE]
    : [...DEFAULT_PROJECT_TEST_IGNORE, ...DONOR_ONLY_ADDITIONAL_TEST_IGNORE];
}

interface LocalBaseUrlAndPort {
  baseURL: string;
  port: number;
}

function getLocalBaseUrlAndPort(defaultPort: number): LocalBaseUrlAndPort {
  const envBase = resolveDonorBaseUrlEnv();
  const envPort = Number(process.env.PLAYWRIGHT_PORT || defaultPort);

  if (!envBase) {
    return {
      baseURL: `http://${DEFAULT_LOCAL_HOSTNAME}:${envPort}`,
      port: envPort,
    };
  }

  try {
    const url = new URL(envBase);
    const isLocalHost = isLocalHostname(url.hostname);
    const defaultProtocolPort = url.protocol === "https:" ? 443 : 80;
    const portFromUrl = url.port ? Number(url.port) : defaultProtocolPort;

    return {
      baseURL: isLocalHost
        ? `http://${DEFAULT_LOCAL_HOSTNAME}:${portFromUrl}`
        : envBase,
      port: portFromUrl,
    };
  } catch {
    return {
      baseURL: `http://${DEFAULT_LOCAL_HOSTNAME}:${envPort}`,
      port: envPort,
    };
  }
}

const { baseURL, port } = getLocalBaseUrlAndPort(DEFAULT_DONOR_PORT);

const adminPort = Number(
  process.env.PLAYWRIGHT_ADMIN_PORT || DEFAULT_ADMIN_PORT,
);

const adminBaseURL = normalizeLocalBaseUrl(
  resolveAdminBaseUrlEnv() || `http://${DEFAULT_LOCAL_HOSTNAME}:${adminPort}`,
  adminPort,
);

const resolvedEnv = withPlaywrightEnvDefaults(process.env);

const serverSettings = {
  ...appSettings(resolvedEnv),
  ...(resolvedEnv.CMS_LOCAL_STRICT === "1" && localStackKeys(resolvedEnv)),
};

const supabaseURL =
  resolvedEnv.NEXT_PUBLIC_SUPABASE_URL || DEFAULT_SUPABASE_URL;

const supabaseAnonKey =
  resolvedEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY;

const isRemoteBaseUrl = (() => {
  const envBase = resolveDonorBaseUrlEnv();

  if (!envBase) {
    return false;
  }

  try {
    const url = new URL(envBase);

    return !isLocalHostname(url.hostname);
  } catch {
    return false;
  }
})();

const includeAdminServer =
  !isRemoteBaseUrl && process.env.PLAYWRIGHT_INCLUDE_ADMIN !== "0";

const includeDonorServer = process.env.PLAYWRIGHT_INCLUDE_DONOR !== "0";

/** First-run Turbopack compiles for donor + admin can exceed 3 minutes in CI/sandboxes. */
const PLAYWRIGHT_WEB_SERVER_TIMEOUT_MS = Number(
  process.env.PLAYWRIGHT_WEB_SERVER_TIMEOUT_MS || 600_000,
);

const donorServer = {
  command: devServerCommand("donor", port, DEFAULT_LOCAL_HOSTNAME),
  env: playwrightServerEnv({
    ...serverSettings,
    ASYM_E2E_AUTH_SURFACE: "donor",
    // Match admin Playwright server: bypass must be on in dev or middleware/RSC
    // ignore the E2E cookie even when tests run without run-with-ci-env.mjs.
    // @asym/env only accepts "true"|"false" for E2E_AUTH_BYPASS (not "1").
    E2E_AUTH_BYPASS: resolvedEnv.E2E_AUTH_BYPASS || "true",
    E2E_AUTH_TENANT_ID:
      resolvedEnv.E2E_AUTH_TENANT_ID || DEFAULT_E2E_AUTH_TENANT_ID,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: supabaseAnonKey,
    NEXT_PUBLIC_SUPABASE_URL: supabaseURL,
    DEMO_ADMIN_EMAIL: resolvedEnv.DEMO_ADMIN_EMAIL || "",
    DEMO_DONOR_EMAIL: resolvedEnv.DEMO_DONOR_EMAIL || "",
    DEMO_MISSIONARY_EMAIL: resolvedEnv.DEMO_MISSIONARY_EMAIL || "",
    DEMO_PASSWORD: resolvedEnv.DEMO_PASSWORD || "",
  }),
  url: nextDevReadyURL(baseURL),
  reuseExistingServer:
    includeDonorServer && !isRemoteBaseUrl
      ? reuseExistingServerFor({
          app: "donor",
          port,
          hostname: DEFAULT_LOCAL_HOSTNAME,
          settings: "PLAYWRIGHT_PORT, or PLAYWRIGHT_BASE_URL",
        })
      : shouldReuseExistingServer(process.env),
  timeout: PLAYWRIGHT_WEB_SERVER_TIMEOUT_MS,
} as const;

const adminServer = {
  command: devServerCommand("admin", adminPort, DEFAULT_LOCAL_HOSTNAME),
  env: playwrightServerEnv({
    ...serverSettings,
    ASYM_E2E_AUTH_SURFACE: "admin",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: supabaseAnonKey,
    NEXT_PUBLIC_SUPABASE_URL: supabaseURL,
    PAYLOAD_DATABASE_URI:
      serverSettings.PAYLOAD_DATABASE_URI || DEFAULT_PAYLOAD_DATABASE_URI,
    PAYLOAD_SECRET: resolvedEnv.PAYLOAD_SECRET || DEFAULT_PAYLOAD_SECRET,
    DEMO_ADMIN_EMAIL: resolvedEnv.DEMO_ADMIN_EMAIL || "",
    DEMO_DONOR_EMAIL: resolvedEnv.DEMO_DONOR_EMAIL || "",
    DEMO_MISSIONARY_EMAIL: resolvedEnv.DEMO_MISSIONARY_EMAIL || "",
    DEMO_PASSWORD: resolvedEnv.DEMO_PASSWORD || "",
  }),
  url: nextDevReadyURL(adminBaseURL),
  reuseExistingServer: includeAdminServer
    ? reuseExistingServerFor({
        app: "admin",
        port: Number(new URL(adminBaseURL).port) || adminPort,
        hostname: DEFAULT_LOCAL_HOSTNAME,
        settings: "PLAYWRIGHT_ADMIN_PORT and PLAYWRIGHT_ADMIN_BASE_URL",
      })
    : shouldReuseExistingServer(process.env),
  timeout: PLAYWRIGHT_WEB_SERVER_TIMEOUT_MS,
} as const;

const defaultProjectTestIgnore =
  getDefaultProjectTestIgnore(includeAdminServer);

/**
 * The missionary app, only for the strict local CMS run
 * (scripts/cms/run-local-e2e.mjs sets CMS_LOCAL_STRICT and the address),
 * whose bodyless-delete case writes there (AL-2677, fix check G6).
 */
const missionaryBaseURL = process.env.PLAYWRIGHT_MISSIONARY_BASE_URL;

const missionaryServer =
  !isRemoteBaseUrl &&
  process.env.CMS_LOCAL_STRICT === "1" &&
  missionaryBaseURL &&
  isLocalHostname(new URL(missionaryBaseURL).hostname)
    ? ({
        command: devServerCommand(
          "missionary",
          Number(new URL(missionaryBaseURL).port || 4000),
          DEFAULT_LOCAL_HOSTNAME,
        ),
        env: playwrightServerEnv({
          ...serverSettings,
          ASYM_E2E_AUTH_SURFACE: "missionary",
          NEXT_PUBLIC_SUPABASE_ANON_KEY: supabaseAnonKey,
          NEXT_PUBLIC_SUPABASE_URL: supabaseURL,
        }),
        // The public sign-in page: /api/health probes Supabase as anon,
        // which holds no SELECT on profiles on a migrated stack, and answers
        // 503 there, which Playwright never counts as ready.
        url: `${missionaryBaseURL.replace(/\/$/, "")}/login`,
        reuseExistingServer: reuseExistingServerFor({
          app: "missionary",
          port: Number(new URL(missionaryBaseURL).port || 4000),
          hostname: DEFAULT_LOCAL_HOSTNAME,
          settings: "PLAYWRIGHT_MISSIONARY_BASE_URL",
        }),
        timeout: PLAYWRIGHT_WEB_SERVER_TIMEOUT_MS,
      } as const)
    : null;

const localServers = [
  ...(includeDonorServer ? [donorServer] : []),
  ...(includeAdminServer ? [adminServer] : []),
  ...(missionaryServer ? [missionaryServer] : []),
];

function resolveWebServer() {
  if (isRemoteBaseUrl || localServers.length === 0) {
    return null;
  }

  if (localServers.length === 1 && localServers[0] === donorServer) {
    return donorServer;
  }

  return localServers;
}

const webServer = resolveWebServer();

const donorAuthState = path.join(repositoryRoot, ".auth", "donor.json");
const adminAuthState = path.join(repositoryRoot, ".auth", "admin.json");

const reportDirectory =
  process.env.PLAYWRIGHT_REPORT_DIR || "playwright-report";

const runStatusFile = path.join(
  path.dirname(reportDirectory),
  `${path.basename(reportDirectory)}-run-status.json`,
);

const config: PlaywrightTestConfig = {
  globalSetup: path.join(repositoryRoot, "tests", "e2e", "global-setup.ts"),
  testDir: "./tests/e2e",
  outputDir: process.env.PLAYWRIGHT_REPORT_DIR
    ? path.join("test-results", path.basename(reportDirectory))
    : "test-results",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: getWorkerCount(),
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [
    // Record finalization before HTML runs; its cleanup cannot remove this sibling.
    [
      path.join(repositoryRoot, "tests", "e2e", "run-progress-reporter.ts"),
      { outputFile: runStatusFile },
    ],
    ["list"],
    ...playwrightSummaryReporters(repositoryRoot).map((file): [string] => [
      file,
    ]),
    ["html", { outputFolder: reportDirectory }],
    ["json", { outputFile: path.join(reportDirectory, "results.json") }],
  ],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    navigationTimeout: 90_000,
    actionTimeout: 45_000,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      testIgnore: defaultProjectTestIgnore,
    },
    {
      name: "mobile-chrome",
      use: { ...devices["Pixel 5"] },
      testIgnore: defaultProjectTestIgnore,
    },
    {
      name: "chromium-donor",
      use: {
        ...devices["Desktop Chrome"],
        storageState: donorAuthState,
      },
      testMatch: ["**/upload-crop.spec.ts", "**/donor-giving-history.spec.ts"],
    },
    {
      name: "chromium-admin",
      use: {
        ...devices["Desktop Chrome"],
        baseURL: adminBaseURL,
        storageState: adminAuthState,
      },
      testMatch: ["**/mc-contributions-live-query.spec.ts"],
    },
  ],
};

if (webServer) {
  config.webServer = webServer;
}

export default defineConfig(config);
