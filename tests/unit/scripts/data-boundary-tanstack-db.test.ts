import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  collectAppSupabaseViolationsFromSource,
  collectBrowserClientViolationsFromSource,
} from "../../../scripts/verify/data-boundary-check.mjs";

const RAW_ALLOWLISTED_FILE = "apps/admin/src/cms/auth/supabase-strategy.ts";
const STRATEGY_SOURCE = "apps/admin/src/cms/auth/supabase-strategy.ts";
const FORMER_FETCH_HELPER = "apps/admin/lib/authenticated-fetch.ts";
const REGULAR_FILE = "apps/donor/app/example.tsx";
const PACKAGE_FILE = "packages/lib/browser.ts";

describe("TanStack DB browser data boundary", () => {
  it("flags raw @supabase/supabase-js imports in regular app source", () => {
    const violations = collectAppSupabaseViolationsFromSource(
      REGULAR_FILE,
      'import { createClient } from "@supabase/supabase-js";\n',
    );

    expect(violations).toEqual([
      `${REGULAR_FILE}:1:import { createClient } from "@supabase/supabase-js";`,
    ]);
  });

  it("exempts no app file from the raw-import ban, the former strategy included (D-18: WP6 part 2b drops the strategy's service-key client and its allowlist row)", () => {
    const rawImport = 'import { createClient } from "@supabase/supabase-js";\n';

    expect(
      collectAppSupabaseViolationsFromSource(RAW_ALLOWLISTED_FILE, rawImport),
    ).toHaveLength(1);
    expect(readFileSync(STRATEGY_SOURCE, "utf8")).not.toContain(
      "@supabase/supabase-js",
    );
    expect(
      collectAppSupabaseViolationsFromSource(FORMER_FETCH_HELPER, rawImport),
    ).toHaveLength(1);
  });

  it("exempts no app file from the browser-client ban, the former fetch helper included (D-18, AL-2671 N6 PR 1: authenticated-fetch.ts is deleted and no page script reads a session)", () => {
    const browserImport =
      'import { createBrowserClient } from "@asym/database/supabase";\n';

    expect(existsSync(FORMER_FETCH_HELPER)).toBe(false);
    expect(
      collectBrowserClientViolationsFromSource(
        FORMER_FETCH_HELPER,
        browserImport,
      ),
    ).toHaveLength(1);
  });

  it("passes clean app source", () => {
    const source = 'import { useCrmNamedViews } from "@asym/database/hooks";\n';

    expect(
      collectAppSupabaseViolationsFromSource(REGULAR_FILE, source),
    ).toEqual([]);
    expect(
      collectBrowserClientViolationsFromSource(REGULAR_FILE, source),
    ).toEqual([]);
  });
});

describe("no product module makes a browser database client (AL-2671 N6 part 3a)", () => {
  it("flags a module that makes a browser client from @supabase/ssr, in a package as in an app", () => {
    const source = [
      'import { createBrowserClient } from "@supabase/ssr";',
      "",
      'export const client = createBrowserClient("url", "key");',
      "",
    ].join("\n");

    expect(
      collectBrowserClientViolationsFromSource(PACKAGE_FILE, source),
    ).toEqual([
      `${PACKAGE_FILE}:1:import { createBrowserClient } from "@supabase/ssr";`,
      `${PACKAGE_FILE}:3:export const client = createBrowserClient("url", "key");`,
    ]);
    expect(
      collectBrowserClientViolationsFromSource(REGULAR_FILE, source),
    ).toHaveLength(2);
  });

  it.each(["@asym/database/supabase", "@asym/database/supabase/client"])(
    "flags an import of the former browser client module %s",
    (specifier) => {
      expect(
        collectBrowserClientViolationsFromSource(
          PACKAGE_FILE,
          `import { createClient } from "${specifier}";\n`,
        ),
      ).toEqual([
        `${PACKAGE_FILE}:1:import { createClient } from "${specifier}";`,
      ]);
    },
  );

  it("flags a value import from @supabase/ in a client module, after leading comments and across lines", () => {
    const file = "packages/ui/components/example.tsx";
    const source = [
      "// A header comment.",
      '"use client";',
      "",
      "import {",
      "  createClient,",
      '} from "@supabase/supabase-js";',
      "",
    ].join("\n");

    expect(collectBrowserClientViolationsFromSource(file, source)).toEqual([
      `${file}:4:import {`,
    ]);
  });

  it("passes a server client, a type import in a client module and the server-only client modules", () => {
    expect(
      collectBrowserClientViolationsFromSource(
        "packages/database/supabase/server.ts",
        'import { createServerClient } from "@supabase/ssr";\n',
      ),
    ).toEqual([]);
    expect(
      collectBrowserClientViolationsFromSource(
        "packages/ui/components/example.tsx",
        '"use client";\n\nimport type { User } from "@supabase/supabase-js";\n',
      ),
    ).toEqual([]);
    expect(
      collectBrowserClientViolationsFromSource(
        "packages/api/src/example.ts",
        'import { createClient } from "@asym/database/supabase/server";\nimport { getAdminClient } from "@asym/database/supabase/admin";\n',
      ),
    ).toEqual([]);
  });

  it.each([
    "packages/lib/browser.test.ts",
    "apps/admin/tests/e2e/browser.spec.ts",
    "packages/ui/__tests__/browser.tsx",
  ])("skips the test file %s", (file) => {
    expect(
      collectBrowserClientViolationsFromSource(
        file,
        'import { createBrowserClient } from "@supabase/ssr";\n',
      ),
    ).toEqual([]);
  });
});
