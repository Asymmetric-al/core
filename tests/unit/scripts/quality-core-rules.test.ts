import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, expect, test } from "vitest";

import { ownApiWorkspaces } from "../../../tooling/eslint-config/own-api.mjs";
import { tenantNavigationScopes } from "../../../tooling/eslint-config/tenant-navigation.mjs";
import {
  lintSamples,
  policyFixture,
  removeFixture,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const api = "own-api(no-direct-call)";
const navigation = "tenant-navigation(no-prefixless-navigation)";
const cache = "tenant-navigation(no-tenantless-cache)";
const comments = "core(no-comments)";
const imports = "eslint(no-restricted-imports)";
const original = "export const value = 1;";

const idPath =
  'export const address = (organizationId: string) => "/" + organizationId + "/donors";';

const uncached =
  "export async function read(tenantId:string){return tenantId;}";

const cached =
  'export async function read(tenantId:string){\n  "use cache";\n\n  return tenantId;\n}';

const targets = Object.keys(tenantNavigationScopes);

const namedScopes = new Set([
  ...ownApiWorkspaces.linted,
  ...targets,
  "packages/env",
  "packages/email",
  "packages/config",
  "packages/eve-runtime",
  "scripts",
  "tooling/quality",
  "tooling/eslint-config",
  "tests/unit",
]);

const allowed = [
  ["packages/auth/tenant-address.ts", "buildTenantPrefix"],
  ["packages/api/src/invitations/accept.ts", "redirectPathFor"],
  ["packages/ui/components/auth/InvitationDoorway.tsx", "InvitationDoorway"],
] as const;

const publish =
  'export {fulfilSitePublish} from "@asym/api/cms/publish/fulfil";';

const cases = [
  [
    "apps/admin/features/probe-id.ts",
    "core(prefer-guid)",
    "export const id = z.uuid();",
    "export const id = z.guid();",
  ],
  [
    "packages/api/src/probe-id.ts",
    "core(prefer-guid)",
    "export const id = z.string().uuid();",
    "export const id = z.guid();",
  ],
  ...["uuidv4", "uuidv6", "uuidv7", "string().trim().uuid"].map(
    (method, index) =>
      [
        `packages/api/src/probe-id-${index}.ts`,
        "core(prefer-guid)",
        `export const id = z.${method}();`,
        "export const id = z.guid();",
      ] as const,
  ),
  ...ownApiWorkspaces.linted.flatMap((area) =>
    ["/api", "/admin/api", "/missionary/api"].map(
      (prefix, index) =>
        [
          `${area}/probe-api-${index}.ts`,
          api,
          `export const load = () => fetch("${prefix}/items");`,
          `export const load = () => ownApiFetch("${prefix}/items");`,
        ] as const,
    ),
  ),
  ...targets.flatMap(
    (area) =>
      [
        [
          `${area}/probe-concat.ts`,
          navigation,
          idPath,
          `export const address = (slug:string) => \`/\${slug}/donors\`;`,
        ],
        [
          `${area}/probe-template.ts`,
          navigation,
          `export const path = (tenantId:string) => \`/\${tenantId}/donors\`;`,
          `export const path = (tenantId:string) => \`/donors/\${tenantId}\`;`,
        ],
        [
          `${area}/probe-router.ts`,
          navigation,
          'export {useRouter} from "next/navigation";',
          'export {useTenantRouter} from "@asym/auth/tenant-navigation";',
        ],
      ] as const,
  ),
  ...targets
    .filter((area) => area !== "packages/auth" && area !== "packages/database")
    .map(
      (area) =>
        [
          `${area}/probe-cache.ts`,
          cache,
          area === "packages/api"
            ? 'export async function read(id:string){"use cache";return id;}'
            : cached,
          area === "packages/api" ? cached : uncached,
        ] as const,
    ),
  ...allowed.map(
    ([file, name]) =>
      [
        file,
        navigation,
        `export function other(tenantId:string){return \`/\${tenantId}\`;}`,
        `export function ${name}(tenantId:string){return \`/\${tenantId}\`;}`,
      ] as const,
  ),
  ...[...namedScopes, "."].map(
    (area) =>
      [
        `${area === "." ? "" : `${area}/`}probe-comment.ts`,
        comments,
        `// prose\n${original}`,
        original,
      ] as const,
  ),
  [
    "packages/api/src/allowance.ts",
    comments,
    `// one\n// two\n${original}`,
    `// one\n${original}`,
  ],
  [
    "packages/api/src/cms/public/boundary.mjs",
    imports,
    'import "payload";\nimport "../../../../../apps/admin/lib/admin-access";',
    original,
  ],
  ["apps/admin/src/cms/other-caller.ts", imports, publish, original],
  [
    "apps/admin/src/cms-ui/view.test.tsx",
    imports,
    publish,
    'export {motion} from "motion/react";',
  ],
  [
    "packages/ui/components/view.test.tsx",
    imports,
    'export {createClient} from "@supabase/supabase-js";',
    original,
  ],
  [
    "packages/ui/components/public/anonymous.tsx",
    imports,
    'export {createAnonymousClient} from "@asym/database/supabase/anonymous";',
    original,
  ],
  [
    "apps/admin/features/view.test.tsx",
    imports,
    'export {createAdminClient} from "@asym/database/supabase/admin";',
    original,
  ],
] as const;

const exemptPath = `export const address = (organizationId:string) => \`/\${organizationId}/donors\`;`;

const exceptions = [
  ["packages/api/tests/unit/probe-id.test.ts", "export const id = z.uuid();"],
  ["packages/api/src/probe-generator.ts", "export const id = fc.uuid();"],
  ["packages/api/src/probe-row.ts", "export const id = row.uuid;"],
  ["apps/admin/src/cms/publish-endpoints.ts", publish],
  ["packages/auth/tenant-navigation.tsx", exemptPath],
  ["packages/auth/tenant-server.ts", exemptPath],
  ["packages/database/document-reload.ts", exemptPath],
  [
    "apps/admin/src/cms-ui/web-studio/view.tsx",
    'import {Link} from "./routing";\n\nexport const Page=()=> <Link href="/donors" />;',
  ],
  ["apps/donor/probe.ts", exemptPath],
  [
    "packages/api/src/foreign.ts",
    'export const read = () => fetch("/api/data");',
  ],
] as const;

let directory: string;
let violations: ReturnType<typeof lintSamples>;
let clean: ReturnType<typeof lintSamples>;

beforeAll(() => {
  directory = policyFixture();
  const allowanceFile = path.join(directory, "packages/api/src/allowance.ts");
  mkdirSync(path.dirname(allowanceFile), { recursive: true });
  writeFileSync(allowanceFile, `// one\n${original}`);

  const gitArgs = [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
  ];

  execFileSync("git", ["init", "--quiet", "--initial-branch=develop"], {
    cwd: directory,
  });
  execFileSync("git", ["add", "packages/api/src/allowance.ts"], {
    cwd: directory,
  });
  execFileSync("git", [...gitArgs, "commit", "--quiet", "-m", "base"], {
    cwd: directory,
  });
  execFileSync("git", ["update-ref", "refs/remotes/origin/develop", "HEAD"], {
    cwd: directory,
  });
  const bad = new Map<string, string>(exceptions);
  const good = new Map<string, string>(exceptions);

  for (const [file, , violation, twin] of cases) {
    bad.set(file, violation);
    good.set(file, twin);
  }

  violations = lintSamples(directory, bad, 1);
  clean = lintSamples(directory, good, 0);
}, 2 * timeout);

afterAll(() => removeFixture(tmpdir(), directory));

test.each(cases)("%s enforces %s", (file, code) => {
  const hits = violations.filter(
    (row) => row.filename === file && row.code === code,
  );

  expect(hits.length).toBeGreaterThan(0);
});

test("accepts all twins, per-function allowances, excluded helpers and scoped publish exceptions", () => {
  expect(clean).toEqual([]);
});

test("charges only the new comment against the git base and both imports against the public contract", () => {
  expect(
    violations.filter(
      (row) =>
        row.filename === "packages/api/src/allowance.ts" &&
        row.code === comments &&
        row.message.includes("New or replaced comment since the base revision"),
    ),
  ).toHaveLength(1);

  const boundary = violations
    .filter(
      (row) => row.filename.endsWith("boundary.mjs") && row.code === imports,
    )
    .map((row) => [row.message, row.help].join(" "));

  expect(boundary).toEqual(
    expect.arrayContaining([
      expect.stringContaining("public-content contract"),
      expect.stringContaining("apps/admin"),
    ]),
  );
});
