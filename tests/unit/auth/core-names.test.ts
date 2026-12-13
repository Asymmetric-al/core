import { describe, expect, it } from "vitest";

import { coreHostText, isCoreName } from "../../../packages/auth/core-names";
import { isCoreSessionHost } from "../../../packages/auth/staff-session";
import { isLegacyPlatformHost } from "../../../packages/auth/verified-name";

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
  ["аsymmetric.al", false],
  ["admin.asymmetric.al ", false],
  ["admin.asymmetric.al​", false],
  ["user@admin.asymmetric.al", false],
  ["admin.asymmetric.al:abc", false],
  ["evil.example,give.asymmetric.al", false],
  ["evil.example,give.asymmetric.al:443", false],
  ["evil.example,localhost", false],
  ["evil.example/give.asymmetric.al", false],
  ["evil.example?give.asymmetric.al", false],
  ["evil.example#give.asymmetric.al", false],
  ["evil.example;give.asymmetric.al", false],
  ["evil.example:80:give.asymmetric.al", false],
  ["[evil.example]:443", false],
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
        if (saved[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = saved[key];
        }
      }
    }
  });
});

describe("AL-2671 N5 part 2 PR 2, carry item 12: a host is one name, or it is no name", () => {
  it.each([
    "evil.example,give.asymmetric.al",
    "give.asymmetric.al,evil.example",
    "evil.example/give.asymmetric.al",
    "evil.example?give.asymmetric.al",
    "evil.example#give.asymmetric.al",
    "evil.example;give.asymmetric.al",
    "evil.example:80:give.asymmetric.al",
    "[evil.example]",
    "give..asymmetric.al",
  ])("%s reads as no host", (raw) => {
    expect(coreHostText(raw)).toBe("");
  });

  it.each([
    ["give.asymmetric.al", "give.asymmetric.al"],
    ["Give.Asymmetric.AL.:443", "give.asymmetric.al"],
    ["www.hope-mission.org", "www.hope-mission.org"],
    ["localhost:3000", "localhost"],
    ["[::1]:3000", "::1"],
    ["0:0:0:0:0:0:0:1", "0:0:0:0:0:0:0:1"],
  ])("%s reads as %s", (raw, host) => {
    expect(coreHostText(raw)).toBe(host);
  });
});
