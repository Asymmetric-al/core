import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { requireValue } from "./helpers/require-value";
import { expect, test } from "@playwright/test";
import type { APIResponse, Browser, Page, Request } from "@playwright/test";

import {
  components,
  decode,
  documentAnswer,
  otherAnswers,
  renderedPage,
  scan,
} from "./helpers/public-answers";
import { waitForHydratedControl } from "./helpers/auth-mail";
import { releaseOrigin } from "./helpers/public-release";
import {
  adminOrigin,
  core,
  createVisitors,
  draft,
  HOST_PREFIX,
  proveIdentity,
  releaseAbout,
} from "./helpers/public-visitors";
import type { Identity, Site, Visitors } from "./helpers/public-visitors";

let world: Visitors;

test.beforeAll(async () => {
  world = await createVisitors();
});

test.afterAll(async () => {
  await world?.close();
});

type Session = Omit<Awaited<ReturnType<typeof proveIdentity>>, "id">;

type Visitor = { name: string; agent?: string; session?: Session };

const experiment = { name: "experiment", value: "inert-visitor" };
const signedOut: Visitor = { name: "signed out" };

const socialPreview: Visitor = {
  name: "social preview",
  agent: "Twitterbot/1.0",
};

const otherPreview = { "User-Agent": "Slackbot/1.0" };

function broken({ cookies }: Session): Visitor {
  const value = "%not-a-cookie";

  return {
    name: "broken",
    session: {
      cookies: cookies.map(({ name }) => ({ name, value })),
      token: value,
    },
  };
}

type Credentials = { cookie?: string; authorization?: string };

function credentials({ session }: Visitor) {
  const headers: Credentials = {};

  if (session) {
    headers.cookie = [
      ...session.cookies.map(
        ({ name, value }) => `${HOST_PREFIX}${name}=${value}`,
      ),
      `${experiment.name}=${experiment.value}`,
    ].join("; ");
    headers.authorization = `Bearer ${session.token}`;
  }

  return headers;
}

function publicHeaders(visitor: Visitor) {
  return {
    "User-Agent": visitor.agent ?? "Chrome",
    ...credentials(visitor),
  };
}

async function signIn(page: Page, identity: Identity) {
  await page.context().clearCookies();
  const { id, ...session } = await proveIdentity(page, world, identity);

  return { id, visitor: { name: identity, session } };
}

async function everyVisitor(page: Page) {
  const { visitor: donor } = await signIn(page, "donor");

  const visitors: Visitor[] = [
    donor,
    broken(donor.session),
    { name: "crawler", agent: "Googlebot/2.1" },
    socialPreview,
  ];

  for (const identity of [
    "missionary",
    "staff A",
    "staff B",
    "expired",
  ] as const) {
    const { visitor } = await signIn(page, identity);
    visitors.push(visitor);
  }

  return visitors;
}

function watchSignIn(page: Page) {
  const calls: string[] = [];

  const publicRequests = (request: Request) => {
    const { pathname } = new URL(request.url());

    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/auth/v1/")) {
      calls.push(pathname);
    }
  };

  page.on("request", publicRequests);

  return () => {
    page.off("request", publicRequests);
    expect(calls).toEqual([]);
  };
}

async function publicBrowser(browser: Browser, visitor: Visitor, site: Site) {
  const page = await browser.newPage({ userAgent: visitor.agent });

  try {
    const url = releaseOrigin(site.host);
    expect(await page.context().cookies(url)).toHaveLength(0);

    if (visitor.session) {
      await page.context().addCookies(
        [...visitor.session.cookies, experiment].map((entry) => ({
          ...entry,
          url,
        })),
      );
    }

    const sent = credentials(visitor);

    await page.route(`${url}/**`, async (route) => {
      const address = new URL(route.request().url());
      const { host } = address;
      const headers = { ...route.request().headers(), ...sent, host };
      address.hostname = "127.0.0.1";
      const response = await route.fetch({ url: address.href, headers });
      await route.fulfill({ response });
    });

    const checkRequests = watchSignIn(page);
    const rendered = await renderedPage(page, world, site);
    checkRequests();

    return rendered;
  } finally {
    await page.close();
  }
}

async function compareVisits(first: Visitor, second: Visitor) {
  const { a, b } = world;
  await releaseAbout(world, a);
  await releaseAbout(world, b);
  const one = publicHeaders(first);
  const two = publicHeaders(second);

  const coldA = await documentAnswer(world, a, one, true);
  const coldB = await documentAnswer(world, b, one, true);
  const warmA = await documentAnswer(world, a, two, false);
  const warmB = await documentAnswer(world, b, two, false);

  for (const [site, cold, warm] of [
    [a, coldA, warmA],
    [b, coldB, warmB],
  ] as const) {
    if (first === socialPreview || second === socialPreview) {
      const social = first.agent ? cold : warm;
      expect(await documentAnswer(world, site, otherPreview, false)).toEqual(
        social,
      );
      expect({ ...warm, markup: cold.markup }).toEqual(cold);
    } else {
      expect(warm).toEqual(cold);
    }
  }

  for (const [site, headers, expected] of [
    [a, one, coldA],
    [b, two, warmB],
    [a, one, coldA],
    [b, one, coldB],
    [a, two, warmA],
    [b, one, coldB],
  ] as const) {
    expect(await documentAnswer(world, site, headers, false)).toEqual(expected);
  }

  if (first !== signedOut) {
    return;
  }

  const [oneA, oneB, twoA, twoB] = await Promise.all([
    otherAnswers(world, a, one),
    otherAnswers(world, b, one),
    otherAnswers(world, a, two),
    otherAnswers(world, b, two),
  ]);

  for (const [site, plain, other] of [
    [a, oneA, twoA],
    [b, oneB, twoB],
  ] as const) {
    if (second === socialPreview) {
      const { prefetched } = plain.flight;
      expect(await otherAnswers(world, site, otherPreview)).toEqual(other);
      expect({ ...other, flight: { ...other.flight, prefetched } }).toEqual(
        plain,
      );
    } else {
      expect(other).toEqual(plain);
    }
  }
}

test("every visitor sees the same release across cold and warm visits to both sites", async ({
  browser,
  page,
}) => {
  test.setTimeout(300_000);
  const visitors = await everyVisitor(page);

  for (const visitor of visitors) {
    await test.step(`Count reads for ${visitor.name}`, async () => {
      await compareVisits(signedOut, visitor);
      await compareVisits(visitor, signedOut);
    });
  }

  for (const [site, kinds] of [
    [world.a, visitors],
    [world.b, [socialPreview]],
  ] as const) {
    const baseline = await publicBrowser(browser, signedOut, site);

    for (const visitor of kinds) {
      const visible =
        await test.step(`Render ${site.marker} for ${visitor.name}`, () =>
          publicBrowser(browser, visitor, site));

      expect(visible).toEqual(baseline);
    }
  }
});

function expectPrivate(answer: APIResponse) {
  const headers = answer.headers();

  if (headers["cache-control"] !== "no-store") {
    expect(headers["cache-control"]).toContain("private");
  }

  expect(headers["cdn-cache-control"]).toBe("no-store");
  expect(headers["vercel-cdn-cache-control"]).toBe("no-store");
  expect(headers["referrer-policy"]).toBe("no-referrer");
  expect(headers["cache-control"]).toContain("no-store");
  expect(headers["x-robots-tag"]).toContain("noindex");
}

test("only an editor can see the saved preview between visits to the released page", async ({
  browser,
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const { a } = world;
  await proveIdentity(page, world, "staff A");
  const outsider = await browser.newPage();
  await proveIdentity(outsider, world, "staff B");

  const publicPage = async (cold = false) => ({
    html: await documentAnswer(world, a, {}, cold),
    flight: await components(world, a, {}),
  });

  const preview = async (id: string) => {
    const url = `${adminOrigin}/web-studio/preview/pages/${id}`;
    const options = { maxRedirects: 0, timeout: 180_000 };
    const refused = await request.get(url, options);
    expect(refused.status()).toBe(307);
    expect(refused.headers()["cache-control"]).toContain("private");
    expectPrivate(refused);
    scan(world, a, JSON.stringify(refused.headers()), "refusal headers");
    scan(world, a, await refused.text(), "preview refusal");

    const other = await outsider.request.get(url, options);
    expectPrivate(other);

    const received = decode(
      JSON.stringify(other.headers()) + (await other.text()),
    );

    for (const word of [draft, a.tenant, a.marker, a.asset, a.site, a.host]) {
      expect(received).not.toContain(word);
    }

    const shown = await page.request.get(url, options);
    expect(shown.status()).toBe(200);
    expectPrivate(shown);
    const html = decode(await shown.text());
    expect(html).toContain(draft);
    expect(html).toContain("This preview is not public.");
  };

  const first = await releaseAbout(world, a);
  const before = await publicPage(true);
  await preview(first);
  expect(await publicPage()).toEqual(before);

  const second = await releaseAbout(world, a);
  await preview(second);
  expect(await publicPage(true)).toEqual(before);

  const shownToOutsider = async (id: string) => {
    await outsider.goto(`${adminOrigin}/web-studio/preview/pages/${id}`);
    await expect(
      outsider.getByRole("heading", { name: "This page isn’t here" }),
    ).toBeVisible({ timeout: 90_000 });

    return await outsider.getByRole("main").first().ariaSnapshot();
  };

  expect(await shownToOutsider(second)).toBe(
    await shownToOutsider(randomUUID()),
  );
  await outsider.close();
});

test("the website and portal link stay available through a sign-in outage", async ({
  page,
  browser,
}) => {
  const { a } = world;

  const outage = requireValue(
    process.env.PUBLIC_RELEASE_OUTAGE_FILE,
    "outage file",
  );

  const donor = await browser.newPage();
  const { id: user, visitor } = await signIn(donor, "donor");
  const dashboard = `${core}/donor-dashboard`;
  const session = "**/api/auth/session*";
  const checkRequests = watchSignIn(page);
  await page.setViewportSize({ width: 1280, height: 600 });
  await releaseAbout(world, a);
  const before = await renderedPage(page, world, a);
  const released = await documentAnswer(world, a, publicHeaders(signedOut));
  await page.route(session, (route) =>
    route.fulfill({ status: 503, json: { error: "Unavailable" } }),
  );
  await writeFile(outage, "pending");

  try {
    await releaseAbout(world, a);
    expect(await documentAnswer(world, a, publicHeaders(visitor))).toEqual(
      released,
    );
    expect(await readFile(outage, "utf-8")).toBe("pending");

    const unavailable = requireValue(
      await donor.goto(dashboard),
      "portal response",
    );

    expect(unavailable.status()).toBe(503);
    scan(
      world,
      a,
      JSON.stringify(unavailable.headers()),
      "portal refusal headers",
    );
    scan(world, a, await unavailable.text(), "portal refusal");
    expect(unavailable.headers()["cache-control"]).toContain("no-store");
    expect(unavailable.headers()["content-type"]).toContain("text/html");
    await expect(
      donor.getByRole("heading", { name: "We can’t open this page right now" }),
    ).toBeVisible();
    await expect(
      donor.getByRole("link", { name: "Try again" }),
    ).toHaveAttribute("href", "");
    expect(await readFile(outage, "utf-8")).toBe("refused");

    const sessionCheck = await donor.request.get(dashboard, {
      headers: { accept: "application/json" },
    });

    expect(sessionCheck.status()).toBe(503);
    expect(sessionCheck.headers()["cache-control"]).toContain("no-store");
    expect(sessionCheck.headers()["content-type"]).toContain(
      "application/json",
    );
    scan(
      world,
      a,
      JSON.stringify(sessionCheck.headers()),
      "portal request headers",
    );
    scan(world, a, await sessionCheck.text(), "portal request");
    expect(await sessionCheck.json()).toEqual({ code: "SESSION_UNAVAILABLE" });
    expect(await readFile(outage, "utf-8")).toBe("refused");
    await releaseAbout(world, a);

    await page.bringToFront();

    const showFooter = async () => {
      expect(await renderedPage(page, world, a)).toEqual(before);

      const privacy = page
        .getByRole("contentinfo")
        .getByRole("link", { name: "Privacy Policy", exact: true });

      await privacy.scrollIntoViewIfNeeded();
      await privacy.hover();
    };

    const [response] = await Promise.all([
      page.waitForResponse(
        (answer) =>
          answer.request().headers()["next-router-prefetch"] === "1" &&
          new URL(answer.url()).pathname.startsWith("/privacy"),
        { timeout: 45_000 },
      ),
      showFooter(),
    ]);

    scan(
      world,
      a,
      JSON.stringify(response.headers()),
      "browser prefetch headers",
    );
    scan(world, a, await response.text(), "browser prefetch");
    checkRequests();
    await page.getByRole("link", { name: "Donor Portal", exact: true }).click();
    await expect(page).toHaveURL(/\/login\?/);
    const email = page.getByLabel("Email");
    await waitForHydratedControl(email);
    await email.fill(`visitor-private-${randomUUID()}@example.test`);
    await page.getByLabel("Password", { exact: true }).fill(randomUUID());
    const failed = page.waitForResponse(`${core}/api/auth/sign-in`);
    await page.getByRole("button", { name: "Sign in" }).click();
    expect((await failed).status()).toBe(503);
    expect(await readFile(outage, "utf-8")).toBe("refused");
    await expect(
      page.getByText(/Sign-in isn.t available right now/),
    ).toBeVisible();
  } finally {
    await rm(outage, { force: true });
    await page.unroute(session);
  }

  expect(await renderedPage(page, world, a)).toEqual(before);
  await page.getByRole("link", { name: "Donor Portal", exact: true }).click();
  await expect(page).toHaveURL(/\/login\?/);
  await expect(page.getByLabel("Email")).toBeVisible();
  await donor.goto(dashboard);
  await expect(donor).toHaveURL(dashboard);
  await expect(donor.locator("[data-tenant-scope]")).toHaveAttribute(
    "data-tenant-scope",
    a.tenant,
  );
  const recovered = await donor.request.get(`${core}/api/auth/session`);
  expect(await recovered.json()).toMatchObject({ user: { id: user } });
  await donor.close();
});
