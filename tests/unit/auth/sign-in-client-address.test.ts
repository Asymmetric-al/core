import { afterEach, describe, expect, it, vi } from "vitest";

import { signInClientAddress } from "../../../packages/api/src/auth/sign-in-answers";

const keyOf = (forwarded: string) =>
  signInClientAddress(
    new Request("http://localhost:3000/api/auth/sign-in", {
      headers: { "x-forwarded-for": forwarded },
    }),
  );

describe("one client address, one key (N4 closing round, J4)", () => {
  it.each([
    ["198.51.100.7", "198.51.100.7"],
    ["198.51.100.7:51234", "198.51.100.7"],
    [" 198.51.100.7 , 10.0.0.1", "198.51.100.7"],
    ["::ffff:198.51.100.7", "198.51.100.7"],
    ["::FFFF:198.51.100.7", "198.51.100.7"],
    ["::ffff:c633:6407", "198.51.100.7"],
    ["0:0:0:0:0:ffff:198.51.100.7", "198.51.100.7"],
    ["0:0:0:0:0:ffff:c633:6407", "198.51.100.7"],
    ["[::ffff:198.51.100.7]:443", "198.51.100.7"],
    ["2001:db8:1:2::1", "2001:db8:1:2::/64"],
    ["2001:DB8:1:2:0:0:0:1", "2001:db8:1:2::/64"],
    ["2001:0db8:0001:0002::ffff", "2001:db8:1:2::/64"],
    ["[2001:db8:1:2::1]", "2001:db8:1:2::/64"],
    ["[2001:db8:1:2::1]:443", "2001:db8:1:2::/64"],
    ["2001:db8:1:2::1%eth0", "2001:db8:1:2::/64"],
    ["[fe80::1%eth0]:8080", "fe80:0:0:0::/64"],
    ["64:ff9b::198.51.100.7", "64:ff9b:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
  ])("%s is keyed %s", (forwarded, key) => {
    expect(keyOf(forwarded)).toBe(key);
  });

  it("clients share a key only by sharing an IPv4 address or an IPv6 /64", () => {
    expect(keyOf("::ffff:c633:6407")).not.toBe(keyOf("::1"));
    expect(keyOf("::ffff:c633:6407")).not.toBe(keyOf("::ffff:c633:6408"));
    expect(keyOf("2001:db8:1:2::1")).toBe(keyOf("2001:db8:1:2:ffff::9"));
    expect(keyOf("2001:db8:1:2::1")).not.toBe(keyOf("2001:db8:1:3::1"));
  });

  it.each([
    "1:2:3:4:5:6:7::8",
    "1:2:3:4:5:6:7:8:9",
    "1:2:3:4:5:6:7",
    "1::2::3",
    "12345::1",
    "2001:db8::g",
    "[2001:db8::1",
    "1.2.3.4::1",
    "198.51.100",
    "198.51.100.256",
    "198.51.100.07",
    "::ffff:198.51.100.300",
    "unknown",
    "",
  ])("%s is not an address, so it is no key", (forwarded) => {
    expect(keyOf(forwarded)).toBeNull();
  });
});

describe("the visitor the front's stamp carried, on a dashboard (N4 1b, issue 2877 item 2)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const keyFrom = (headers: Record<string, string>) =>
    signInClientAddress(
      new Request("http://localhost:3000/api/auth/sign-in", { headers }),
    );

  it.each(["/admin", "/missionary"])(
    "on, under %s, reads the visitor the stamp carried and never x-forwarded-for, which is the front's own",
    (base) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      vi.stubEnv("CORE_APP_BASE_PATH", base);
      expect(
        keyFrom({
          "x-asym-front-visitor": "198.51.100.7",
          "x-forwarded-for": "10.0.0.1",
        }),
      ).toBe("198.51.100.7");
    },
  );

  it("on, a request that reached the dashboard directly at the operations address keeps the platform's x-forwarded-for (fix round R2; base: any request without a stamped visitor did)", () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    vi.stubEnv("OPERATIONS_NAMES", "ops.example.test");
    expect(
      keyFrom({ host: "ops.example.test", "x-forwarded-for": "198.51.100.9" }),
    ).toBe("198.51.100.9");
  });

  it.each([
    ["x-asym-front-stamp", ""],
    ["x-asym-front-origin", ""],
    ["x-asym-front-visitor", ""],
    ["x-forwarded-host", "other.example.test"],
  ])(
    "an operations host with %s=%j cannot use the direct address",
    (header, value) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
      vi.stubEnv("OPERATIONS_NAMES", "ops.example.test");
      expect(
        keyFrom({
          host: "ops.example.test",
          "x-forwarded-for": "198.51.100.9",
          [header]: value,
        }),
      ).toBeNull();
    },
  );

  it.each(["/admin", "/missionary"])(
    "on, under %s, a request with no stamped visitor that is not the operations address has no key, never the front's x-forwarded-for (fix round R2)",
    (base) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      vi.stubEnv("CORE_APP_BASE_PATH", base);
      vi.stubEnv("OPERATIONS_NAMES", "ops.example.test");
      expect(
        keyFrom({ host: "admin.internal.test", "x-forwarded-for": "10.0.0.1" }),
      ).toBeNull();
      expect(keyFrom({ "x-forwarded-for": "10.0.0.1" })).toBeNull();
    },
  );

  it.each([
    ["on, on the donor app", "1", ""],
    ["off", "", ""],
    ["off, under a base path", "0", "/admin"],
  ])(
    "%s, an x-asym-front-visitor header is ignored: the platform's x-forwarded-for decides (guard)",
    (_label, on, base) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", on);
      vi.stubEnv("CORE_APP_BASE_PATH", base);
      expect(
        keyFrom({
          "x-asym-front-visitor": "203.0.113.66",
          "x-forwarded-for": "198.51.100.9",
        }),
      ).toBe("198.51.100.9");
    },
  );
});
