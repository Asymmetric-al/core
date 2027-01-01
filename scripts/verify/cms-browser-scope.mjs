import { matchesGlob } from "./instant-navigation-scope.mjs";

export const CMS_BROWSER_INPUTS = Object.freeze([
  "apps/admin/src/cms/**",
  "apps/admin/src/cms-ui/**",
  "apps/admin/src/migrations/**",
  "apps/admin/src/styles/**",
  "apps/admin/app/(payload)/**",
  "apps/admin/app/(auth)/web-studio/**",
  "apps/admin/app/api/cms/**",
  "apps/admin/components/studio/back-listener.ts",
  "apps/admin/components/studio/use-back-guard.ts",
  "apps/admin/patches/**",
  "apps/admin/package.json",
  "apps/admin/payload.config.ts",
  "apps/donor/app/(public)/(solid)/[[...cmsSlug]]/**",
  "apps/donor/lib/public-release-request.ts",
  "apps/donor/lib/release-admission.ts",
  "packages/api/src/cms/**",
  "packages/api/src/donate/guest/giving-accepted.ts",
  "packages/api/src/donate/public-organization-funds.ts",
  "packages/auth/web-studio*.ts",
  "packages/database/cms-text.ts",
  "packages/database/cms-video.ts",
  "packages/lib/cms/**",
  "packages/ui/components/public/**",
  "tests/e2e/cms-*",
  "tests/e2e/base-urls.ts",
  "tests/e2e/fixtures/tenant-people.json",
  "tests/e2e/global-setup.ts",
  "tests/e2e/helpers/auth-mail.ts",
  "tests/e2e/helpers/cms-local-login.ts",
  "tests/e2e/helpers/fixture-contract.ts",
  "tests/e2e/helpers/library-folders.ts",
  "tests/e2e/helpers/menu-placements.ts",
  "tests/e2e/helpers/received-bodies.ts",
  "tests/e2e/helpers/require-value.ts",
  "tests/e2e/helpers/tenant-address.ts",
  "tests/e2e/helpers/web-studio.ts",
  "tests/e2e/helpers/web-studio-announcements.ts",
  "tests/e2e/helpers/web-studio-records.ts",
  "tests/e2e/lib/payload-db-failure.ts",
  "tests/e2e/playwright-shared.ts",
  "tests/e2e/run-progress-reporter.ts",
  "tests/fixtures/existing-page-text.ts",
  "tests/fixtures/pg-results.ts",
  "playwright.config.ts",
  "playwright.root-dir.cjs",
  "scripts/cms/**",
  "scripts/e2e/server-env.mjs",
  "scripts/github/e2e-dev-server.sh",
  "scripts/github/install-chromium.sh",
  "scripts/run-with-ci-env.mjs",
  "scripts/verify/cms-browser-scope.mjs",
  ".github/actions/setup-migration-database/**",
  ".github/workflows/ci.yml",
]);

export function needsCmsBrowserCheck(changedFiles) {
  return (
    !Array.isArray(changedFiles) ||
    changedFiles.length === 0 ||
    changedFiles.some((file) =>
      CMS_BROWSER_INPUTS.some((pattern) => matchesGlob(file, pattern)),
    )
  );
}
