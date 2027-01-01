import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const MODULE = "packages/api/src/auth/auth-links.ts";
const KEY = ["SUPABASE", "SECRET", "KEY"].join("_");
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

const SKIP_DIR =
  /(^|\/)(node_modules|\.next|dist|\.turbo|coverage|\.eve|\.output)$/;

const TEST_FILE = /\.(test|spec)\.|\.d\.ts$/;

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(path.join(ROOT, dir))) {
    const relative = path.posix.join(dir, entry);

    if (SKIP_DIR.test(relative)) {
      continue;
    }

    const full = path.join(ROOT, relative);

    if (statSync(full).isDirectory()) {
      sources(relative, found);
    } else if (SOURCE.test(entry) && !TEST_FILE.test(entry)) {
      found.push(relative);
    }
  }

  return found;
}

describe("AL-2671 N4 2a (ruling D-266-Q2): the provider's secret key is named in one module of the product, which builds no Data API client", () => {
  it("names the key in the Auth module alone across apps and packages", () => {
    const naming = [...sources("apps"), ...sources("packages")].filter((file) =>
      readFileSync(path.join(ROOT, file), "utf-8").includes(KEY),
    );

    expect(naming).toEqual([MODULE]);
  });

  it("reads the key once, and imports no Supabase client, database client or server client factory", () => {
    const text = readFileSync(path.join(ROOT, MODULE), "utf-8");
    expect(text.split(KEY)).toHaveLength(2);

    const imports = new Set(
      Array.from(text.matchAll(/from\s+"([^"]+)"/g), (m) => m[1]),
    );

    expect([...imports]).toEqual([
      "@asym/auth/login-mailbox",
      "@asym/database/supabase/config",
      "zod",
      "./unkept-password",
    ]);
    expect(text).not.toMatch(
      /createClient|createServerClient|createBrowserClient|\/rest\/v1/,
    );
  });
});
