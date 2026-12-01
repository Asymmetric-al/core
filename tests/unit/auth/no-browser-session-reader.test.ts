import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");

const sources = execFileSync(
  "git",
  ["ls-files", "--", "apps", "packages", ":!**/*.test.*", ":!**/tests/**"],
  { cwd: ROOT, encoding: "utf8" },
)
  .split("\n")
  .filter(
    (file) => /\.(ts|tsx)$/.test(file) && existsSync(path.join(ROOT, file)),
  );

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const isClientModule = (text: string) => /^\s*["']use client["']/.test(text);

const PROVIDER_SESSION_CALL =
  /\.auth\s*\.\s*(getSession|getUser|getClaims|onAuthStateChange|signOut|refreshSession|setSession|exchangeCodeForSession|updateUser|mfa)\b|\.storage\s*\.\s*from\(/;

describe("AL-2671 N6 PR 1, invariant 3: no page script holds a session", () => {
  it("no client module calls the provider for a session, a token, a sign-out, a second factor or Storage", () => {
    const offenders = sources.filter((file) => {
      const text = read(file);
      return isClientModule(text) && PROVIDER_SESSION_CALL.test(text);
    });
    expect(offenders).toEqual([]);
  });

  it("only the PKCE screens and the modules pull request 3 and WP7 retire import the browser's data client", () => {
    const importers = sources.filter((file) =>
      /from\s+["'](?:@asym\/database\/supabase|@asym\/database\/supabase\/client|\.\.\/supabase\/client|\.\/supabase\/client)["']/.test(
        read(file),
      ),
    );
    expect(importers.sort()).toEqual(
      [
        "packages/database/collections/supabase-collection.ts",
        "packages/lib/assets.ts",
        "packages/lib/hooks/use-donor-record.ts",
        "packages/ui/components/auth/ForgotPasswordScreen.tsx",
        "packages/ui/components/auth/RegisterScreen.tsx",
        "packages/ui/components/shadcn/data-table/hooks/use-data-table-mutation.ts",
        "packages/ui/components/shadcn/data-table/hooks/use-supabase-realtime.ts",
      ].sort(),
    );
  });

  it("the admin app's token-attaching fetch is gone, and the data-boundary check admits no app file to the browser client", () => {
    expect(
      existsSync(path.join(ROOT, "apps/admin/lib/authenticated-fetch.ts")),
    ).toBe(false);
    const check = read("scripts/verify/data-boundary-check.mjs");
    const allowlist =
      /appBrowserSupabaseImportAllowlist = new Set\(\[([\s\S]*?)\]\)/.exec(
        check,
      );
    expect(allowlist?.[1]?.trim()).toBe("");
  });

  it("fix round 1, R7(d): no module a client module reaches by relative or @/ import, static or dynamic, calls the provider for a session or sends a bearer, and a directive after leading comments counts, untracked files included (addendum 1, A8(d): the apps' @/ aliases are followed)", () => {
    const all = execFileSync(
      "git",
      [
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        "apps",
        "packages",
        ":!**/*.test.*",
        ":!**/tests/**",
      ],
      { cwd: ROOT, encoding: "utf8" },
    )
      .split("\n")
      .filter(
        (file) => /\.(ts|tsx)$/.test(file) && existsSync(path.join(ROOT, file)),
      );
    const known = new Set(all);
    const directive =
      /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use client["']/;
    const relative =
      /(?:from\s+|import\s*\(\s*)["']((?:\.{1,2}|@)\/[^"']+)["']/g;
    const aliasRoot = (from: string) => {
      const app = /^apps\/([^/]+)\//.exec(from)?.[1];
      if (!app) return null;
      return app === "factory-console" ? `apps/${app}/src` : `apps/${app}`;
    };
    const resolve = (from: string, specifier: string) => {
      const root = specifier.startsWith("@/") ? aliasRoot(from) : null;
      if (specifier.startsWith("@/") && !root) return undefined;
      const base = root
        ? path.posix.join(root, specifier.slice(2))
        : path.posix.join(path.posix.dirname(from), specifier);
      return [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}/index.ts`,
        `${base}/index.tsx`,
      ].find((candidate) => known.has(candidate));
    };
    const reached = new Set(all.filter((file) => directive.test(read(file))));
    const queue = [...reached];
    while (queue.length > 0) {
      const file = queue.pop()!;
      const code = read(file).replace(/(?:import|export)\s+type\s[^;]*;/g, "");
      for (const match of code.matchAll(relative)) {
        const target = resolve(file, match[1]!);
        if (target && !reached.has(target)) {
          reached.add(target);
          queue.push(target);
        }
      }
    }
    const bearer =
      /authorization["']?\s*[:,]\s*(?:`Bearer\s|["']Bearer\s*["']?\s*\+)/i;
    const offenders = [...reached].filter((file) => {
      const text = read(file);
      return PROVIDER_SESSION_CALL.test(text) || bearer.test(text);
    });
    expect(reached.size).toBeGreaterThan(
      sources.filter((file) => isClientModule(read(file))).length,
    );
    expect(offenders.sort()).toEqual([]);
  });

  it("no page sends an Authorization header with a session token to its own API", () => {
    const offenders = sources.filter((file) => {
      const text = read(file);
      return (
        isClientModule(text) &&
        /Authorization["']?\s*:\s*`Bearer \$\{/.test(text)
      );
    });
    expect(offenders).toEqual([]);
  });
});
