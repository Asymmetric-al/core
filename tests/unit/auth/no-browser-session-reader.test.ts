import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * AL-2671 N6 PR 1, invariant 3 and ruling Q1: no page script reads a
 * session, a token or a profile through the provider. The only browser
 * clients left are the two screens that write a PKCE verifier and the four
 * unused modules plus the public map's collection that pull request 3 and
 * WP7 retire.
 */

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
