import "next/dist/server/node-environment-baseline";
import { DocumentScopeProvider } from "@asym/database/document-scope";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { renderToReadableStream } from "react-dom/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import AccountClaimPage from "../../../../apps/donor/app/auth/claim/page";
import { handOffGET } from "../../../../packages/api/src/auth/website-hand-off";

import { stubOpenGuestGiving } from "../../helpers/guest-giving-env";
import { portalRequest, USER, TENANT, ROW, SITE } from "./portal-request";

const scope = { userId: USER, tenantId: TENANT, assignmentId: ROW };
const portal = portalRequest();

async function renderClaim() {
  const errors: unknown[] = [];

  const stream = await renderToReadableStream(
    <DocumentScopeProvider scope={{ ...scope, addressPrefix: "/selected" }}>
      <AccountClaimPage />
    </DocumentScopeProvider>,
    {
      onError: (error) => {
        errors.push(error);
      },
    },
  );

  await stream.allReady;
  const markup = await new Response(stream).text();

  return { errors, markup };
}

function renderPage() {
  return portal.inPortal(renderClaim);
}

beforeEach(() => {
  stubOpenGuestGiving();
  vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
  portal.begin();

  return () => {
    vi.unstubAllEnvs();
  };
});

afterEach(portal.end);

test("directs signed-out donors to sign in with the address they gave with", async () => {
  portal.state.role = "out";
  const { errors, markup } = await renderPage();
  expect(errors).toEqual([]);
  expect(markup).toContain("email address you used to give");
  expect(markup).toContain("/login?next=%2Fauth%2Fclaim");
  expect(markup).not.toContain("Email me a link");
});

test("explains the conditional email once and how to use the link", async () => {
  portal.state.claimed = false;
  const { errors, markup } = await renderPage();
  expect(errors).toEqual([]);
  expect(markup.match(/email address/gi)).toHaveLength(1);
  expect(markup).toMatch(/If .*email address.*one-time link/);
  expect(markup).toContain("in this browser");
  expect(markup).toContain("within one hour");
  expect(markup).toContain("signed in to this account");
  expect(markup).toContain("Email me a link");
});

test("helps donors find the portal without guessing a site or offering a claim", async () => {
  portal.state.entry = false;
  const { errors, markup } = await renderPage();
  expect(errors).toEqual([]);
  expect(markup).toContain("your organization’s website");
  expect(markup).toContain("Donor Portal under Giving");
  expect(markup).toContain("ask the organization for its portal link");
  expect(markup).not.toContain("come back here");
  expect(markup).not.toContain("href=");
  expect(markup).not.toContain("Email me a link");
  expect(markup).toContain("Switch account");
  expect(portal.seen.links).not.toHaveBeenCalled();
});

test.each(["login", "site"] as const)(
  "offers another try, and neither a sign-in nor directions to a website, while the %s cannot be checked",
  async (down) => {
    portal.state.down = down;
    const { errors, markup } = await renderPage();
    expect(errors).toEqual([]);
    expect(markup).toContain("We can’t check your account right now");
    expect(markup).toMatch(/<a [^>]*href="\/auth\/claim"[^>]*>Try again</);
    expect(markup).not.toContain("/login");
    expect(markup).not.toContain("your organization’s website");
    expect(markup).not.toContain("Email me a link");
    expect(markup).not.toContain("Switch account");
    expect(portal.seen.links).not.toHaveBeenCalled();
  },
);

test("shows the scoped giving link after portal admission", async () => {
  portal.state.destination = null;
  const { errors, markup } = await renderPage();
  expect(errors).toEqual([]);
  expect(portal.seen.links).toHaveBeenCalledWith(scope);
  expect(markup).toContain('href="/selected/donor-dashboard"');
  expect(markup).toContain("Go to your giving");
  expect(markup).not.toContain("one-time link");
  expect(errors.some(isRedirectError)).toBe(false);
});

test.each(["/auth/claim", "/no-access"])(
  "refuses the linked page when admission returns %s",
  async (path) => {
    portal.state.destination = path;
    const { errors, markup } = await renderPage();
    expect(portal.seen.links).toHaveBeenCalledWith(scope);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);
    expect(errors[0]).toMatchObject({
      message: "NEXT_REDIRECT",
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
    expect(markup).not.toContain("Go to your giving");
  },
);

const WEBSITE = "www.hope-mission.org";
const FUND = "40000000-0000-4000-8000-000000000001";

const givingLink = (markup: string) =>
  [
    ...markup.matchAll(/<a [^>]*href="(https?:[^"]*|\/\/[^"]*)"[^>]*>([^<]*)/g),
  ].map(([, href, words]) => ({ href: href?.replaceAll("&amp;", "&"), words }));

const keptGift = (path: string) =>
  `asym-entry-gift=${Buffer.from(path).toString("base64url")}`;

test("a signed-in person with no membership gets the claim and a link to giving on the entry Site's website (FR-111; plan 5.2)", async () => {
  portal.state.claimed = false;
  portal.state.website = WEBSITE;
  portal.state.entryReturn = `https://${WEBSITE}/`;
  const { errors, markup } = await renderPage();
  expect(errors).toEqual([]);
  expect(markup).toContain("Email me a link");
  expect(markup).toContain("Switch account");
  expect(givingLink(markup)).toEqual([
    { href: `https://${WEBSITE}/`, words: `Give on ${WEBSITE}` },
  ]);
});

test("a saved gift does not offer a checkout that has since closed", async () => {
  vi.stubEnv("GUEST_GIVING_ENABLED", "false");
  portal.state.claimed = false;
  portal.state.website = WEBSITE;
  portal.state.entryReturn = `https://${WEBSITE}/`;
  portal.state.cookies = [keptGift(`/checkout?fund_id=${FUND}&coverFees=0`)];
  const { markup } = await renderPage();
  expect(markup).toContain("Email me a link");
  expect(givingLink(markup)).toEqual([]);
});

test("the link carries the gift a registration interrupted, as a guest gift on the website (FR-102)", async () => {
  portal.state.claimed = false;
  portal.state.website = WEBSITE;
  portal.state.entryReturn = `https://${WEBSITE}/about-us`;
  portal.state.cookies = [
    keptGift(`/checkout?fund_id=${FUND}&amount=40.00&coverFees=1`),
  ];
  const { markup } = await renderPage();
  expect(givingLink(markup)).toEqual([
    {
      href: `https://${WEBSITE}/checkout?fund_id=${FUND}&amount=40.00&coverFees=1`,
      words: `Give on ${WEBSITE}`,
    },
  ]);
});

test.each([
  ["a return no website of the organization serves", "https://evil.test/give"],
  ["a return that is a script", ["javascript", "alert(1)"].join(":")],
  ["a protocol-relative return", "//evil.test/"],
  ["no return", ""],
])(
  "offers the claim and no giving link for %s",
  async (_label, entryReturn) => {
    portal.state.claimed = false;
    portal.state.website = WEBSITE;
    portal.state.entryReturn = entryReturn;
    portal.state.cookies = [keptGift(`/checkout?fund_id=${FUND}&coverFees=0`)];
    const { errors, markup } = await renderPage();
    expect(errors).toEqual([]);
    expect(markup).toContain("Email me a link");
    expect(givingLink(markup)).toEqual([]);
    expect(markup).not.toContain("evil.test");
  },
);

test.each([
  "https://evil.test/checkout",
  `//evil.test/checkout?fund_id=${FUND}`,
])("a kept gift that names another address is ignored: %s", async (path) => {
  portal.state.claimed = false;
  portal.state.website = WEBSITE;
  portal.state.entryReturn = `https://${WEBSITE}/`;
  portal.state.cookies = [keptGift(path)];
  const { markup } = await renderPage();
  expect(givingLink(markup).map(({ href }) => href)).toEqual([
    `https://${WEBSITE}/`,
  ]);
});

describe("by the website's own claim link, through Core's hand-off (FR-111; plan 5.2)", () => {
  async function handOffClaim(returns: readonly string[]) {
    portal.state.claimed = false;
    portal.state.website = WEBSITE;
    const params = new URLSearchParams({ site: SITE, to: "claim" });

    for (const value of returns) {
      params.append("return", value);
    }

    return await handOffGET(
      new Request(`http://localhost:3000/auth/hand-off?${params.toString()}`, {
        headers: { host: "localhost:3000" },
      }),
    );
  }

  async function arriveToClaim(returns: readonly string[]) {
    const response = await handOffClaim(returns);
    expect(response.headers.get("location")).toBe("/auth/claim");
    const [entry] = response.headers.getSetCookie();
    assert.isDefined(entry);
    const [pair] = entry.split(";", 1);
    assert.isDefined(pair);
    portal.state.arrival = pair;

    return await renderPage();
  }

  it("a signed-in person with no membership gets the claim and a link to giving on that website", async () => {
    const { errors, markup } = await arriveToClaim([`https://${WEBSITE}/`]);
    expect(errors).toEqual([]);
    expect(markup).toContain("Email me a link");
    expect(markup).toContain("Switch account");
    expect(givingLink(markup)).toEqual([
      { href: `https://${WEBSITE}/`, words: `Give on ${WEBSITE}` },
    ]);
  });

  it.each([
    ["another organization's website", ["https://www.other-mission.org/"]],
    ["a site that is no organization's", ["https://evil.test/"]],
    ["a protocol-relative site", ["//evil.test/"]],
    ["a script", [["javascript", "alert(1)"].join(":")]],
    ["two returns", [`https://${WEBSITE}/`, "https://evil.test/"]],
    ["empty return", [""]],
  ])(
    "shows Core's error page instead of starting a claim for %s",
    async (_label, returns) => {
      const response = await handOffClaim(returns);
      expect(response.status).toBe(400);
      const page = await response.text();
      expect(page).toContain("The return link isn’t available");
      expect(page).not.toMatch(/evil\.test|other-mission/);
      expect(response.headers.getSetCookie()).toEqual([]);
    },
  );

  it("offers the claim without a giving link when there is no return address", async () => {
    const { errors, markup } = await arriveToClaim([]);
    expect(errors).toEqual([]);
    expect(markup).toContain("Email me a link");
    expect(markup).toContain("Switch account");
    expect(givingLink(markup)).toEqual([]);
  });
});
