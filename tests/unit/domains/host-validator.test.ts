import { describe, expect, it } from "vitest";

import { EXPECTED_PROJECTS } from "../../../scripts/verify/vercel-build-controls.mjs";
import {
  EXPECTED_PROJECT_IDS,
  isBlankDomainReason,
  isReservedDomainHost,
  joinDnsTxtChunks,
  normalizeDomainHost,
  validateDomainHostForOnboarding,
} from "../../../packages/api/src/domains/host-validator";
import { parseOperationsNames } from "../../../packages/env/src/operations-names";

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
});
