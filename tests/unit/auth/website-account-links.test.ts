import { describe, expect, it } from "vitest";

import {
  coreDonorOrigin,
  websiteAccountHref,
} from "../../../packages/api/src/auth/website-hand-off";

const SITE = "aaaaaaaa-1111-4111-8111-111111111111";
const ORGANIZATION_NAME = "give.hope-mission.example.org";
const PRODUCTION = { NODE_ENV: "production" };

describe("N5 part 2 invariant 4 (AL-2671): Core's donor origin comes from the server's own configuration and is checked as a Core name", () => {
  it("takes NEXT_PUBLIC_DONOR_URL, then DONOR_APP_URL, then the deployment's production name, and returns only the origin", () => {
    expect(
      coreDonorOrigin({
        ...PRODUCTION,
        NEXT_PUBLIC_DONOR_URL: "https://give.asymmetric.al/some/path",
        DONOR_APP_URL: "https://other.asymmetric.al",
      }),
    ).toBe("https://give.asymmetric.al");
    expect(
      coreDonorOrigin({
        ...PRODUCTION,
        DONOR_APP_URL: "https://donor.asymmetrical.org/",
      }),
    ).toBe("https://donor.asymmetrical.org");
    expect(
      coreDonorOrigin({
        ...PRODUCTION,
        VERCEL_PROJECT_PRODUCTION_URL: "core-donor.vercel.app",
      }),
    ).toBe("https://core-donor.vercel.app");
  });

  it("in development, with nothing configured, uses the local Core name", () => {
    expect(coreDonorOrigin({ NODE_ENV: "development" })).toBe(
      "http://localhost:3000",
    );
  });

  it("with nothing configured outside development there is no origin", () => {
    expect(coreDonorOrigin(PRODUCTION)).toBeNull();
    expect(coreDonorOrigin({ NODE_ENV: "test" })).toBeNull();
  });

  it("a configured value that is not a Core name gives no origin, and never falls through to the next value", () => {
    expect(
      coreDonorOrigin({
        ...PRODUCTION,
        NEXT_PUBLIC_DONOR_URL: `https://${ORGANIZATION_NAME}`,
        DONOR_APP_URL: "https://give.asymmetric.al",
      }),
    ).toBeNull();
    expect(
      coreDonorOrigin({
        ...PRODUCTION,
        NEXT_PUBLIC_DONOR_URL: "https://give.asymmetric.al.evil.example",
      }),
    ).toBeNull();
  });

  it("refuses plain http off a development host, credentials, and values that are not an address", () => {
    for (const value of [
      "http://give.asymmetric.al",
      "https://user:pass@give.asymmetric.al",
      // oxlint-disable-next-line no-script-url -- AL-2728: coreDonorOrigin must reject the literal script URL in the donor origin setting.
      "javascript:alert(1)",
      "give.asymmetric.al",
      "not a url",
    ]) {
      expect(
        coreDonorOrigin({ ...PRODUCTION, NEXT_PUBLIC_DONOR_URL: value }),
        value,
      ).toBeNull();
    }

    expect(
      coreDonorOrigin({
        ...PRODUCTION,
        NEXT_PUBLIC_DONOR_URL: "http://localhost:3005",
      }),
    ).toBe("http://localhost:3005");
  });
});

describe("N5 part 2 invariant 4 (AL-2671): one helper builds every account link of the public website", () => {
  const env = {
    ...PRODUCTION,
    NEXT_PUBLIC_DONOR_URL: "https://give.asymmetric.al",
  };

  it("on an organization's name the link is Core's hand-off for the entry Site", () => {
    expect(
      websiteAccountHref({
        host: ORGANIZATION_NAME,
        siteId: SITE,
        to: "portal",
        env,
      }),
    ).toBe(`https://give.asymmetric.al/auth/hand-off?site=${SITE}&to=portal`);
    expect(
      websiteAccountHref({
        host: ORGANIZATION_NAME,
        siteId: SITE,
        to: "login",
        env,
      }),
    ).toBe(`https://give.asymmetric.al/auth/hand-off?site=${SITE}&to=login`);
  });

  it("adds the page's address as the return only when publicReturnUrl accepts it", () => {
    const page = `https://${ORGANIZATION_NAME}/about-us?tab=story`;
    expect(
      websiteAccountHref({
        host: ORGANIZATION_NAME,
        siteId: SITE,
        to: "login",
        returnUrl: page,
        env,
      }),
    ).toBe(
      `https://give.asymmetric.al/auth/hand-off?site=${SITE}&to=login&return=${encodeURIComponent(page)}`,
    );

    for (const refused of [
      `http://${ORGANIZATION_NAME}/workers`,
      `https://${ORGANIZATION_NAME}/login`,
      `https://${ORGANIZATION_NAME}/a#b`,
    ]) {
      expect(
        websiteAccountHref({
          host: ORGANIZATION_NAME,
          siteId: SITE,
          to: "login",
          returnUrl: refused,
          env,
        }),
        refused,
      ).toBe(`https://give.asymmetric.al/auth/hand-off?site=${SITE}&to=login`);
    }
  });

  it("names the website beside the entry Site, and never as a return address", () => {
    const link = (home: string | null) =>
      websiteAccountHref({
        host: ORGANIZATION_NAME,
        siteId: SITE,
        to: "portal",
        home,
        env,
      });

    expect(link(ORGANIZATION_NAME)).toBe(
      `https://give.asymmetric.al/auth/hand-off?site=${SITE}&to=portal&home=${ORGANIZATION_NAME}`,
    );
    expect(link(null)).toBe(
      `https://give.asymmetric.al/auth/hand-off?site=${SITE}&to=portal`,
    );
  });

  it("with no usable origin, or no entry Site, an organization's name gets no link at all", () => {
    expect(
      websiteAccountHref({
        host: ORGANIZATION_NAME,
        siteId: SITE,
        to: "portal",
        env: PRODUCTION,
      }),
    ).toBeNull();
    expect(
      websiteAccountHref({
        host: ORGANIZATION_NAME,
        siteId: SITE,
        to: "portal",
        env: {
          ...PRODUCTION,
          NEXT_PUBLIC_DONOR_URL: `https://${ORGANIZATION_NAME}`,
        },
      }),
    ).toBeNull();

    for (const siteId of [null, "", "not-a-uuid"]) {
      expect(
        websiteAccountHref({
          host: ORGANIZATION_NAME,
          siteId,
          to: "portal",
          env,
        }),
      ).toBeNull();
    }
  });

  it("on Core's own name the link stays on Core's name: a root-relative path", () => {
    expect(
      websiteAccountHref({
        host: "give.asymmetric.al",
        siteId: null,
        to: "portal",
        env,
      }),
    ).toBe("/donor-dashboard");
    expect(
      websiteAccountHref({
        host: "localhost:3005",
        siteId: SITE,
        to: "login",
        env: PRODUCTION,
      }),
    ).toBe("/login");
  });
});
