import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ADDRESS_CHANGE,
  AUTH_LINKS,
  GATE_LIMIT,
  loginAddressViolations,
} from "./login-address-gate-rules";
import type { PackageInfo, Sources } from "./login-address-gate-rules";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|sql)$/;

const SKIP_DIR =
  /(^|\/)(node_modules|\.next|dist|\.turbo|coverage|\.eve|\.tmp|\.vercel|\.output)\//;

const TEST_FILE = /\.(test|spec)\.|\.d\.ts$/;
const SCOPES = ["apps", "packages", "scripts", "supabase", "tooling"];

function repositorySources(): Sources {
  const listed = spawnSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...SCOPES,
    ],
    { cwd: ROOT, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
  );

  if (listed.status !== 0) {
    throw new Error(listed.stderr);
  }

  const files = new Map<string, string>();
  const packages: PackageInfo[] = [];

  for (const file of new Set(listed.stdout.split("\0").filter(Boolean))) {
    const full = path.join(ROOT, file);

    if (SKIP_DIR.test(file) || !existsSync(full)) {
      continue;
    }

    if (/^(apps|packages|tooling)\/[^/]+\/package\.json$/.test(file)) {
      const manifest = z
        .object({
          name: z.string().optional(),
          exports: z.unknown().optional(),
        })
        .parse(JSON.parse(readFileSync(full, "utf-8")));

      if (manifest.name) {
        packages.push({
          name: manifest.name,
          dir: path.posix.dirname(file),
          exports: manifest.exports ?? null,
        });
      }

      continue;
    }

    if (SOURCE.test(file) && !TEST_FILE.test(file)) {
      files.set(file, readFileSync(full, "utf-8"));
    }
  }

  return { files, packages };
}

const repository = repositorySources();

const violationsWith = (overlay: Record<string, string>) =>
  loginAddressViolations({
    files: new Map([...repository.files, ...Object.entries(overlay)]),
    packages: repository.packages,
  });

const changeText = repository.files.get(ADDRESS_CHANGE) ?? "";
const linksText = repository.files.get(AUTH_LINKS) ?? "";
const CONFIRMATION_READ = `null,\n    null,\n    "GET",`;

function linksReading(replacement: string): string {
  assert.equal(linksText.split(CONFIRMATION_READ).length, 2);

  return linksText.replace(CONFIRMATION_READ, replacement);
}

const PASSWORD_REPLACEMENT = "password: unkeptPassword(),\n      user_metadata";

function linksReplacing(replacement: string): string {
  assert.equal(linksText.split(PASSWORD_REPLACEMENT).length, 2);

  return linksText.replace(
    PASSWORD_REPLACEMENT,
    `${replacement}\n      user_metadata`,
  );
}

const CLEARED_NAME = "avatar_url: null,";

function linksClearing(replacement: string): string {
  assert.equal(linksText.split(CLEARED_NAME).length, 2);

  return linksText.replace(CLEARED_NAME, replacement);
}

describe("AL-2671 N4 2c (ruling D3, rule 5; issue 2852's gate): one function sets a login's address, from one route", () => {
  it("finds the one provider call that sets a login's address in setLoginAddress, reached only from the address-change landing through the doorway's link routes", () => {
    expect(repository.files.has(AUTH_LINKS)).toBe(true);
    expect(repository.files.has(ADDRESS_CHANGE)).toBe(true);
    expect(loginAddressViolations(repository), GATE_LIMIT).toEqual([]);
  });
});

const BYPASSES: [string, Record<string, string>][] = [
  [
    "an address update whose argument is a variable",
    {
      "packages/api/src/auth/patch.ts":
        "export async function f(admin: any, id: string, next: string) {\n  const patch = { email: next };\n  await admin.auth.admin.updateUserById(id, patch);\n}\n",
    },
  ],
  [
    "an address update with a quoted key",
    {
      "packages/api/src/auth/quoted-key.ts":
        'export const f = (admin: any, id: string, next: string) =>\n  admin.auth.admin.updateUserById(id, { "email": next });\n',
    },
  ],
  [
    "an address update with a computed key",
    {
      "packages/api/src/auth/computed-key.ts":
        'export const f = (admin: any, id: string, next: string) =>\n  admin.auth.admin.updateUserById(id, { ["email"]: next });\n',
    },
  ],
  [
    "the address update taken as a value",
    {
      "scripts/address.mjs":
        "export async function f(admin, id, next) {\n  const { updateUserById } = admin.auth.admin;\n  await updateUserById(id, { password: next });\n}\n",
    },
  ],
  [
    "a split provider path",
    {
      "packages/api/src/auth/split-path.ts":
        'export const f = (base: string, id: string, next: string) =>\n  fetch(base + "/admin/" + "users/" + id, {\n    method: "PUT",\n    body: JSON.stringify({ email: next }),\n  });\n',
    },
  ],
  [
    "an address written with quoted identifiers",
    {
      "supabase/migrations/29990101000000_quoted.sql":
        'UPDATE "auth"."users" SET "email" = \'x@example.test\' WHERE id = \'00000000-0000-0000-0000-000000000000\';\n',
    },
  ],
  [
    "an address written to an unqualified table under a search path",
    {
      "supabase/migrations/29990101000001_unqualified.sql":
        "SET search_path = auth;\nUPDATE users SET email = 'x@example.test';\n",
    },
  ],
  [
    "an address written in the row-value form",
    {
      "supabase/migrations/29990101000002_row.sql":
        "UPDATE auth.users SET (email, updated_at) = ('x@example.test', now());\n",
    },
  ],
  [
    "an address written by an upsert",
    {
      "supabase/migrations/29990101000003_upsert.sql":
        "INSERT INTO auth.users (id, email) VALUES ('00000000-0000-0000-0000-000000000000', 'x@example.test')\n  ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;\n",
    },
  ],
  [
    "the confirmation read turned into an address update",
    {
      [AUTH_LINKS]: linksReading(
        '{ email: userId, email_confirm: true },\n    null,\n    "PUT",',
      ),
    },
  ],
  [
    "the confirmation read sent with a body",
    {
      [AUTH_LINKS]: linksReading('{ email: userId },\n    null,\n    "GET",'),
    },
  ],
  [
    "the confirmation read sent with another method",
    { [AUTH_LINKS]: linksReading('null,\n    null,\n    "PUT",') },
  ],
  [
    "the password replacement sent with an address",
    {
      [AUTH_LINKS]: linksReplacing(
        "password: unkeptPassword(),\n      email: userId,",
      ),
    },
  ],
  [
    "the password replacement turned into an address update",
    { [AUTH_LINKS]: linksReplacing("email: unkeptPassword(),") },
  ],
  [
    "the password replacement sent with a value from elsewhere",
    { [AUTH_LINKS]: linksReplacing("password: userId,") },
  ],
  [
    "the password replacement sent with a name instead of clearing it",
    { [AUTH_LINKS]: linksClearing("avatar_url: userId,") },
  ],
  [
    "the password replacement sent with another key of the login's own data",
    { [AUTH_LINKS]: linksClearing("avatar_url: null,\n        role: null,") },
  ],
  [
    "the provider's user endpoint read from another function",
    {
      [AUTH_LINKS]: `${linksText}\nexport const other = (userId: string) =>\n  callProvider(\`/admin/users/\${userId}\`, null, null, "GET");\n`,
    },
  ],
  [
    "the Auth module re-exported",
    { "packages/api/src/auth/barrel.ts": 'export * from "./auth-links";\n' },
  ],
  [
    "the Auth module through a namespace import",
    {
      "packages/api/src/auth/sneak.ts":
        'import * as links from "./auth-links";\n\nexport const go = (id: string, next: string) =>\n  (links as Record<string, (a: string, b: string) => unknown>)["setLogin" + "Address"]!(id, next);\n',
    },
  ],
  [
    "a local alias of setLoginAddress",
    {
      [ADDRESS_CHANGE]: `${changeText}\nexport function later(id: string, next: string) {\n  const fn = setLoginAddress;\n  return fn(id, next);\n}\n`,
    },
  ],
  [
    "the one function exported",
    {
      [ADDRESS_CHANGE]: `${changeText}\nexport { applyLoginAddressChange };\n`,
    },
  ],
  [
    "the address change imported with a dynamic import()",
    {
      "packages/api/src/auth/lazy.ts":
        'export const lazy = async () =>\n  (await import("./address-change")).addressChangeNewProducer;\n',
    },
  ],
  [
    "the address change imported with single quotes",
    {
      "packages/api/src/auth/single.ts":
        "import { addressChangeNewProducer } from './address-change';\n\nexport default addressChangeNewProducer;\n",
    },
  ],
  [
    "the address change imported with its extension",
    {
      "packages/api/src/auth/extension.ts":
        'import { addressChangeNewProducer } from "./address-change.ts";\n\nexport default addressChangeNewProducer;\n',
    },
  ],
  [
    "the doorway imported with a dynamic import() outside the link routes",
    {
      "apps/admin/app/api/elsewhere/route.ts":
        'export const POST = async (request: Request) =>\n  (await import("@asym/api/auth/doorway")).POST(request, {\n    params: Promise.resolve({ selector: "" }),\n  });\n',
    },
  ],
  [
    "a request body to the provider's user route given as a shorthand property",
    {
      "packages/api/src/auth/shorthand-body.ts":
        'export async function f(base: string, next: string) {\n  const body = JSON.stringify({ email: next });\n  return fetch(base + "/auth/v1/user", { method: "PUT", body });\n}\n',
    },
  ],
  [
    "a request body to the provider's user route given as a getter",
    {
      "packages/api/src/auth/getter-body.ts":
        'export const f = (base: string, next: string) =>\n  fetch(base + "/auth/v1/user", {\n    method: "PUT",\n    get body() {\n      return JSON.stringify({ email: next });\n    },\n  });\n',
    },
  ],
  [
    "a request body to the provider's user route given as a string literal",
    {
      "packages/api/src/auth/literal-body.ts":
        'export const f = (base: string) =>\n  fetch(base + "/auth/v1/user", {\n    method: "PUT",\n    body: \'{"email":"new@example.test"}\',\n  });\n',
    },
  ],
  [
    "a provider user path with no leading slash",
    {
      "packages/api/src/auth/relative-path.ts":
        'export const f = (base: string, id: string, next: string) =>\n  fetch(new URL("admin/users/" + id, base + "/auth/v1/"), {\n    method: "PUT",\n    body: JSON.stringify({ email: next }),\n  });\n',
    },
  ],
  [
    "SQL whose address follows a semicolon inside a string literal",
    {
      "supabase/migrations/29990101000004_semicolon.sql":
        "UPDATE auth.users SET raw_user_meta_data = '{\"a\":\";\"}', email = 'x@example.test';\n",
    },
  ],
  [
    "an address written by a MERGE's matched update",
    {
      "supabase/migrations/29990101000006_merge.sql":
        "MERGE INTO auth.users AS u USING (SELECT '00000000-0000-0000-0000-000000000000'::uuid AS id) AS s ON u.id = s.id WHEN MATCHED THEN UPDATE SET email = 'x@example.test';\n",
    },
  ],
  [
    "SQL whose address follows a line-comment marker inside a string literal",
    {
      "supabase/migrations/29990101000007_dashes.sql":
        "UPDATE auth.users SET raw_user_meta_data = '{\"note\":\"--\"}', email = 'x@example.test';\n",
    },
  ],
  [
    "SQL whose address sits between block-comment markers inside string literals",
    {
      "supabase/migrations/29990101000008_block.sql":
        "UPDATE auth.users SET raw_user_meta_data = '/*', email = 'x@example.test', phone = '*/';\n",
    },
  ],
  [
    "SQL whose address follows a subquery's FROM in the SET list",
    {
      "supabase/migrations/29990101000005_subquery.sql":
        "UPDATE auth.users SET updated_at = (SELECT now() FROM pg_catalog.pg_class LIMIT 1), email = 'x@example.test';\n",
    },
  ],
];

describe("AL-2671 N4 2c fix round R5: the rule-5 gate refuses each spelling the review tried", () => {
  it.each(BYPASSES)("refuses %s", (spelling, overlay) => {
    const violations = violationsWith(overlay);
    const [file] = Object.keys(overlay);
    assert.isDefined(file);
    expect(
      violations.some((violation) => violation.includes(file)),
      `${spelling}: ${JSON.stringify(violations)}`,
    ).toBe(true);
  });
});
