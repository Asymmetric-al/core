import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { Client } from "pg";

import { VERIFIED_NAME_TIMEOUT_MS } from "../../packages/auth/verified-name";
import {
  claimSql,
  setProofsSql,
} from "../unit/acceptance/issue-2676/site-fixture";

import { waitForHydratedControl } from "./helpers/auth-mail";
import {
  createGivingWorld,
  journeyAccounts,
  removeGivingWorld,
  stubStripeAtTheNetwork,
} from "./helpers/guest-giving";
import type { GivingWorld } from "./helpers/guest-giving";
import { releaseOrigin, withdrawPath, WORDS } from "./helpers/public-release";
import {
  checkoutTakes,
  closeFund,
  FRAME_WORDS,
  publishMissionaries,
  restrictFrameWorker,
  seedFrameWorld,
} from "./helpers/public-site-frames";
import type { FrameWorld } from "./helpers/public-site-frames";

declare global {
  interface Window {
    __frameMarkup?: number;
    __sameDocument?: true;
  }
}

const DB_URL = process.env.PUBLIC_RELEASE_E2E_DB_URL ?? "";

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const GIVE_ADDRESS = new RegExp(`^/checkout\\?(fund_id|missionary_id)=${ID}$`);

let db: Client | null = null;
let giving: GivingWorld | null = null;
let world: FrameWorld | null = null;

function requireDb(): Client {
  if (!db) {
    throw new Error("Expected public-site-frames database client");
  }

  return db;
}

function requireWorld(): FrameWorld {
  if (!world) {
    throw new Error("Expected public-site-frames fixture world");
  }

  return world;
}

const at = (path: string) => `${releaseOrigin(requireWorld().host)}${path}`;

async function giveAddresses(scope: Locator): Promise<string[]> {
  return await scope.locator('a[href*="/checkout"]').evaluateAll((links) => {
    const readHref = (element: Element) => element.getAttribute("href");

    return links.flatMap((link) => {
      const href = readHref(link);

      return href === null ? [] : [href];
    });
  });
}

async function expectNoLegalName(page: Page) {
  const html = await page.content();
  expect(html).not.toContain(FRAME_WORDS.legalName);
  expect(html).not.toContain(FRAME_WORDS.restrictedLegalName);
}

test.beforeAll(async () => {
  if (!DB_URL) {
    throw new Error(
      "PUBLIC_RELEASE_E2E_DB_URL is not set: run this through `bun run test:e2e:public-release`, which reads it from the local Supabase stack.",
    );
  }

  const client = new Client({ connectionString: DB_URL });
  await client.connect();
  db = client;
  const seededGiving = await createGivingWorld(client, journeyAccounts());
  giving = seededGiving;
  world = await seedFrameWorld(client, seededGiving);
});

test.afterAll(async () => {
  if (db && giving) {
    await removeGivingWorld(db, giving);
  }

  if (db && world) {
    await db.query("DELETE FROM auth.users WHERE id = $1", [world.user]);
  }

  await db?.end();
});

test.describe("giving from a worker page by touch", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 320, height: 640 },
  });

  test("a failed card frame can be reloaded without losing the gift or submitting it", async ({
    page,
  }) => {
    const escaped = await stubStripeAtTheNetwork(page);
    const donations: string[] = [];
    await page.route("**/api/donate", async (route) => {
      donations.push(route.request().method());
      await route.abort();
    });
    await page.addInitScript(() => {
      window.__stripeStubPlan = { elementEvents: ["loaderror", "ready"] };
    });
    await page.goto(at(requireWorld().paths.worker));
    await page
      .getByRole("link", { name: `Give to ${FRAME_WORDS.alias}` })
      .tap();
    const amount = page.getByLabel("Amount (USD)");
    await amount.fill("42.50");
    const email = page.getByLabel("Email", { exact: true });
    await email.fill("avery@example.test");

    for (const input of [
      amount,
      email,
      page.getByLabel("First name"),
      page.getByLabel("Last name"),
    ]) {
      expect
        .soft((await input.boundingBox())?.height)
        .toBeGreaterThanOrEqual(44);
    }

    const fee = page.getByRole("checkbox", { name: /card processing fee$/ });
    await expect(fee).toBeChecked();
    await fee.uncheck();

    const give = page.getByRole("button", { name: "Give $42.50", exact: true });
    const retry = page.getByRole("button", { name: "Reload card fields" });
    await expect(retry).toBeVisible();
    await expect(give).toBeDisabled();
    await retry.tap();
    await expect(give).toBeEnabled();
    await expect(retry).toBeHidden();
    await expect(amount).toHaveValue("42.50");
    await expect(email).toHaveValue("avery@example.test");
    await expect(fee).not.toBeChecked();
    await expect(page.getByTestId("stripe-stub-payment")).toHaveCount(1);
    expect(escaped).toEqual([]);
    expect(donations).toEqual([]);
  });
});

test.describe("without scripts", () => {
  test.use({ javaScriptEnabled: false });

  test("the giving list and both page frames keep their names and Give links", async ({
    page,
  }) => {
    const activeWorld = requireWorld();

    for (const [path, id] of [
      ["/", "release-giving"],
      [activeWorld.paths.worker, "release-section"],
      [activeWorld.paths.project, "release-section"],
    ] as const) {
      expect((await page.goto(at(path)))?.status(), path).toBe(200);
      const region = page.locator(`section#${id}`);
      await expect(region).toBeVisible();
      const heading = region.getByRole("heading", { level: 2 });
      await expect(heading).toBeVisible();
      await expect(page.getByRole("main")).toMatchAriaSnapshot(
        `- region ${JSON.stringify(await heading.textContent())}`,
      );
      const give = region.getByRole("link", { name: /Give/ }).first();
      await expect(give).toBeVisible();
      await expect(give).toHaveAttribute("href", GIVE_ADDRESS);
    }
  });
});

test("a worker's page shows the worker's frame by the alias, with the approved tagline, story and public update as text, and Give to the worker by its ID where checkout takes the gift", async ({
  page,
}) => {
  const activeDb = requireDb();
  const activeWorld = requireWorld();

  expect(
    await checkoutTakes(activeDb, activeWorld.host, [
      { missionary_id: activeWorld.worker },
    ]),
  ).toBe(true);
  const response = await page.goto(at(activeWorld.paths.worker));
  expect(response?.status()).toBe(200);
  const frame = page.getByRole("region", { name: FRAME_WORDS.alias });
  await expect(
    frame.getByRole("heading", { level: 2, name: FRAME_WORDS.alias }),
  ).toBeVisible();

  for (const words of [
    FRAME_WORDS.tagline,
    FRAME_WORDS.story,
    FRAME_WORDS.updateText,
    FRAME_WORDS.updateLink,
  ]) {
    await expect(frame.getByText(words, { exact: true })).toBeVisible();
  }

  await expect(
    frame.getByRole("heading", { name: FRAME_WORDS.updateTitle }),
  ).toBeVisible();
  await expect(frame.getByText(FRAME_WORDS.partnersUpdate)).toHaveCount(0);
  await expect(frame.locator("img, iframe, video, embed, object")).toHaveCount(
    0,
  );
  expect(await page.evaluate(() => window.__frameMarkup)).toBeUndefined();
  expect(await giveAddresses(frame)).toEqual([
    `/checkout?missionary_id=${activeWorld.worker}`,
  ]);
  await expect(frame.getByRole("link")).toHaveCount(1);
  await expect(
    frame.getByRole("link", { name: `Give to ${FRAME_WORDS.alias}` }),
  ).toBeVisible();
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(
    page.getByRole("heading", { level: 1, name: FRAME_WORDS.workerTitle }),
  ).toBeVisible();
  await expectNoLegalName(page);
});

test("a worker's project page names the fund by the worker's published name, never by the fund's staff-written name or note, with Give to the fund by its ID, and once checkout would refuse the fund, the next request keeps the frame and drops Give", async ({
  page,
}) => {
  const activeDb = requireDb();
  const activeWorld = requireWorld();

  expect(
    await checkoutTakes(activeDb, activeWorld.host, [
      { fund_id: activeWorld.funds.project },
    ]),
  ).toBe(true);
  expect((await page.goto(at(activeWorld.paths.project)))?.status()).toBe(200);
  const frame = page.getByRole("region", { name: FRAME_WORDS.alias });
  await expect(
    frame.getByRole("heading", { level: 2, name: FRAME_WORDS.alias }),
  ).toBeVisible();
  expect(await giveAddresses(frame)).toEqual([
    `/checkout?fund_id=${activeWorld.funds.project}`,
  ]);
  await expect(
    frame.getByRole("link", { name: `Give to ${FRAME_WORDS.alias}` }),
  ).toBeVisible();
  const html = await page.content();
  expect(html).not.toContain(FRAME_WORDS.projectFund);
  expect(html).not.toContain(FRAME_WORDS.projectNote);
  await expectNoLegalName(page);

  await closeFund(activeDb, activeWorld, activeWorld.funds.project);
  expect(
    await checkoutTakes(activeDb, activeWorld.host, [
      { fund_id: activeWorld.funds.project },
    ]),
  ).toBe(false);
  expect((await page.goto(at(activeWorld.paths.project)))?.status()).toBe(200);
  await expect(
    page.getByRole("region", { name: FRAME_WORDS.alias }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: FRAME_WORDS.alias }).getByRole("link"),
  ).toHaveCount(0);
});

test("a restricted worker's link-only page names the worker by the alias only, with no update", async ({
  page,
}) => {
  const activeDb = requireDb();
  const activeWorld = requireWorld();
  const response = await page.goto(at(activeWorld.paths.restricted));
  expect(response?.status()).toBe(200);
  expect(response?.headers()["x-robots-tag"]).toBe("noindex");
  const frame = page.getByRole("region", { name: FRAME_WORDS.restrictedAlias });
  await expect(
    frame.getByRole("heading", { level: 2, name: FRAME_WORDS.restrictedAlias }),
  ).toBeVisible();
  await expect(page.getByText(FRAME_WORDS.restrictedUpdate)).toHaveCount(0);
  expect(
    await checkoutTakes(activeDb, activeWorld.host, [
      { missionary_id: activeWorld.restrictedWorker },
    ]),
  ).toBe(true);
  expect(await giveAddresses(frame)).toEqual([
    `/checkout?missionary_id=${activeWorld.restrictedWorker}`,
  ]);
  await expect(
    frame.getByRole("link", { name: `Give to ${FRAME_WORDS.restrictedAlias}` }),
  ).toBeVisible();
  await expectNoLegalName(page);
});

test("restricting a worker removes the worker's listed page and its frame on the next request, with the caches warm", async ({
  page,
}) => {
  const activeDb = requireDb();
  const activeWorld = requireWorld();

  for (let warm = 0; warm < 2; warm += 1) {
    expect((await page.goto(at(activeWorld.paths.restrict)))?.status()).toBe(
      200,
    );
    await expect(
      page.getByRole("region", { name: FRAME_WORDS.restrictAlias }),
    ).toBeVisible();
  }

  await restrictFrameWorker(activeDb, activeWorld);
  expect((await page.goto(at(activeWorld.paths.restrict)))?.status()).toBe(404);
  await expect(
    page.getByRole("region", { name: FRAME_WORDS.restrictAlias }),
  ).toHaveCount(0);
});

test("the home page lists the organization's own funds checkout takes a gift to, each with Give by its ID, and leaves out the fund checkout refuses", async ({
  page,
}) => {
  const activeDb = requireDb();
  const activeWorld = requireWorld();

  expect(
    await checkoutTakes(activeDb, activeWorld.host, [
      { fund_id: activeWorld.funds.org },
    ]),
  ).toBe(true);
  expect(
    await checkoutTakes(activeDb, activeWorld.host, [
      { fund_id: activeWorld.funds.unbound },
    ]),
  ).toBe(false);
  const response = await page.goto(at("/"));
  expect(response?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { name: WORDS.homeHeadline }),
  ).toBeVisible();

  const list = page
    .locator("#support-our-ministry")
    .getByRole("region", { name: "Support our ministry" });

  await expect(list).toBeVisible();
  await expect(
    list.getByRole("heading", { name: FRAME_WORDS.orgFund }),
  ).toBeVisible();
  await expect(list.getByText(FRAME_WORDS.orgNote)).toBeVisible();
  await expect(list.getByText(FRAME_WORDS.unboundFund)).toHaveCount(0);
  expect(await giveAddresses(list)).toEqual([
    `/checkout?fund_id=${activeWorld.funds.org}`,
  ]);
  await expect(
    list.getByRole("link", { name: `Give to ${FRAME_WORDS.orgFund}` }),
  ).toBeVisible();
  await expect(page.locator("h1")).toHaveCount(1);
});

test("a link to the home page's Support our ministry lands on the list, though the list streams in after the page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 360 });

  const list = page
    .locator("#support-our-ministry")
    .getByRole("region", { name: "Support our ministry" });

  await page.goto(at("/"));
  await expect(list).toBeVisible();
  await expect(list).not.toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  await page.goto("about:blank");
  expect((await page.goto(at("/#support-our-ministry")))?.status()).toBe(200);
  await expect(
    list.getByRole("heading", { name: FRAME_WORDS.orgFund }),
  ).toBeVisible();
  await expect(list).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

const supportPlace = (page: Page) =>
  page
    .locator("#support-our-ministry")
    .getByRole("region", { name: "Support our ministry" });

const giveButton = (page: Page) =>
  page.getByRole("article").getByRole("link", { name: "Give", exact: true });

async function expectNoGiftsHere(page: Page) {
  const place = supportPlace(page);
  await expect(page).toHaveURL(at("/#support-our-ministry"));
  await expect(place).toBeInViewport();
  await expect(place).toContainText(
    "Gifts to the organization can’t be made here right now.",
  );
  expect(await giveAddresses(place)).toEqual([]);
}

async function expectPageRestsAtSupportPlace(page: Page) {
  const pixelsToGo = () =>
    page.locator("#main-content #support-our-ministry").evaluate((place) => {
      const root = document.documentElement;
      const margin = Number.parseFloat(getComputedStyle(place).scrollMarginTop);

      const padding =
        Number.parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;

      const toPlace = place.getBoundingClientRect().top - margin - padding;

      const toEndOfPage =
        root.scrollHeight - window.innerHeight - window.scrollY;

      return Math.abs(Math.round(Math.min(toPlace, toEndOfPage)));
    });

  await expect.poll(pixelsToGo).toBe(0);
}

const orgFundLink = (page: Page) =>
  supportPlace(page).getByRole("link", {
    name: `Give to ${FRAME_WORDS.orgFund}`,
  });

async function whileGivingListIsOnItsWay(
  page: Page,
  openPlace: () => Promise<void>,
  checkPlace?: (rest: { timeout: number }) => Promise<void>,
) {
  const activeDb = requireDb();

  for (let visit = 1; visit <= 5; visit += 1) {
    await page.goto("about:blank");
    const siteWaitsUntil = performance.now() + VERIFIED_NAME_TIMEOUT_MS;
    const timeLeft = () => siteWaitsUntil - performance.now();
    await activeDb.query("BEGIN");

    try {
      await activeDb.query(
        "LOCK TABLE public.payment_account_bindings IN ACCESS EXCLUSIVE MODE",
      );
      await openPlace();

      if (timeLeft() < VERIFIED_NAME_TIMEOUT_MS / 3) {
        continue;
      }

      await checkPlace?.({ timeout: timeLeft() });
    } finally {
      await activeDb.query("ROLLBACK");
    }

    if (timeLeft() > 0) {
      return;
    }
  }

  throw new Error("Every visit took longer than the site waits for the list");
}

async function whileNoFundTakesAGift(work: () => Promise<void>) {
  const activeDb = requireDb();
  const activeWorld = requireWorld();
  await closeFund(activeDb, activeWorld, activeWorld.funds.org);

  try {
    await work();
  } finally {
    await withdrawPath(activeDb, activeWorld, "/missionaries");
    await activeDb.query(
      "UPDATE public.funds SET is_active = true WHERE tenant_id = $1 AND id = $2",
      [activeWorld.tenant, activeWorld.funds.org],
    );
  }
}

function reactErrors(page: Page) {
  const messages: string[] = [];
  page.on("pageerror", (error) => {
    if (/react|hydrat/i.test(error.message)) {
      messages.push(error.message);
    }
  });

  return messages;
}

async function holdThePagesCode(page: Page) {
  const { promise: codeSent, resolve: sendCode }: PromiseWithResolvers<void> =
    Promise.withResolvers();

  await page.route("**/_next/static/**/*.js*", async (route) => {
    await codeSent;
    await route.continue();
  });

  return sendCode;
}

const missionariesAnswer = (page: Page) =>
  page.waitForResponse(
    (response) =>
      response.request().method() === "HEAD" &&
      response.url() === at("/missionaries"),
  );

test("AL-1356: a visitor sent to Support our ministry rests there, though its list is drawn just after the rest of the page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const title = page.getByRole("heading", { name: "Home", level: 1 });

  for (const visit of ["first", "second", "third", "fourth"]) {
    await whileGivingListIsOnItsWay(page, async () => {
      await page.goto(at("/#support-our-ministry"), { waitUntil: "commit" });
      await title.waitFor();
    });
    await expect(orgFundLink(page), visit).toBeVisible();
    await expectPageRestsAtSupportPlace(page);
  }
});

test("AL-1356: a visitor who opens the home page sees no empty room where its giving list is still missing", async ({
  page,
}) => {
  await whileGivingListIsOnItsWay(
    page,
    async () => {
      await page.goto(at("/"), { waitUntil: "commit" });
      await page.getByRole("heading", { name: "Home", level: 1 }).waitFor();
    },
    (rest) =>
      expect(page.locator("#main-content #support-our-ministry")).toHaveCSS(
        "height",
        "0px",
        rest,
      ),
  );
  await expect(orgFundLink(page)).toBeVisible();
});

test("AL-2671: while no fund of the organization takes a gift, Give leads to a sentence that says so, and on to the missionaries only while that page is listed", async ({
  page,
}) => {
  const activeDb = requireDb();
  const activeWorld = requireWorld();
  await page.setViewportSize({ width: 390, height: 844 });
  const place = supportPlace(page);
  const onward = place.getByRole("link", { name: "Meet our missionaries" });
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "HEAD") {
      asked.push(new URL(request.url()).pathname);
    }
  });

  const pressGive = async (button: number, status: number) => {
    expect(
      (await page.goto(at(activeWorld.paths.untouchedStandard)))?.status(),
    ).toBe(200);
    const answered = missionariesAnswer(page);
    await giveButton(page).nth(button).click();
    expect((await answered).status()).toBe(status);
    await expectNoGiftsHere(page);
  };

  await whileNoFundTakesAGift(async () => {
    expect((await page.goto(at("/")))?.status()).toBe(200);
    await expect(page.locator("#support-our-ministry section")).toHaveCount(1);
    await expect(place).toBeHidden();

    await pressGive(0, 404);
    expect(asked).toEqual(["/missionaries"]);
    await expect(onward).toHaveCount(0);

    await publishMissionaries(activeDb, activeWorld, "link_only");
    await pressGive(1, 200);
    await expect(onward).toHaveCount(0);
    await withdrawPath(activeDb, activeWorld, "/missionaries");

    await publishMissionaries(activeDb, activeWorld, "listed");
    await pressGive(0, 200);
    await onward.click();
    await expect(
      page.getByRole("heading", { name: FRAME_WORDS.missionariesTitle }),
    ).toBeVisible();
    await page.goBack();
    await expectNoGiftsHere(page);
  });

  await page.goto("about:blank");
  await page.goto(at("/#support-our-ministry"));
  await expect(
    place.getByRole("link", { name: `Give to ${FRAME_WORDS.orgFund}` }),
  ).toBeInViewport();
});

test("AL-2671: the sentence stays when the page's own code draws the place before the streamed copy is put in, though the browser had marked that copy and it is thrown away", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 360 });
  const failures = reactErrors(page);
  const copies = page.locator("#support-our-ministry");

  const markedInTheStream = page.locator(
    "div[hidden] #support-our-ministry:target",
  );

  await whileNoFundTakesAGift(async () => {
    await page.clock.install();
    await expect(async () => {
      await page.clock.resume();
      await page.goto(at(requireWorld().paths.untouchedStandard));
      await page.clock.pauseAt(
        (await page.evaluate(() => Date.now())) + 60_000,
      );
      await giveButton(page).first().click();
      await page.waitForURL(at("/#support-our-ministry"));
      await expect(async () => {
        await page.evaluate(() => {
          window.history.replaceState(null, "", window.location.href);
        });
        await expect(copies).toHaveCount(2, { timeout: 100 });
      }).toPass({ timeout: 20_000 });
      await expect(markedInTheStream).toHaveCount(1, { timeout: 100 });
    }).toPass({ timeout: 90_000 });
    await page.clock.resume();
    await expect(copies).toHaveCount(1);
    await expectNoGiftsHere(page);
  });

  expect(failures).toEqual([]);
});

test("AL-2671: the sentence is there before the page's own code arrives, and stays once it has", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const failures = reactErrors(page);
  await page.goto(at(requireWorld().paths.untouchedStandard));
  const sendCode = await holdThePagesCode(page);

  await whileNoFundTakesAGift(async () => {
    const drawnByThePage = missionariesAnswer(page);
    await giveButton(page).first().click();
    await expectNoGiftsHere(page);
    sendCode();
    await drawnByThePage;
    await expectNoGiftsHere(page);
  });

  expect(failures).toEqual([]);
});

test("AL-2671: Give on the home page itself shows the sentence there, on every press and after Back and Forward, in the region that reads it out", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 360 });
  const place = supportPlace(page);

  const region = page.locator(
    '#main-content #support-our-ministry [aria-live="polite"]',
  );

  await whileNoFundTakesAGift(async () => {
    await page.goto(at("/"));
    await expect(region).toHaveCount(1);
    await expect(place).toBeHidden();

    await giveButton(page).click();
    await expectNoGiftsHere(page);
    await expect(region).toContainText("Gifts to the organization");
    await expectPageRestsAtSupportPlace(page);

    await page.evaluate(() => window.scrollTo(0, 0));
    await giveButton(page).click();
    await expectNoGiftsHere(page);
    await expectPageRestsAtSupportPlace(page);

    await page.goBack();
    await expect(page).toHaveURL(at("/"));
    await expect(place).toBeHidden();
    await page.goForward();
    await expectNoGiftsHere(page);
  });
});

test("AL-2671: the logo on the home page takes the sentence away, and Give shows it again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const place = supportPlace(page);

  await whileNoFundTakesAGift(async () => {
    await page.goto(at("/"));
    await giveButton(page).click();
    await expectNoGiftsHere(page);

    await page.getByRole("banner").locator('a[href="/"]').first().click();
    await expect(page).toHaveURL(at("/"));
    await expect(place).toBeHidden();

    await giveButton(page).click();
    await expectNoGiftsHere(page);
    await expectPageRestsAtSupportPlace(page);
  });
});

const privacyPolicy = (page: Page) =>
  page.getByRole("heading", { name: "Privacy Policy", level: 1 });

const goToPrivacy = async (page: Page) => {
  await page.getByRole("link", { name: "Privacy Policy" }).click();
  await expect(privacyPolicy(page)).toBeVisible();
};

for (const [name, pressed] of [
  ["Give", giveButton],
  [
    "a menu item",
    (page: Page) => page.getByRole("link", { name: "Giving menu" }),
  ],
] as const) {
  test(`AL-2671: Back from another page shows the home page again at the place ${name} led to, and Forward and Back go on from there`, async ({
    page,
  }) => {
    const home = page.getByRole("heading", { name: "Home", level: 1 });
    const place = supportPlace(page);

    await whileNoFundTakesAGift(async () => {
      await page.goto(at("/"));
      await expect(home).toBeVisible();
      await expect(place).toBeHidden();
      await pressed(page).click();
      await expectNoGiftsHere(page);

      await goToPrivacy(page);
      await page.goBack();
      await expect(home).toBeVisible();
      await expectNoGiftsHere(page);

      await page.goForward();
      await expect(privacyPolicy(page)).toBeVisible();
      await page.goBack();
      await expect(home).toBeVisible();
      await expectNoGiftsHere(page);

      await page.goBack();
      await expect(page).toHaveURL(at("/"));
      await expect(home).toBeVisible();
      await expect(place).toBeHidden();
    });
  });
}

test("AL-2671: Back from another page shows the page again whose content was skipped to", async ({
  page,
}) => {
  const home = page.getByRole("heading", { name: "Home", level: 1 });
  await page.goto(at("/"));
  await expect(home).toBeVisible();
  await page.getByRole("link", { name: "Skip to main content" }).press("Enter");
  await expect(page).toHaveURL(at("/#main-content"));
  await expect(page.getByRole("main")).toBeFocused();

  await goToPrivacy(page);
  await page.goBack();
  await expect(page).toHaveURL(at("/#main-content"));
  await expect(home).toBeVisible();

  await page.goForward();
  await expect(privacyPolicy(page)).toBeVisible();
});

const expectRouterKnowsEntry = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => JSON.stringify(window.history.state)))
    .toContain('"__NA":true');

test("AL-1356: Give pressed before the page's own code arrives finds a whole screen of room where the list is on its way", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const sendCode = await holdThePagesCode(page);

  await whileGivingListIsOnItsWay(
    page,
    async () => {
      await page.goto(at("/"), { waitUntil: "commit" });
      await giveButton(page).click();
      await expect(page).toHaveURL(at("/#support-our-ministry"));
    },
    (rest) =>
      expect
        .poll(
          () =>
            page
              .locator("#main-content #support-our-ministry")
              .evaluate(
                (place) =>
                  place.getBoundingClientRect().height >= window.innerHeight,
              ),
          rest,
        )
        .toBe(true),
  );
  await expect(orgFundLink(page)).toBeVisible();
  await expectPageRestsAtSupportPlace(page);
  sendCode();
  await expectRouterKnowsEntry(page);
  await expectPageRestsAtSupportPlace(page);
});

const countEntries = (page: Page) => page.evaluate(() => window.history.length);

test("AL-2671: Back after two links within a page shows the first place again without loading the page, however quickly both were pressed", async ({
  page,
}) => {
  const home = page.getByRole("heading", { name: "Home", level: 1 });

  const skipToContent = page.getByRole("link", {
    name: "Skip to main content",
  });

  await page.goto(at("/"));
  await expectRouterKnowsEntry(page);
  await expect(giveButton(page)).toBeVisible();
  const entriesBefore = await countEntries(page);

  await skipToContent.evaluate(async (skipLink: HTMLAnchorElement) => {
    window.__sameDocument = true;

    const give = [...document.querySelectorAll("a")].find(
      ({ hash, textContent }) =>
        hash === "#support-our-ministry" && textContent?.trim() === "Give",
    );

    const press = (link?: HTMLAnchorElement) =>
      link?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );

    const firstPlaceShown = new Promise((resolve) => {
      window.addEventListener("hashchange", resolve, { once: true });
    });

    press(skipLink);
    await firstPlaceShown;
    press(give);
  });
  await expect.poll(() => countEntries(page)).toBe(entriesBefore + 2);
  await expectRouterKnowsEntry(page);

  await page.goBack();
  await expect(page).toHaveURL(at("/#main-content"));
  await expectRouterKnowsEntry(page);
  await expect(home).toBeVisible();
  expect(await page.evaluate(() => window.__sameDocument)).toBe(true);
});

async function tabTo(page: Page, target: Locator, mostPresses: number) {
  for (let presses = 0; presses < mostPresses; presses += 1) {
    await page.keyboard.press("Tab");

    if (
      await target.evaluate((element) => element === document.activeElement)
    ) {
      return;
    }
  }

  await expect(target).toBeFocused();
}

async function followGivingMenu(page: Page) {
  const menu = page.getByRole("dialog", { name: "Main navigation" });
  await expectRouterKnowsEntry(page);
  await expect(orgFundLink(page)).toBeVisible();

  await tabTo(page, page.getByRole("button", { name: "Open menu" }), 6);
  await page.keyboard.press("Enter");
  await expect(menu.getByRole("link").first()).toBeFocused();
  await tabTo(page, menu.getByRole("link", { name: "Giving menu" }), 3);
  await page.keyboard.press("Enter");

  await expect(menu).toBeHidden();
  await expect(page).toHaveURL(at("/#support-our-ministry"));
}

async function openWithPendingFooter(page: Page) {
  const response = await page.goto(at("/"));
  const footer = page.getByRole("contentinfo");
  const portal = footer.getByRole("link", { name: "Donor Portal" });
  await waitForHydratedControl(portal);

  const showFooter = await footer.evaluateHandle(
    (ready, html) => {
      const sent = new DOMParser().parseFromString(html, "text/html");
      const pending = sent.querySelector(".app-root > footer");
      const marker = pending?.previousElementSibling;

      if (!pending || !(marker instanceof HTMLTemplateElement)) {
        throw new Error("Expected the temporary footer in the initial page");
      }

      ready.replaceWith(marker, pending);

      return () => {
        marker.remove();
        pending.replaceWith(ready);
      };
    },
    (await response?.text()) ?? "",
  );

  return {
    portal,
    finish: async () => {
      await showFooter.evaluate((show) => show());
      await expect(portal).toBeVisible();
    },
  };
}

test("AL-2671: Giving menu lands at the list while the footer is still on its way", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { finish, portal } = await openWithPendingFooter(page);
  await followGivingMenu(page);
  await expect(portal).toHaveCount(0);

  const distance = await page
    .locator("#main-content #support-our-ministry")
    .evaluate(
      (place) =>
        place.getBoundingClientRect().top -
        Number.parseFloat(getComputedStyle(place).scrollMarginTop),
    );

  expect(Math.abs(Math.round(distance))).toBe(0);
  await finish();
  await expectPageRestsAtSupportPlace(page);
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 600, height: 900 },
  { width: 1920, height: 1080 },
]) {
  test(`AL-2671: in a window of ${viewport.width} by ${viewport.height} a footer that is still on its way keeps no more room than the finished one takes`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const { finish, portal } = await openWithPendingFooter(page);
    await expectRouterKnowsEntry(page);
    await expect(orgFundLink(page)).toBeVisible();

    await page.evaluate(() => {
      window.location.hash = "support-our-ministry";
    });

    await expect(page.locator("#support-our-ministry:target")).toBeVisible();
    await expect(portal).toHaveCount(0);

    const pageHeight = () =>
      page.evaluate(() => document.documentElement.scrollHeight);

    const pending = await pageHeight();
    await finish();

    expect(pending).toBeLessThanOrEqual(await pageHeight());
  });
}

test("AL-2671: at phone width a menu link to a place on the page, followed by keyboard, leaves the next Tab at that place and the page where it is", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const firstInPlace = orgFundLink(page);
  await page.goto(at("/"));
  await followGivingMenu(page);
  await expectPageRestsAtSupportPlace(page);
  const restsAt = await page.evaluate(() => window.scrollY);
  expect(restsAt).toBeGreaterThan(0);

  await page.keyboard.press("Tab");
  await expect(firstInPlace).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(
    restsAt,
  );
});

test("every call to give the frames and the home page's list draw addresses checkout by a fund's or worker's ID, and none names a fund", async ({
  page,
}) => {
  const activeWorld = requireWorld();
  const seen: string[] = [];

  for (const path of [
    "/",
    activeWorld.paths.worker,
    activeWorld.paths.restricted,
  ]) {
    expect((await page.goto(at(path)))?.status(), path).toBe(200);
    const drawn = page.locator("section[aria-labelledby]");
    await expect(drawn.first()).toBeVisible();
    seen.push(...(await giveAddresses(drawn)));
  }

  expect(seen.length).toBeGreaterThanOrEqual(3);

  for (const address of seen) {
    expect(address).toMatch(GIVE_ADDRESS);
    expect(address).not.toMatch(/[?&]fund=/);
  }
});

test("hiding the project starter fund keeps the page, removes every Give link without a fallback and recovers on relisting", async ({
  page,
}) => {
  const activeDb = requireDb();
  const { tenant, host, funds, paths } = requireWorld();
  const url = at(paths.organization);
  const article = page.getByRole("article");
  const target = `/checkout?fund_id=${funds.org}`;

  const showFund = async () => {
    expect((await page.goto(url))?.status()).toBe(200);
    const placements = article.getByRole("link", { name: "Give", exact: true });
    await expect(placements).toHaveCount(2);
    await expect(placements.first()).toHaveAttribute("href", target);
    await expect(placements.last()).toHaveAttribute("href", target);
    await expect(
      article.getByRole("link", { name: `Give to ${FRAME_WORDS.orgFund}` }),
    ).toHaveAttribute("href", target);
  };

  const setVisibility = async (visibility: "hidden" | "listed") => {
    await activeDb.query(
      "UPDATE public.funds SET public_visibility = $3 WHERE tenant_id = $1 AND id = $2",
      [tenant, funds.org, visibility],
    );
  };

  await showFund();
  await setVisibility("hidden");

  try {
    expect(await checkoutTakes(activeDb, host, [{ fund_id: funds.org }])).toBe(
      false,
    );
    expect((await page.goto(url))?.status()).toBe(200);
    await expect(
      article.getByRole("heading", { name: "Building a school" }),
    ).toBeVisible();
    await expect(article.getByText(FRAME_WORDS.orgNote)).toHaveCount(0);
    await expect(article.getByRole("link")).toHaveCount(0);
    expect(await giveAddresses(article)).toEqual([]);
  } finally {
    await setVisibility("listed");
  }

  await showFund();
});

test("an ordinary page whose button gives to a fund stays up without that button while the fund is closed, and has it again once the fund opens", async ({
  page,
}) => {
  const activeDb = requireDb();
  const { tenant, paths, funds } = requireWorld();
  const article = page.getByRole("article");

  const visit = async (open: boolean) => {
    expect((await page.goto(at(paths.fundButton)))?.status()).toBe(200);
    await expect(
      article.getByRole("heading", { name: "Every child reads" }),
    ).toBeVisible();
    expect(await giveAddresses(article)).toEqual(
      open ? [`/checkout?fund_id=${funds.org}`] : [],
    );
    await expect(article.getByRole("link")).toHaveCount(open ? 1 : 0);
  };

  await visit(true);
  await closeFund(activeDb, requireWorld(), funds.org);

  try {
    await visit(false);
  } finally {
    await activeDb.query(
      "update public.funds set is_active = true where tenant_id = $1 and id = $2",
      [tenant, funds.org],
    );
  }

  await visit(true);
});

test("a warm page and menu recheck a newly ready tenant domain and leave external links alone", async ({
  page,
}) => {
  const activeDb = requireDb();
  const { tenant, site, futureHost, paths, funds } = requireWorld();
  const url = at(paths.futureDomain);
  const article = page.getByRole("article");
  const nav = page.getByRole("navigation", { name: "Main navigation" });

  const check = async (visible: boolean) => {
    expect((await page.goto(url))?.status()).toBe(200);
    await expect(
      article.getByRole("heading", { name: "School campaign" }),
    ).toBeVisible();
    await expect(
      article.getByRole("link", { name: "School gifts" }),
    ).toHaveCount(visible ? 1 : 0);
    await expect(nav.getByRole("link", { name: "School menu" })).toHaveCount(
      visible ? 1 : 0,
    );
    const partner = `https://partner.example.org/checkout?fund_id=${funds.org}`;
    await expect(
      article.getByRole("link", { name: "Partner gifts" }),
    ).toHaveAttribute("href", partner);
    await expect(
      nav.getByRole("link", { name: "Partner menu" }),
    ).toHaveAttribute("href", partner);
    await expect(article.getByRole("link")).toHaveCount(visible ? 2 : 1);
  };

  await check(true);
  await closeFund(activeDb, requireWorld(), funds.org);

  try {
    await check(true);
    await activeDb.query(
      claimSql({ host: futureHost, tenant, site, proofs: 5 }),
    );
    await check(false);
    await activeDb.query(setProofsSql(futureHost, 6));
    await check(false);
  } finally {
    await activeDb.query(
      "update public.funds set is_active = true where tenant_id = $1 and id = $2",
      [tenant, funds.org],
    );
  }

  await check(true);
});

for (const { starter, path, target, place } of [
  {
    starter: "standard",
    path: () => requireWorld().paths.untouchedStandard,
    target: () => "/#support-our-ministry",
    place: (page: Page) =>
      page
        .locator("#support-our-ministry")
        .getByRole("link", { name: `Give to ${FRAME_WORDS.orgFund}` }),
  },
  {
    starter: "missionary",
    path: () => requireWorld().paths.untouchedMissionary,
    target: () => `/checkout?missionary_id=${requireWorld().worker}`,
    place: (page: Page) => page.getByLabel("Amount (USD)"),
  },
  {
    starter: "project",
    path: () => requireWorld().paths.organization,
    target: () => `/checkout?fund_id=${requireWorld().funds.org}`,
    place: (page: Page) => page.getByLabel("Amount (USD)"),
  },
]) {
  test(`both Give buttons of a ${starter} page published as its starter wrote it lead somewhere a visitor can give`, async ({
    page,
  }) => {
    await stubStripeAtTheNetwork(page);

    const give = page
      .getByRole("article")
      .getByRole("link", { name: "Give", exact: true });

    for (const button of [0, 1]) {
      expect((await page.goto(at(path())))?.status()).toBe(200);
      await expect(give).toHaveCount(2);
      await give.nth(button).click();
      await expect(page).toHaveURL(at(target()));
      await expect(place(page)).toBeInViewport();
      await expect(
        page.getByRole("heading", { name: "Page not found" }),
      ).toHaveCount(0);
    }

    await page.goto("about:blank");
    expect((await page.goto(at(target())))?.status()).toBe(200);
  });
}
