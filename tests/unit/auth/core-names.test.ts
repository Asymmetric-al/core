import { describe, expect, it } from "vitest";

import { isCoreName } from "../../../packages/auth/core-names";
import { isCoreSessionHost } from "../../../packages/auth/staff-session";
import { isLegacyPlatformHost } from "../../../packages/auth/verified-name";

// N5 part 2 invariant 1 (AL-2671): one rule says which names Core controls.
// "Same" means: ASCII only (any other byte is never a Core name), lower-cased
// by ASCII rules, one port and one trailing DNS dot removed, then compared
// byte for byte, as SQL `COLLATE "C"` compares.
const env: Record<string, string | undefined> = {
  OPERATIONS_NAMES: "ops-custom.example.org,ops-port.example.net:443",
  VERCEL_URL: "core-admin-git-x.vercel.app",
  VERCEL_BRANCH_URL: "https://core-admin-branch.vercel.app/path",
  VERCEL_PROJECT_PRODUCTION_URL: "core-admin.vercel.app:443",
};

const CASES: ReadonlyArray<readonly [string, boolean]> = [
  ["asymmetric.al", true],
  ["admin.asymmetric.al", true],
  ["ADMIN.Asymmetric.AL.:443", true],
  ["asymmetrical.org", true],
  ["give.asymmetrical.org", true],
  ["notasymmetric.al", false],
  ["admin.asymmetric.al.evil.example", false],
  ["ops-custom.example.org", true],
  ["ops-port.example.net", true],
  ["sub.ops-custom.example.org", false],
  ["core-admin-git-x.vercel.app", true],
  ["core-admin-branch.vercel.app", true],
  ["core-admin.vercel.app", true],
  // A foreign preview: another project's name on the same provider.
  ["someone-else.vercel.app", false],
  ["vercel.app", false],
  ["localhost", true],
  ["localhost:3000", true],
  ["LOCALHOST.:3000", true],
  ["127.0.0.1", true],
  ["127.0.0.1.", true],
  ["127.255.255.254:3001", true],
  ["0.0.0.0", true],
  ["0.0.0.0.", true],
  ["[::1]", true],
  ["[::1]:3000", true],
  ["::1", true],
  ["0:0:0:0:0:0:0:1", true],
  // Seeded organization names in development are organization names.
  ["home-a.localhost:25160", false],
  ["hope.localhost", false],
  ["app.test", false],
  ["app.example", false],
  ["app.local", false],
  ["app.internal", false],
  ["in-addr.arpa", false],
  ["127.example.org", false],
  ["127.0.0.1.example.org", false],
  ["128.0.0.1", false],
  ["", false],
  ["   ", false],
  // Unicode never matches an ASCII Core name (no folding, no IDNA).
  ["аsymmetric.al", false],
  ["admin.asymmetric.al ", false],
  ["admin.asymmetric.al​", false],
  ["user@admin.asymmetric.al", false],
  ["admin.asymmetric.al:abc", false],
];

describe("isCoreName: the one rule for names Core controls", () => {
  it.each(CASES)("%s -> %s", (host, expected) => {
    expect(isCoreName(host, env)).toBe(expected);
  });

  it("the old two predicates agree with it on every case", () => {
    const saved = { ...process.env };
    try {
      Object.assign(process.env, env);
      for (const [host, expected] of CASES) {
        expect(isLegacyPlatformHost(host, env), host).toBe(expected);
        expect(isCoreSessionHost(host), host).toBe(expected);
      }
    } finally {
      for (const key of Object.keys(env)) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });
});
