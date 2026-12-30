import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  CMS_BROWSER_INPUTS,
  needsCmsBrowserCheck,
} from "../../../scripts/verify/cms-browser-scope.mjs";
import { importClosure } from "../helpers/import-closure";

const SPECS = "tests/e2e";

const browserSpecs = readdirSync(SPECS)
  .map((name) => path.posix.join(SPECS, name))
  .filter(
    (file) =>
      file.endsWith(".spec.ts") &&
      /@cms(?![\w-])/.test(readFileSync(file, "utf-8")),
  );

describe("which pull requests run the Web Studio browser steps (AL-3618)", () => {
  it.each(["packages/database/cms-video.ts", "packages/database/cms-text.ts"])(
    "%s alone runs the CMS browser checks",
    (file) => {
      expect(needsCmsBrowserCheck([file])).toBe(true);
    },
  );

  it.each([
    "apps/admin/src/cms/page-publication.ts",
    "apps/admin/src/cms-ui/editor/deep/view.tsx",
    "apps/admin/app/(payload)/web-studio/[[...segments]]/page.tsx",
    "apps/admin/app/(auth)/web-studio/login/page.tsx",
    "apps/admin/app/api/cms/pages/route.ts",
    "apps/admin/payload.config.ts",
    "apps/admin/package.json",
    "apps/admin/src/migrations/index.ts",
    "apps/admin/components/studio/use-back-guard.ts",
    "packages/api/src/cms/pages.ts",
    "packages/api/src/donate/guest/giving-accepted.ts",
    "packages/api/src/donate/public-organization-funds.ts",
    "packages/lib/cms/blocks.ts",
    "packages/auth/web-studio-proxy.ts",
    "packages/ui/components/public/page-body.tsx",
    "apps/donor/lib/public-release-request.ts",
    "apps/donor/lib/release-admission.ts",
    "apps/donor/app/(public)/(solid)/[[...cmsSlug]]/page.tsx",
    "scripts/cms/seed-fixtures.mjs",
    "scripts/github/e2e-dev-server.sh",
    "playwright.config.ts",
    ".github/actions/setup-migration-database/action.yml",
    ".github/workflows/ci.yml",
    "scripts/verify/cms-browser-scope.mjs",
  ])("%s asks for them", (file) => {
    expect(needsCmsBrowserCheck(["docs/ci.md", file])).toBe(true);
  });

  it("leaves other changes to the push on develop", () => {
    expect(
      needsCmsBrowserCheck([
        "docs/ci.md",
        "README.md",
        ".github/workflows/ci-integration.yml",
        "apps/admin/app/(app)/settings/page.tsx",
        "apps/admin/components/studio/other.tsx",
        "apps/donor/app/(dashboard)/giving/page.tsx",
        "apps/missionary/app/page.tsx",
        "packages/api/src/crm/people.ts",
        "packages/ui/components/shadcn/button.tsx",
        "supabase/migrations/20270101000000_a.sql",
        "tests/e2e/donor-smoke.spec.ts",
        "tests/unit/cms/pages.test.ts",
      ]),
    ).toBe(false);
  });

  it("runs them when the change cannot be read or names no file", () => {
    expect([null, undefined, []].map(needsCmsBrowserCheck)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("covers every spec the two steps run and every test file those specs load", () => {
    expect(browserSpecs).toContain("tests/e2e/cms-web-studio-tenant.spec.ts");
    expect(browserSpecs).toContain("tests/e2e/cms-web-studio-native.spec.ts");

    const files = importClosure(
      [...browserSpecs, "playwright.config.ts"],
      (file) => file.startsWith("tests/") || !file.includes("/"),
    );

    expect(files).toContain("tests/e2e/fixtures/tenant-people.json");
    expect(files.filter((file) => !needsCmsBrowserCheck([file]))).toEqual([]);
  });

  it("names only paths that exist", () => {
    const base = (pattern: string) => {
      const literal = pattern.split("*")[0] ?? "";

      return pattern.includes("*")
        ? literal.slice(0, literal.lastIndexOf("/"))
        : literal;
    };

    expect(
      CMS_BROWSER_INPUTS.filter((pattern) => !existsSync(base(pattern))),
    ).toEqual([]);
  });
});
