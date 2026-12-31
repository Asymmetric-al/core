import { describe, expect, it } from "vitest";

import { isCoreName } from "../../../packages/auth/core-names";
import {
  donorAccountAddress,
  donorAccountOrigin,
  isDonorAccountZoneSet,
} from "../../../packages/auth/donor-account-zone";

const LIVE = { DONOR_ACCOUNT_ZONE: "donor.asymmetric.al" };
const LOCAL = { DONOR_ACCOUNT_ZONE: "account.localhost:3000" };

describe("the donor account zone", () => {
  it.each([
    ["donor.asymmetric.al", true],
    ["Donor.Asymmetric.AL.", true],
    [" development-donor.asymmetric.al ", true],
    ["donor.asymmetrical.org", true],
    ["account.localhost", true],
    ["account.localhost:3000", true],
    [undefined, false],
    ["", false],
    ["   ", false],
    ["asymmetric.al", false],
    ["asymmetrical.org", false],
    ["localhost", false],
    ["localhost:3000", false],
    ["127.0.0.1", false],
    ["donor.example.org", false],
    ["donor.asymmetric.al.example.org", false],
    ["notasymmetric.al", false],
    ["https://donor.asymmetric.al", false],
    ["donor.asymmetric.al/path", false],
    ["donor.asymmetric.al:8443", false],
    ["*.donor.asymmetric.al", false],
    [".donor.asymmetric.al", false],
    ["donor..asymmetric.al", false],
  ])("%s is a zone: %s", (value, expected) => {
    expect(isDonorAccountZoneSet({ DONOR_ACCOUNT_ZONE: value })).toBe(expected);
  });
});

describe("the organization's label in a host", () => {
  it.each([
    ["give-hope-demo.donor.asymmetric.al", "give-hope-demo"],
    ["GIVE-Hope-Demo.Donor.Asymmetric.AL.", "give-hope-demo"],
    ["give-hope-demo.donor.asymmetric.al:443", "give-hope-demo"],
    ["a.donor.asymmetric.al", "a"],
  ])("%s names %s", (host, label) => {
    expect(donorAccountAddress(host, LIVE)).toEqual({ kind: "label", label });
  });

  it.each([
    "a.b.donor.asymmetric.al",
    "www.give-hope-demo.donor.asymmetric.al",
    "-a.donor.asymmetric.al",
    "a-.donor.asymmetric.al",
    `${"a".repeat(64)}.donor.asymmetric.al`,
  ])("%s is under the zone and names nobody", (host) => {
    expect(donorAccountAddress(host, LIVE).kind).toBe("invalid");
  });

  it.each([
    "donor.asymmetric.al",
    "admin.asymmetric.al",
    "development-donor.asymmetric.al",
    "give-hope-demo.xdonor.asymmetric.al",
    "give-hope-demo.donor.asymmetric.al.example.org",
    "www.hope-mission.org",
    "localhost:3000",
    ".donor.asymmetric.al",
    "a_b.donor.asymmetric.al",
    "",
  ])("%s is outside the zone", (host) => {
    expect(donorAccountAddress(host, LIVE)).toEqual({ kind: "outside" });
  });

  it("names nobody and refuses nobody while no zone is set", () => {
    for (const host of [
      "give-hope-demo.donor.asymmetric.al",
      "a.b.donor.asymmetric.al",
      "donor.asymmetric.al",
    ]) {
      expect(donorAccountAddress(host, {})).toEqual({ kind: "outside" });
    }
  });

  it("leaves a host Core cannot read outside Core's names as well", () => {
    for (const host of [".donor.asymmetric.al", "a_b.donor.asymmetric.al"]) {
      expect(isCoreName(host, LIVE)).toBe(false);
    }
  });

  it("matches a local host on any port", () => {
    expect(
      donorAccountAddress("give-hope-demo.account.localhost:25160", LOCAL),
    ).toEqual({ kind: "label", label: "give-hope-demo" });
  });
});

describe("the origin of an organization's donor account", () => {
  it("is https on Core's names and http with the port on a local name", () => {
    expect(donorAccountOrigin("give-hope-demo", LIVE)).toBe(
      "https://give-hope-demo.donor.asymmetric.al",
    );
    expect(donorAccountOrigin("give-hope-demo", LOCAL)).toBe(
      "http://give-hope-demo.account.localhost:3000",
    );
    expect(
      donorAccountOrigin("give-hope-demo", {
        DONOR_ACCOUNT_ZONE: "account.localhost",
      }),
    ).toBe("http://give-hope-demo.account.localhost");
  });

  it.each(["", "a.b", "A", "a/b", "a@b", "-a", "a:1"])(
    "refuses the label %j",
    (label) => {
      expect(donorAccountOrigin(label, LIVE)).toBeNull();
    },
  );

  it("is nowhere while no zone is set", () => {
    expect(donorAccountOrigin("give-hope-demo", {})).toBeNull();
  });
});

describe("isCoreName with a donor account zone", () => {
  it("is true strictly under a local zone and nowhere else on localhost", () => {
    expect(isCoreName("give-hope-demo.account.localhost:3000", LOCAL)).toBe(
      true,
    );
    expect(isCoreName("a.b.account.localhost:3000", LOCAL)).toBe(true);
    expect(isCoreName("account.localhost:3000", LOCAL)).toBe(false);
    expect(isCoreName("home-a.localhost:3000", LOCAL)).toBe(false);
    expect(isCoreName("xaccount.localhost:3000", LOCAL)).toBe(false);
  });

  it("does not change while the zone is unset or not a zone", () => {
    expect(isCoreName("give-hope-demo.account.localhost:3000", {})).toBe(false);
    expect(
      isCoreName("give.example.org", { DONOR_ACCOUNT_ZONE: "example.org" }),
    ).toBe(false);
  });
});
