import { localStackKeys, testRunEnv } from "../../e2e/server-env.mjs";
import { strictLocalE2eUrls } from "./local-data.mjs";

/**
 * @param {Readonly<Record<string, string | undefined>>} [ambient] The environment the strict local CMS run was started in.
 * @returns {Record<string, string>} The whole environment of its Playwright process.
 */
export function strictLocalE2eEnv(ambient = process.env) {
  const { admin, donor } = strictLocalE2eUrls(ambient);

  return testRunEnv(
    {
      ...localStackKeys(ambient),
      ALLOW_DEMO_ACCOUNTS: ambient.ALLOW_DEMO_ACCOUNTS || "true",
      CMS_BASE_URL: admin,
      CMS_LOCAL_STRICT: "1",
      DONOR_APP_URL: donor,
      E2E_AUTH_BYPASS: "false",
      NEXT_PUBLIC_DONOR_URL: donor,
      PLAYWRIGHT_ADMIN_BASE_URL: admin,
      PLAYWRIGHT_BASE_URL: donor,
      PLAYWRIGHT_DONOR_URL: donor,
      PLAYWRIGHT_INCLUDE_ADMIN: "1",
      PLAYWRIGHT_MISSIONARY_BASE_URL:
        ambient.PLAYWRIGHT_MISSIONARY_BASE_URL || "http://localhost:4000",
      SKIP_E2E_AUTH: "1",
    },
    ambient,
  );
}
