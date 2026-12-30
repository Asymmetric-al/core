import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  BROWSER_CLIENT_LOADS,
  collectAppSupabaseViolationsFromSource,
  collectBrowserClientViolationsFromSource,
  collectTypeScriptFiles,
} from "../../../scripts/verify/data-boundary-check.mjs";

const RAW_ALLOWLISTED_FILE = "apps/admin/src/cms/auth/supabase-strategy.ts";
const STRATEGY_SOURCE = "apps/admin/src/cms/auth/supabase-strategy.ts";
const FORMER_FETCH_HELPER = "apps/admin/lib/authenticated-fetch.ts";
const REGULAR_FILE = "apps/donor/app/example.tsx";
const PACKAGE_FILE = "packages/lib/browser.ts";

describe("TanStack DB browser data boundary", () => {
  it("flags raw @supabase/supabase-js imports in regular app source", () => {
    expect(
      collectAppSupabaseViolationsFromSource(
        REGULAR_FILE,
        'import { createClient } from "@supabase/supabase-js";\n',
      ),
    ).toEqual([
      `${REGULAR_FILE}:1:import { createClient } from "@supabase/supabase-js";`,
    ]);
  });

  it("exempts no app file from the raw-import ban, the former strategy included (D-18: WP6 part 2b drops the strategy's service-key client and its allowlist row)", () => {
    const rawImport = 'import { createClient } from "@supabase/supabase-js";\n';

    expect(
      collectAppSupabaseViolationsFromSource(RAW_ALLOWLISTED_FILE, rawImport),
    ).toHaveLength(1);
    expect(readFileSync(STRATEGY_SOURCE, "utf-8")).not.toContain(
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
    "apps/admin/app/tests/page.tsx",
    "packages/ui/__tests__/browser.tsx",
  ])(
    "skips no file by its name or directory: %s is read like any other",
    (file) => {
      expect(
        collectBrowserClientViolationsFromSource(
          file,
          'import { createClient } from "@asym/database/supabase/client";\nexport const c = createBrowserClient("url", "key");\n',
        ),
      ).toHaveLength(2);
    },
  );
});

const CLIENT_MODULE = "packages/ui/components/example.tsx";
const USE_CLIENT = '"use client";\n\n';

const FOLLOWED = {
  "the anonymous server client in a client module": {
    file: CLIENT_MODULE,
    source: `${USE_CLIENT}import { createAnonymousClient } from "@asym/database/supabase/anonymous";`,
  },
  "createBrowserClient named on any line": {
    file: PACKAGE_FILE,
    source: "export const client = createBrowserClient(url, key);\n",
  },
  "the former client module, @asym/database/supabase or /client, named on any line in any quotes":
    {
      file: "apps/admin/tests/e2e/browser.spec.ts",
      source:
        "const client = await import(`@asym/database/supabase/client`);\n",
    },
  "a value import of @supabase/* in a client module, over one line or several, comments before from included":
    {
      file: CLIENT_MODULE,
      source: `${USE_CLIENT}import {\n  // one; two\n  createClient,\n} from "@supabase/supabase-js";\n`,
    },
  "a side-effect import of @supabase/* in a client module": {
    file: CLIENT_MODULE,
    source: `${USE_CLIENT}import "@supabase/ssr";\n`,
  },
  "a value re-export of @supabase/* from a client module": {
    file: CLIENT_MODULE,
    source: `${USE_CLIENT}export { createClient } from "@supabase/supabase-js";\n`,
  },
  "a dynamic import() of @supabase/* in a client module": {
    file: CLIENT_MODULE,
    source: `${USE_CLIENT}export const load = () => import("@supabase/supabase-js");\n`,
  },
  "a require() of @supabase/* in a client module": {
    file: CLIENT_MODULE,
    source: `${USE_CLIENT}const { createClient } = require("@supabase/supabase-js");\n`,
  },
};

describe("the ways of loading a database client the gate follows, as its header names them (AL-2671 N6 part 3a, fix round)", () => {
  it("names each way it follows, and each has a case here", () => {
    expect([...BROWSER_CLIENT_LOADS.followed].sort()).toEqual(
      Object.keys(FOLLOWED).sort(),
    );
  });

  it("names the ways it does not follow, the module without the directive that a client module loads first", () => {
    expect(BROWSER_CLIENT_LOADS.notFollowed[0]).toMatch(
      /^a module without "use client" that a client module loads/,
    );
    expect(BROWSER_CLIENT_LOADS.notFollowed.length).toBeGreaterThan(1);
  });

  it("does not follow a comment just before the quoted name, as it says", () => {
    expect(BROWSER_CLIENT_LOADS.notFollowed).toContain(
      'a comment just before the quoted name, as in from /* note */ "@supabase/ssr" or import(/* note */ "@supabase/ssr")',
    );

    for (const source of [
      `${USE_CLIENT}import { createClient } from /* note */ "@supabase/supabase-js";\n`,
      `${USE_CLIENT}export const load = () => import(/* note */ "@supabase/supabase-js");\n`,
    ]) {
      expect(
        collectBrowserClientViolationsFromSource(CLIENT_MODULE, source),
      ).toEqual([]);
    }
  });

  it.each(Object.entries(FOLLOWED))("refuses %s", (_way, { file, source }) => {
    expect(collectBrowserClientViolationsFromSource(file, source)).toHaveLength(
      1,
    );
  });

  it.each([
    ["the module named in backticks", "import(`@asym/database/supabase`);"],
    ["the module named in a require", 'require("@asym/database/supabase");'],
    [
      "the client module named in a comment",
      "// see @asym/database/supabase/client",
    ],
  ])(
    "refuses %s in a test file under apps, as the gate did before",
    (_case, line) => {
      expect(
        collectBrowserClientViolationsFromSource(
          "apps/donor/tests/unit/example.test.ts",
          `${line}\n`,
        ),
      ).toHaveLength(1);
    },
  );

  it.each([
    [
      "a type-only re-export",
      `${USE_CLIENT}export type { User } from "@supabase/supabase-js";\n`,
    ],
    [
      "a type-only import over several lines",
      `${USE_CLIENT}import type {\n  User,\n} from "@supabase/supabase-js";\n`,
    ],
    [
      "a value import in a module without the directive",
      'import { createServerClient } from "@supabase/ssr";\n',
    ],
    [
      "the server-only client modules",
      'import { createClient } from "@asym/database/supabase/server";\nimport { getAdminClient } from "@asym/database/supabase/admin";\n',
    ],
  ])("passes %s", (_case, source) => {
    expect(
      collectBrowserClientViolationsFromSource(CLIENT_MODULE, source),
    ).toEqual([]);
  });

  it.each([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"])(
    "reads every %s file under the scanned roots",
    (extension) => {
      const root = mkdtempSync(path.join(tmpdir(), "data-boundary-"));
      const file = path.join(root, `module${extension}`);
      writeFileSync(file, "export {};\n");
      expect(collectTypeScriptFiles(root, root)).toEqual([file]);
    },
  );
});
