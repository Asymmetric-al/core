import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { EXPECTED_PROJECTS } from "../../../scripts/verify/vercel-build-controls.mjs";
import {
  EXPECTED_PROJECT_IDS,
  PUBLIC_SUFFIX_ONLY_HOSTS,
  RESERVED_DOMAIN_SUFFIXES,
  expectedPointingRecords,
  isBlankDomainReason,
  isReservedDomainHost,
  joinDnsTxtChunks,
  normalizeDomainHost,
  validateDomainHostForOnboarding,
} from "../../../packages/api/src/domains/host-validator";
import { parseOperationsNames } from "../../../packages/env/src/operations-names";

function extractSeededReservedHostsFromMigration(): {
  suffixes: string[];
  publicSuffixOnly: string[];
} {
  const migrationPath = path.resolve(
    process.cwd(),
    "supabase/migrations/20261201040000_n5_1_domain_onboarding_tables.sql",
  );
  const sql = readFileSync(migrationPath, "utf8");
  const blockMatch =
    /INSERT INTO private\.reserved_domain_hosts\s*\(\s*host\s*,\s*reason\s*,\s*block_descendants\s*,\s*seeded\s*\)\s*VALUES([\s\S]*?);/i.exec(
      sql,
    );
  if (!blockMatch) return { suffixes: [], publicSuffixOnly: [] };
  const suffixes: string[] = [];
  const publicSuffixOnly: string[] = [];
  for (const match of blockMatch[1]!.matchAll(
    /\(\s*'([^']+)'\s*,\s*'[^']*'\s*,\s*(true|false)\s*,\s*true\s*\)/gi,
  )) {
    if (match[2]!.toLowerCase() === "true") {
      suffixes.push(match[1]!);
    } else {
      publicSuffixOnly.push(match[1]!);
    }
  }
  return { suffixes, publicSuffixOnly };
}

function missingMigrationReservedSuffixes(
  appSuffixes: readonly string[],
  migrationHosts: readonly string[],
): string[] {
  const seeded = new Set(migrationHosts);
  return appSuffixes.filter((suffix) => !seeded.has(suffix));
}

describe("N5 PR 1 domain host, TXT, reason and reserved-host validation", () => {
  it("normalizes canonical lower-case ASCII LDH hosts with optional trailing dot and rejects malformed inputs", () => {
    expect(normalizeDomainHost("Hope-Missions.ORG.")).toEqual({
      ok: true,
      host: "hope-missions.org",
    });
    expect(normalizeDomainHost("www.hope-missions.org")).toEqual({
      ok: true,
      host: "www.hope-missions.org",
    });
    expect(normalizeDomainHost("xn--bcher-kva.org")).toEqual({
      ok: true,
      host: "xn--bcher-kva.org",
    });

    const maxLabel = "a".repeat(63);
    const maxHost = `${maxLabel}.${maxLabel}.${maxLabel}.${"a".repeat(57)}.org`;
    expect(Buffer.byteLength(maxHost, "utf8")).toBe(253);
    expect(normalizeDomainHost(maxHost)).toEqual({ ok: true, host: maxHost });

    const tooLong = `${maxLabel}.${maxLabel}.${maxLabel}.${"a".repeat(58)}.org`;
    expect(Buffer.byteLength(tooLong, "utf8")).toBe(254);

    for (const bad of [
      "",
      " ",
      "localhost",
      "singlelabel",
      ".leading.org",
      "double..dot.org",
      "-leading-dash.org",
      "trailing-dash-.org",
      `${"a".repeat(64)}.org`,
      tooLong,
      "https://hope-missions.org",
      "hope-missions.org:443",
      "hope-missions.org/path",
      "*.ministry.org",
      "127.0.0.1",
      "192.168.1.1",
      "[::1]",
      "bücher.org",
      "hope_missions.org",
      "hope-missions.123",
      "hope-missions.org..",
      " hope-missions.org",
    ]) {
      expect(normalizeDomainHost(bad).ok, bad).toBe(false);
    }
  });

  it("refuses all reserved suffixes, platform domains, and OPERATIONS_NAMES entries", () => {
    const reserved = [
      "asymmetric.al",
      "sub.asymmetric.al",
      "a.b.asymmetric.al",
      "vercel.app",
      "foo.vercel.app",
      "supabase.co",
      "x.supabase.co",
      "demo.localhost",
      "a.example",
      "sub.a.example",
      "a.invalid",
      "a.test",
      "a.local",
      "a.internal",
      "a.arpa",
      "1.0.0.127.in-addr.arpa",
    ];
    for (const host of reserved) {
      expect(isReservedDomainHost(host), host).toBe(true);
      expect(validateDomainHostForOnboarding(host).ok, host).toBe(false);
    }

    const customOpsEnv = {
      OPERATIONS_NAMES:
        "ops.asymmetric.al,admin-ops.custom-ops.org:443,localhost:3130",
    };
    const parsedOps = parseOperationsNames(customOpsEnv.OPERATIONS_NAMES);
    for (const entry of parsedOps.names) {
      const bareHost = entry.replace(/:\d+$/, "");
      if (bareHost.includes(".")) {
        expect(
          validateDomainHostForOnboarding(bareHost, customOpsEnv).ok,
          entry,
        ).toBe(false);
        expect(
          validateDomainHostForOnboarding(`sub.${bareHost}`, customOpsEnv).ok,
          `sub.${entry}`,
        ).toBe(false);
      }
    }

    const defaultOpsHosts = [
      "ops.asymmetric.al",
      "admin.asymmetric.al",
      "core-admin.vercel.app",
      "ops.localhost",
    ];
    for (const opsHost of defaultOpsHosts) {
      expect(isReservedDomainHost(opsHost), opsHost).toBe(true);
    }

    expect(
      validateDomainHostForOnboarding("hope-missions.org", customOpsEnv),
    ).toEqual({ ok: true, host: "hope-missions.org" });
  });

  it("joins RFC 1035 TXT chunks and trims only outer ASCII 0x20 and 0x09", () => {
    expect(joinDnsTxtChunks(["asym-verify=", "0".repeat(64)])).toBe(
      `asym-verify=${"0".repeat(64)}`,
    );
    expect(
      joinDnsTxtChunks([" \t asym-verify=", `${"a".repeat(64)}\t  `]),
    ).toBe(`asym-verify=${"a".repeat(64)}`);
    expect(joinDnsTxtChunks(["\u00A0asym-verify=abc\u00A0"])).toBe(
      "\u00A0asym-verify=abc\u00A0",
    );
    expect(joinDnsTxtChunks(["a ", " b"])).toBe("a  b");
  });

  it("identifies blank reasons including Unicode whitespace and format controls", () => {
    for (const blank of [
      "",
      " ",
      "\t\n\r",
      "\u00A0",
      "\u200B\uFEFF",
      " \u2060 ",
    ]) {
      expect(isBlankDomainReason(blank), JSON.stringify(blank)).toBe(true);
    }
    expect(isBlankDomainReason("Manual attachment on Vercel")).toBe(false);
    expect(isBlankDomainReason("\u200BFirst setup")).toBe(false);
  });

  it("pins EXPECTED_PROJECT_IDS to scripts/verify/vercel-build-controls.mjs EXPECTED_PROJECTS", () => {
    const fromScript = Object.fromEntries(
      EXPECTED_PROJECTS.map((project) => [project.key, project.projectId]),
    );
    expect(EXPECTED_PROJECT_IDS).toEqual(fromScript);
  });

  it("R4: keeps migration-seeded private.reserved_domain_hosts equal to RESERVED_DOMAIN_SUFFIXES (incl. asymmetrical.org) and catches drift", () => {
    expect(RESERVED_DOMAIN_SUFFIXES).toContain("asymmetrical.org");
    expect(isReservedDomainHost("asymmetrical.org")).toBe(true);
    expect(isReservedDomainHost("ops.asymmetrical.org")).toBe(true);

    const { suffixes: migrationHosts, publicSuffixOnly } =
      extractSeededReservedHostsFromMigration();
    expect(migrationHosts.length).toBeGreaterThan(0);
    expect(
      missingMigrationReservedSuffixes(
        RESERVED_DOMAIN_SUFFIXES,
        migrationHosts,
      ),
    ).toEqual([]);
    expect([...migrationHosts].sort()).toEqual(
      [...RESERVED_DOMAIN_SUFFIXES].sort(),
    );
    expect([...publicSuffixOnly].sort()).toEqual(
      [...PUBLIC_SUFFIX_ONLY_HOSTS].sort(),
    );

    expect(
      missingMigrationReservedSuffixes(
        [...RESERVED_DOMAIN_SUFFIXES, "unseeded-platform-host.net"],
        migrationHosts,
      ),
    ).toEqual(["unseeded-platform-host.net"]);
  });

  it("R8: accepts valid IDNA A-labels starting with xn-- and refuses invalid xn-- labels", () => {
    expect(normalizeDomainHost("xn--bcher-kva.org")).toEqual({
      ok: true,
      host: "xn--bcher-kva.org",
    });
    expect(normalizeDomainHost("xn--e1afmkfd.org")).toEqual({
      ok: true,
      host: "xn--e1afmkfd.org",
    });

    for (const invalidALabel of [
      "xn--.org",
      "xn---.org",
      "xn--abc-.org",
      "xn--invalid---.org",
      "xn--999999999999999999.org",
      "xn--a.org",
      "xn--ascii-only.org",
      "sub.xn---bad.org",
    ]) {
      expect(
        normalizeDomainHost(invalidALabel).ok,
        `must refuse invalid A-label ${invalidALabel}`,
      ).toBe(false);
    }
  });

  it("A9: DNS pointing instructions show full record names without guessing zone boundaries and public-suffix-only names are refused while descendants are admitted", () => {
    const multiLabelApex = expectedPointingRecords("hope.co.uk");
    expect(multiLabelApex.length).toBeGreaterThan(0);
    for (const record of multiLabelApex) {
      expect(record.name).toBe("hope.co.uk");
      expect(record.name).not.toBe("hope");
      expect(record.name).not.toBe("@");
    }
    expect(multiLabelApex.some((r) => r.type === "A")).toBe(true);

    const subRecords = expectedPointingRecords("www.hope-missions.org");
    expect(subRecords.length).toBeGreaterThan(0);
    for (const record of subRecords) {
      expect(record.name).toBe("www.hope-missions.org");
    }

    const apexRecords = expectedPointingRecords("hope-missions.org");
    expect(apexRecords).toEqual([
      expect.objectContaining({
        type: "A",
        name: "hope-missions.org",
        value: "76.76.21.21",
      }),
    ]);

    for (const suffixOnly of [
      "co.uk",
      "org.uk",
      "com.au",
      "org.au",
      "co.nz",
      "com.br",
      "co.jp",
      "co.za",
      "github.io",
      "pages.dev",
    ]) {
      expect(
        validateDomainHostForOnboarding(suffixOnly).ok,
        `public suffix only must be refused: ${suffixOnly}`,
      ).toBe(false);
    }

    for (const registrable of [
      "hope.co.uk",
      "www.hope.co.uk",
      "give.ministry.org.au",
      "mission.co.nz",
      "church.com.br",
    ]) {
      expect(
        validateDomainHostForOnboarding(registrable),
        `registrable domain under multi-label suffix must pass: ${registrable}`,
      ).toEqual({ ok: true, host: registrable });
    }
  });

  it("B6(T15): onboarding refuses hosts longer than 240 chars so _asym-verify.<host> fits 253, while general host limit stays 253", () => {
    const label60 = "a".repeat(60);
    const host240 = `${label60}.${label60}.${label60}.${"b".repeat(53)}.org`;
    const host241 = `${label60}.${label60}.${label60}.${"b".repeat(54)}.org`;
    expect(host240.length).toBe(240);
    expect(host241.length).toBe(241);

    expect(normalizeDomainHost(host241)).toEqual({ ok: true, host: host241 });
    expect(validateDomainHostForOnboarding(host240)).toEqual({
      ok: true,
      host: host240,
    });
    const over = validateDomainHostForOnboarding(host241);
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.code).toBe("INVALID_HOST");
    }
  });

  it("G1: refuses every host exempted by isLegacyPlatformHost while allowing custom 127.example.org", async () => {
    const { isLegacyPlatformHost } =
      await import("../../../packages/auth/verified-name");
    const env = {
      OPERATIONS_NAMES: "ops-custom.example.org",
      VERCEL_URL: "preview-123.custom-vercel.org",
      VERCEL_BRANCH_URL: "https://branch-456.custom-vercel.org",
      VERCEL_PROJECT_PRODUCTION_URL: "prod-core.custom-core.org",
    };

    const exemptCandidates = [
      "127.0.0.1",
      "0.0.0.0",
      "::1",
      "localhost",
      "demo.localhost",
      "asymmetric.al",
      "app.asymmetric.al",
      "asymmetrical.org",
      "app.asymmetrical.org",
      "vercel.app",
      "core.vercel.app",
      "app.test",
      "app.example",
      "app.invalid",
      "app.local",
      "app.internal",
      "in-addr.arpa",
      "ops-custom.example.org",
      "preview-123.custom-vercel.org",
      "branch-456.custom-vercel.org",
      "prod-core.custom-core.org",
    ];

    // N5 part 2: only Core's own names are Core names. The special-use
    // suffixes and foreign previews are not, and stay unclaimable.
    const NOT_CORE = new Set([
      "demo.localhost",
      "vercel.app",
      "core.vercel.app",
      "app.test",
      "app.example",
      "app.invalid",
      "app.local",
      "app.internal",
      "in-addr.arpa",
    ]);
    for (const host of exemptCandidates) {
      expect(isLegacyPlatformHost(host, env), `Core name: ${host}`).toBe(
        !NOT_CORE.has(host),
      );
      expect(
        validateDomainHostForOnboarding(host, env).ok,
        `onboarding must refuse exempt host ${host}`,
      ).toBe(false);
    }

    expect(isLegacyPlatformHost("127.example.org", env)).toBe(false);
    expect(validateDomainHostForOnboarding("127.example.org", env)).toEqual({
      ok: true,
      host: "127.example.org",
    });
  });
});
