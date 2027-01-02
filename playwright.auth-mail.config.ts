import { defineConfig, devices } from "@playwright/test";

import release from "./playwright.public-release.config";
import { repositoryRoot } from "./playwright.root-dir.cjs";
import { failureSummaryReporters } from "./scripts/verify/failure-summary-reporter.cjs";
import { authMailPorts } from "./scripts/e2e/auth-mail-ports.mjs";
import {
  appSettings,
  localDatabase,
  localStackKeys,
  playwrightServerEnv,
} from "./scripts/e2e/server-env.mjs";
import {
  adminServerLogFile,
  donorAccountZoneOf,
} from "./tests/e2e/helpers/auth-mail";
import {
  devServerCommand,
  reuseExistingServerFor,
} from "./tests/e2e/playwright-shared";

/**
 * Supabase Auth email journeys against a local Supabase stack and its mail
 * catcher: each spec runs once per app, on servers this config starts. The
 * same stack carries the request-scope journeys (AL-2675): real sessions
 * reading real rows through each app's tenant-scoped reads.
 *
 * Needs, all pointing at the local stack (`supabase status -o env`):
 * NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY (or
 * NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY), SUPABASE_SERVICE_ROLE_KEY and
 * E2E_AUTH_MAIL_URL (Mailpit). The specs skip without them and refuse a
 * Supabase URL that is not on this machine.
 *
 * The servers listen on 127.0.0.1 and the tests open them as localhost, so
 * the email links must come back through the local redirect allowlist. The
 * ports stay clear of the apps' everyday dev ports; override them with
 * AUTH_MAIL_DONOR_PORT, AUTH_MAIL_ADMIN_PORT and AUTH_MAIL_MISSIONARY_PORT.
 *
 * Mission Control and the missionary workspace serve every signed-in page
 * through their proxy's rewrite of the tenant address (AL-2675), and the
 * donor app rewrites a mistyped address on Core's names to its not-found
 * page (AL-2680). Bound to a loopback IP literal, Next sends that rewrite
 * out of the server and the request answers 500 (record D-19). Every app
 * binds the loopback name instead, resolved IPv4 first, so it still listens
 * on 127.0.0.1, as scripts/github/e2e-dev-server.sh starts them for CI.
 */

const SERVER_HOST = "127.0.0.1";

const SERVER_TIMEOUT_MS = Number(
  process.env.PLAYWRIGHT_WEB_SERVER_TIMEOUT_MS || 600_000,
);

const ports = authMailPorts();

const cmsSpecs = [
  "**/cms-local-happy-path.spec.ts",
  "**/cms-scope.local.spec.ts",
];

const strict = process.env.CMS_LOCAL_STRICT === "1";

const surfaces = [
  {
    app: "donor",
    port: ports.donor,
    readyPath: "/api/playwright-ready",
  },
  {
    app: "admin",
    port: ports.admin,
    readyPath: "/api/playwright-ready",
  },
  {
    app: "missionary",
    port: ports.missionary,
    readyPath: "/login",
  },
] as const;

const adminSurface = surfaces.find(({ app }) => app === "admin");

if (adminSurface === undefined) {
  throw new Error(
    "the auth-mail surfaces list no admin app to take its port from",
  );
}

const ADMIN_PORT = adminSurface.port;
const DONOR_ACCOUNT_ZONE = donorAccountZoneOf(ports.donor);
const TEE = "node scripts/e2e/tee-dev-server.mjs";

interface ServerBinding {
  hostname: string;
  env: Record<string, string>;
}

const settings = appSettings();

const serverValues = {
  ...settings,
  ...localStackKeys(),
  // Real sessions only: the e2e cookie bypass would hide auth defects.
  E2E_AUTH_BYPASS: "false",
  SKIP_ENV_VALIDATION: process.env.SKIP_ENV_VALIDATION || "1",
  // These journeys never reach the assistant runtime. A set base URL stops
  // Mission Control's dev server from building and starting it (`eve/next`).
  EVE_BASE_URL: process.env.EVE_BASE_URL || "http://127.0.0.1:9",
  OPERATIONS_NAMES: undefined,
  INNGEST_BASE_URL: `http://127.0.0.1:${process.env.AUTH_MAIL_INVITATION_PORT || 3198}`,
  INNGEST_EVENT_KEY: "local-invitation-events",
  INNGEST_DEV: "0",
  RESEND_BASE_URL: `http://localhost:${process.env.AUTH_MAIL_MAIL_PORT || 3199}`,
  RESEND_ENCRYPTION_KEY: process.env.AUTH_MAIL_RESEND_ENCRYPTION_KEY,
  SUPPORT_REQUESTS_ENABLED: "true",
  // Web Studio's Payload reads the stack's database. Without this it assumes
  // the default local port, which a stack started on other ports does not use.
  PAYLOAD_DATABASE_URI:
    settings.PAYLOAD_DATABASE_URI ||
    localDatabase(process.env.E2E_AUTH_MAIL_DB_URL),
};

/** The hostname an app's dev server binds, and the environment it starts with. */
function binding(app: string): ServerBinding {
  const inherited = process.env.NODE_OPTIONS?.trim();

  const env = {
    ...serverValues,
    NODE_OPTIONS: [inherited, "--dns-result-order=ipv4first"]
      .filter(Boolean)
      .join(" "),
  };

  if (app !== "admin") {
    return {
      hostname: "localhost",
      env: playwrightServerEnv(
        app === "donor" ? { ...env, DONOR_ACCOUNT_ZONE } : env,
      ),
    };
  }

  return {
    hostname: "localhost",
    env: playwrightServerEnv({
      ...env,
      OPERATIONS_NAMES: `localhost:${ADMIN_PORT}`,
      SUPPORT_ADDRESS_SETUP_ENABLED: "true",
      UNSCANNED_FILE_UPLOADS_ENABLED: "true",
      SUPPORT_REPLY_SENDING_ENABLED: "true",
      RESEND_API_KEY: "re_fixture_not_a_key",
      RESEND_WEBHOOK_SECRET: process.env.AUTH_MAIL_RESEND_WEBHOOK_SECRET,
      AUTH_MAIL_ADMIN_LOG_FILE: adminServerLogFile(),
    }),
  };
}

function serverCommand(app: string, port: number): string {
  const command = devServerCommand(app, port, binding(app).hostname);

  if (app !== "admin") {
    return command;
  }

  const start = `bun run --cwd apps/${app} `;

  return command.replace(start, `${TEE} ${start}`);
}

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: [
    ...cmsSpecs,
    "**/auth-password-recovery.spec.ts",
    "**/auth-sign-in-through-core.spec.ts",
    "**/auth-signup-confirmation.spec.ts",
    "**/auth-two-organizations.spec.ts",
    "**/auth-donor-account-addresses.spec.ts",
    "**/auth-donor-email-sign-in.spec.ts",
    "**/auth-separate-donor-logins.spec.ts",
    "**/auth-request-scope-reads.spec.ts",
    "**/auth-crm-reads.spec.ts",
    "**/auth-crm-lists.spec.ts",
    "**/auth-crm-relationships.spec.ts",
    "**/auth-crm-duplicates.spec.ts",
    "**/auth-member-care.spec.ts",
    "**/auth-sealed-care.spec.ts",
    "**/auth-support-address.spec.ts",
    "**/auth-support-reply.spec.ts",
    "**/auth-support-cover.spec.ts",
    "**/auth-support-request.spec.ts",
    "**/auth-support-unassigned.spec.ts",
    "**/auth-worker-record.spec.ts",
    "**/auth-accounting-doorway.spec.ts",
    "**/auth-agents-settings.spec.ts",
    "**/auth-approval-policy-settings.spec.ts",
    "**/auth-bank-evidence.spec.ts",
    "**/auth-card-fee-setting.spec.ts",
    "**/auth-field-account-checks.spec.ts",
    "**/auth-field-accounts-set-up.spec.ts",
    "**/auth-field-accounts-start.spec.ts",
    "**/auth-field-accounts-corrections.spec.ts",
    "**/auth-field-accounts-doorway.spec.ts",
    "**/auth-field-accounts-expenses.spec.ts",
    "**/auth-field-accounts-publication.spec.ts",
    "**/auth-add-partner.spec.ts",
    "**/auth-without-accounting.spec.ts",
    "**/auth-worker-not-set-up.spec.ts",
    "**/auth-members-invitations.spec.ts",
    "**/auth-named-givers.spec.ts",
    "**/auth-missionary-statement.spec.ts",
    "**/auth-sites-settings.spec.ts",
    "**/auth-private-check-in.spec.ts",
    "**/auth-resource-library.spec.ts",
    "**/auth-starting-guide.spec.ts",
    "**/auth-operator-area.spec.ts",
    "**/auth-session-cookie.spec.ts",
    "**/missionary-independent-work.spec.ts",
  ],
  globalSetup: strict ? "./scripts/cms/lib/strict-setup.mjs" : undefined,
  outputDir: "test-results/auth-mail",
  fullyParallel: false,
  forbidOnly: strict || !!process.env.CI,
  retries: 0,
  workers: 1,
  // Each journey visits four or five routes, each compiled on first visit by
  // a dev server; on a loaded machine one compile can take minutes.
  timeout: 240_000,
  expect: { timeout: 120_000 },
  reporter: [
    ["list"],
    ...(process.env.CMS_LOCAL_RESULTS
      ? ["./scripts/cms/lib/strict-reporter.mjs"].map((file): [string] => [
          file,
        ])
      : []),
    ...failureSummaryReporters(repositoryRoot).map((file): [string] => [file]),
  ],
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    navigationTimeout: 300_000,
    actionTimeout: 120_000,
  },
  projects: surfaces.map(({ app, port }) => ({
    name: `auth-mail-${app}`,
    testIgnore: app === "admin" && strict ? [] : cmsSpecs,
    use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${port}` },
  })),
  webServer: [
    ...(strict && release.webServer ? [release.webServer].flat() : []),
    ...surfaces.map(({ app, port, readyPath }) => ({
      command: serverCommand(app, port),
      url: `http://${SERVER_HOST}:${port}${readyPath}`,
      env: binding(app).env,
      reuseExistingServer: reuseExistingServerFor({
        app,
        port,
        hostname: SERVER_HOST,
        settings: `AUTH_MAIL_${app.toUpperCase()}_PORT`,
      }),
      timeout: SERVER_TIMEOUT_MS,
    })),
  ],
});
