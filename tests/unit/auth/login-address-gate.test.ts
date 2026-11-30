import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|sql)$/;
const SKIP_DIR =
  /(^|\/)(node_modules|\.next|dist|\.turbo|coverage|\.eve|\.tmp|\.vercel)$/;
const TEST_FILE = /\.(test|spec)\.|\.d\.ts$/;
const AUTH_LINKS = "packages/api/src/auth/auth-links.ts";
const ADDRESS_CHANGE = "packages/api/src/auth/address-change.ts";
const PRODUCERS = "packages/api/src/auth/doorway-producers.ts";
const DOORWAY = "packages/api/src/auth/doorway.ts";
const LINK_ROUTES = [
  "apps/admin/app/auth/link/[selector]/route.ts",
  "apps/donor/app/auth/link/[selector]/route.ts",
  "apps/missionary/app/auth/link/[selector]/route.ts",
];

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(path.join(ROOT, dir))) {
    const relative = path.posix.join(dir, entry);
    if (SKIP_DIR.test(relative)) continue;
    const full = path.join(ROOT, relative);
    if (statSync(full).isDirectory()) sources(relative, found);
    else if (SOURCE.test(entry) && !TEST_FILE.test(entry)) found.push(relative);
  }
  return found;
}

const FILES = ["apps", "packages", "scripts", "supabase", "tooling"].flatMap(
  (dir) => sources(dir),
);
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

function argumentsAt(text: string, open: number): string {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === "(") depth += 1;
    if (text[at] === ")") depth -= 1;
    if (depth === 0) return text.slice(open + 1, at);
  }
  return text.slice(open + 1);
}

const SETS_EMAIL = /(^|[{,\s])email\s*(:|,|\})/;

function addressWrites(file: string): string[] {
  const text = read(file);
  const found: string[] = [];
  const product = /^(apps|packages)\//.test(file);
  for (const match of text.matchAll(/(?<!\/api)\/admin\/users\//g)) {
    const end = text.indexOf(");", match.index);
    const call = text.slice(match.index, end < 0 ? undefined : end);
    if (product || SETS_EMAIL.test(call))
      found.push(`${file}: the provider's user endpoint at ${match.index}`);
  }
  for (const match of text.matchAll(/\b(updateUserById|updateUser)\s*\(/g)) {
    const args = argumentsAt(text, match.index! + match[0].length - 1);
    if (SETS_EMAIL.test(args))
      found.push(`${file}: ${match[1]} with an address at ${match.index}`);
  }
  for (const match of text.matchAll(
    /update\s+auth\.users\b[^;]*?\bset\b[^;]*?\bemail\s*=/gi,
  ))
    found.push(`${file}: an address written to auth.users at ${match.index}`);
  return found;
}

function importers(target: string): string[] {
  const base = target.replace(/\.tsx?$/, "");
  return FILES.filter((file) => {
    if (file === target) return false;
    for (const [, spec] of read(file).matchAll(/from\s+"([^"]+)"/g)) {
      if (!spec!.startsWith(".")) continue;
      const resolved = path.posix.normalize(
        path.posix.join(path.posix.dirname(file), spec!),
      );
      if (resolved === base) return true;
    }
    return false;
  });
}

function functionBody(text: string, name: string): string {
  const start = text.indexOf(`function ${name}(`);
  if (start < 0) return "";
  const open = text.indexOf("{", text.indexOf(")", start));
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === "{") depth += 1;
    if (text[at] === "}") depth -= 1;
    if (depth === 0) return text.slice(open, at + 1);
  }
  return "";
}

describe("AL-2671 N4 2c (ruling D3, rule 5; issue 2852's gate): one function sets a login's address, from one route", () => {
  it("makes the provider call that sets a login's address in one place, setLoginAddress in the Auth module, and nowhere else in the product, its scripts or its migrations", () => {
    const sites = FILES.flatMap(addressWrites);
    expect(sites).toHaveLength(1);
    expect(sites[0]).toMatch(
      new RegExp(`^${AUTH_LINKS}: the provider's user endpoint`),
    );
    const body = functionBody(read(AUTH_LINKS), "setLoginAddress");
    expect(body).toMatch(/\/admin\/users\//);
    expect(body).toMatch(/\bemail\b/);
  });

  it("calls setLoginAddress from the change of address alone, in one function that the address-change landing alone reaches", () => {
    const callers = FILES.filter(
      (file) => file !== AUTH_LINKS && read(file).includes("setLoginAddress"),
    );
    expect(callers).toEqual([ADDRESS_CHANGE]);
    const text = read(ADDRESS_CHANGE);
    expect(text.match(/setLoginAddress\(/g)).toHaveLength(1);
    expect(
      functionBody(text, "applyLoginAddressChange"),
      "the update is made inside the one function",
    ).toContain("setLoginAddress(");
    expect(text).not.toMatch(
      /export\s+(async\s+)?function\s+applyLoginAddressChange/,
    );
    expect(text.match(/applyLoginAddressChange\(/g)).toHaveLength(2);
  });

  it("is reached only through the doorway's link route on each surface: no other module, package export or route imports it", () => {
    expect(importers(ADDRESS_CHANGE)).toEqual([PRODUCERS]);
    expect(importers(PRODUCERS)).toEqual([DOORWAY]);
    const exported = JSON.parse(read("packages/api/package.json")) as {
      exports: Record<string, string>;
    };
    const targets = Object.values(exported.exports);
    expect(targets).not.toContain("./src/auth/address-change.ts");
    expect(targets).not.toContain("./src/auth/doorway-producers.ts");
    const doorwayUsers = FILES.filter((file) =>
      /from\s+"@asym\/api\/auth\/doorway"/.test(read(file)),
    ).sort();
    expect(doorwayUsers).toEqual([...LINK_ROUTES].sort());
  });
});
