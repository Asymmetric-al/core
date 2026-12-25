import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";

import { SESSION_ROOTS } from "../../../packages/auth/organization-name";

const WEBSITE_SOURCES = [
  "apps/donor/app/(public)",
  "apps/donor/app/global-not-found.tsx",
  "packages/ui/components/public",
];

const GATED = {
  "apps/donor/app/(public)/(solid)/checkout/checkout-client.tsx": [
    "/auth/claim",
    "/login?next=",
    "/donor-dashboard",
  ],
  "apps/donor/app/(public)/(solid)/checkout/checkout-restart.tsx": [
    "/donor-dashboard/pledges",
    "/login?next=",
  ],
};

function sourceFiles(directory: string): string[] {
  if (/\.(?:ts|tsx|js|jsx|mjs)$/.test(directory)) {
    return [directory];
  }

  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      return sourceFiles(full);
    }

    return /\.(?:ts|tsx|js|jsx|mjs)$/.test(entry.name) ? [full] : [];
  });
}

const roots = SESSION_ROOTS.map((root) => root.slice(1)).join("|");

const REFUSED_LITERAL = new RegExp(
  `["'\`](/(?:${roots})(?:[/?#][^"'\`\\s\${}()]*)?)(?=["'\`$])`,
  "g",
);

function refusedLiterals(source: string): string[] {
  return [...source.matchAll(REFUSED_LITERAL)].map((match) => {
    const literal = match[1];
    assert.isDefined(literal);

    return literal;
  });
}

describe("N5 part 2 invariant 4 (AL-2671): the public website carries no static link to a path an organization's name refuses", () => {
  it("the scan finds the forms a link can take", () => {
    expect(refusedLiterals('<Link href="/donor-dashboard">')).toEqual([
      "/donor-dashboard",
    ]);
    expect(refusedLiterals(`href={\`/login?next=\${next}\`}`)).toEqual([
      "/login?next=",
    ]);
    expect(refusedLiterals("{ href: '/register' }")).toEqual(["/register"]);
    expect(refusedLiterals('href="/donor-dashboard/feed#update"')).toEqual([
      "/donor-dashboard/feed#update",
    ]);
    expect(refusedLiterals('href="/where-we-work"')).toEqual([]);
    expect(refusedLiterals('href="/login-help"')).toEqual([]);
  });

  it("every website source under (public) and the chrome it renders is free of them, except the checkout's claim, sign-in and Donor Portal links, which it shows only on Core", () => {
    const found: Record<string, string[]> = {};

    for (const directory of WEBSITE_SOURCES) {
      for (const file of sourceFiles(directory)) {
        const literals = refusedLiterals(readFileSync(file, "utf-8"));

        if (literals.length > 0) {
          found[file.split(path.sep).join("/")] = literals;
        }
      }
    }

    expect(found).toEqual(GATED);
  });
});
