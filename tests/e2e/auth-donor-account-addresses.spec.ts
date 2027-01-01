import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  readAuthMailEnv,
  waitForHydratedControl,
  waitForHydratedForm,
  warmUpRoutes,
} from "./helpers/auth-mail";
import { coreMailFor, pressCoreLink } from "./helpers/auth-mail-core";
import {
  account,
  bare,
  enter,
  enterPassword,
  first,
  giveOnce,
  isSignedInAt,
  removeGift,
  second,
  setZone,
  tag,
  zone,
} from "./helpers/donor-account-addresses";
import type { Account } from "./helpers/donor-account-addresses";
import {
  createPerson,
  deletePerson,
  DEMO,
  nextRead,
  SECOND,
  signIn,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import type { BrowserContext, Page, Request } from "@playwright/test";

const env = readAuthMailEnv();
const mail = coreMailFor(env, () => [DEMO, SECOND]);

const portalSchema = z.object({
  portal: z.object({
    donations: z.array(z.object({ id: z.string() })),
  }),
});

let both: Person | null = null;
let secondOnly: Person | null = null;
let stranger: Person | null = null;
let mailed: Person | null = null;

function requireRun() {
  test.skip(
    test.info().project.name !== "auth-mail-donor",
    "The donor portal only.",
  );
  test.skip(
    !zone,
    "Set AUTH_MAIL_DONOR_ACCOUNT_ADDRESSES=1: the server needs the zone.",
  );
  test.skip(!env?.dbUrl, "Needs a local Supabase stack.");

  if (!env || !both || !secondOnly || !stranger || !mailed) {
    throw new Error("The people of this run were not created.");
  }

  return { stack: env, both, secondOnly, stranger, mailed };
}

test.beforeAll(async () => {
  test.setTimeout(600_000);

  if (!env?.dbUrl || !zone || test.info().project.name !== "auth-mail-donor") {
    return;
  }

  both = await createPerson(env, "addresses-both", [
    { role: "donor", tenantId: DEMO },
    { role: "donor", tenantId: SECOND },
  ]);
  secondOnly = await createPerson(env, "addresses-second", [
    { role: "donor", tenantId: SECOND },
  ]);
  stranger = await createPerson(env, "addresses-stranger", []);
  mailed = await createPerson(env, "addresses-mailed", [
    { role: "donor", tenantId: DEMO },
    { role: "donor", tenantId: SECOND },
  ]);
  await setZone(env, zone);
  await giveOnce(env, both, first);
  await giveOnce(env, both, second);
  await warmUpRoutes(bare, [
    "/login",
    "/forgot-password",
    "/forgot-password/address",
    "/no-access",
    "/auth/claim",
    "/donor-dashboard",
    "/donor-dashboard/history",
    "/api/donor/portal",
    "/api/auth/signout",
  ]);
});

test.afterAll(async () => {
  if (!env?.dbUrl || !zone || test.info().project.name !== "auth-mail-donor") {
    return;
  }

  await setZone(env, null);
  await removeGift(env, first);
  await removeGift(env, second);

  for (const person of [both, secondOnly, stranger, mailed]) {
    await deletePerson(env, person);
  }
});

async function giftsShown(page: Page, at: Account): Promise<string[]> {
  const read = await nextRead(page, /^\/api\/donor\/portal$/, () =>
    page.goto(`${at.origin}/donor-dashboard/history`),
  );

  expect(new URL(page.url()).origin).toBe(at.origin);
  expect(read.status).toBe(200);
  expect(read.tenant).toBe(at.tenantId);

  return portalSchema.parse(read.json).portal.donations.map(({ id }) => id);
}

function collectAnswers(page: Page, origin: string) {
  const answers: Promise<string>[] = [];

  const keep = (request: Request) => {
    const url = new URL(request.url());

    if (url.origin !== origin || url.pathname.startsWith("/_next/static/")) {
      return;
    }

    answers.push(
      (async () => {
        const response = await request.response();
        const headers = JSON.stringify(await response?.allHeaders());
        const body = await response?.text().catch(() => "");

        return `${request.url()}\n${headers}\n${body ?? ""}`;
      })(),
    );
  };

  page.on("requestfinished", keep);

  return async () => {
    page.off("requestfinished", keep);

    return (await Promise.all(answers)).join("\n");
  };
}

const identityOf = (at: Account) => [
  at.tenantId,
  at.label,
  at.name,
  at.fundId,
  at.fund,
  at.giftId,
  at.donorId,
];

const CHOICE =
  /already have an account|another organi[sz]ation|other organi[sz]ation|choose an organi[sz]ation|switch organi[sz]ation/i;

async function arrival(page: Page, address: string, refusalFrom?: string) {
  await page.goto(address);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  if (new URL(address).origin === bare) {
    await expect(page).toHaveTitle(/^No access \| .+/);
    await expect(
      page.getByRole("link", {
        name: "Email me the address of my account",
        exact: true,
      }),
    ).toBeVisible();
  }

  if (refusalFrom) {
    await expect(page).toHaveTitle(`No access | ${refusalFrom}`);
    await expect(
      page
        .getByRole("main")
        .getByText(`Questions? Contact ${refusalFrom}.`, { exact: true }),
    ).toBeVisible();
  }

  const url = new URL(page.url());

  return {
    where: `${url.origin}${url.pathname}${url.search}`,
    title: await page.title(),
    words: await page.getByRole("main").ariaSnapshot(),
  };
}

const cookieHosts = async (context: BrowserContext) =>
  (await context.cookies()).map(({ domain }) => domain);

async function signOut(page: Page, origin: string) {
  const menu = page.getByRole("button", { name: /^Account menu for /i });
  await waitForHydratedControl(menu);
  await menu.click();

  const [answer] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url() === `${origin}/api/auth/signout` &&
        response.request().method() === "POST",
    ),
    page.getByRole("menuitem", { name: "Sign out", exact: true }).click(),
  ]);

  expect(answer.status()).toBe(200);
  await expect(page).toHaveURL(`${origin}/login?reason=signed_out`);
}

test("one browser holds two separate donor accounts, and neither names the other", async ({
  page,
  context,
}) => {
  test.setTimeout(600_000);
  const { both: person } = requireRun();
  const answers = collectAnswers(page, first.origin);

  await page.goto(`${first.origin}/login`);
  await expect(
    page.getByText(`Sign in to ${first.name}`).first(),
  ).toBeVisible();
  await enter(page, first.origin, person);
  await expect(giftsShown(page, first)).resolves.toEqual([first.giftId]);
  await page.goto(`${first.origin}/donor-dashboard`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(CHOICE);

  const heard = await answers();
  expect(heard).toContain(first.giftId);

  for (const word of identityOf(second)) {
    expect(heard).not.toContain(word);
  }

  const other = await context.newPage();
  await other.goto(`${second.origin}/donor-dashboard`);
  await expect(other).toHaveURL(
    (url) => url.origin === second.origin && url.pathname === "/login",
  );
  await enter(other, second.origin, person);
  await expect(giftsShown(other, second)).resolves.toEqual([second.giftId]);
  await expect(giftsShown(page, first)).resolves.toEqual([first.giftId]);

  const hosts = await cookieHosts(context);
  const allowed = [first, second].map((at) => new URL(at.origin).hostname);
  expect(new Set(hosts)).toEqual(new Set(allowed));

  for (const at of [first, second]) {
    const kept = await context.cookies(at.origin);
    const { hostname } = new URL(at.origin);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every(({ domain }) => domain === hostname)).toBe(true);
  }

  await signOut(page, first.origin);
  await page.goto(`${first.origin}/donor-dashboard`);
  await expect(page).toHaveURL(
    (url) => url.origin === first.origin && url.pathname === "/login",
  );
  await expect(giftsShown(other, second)).resolves.toEqual([second.giftId]);
});

test("a request at one organization's address never reaches the other", async ({
  page,
}) => {
  test.setTimeout(480_000);
  const { both: person } = requireRun();
  await enter(page, first.origin, person);
  await giftsShown(page, first);

  const secondRow = person.rows[`${SECOND}:donor`];
  const firstRow = person.rows[`${DEMO}:donor`];

  for (const headers of [
    { "x-asym-tenant": SECOND, "x-asym-assignment": secondRow },
    { "x-asym-tenant": DEMO, "x-asym-assignment": secondRow },
    { "x-asym-tenant": SECOND, "x-asym-assignment": firstRow },
    {
      "x-asym-tenant": SECOND,
      "x-asym-assignment": secondRow,
      "x-asym-account-tenant": SECOND,
    },
  ]) {
    const answer = await page.evaluate(async (sent) => {
      const response = await fetch("/api/donor/portal", {
        headers: Object.entries(sent).flatMap(
          ([name, value]): [string, string][] =>
            value === undefined ? [] : [[name, value]],
        ),
      });

      return { status: response.status, body: await response.text() };
    }, headers);

    expect(answer.status, JSON.stringify(headers)).toBeGreaterThanOrEqual(400);

    for (const word of identityOf(second)) {
      expect(answer.body).not.toContain(word);
    }
  }

  const planted = await page.evaluate(async (tenant) => {
    const response = await fetch("/api/donor/portal", {
      headers: { "x-asym-account-tenant": tenant },
    });

    return await response.text();
  }, SECOND);

  expect(planted).not.toContain(second.giftId);
});

const ACCOUNT = "x-asym-account-tenant";

const FORGED: Record<string, string>[] = [
  { [ACCOUNT]: SECOND },
  { "x-middleware-override-headers": ACCOUNT },
  { [`x-middleware-request-${ACCOUNT}`]: SECOND },
  {
    "x-middleware-override-headers": ACCOUNT,
    [`x-middleware-request-${ACCOUNT}`]: SECOND,
  },
  { "x-middleware-rewrite": `${second.origin}/api/donor/portal` },
  {
    [ACCOUNT]: SECOND,
    "x-middleware-subrequest": Array.from({ length: 5 }, () => "proxy").join(
      ":",
    ),
  },
  {
    [ACCOUNT]: SECOND,
    "x-middleware-subrequest": Array.from(
      { length: 5 },
      () => "middleware",
    ).join(":"),
  },
];

const FORGERIES: Record<string, string>[] = [
  ...FORGED,
  Object.fromEntries(FORGED.flatMap((headers) => Object.entries(headers))),
];

async function answerTo(
  page: Page,
  path: string,
  headers: Record<string, string> = {},
) {
  const answer = await page.evaluate(
    async ([address, sent]) => {
      const response = await fetch(address, {
        headers: sent,
        redirect: "follow",
      });

      return {
        status: response.status,
        where: response.url,
        body: await response.text(),
      };
    },
    [path, headers] as const,
  );

  return {
    ...answer,
    body: answer.body.replace(/"requestId":"[^"]+"/, '"requestId":""'),
  };
}

test("headers a client makes up change no answer, at an organization's address or the shared one", async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(600_000);
  const { both: person } = requireRun();
  await enter(page, first.origin, person);
  await expect(giftsShown(page, first)).resolves.toEqual([first.giftId]);

  const shared = await context.newPage();
  await signIn(shared, person.email, person.password);
  await arrival(shared, `${bare}/no-access`);

  for (const [at, own] of [
    [page, true],
    [shared, false],
  ] as const) {
    const plain = await answerTo(at, "/api/donor/portal");
    expect(plain.body.includes(first.giftId)).toBe(own);
    expect(plain.status === 200).toBe(own);
    const start = await answerTo(at, "/donor-dashboard");

    for (const headers of FORGERIES) {
      const label = JSON.stringify(headers);
      const answer = await answerTo(at, "/api/donor/portal", headers);
      expect(answer, label).toEqual(plain);
      const opened = await answerTo(at, "/donor-dashboard", headers);
      expect([opened.status, opened.where], label).toEqual([
        start.status,
        start.where,
      ]);

      for (const word of identityOf(second)) {
        expect(answer.body, label).not.toContain(word);
        expect(opened.body, label).not.toContain(word);
      }
    }
  }

  const visitor = await browser.newContext({ baseURL: first.origin });

  try {
    const signedOut = await visitor.newPage();
    await signedOut.goto(`${first.origin}/login`);
    await waitForHydratedForm(signedOut);
    const door = await answerTo(signedOut, "/login");
    expect(door.body).toContain(first.name);

    for (const headers of FORGERIES) {
      const label = JSON.stringify(headers);
      const answer = await answerTo(signedOut, "/login", headers);
      expect([answer.status, answer.where], label).toEqual([
        door.status,
        door.where,
      ]);
      expect(answer.body, label).toContain(first.name);

      for (const word of [second.name, second.tenantId]) {
        expect(answer.body, label).not.toContain(word);
      }
    }
  } finally {
    await visitor.close();
  }
});

async function routerRequest(
  context: BrowserContext,
  path: string,
  headers: Record<string, string>,
) {
  const options = { maxRedirects: 0, headers };
  const response = await context.request.get(`${bare}${path}`, options);
  const location = response.headers().location;

  if (location?.startsWith(`${path}&_rsc=`)) {
    return await context.request.get(`${bare}${location}`, options);
  }

  return response;
}

test("a protected link keeps the shared session until a portal bookmark opens as a page", async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const { secondOnly: person } = requireRun();
  const path = "/donor-dashboard/history?year=2025&gift=a%2Fb";
  await page.goto(`${bare}/login?next=%2Fauth%2Flink%2Fexample`);
  await waitForHydratedForm(page);
  await page.getByLabel("Email").fill(person.email);
  await page.getByLabel("Password", { exact: true }).fill(person.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(
    (url) => url.origin === bare && url.pathname === "/auth/link/example",
  );
  expect(await isSignedInAt(context, bare)).toBe(true);

  const prefetch = await routerRequest(context, path, {
    rsc: "1",
    "next-router-prefetch": "1",
  });

  expect(prefetch.headers().location).toBeUndefined();
  expect(await isSignedInAt(context, bare)).toBe(true);

  const data = await routerRequest(context, path, { rsc: "1" });
  expect(data.headers().location).toBe(`${second.origin}${path}`);
  expect(await isSignedInAt(context, bare)).toBe(true);

  const moved = await context.request.get(`${bare}${path}`, {
    maxRedirects: 0,
  });

  expect(moved.status()).toBe(307);
  expect(moved.headers().location).toBe(`${second.origin}${path}`);
  expect(await isSignedInAt(context, bare)).toBe(false);
});

test("a bookmark on the shared address leads to the sole account and a separate sign-in", async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const { secondOnly: person, stack } = requireRun();
  const own = account(SECOND, second.label, "Bayview school");
  await giveOnce(stack, person, own);

  try {
    await page.goto(`${bare}/login`);
    await waitForHydratedForm(page);
    await page.getByLabel("Email").fill(person.email);
    await page.getByLabel("Password", { exact: true }).fill(person.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(
      (url) => url.origin === second.origin && url.pathname === "/login",
    );
    await expect(
      page.getByRole("button", { name: "Use a password instead" }),
    ).toBeVisible();
    expect(await cookieHosts(context)).not.toContain(
      new URL(second.origin).hostname,
    );
    await enter(page, second.origin, person);
    await expect(giftsShown(page, own)).resolves.toEqual([own.giftId]);
    expect(await cookieHosts(context)).toContain(
      new URL(second.origin).hostname,
    );

    await signOut(page, second.origin);
    expect(await isSignedInAt(context, bare)).toBe(false);

    const shared = await context.request.get(`${bare}/api/donor/portal`);
    expect(shared.status()).toBe(401);
  } finally {
    await removeGift(stack, own);
  }
});

test("the shared address says the same to a person with two accounts and with none", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const { both: person, stranger: nobody } = requireRun();
  const seen: Awaited<ReturnType<typeof arrival>>[] = [];

  for (const visitor of [person, nobody]) {
    const context = await browser.newContext({ baseURL: bare });

    try {
      const page = await context.newPage();
      await signIn(page, visitor.email, visitor.password);
      seen.push(await arrival(page, `${bare}/no-access`));
      const portal = await arrival(page, `${bare}/donor-dashboard`);
      seen.push(portal);
      expect(portal.where).not.toContain("/donor-dashboard");
    } finally {
      await context.close();
    }
  }

  const [twoNotice, twoPortal, noneNotice, nonePortal] = seen;
  expect(twoNotice?.words).toContain("organization’s website");
  expect(noneNotice).toEqual(twoNotice);
  expect(nonePortal).toEqual(twoPortal);
});

test("an address refuses the password of a donor of another organization as it refuses a stranger's", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const { secondOnly: elsewhere, stranger: nobody } = requireRun();
  const seen: unknown[] = [];

  for (const visitor of [elsewhere, nobody]) {
    const context = await browser.newContext({ baseURL: first.origin });

    try {
      const page = await context.newPage();
      const answers = collectAnswers(page, first.origin);
      await page.goto(`${first.origin}/login`);
      await waitForHydratedForm(page);
      await enterPassword(page, visitor);
      await expect(
        page.getByText(/^We couldn’t sign you in with that email and password/),
      ).toBeVisible();
      const refusal = await page.getByRole("main").ariaSnapshot();
      expect(await isSignedInAt(context, first.origin)).toBe(false);
      const portal = await arrival(page, `${first.origin}/donor-dashboard`);

      const notice = await arrival(
        page,
        `${first.origin}/no-access`,
        first.name,
      );

      seen.push({
        refusal: refusal
          .replaceAll(visitor.email, "ADDRESS")
          .replaceAll(visitor.password, "PASSWORD"),
        portal,
        notice,
      });
      expect(portal.where).toBe(
        `${first.origin}/login?next=%2Fdonor-dashboard`,
      );
      expect(refusal).not.toMatch(CHOICE);
      expect(portal.words).not.toMatch(CHOICE);
      const heard = await answers();
      expect(heard).not.toContain(second.name);
      expect(heard).not.toContain(second.label);
    } finally {
      await context.close();
    }
  }

  expect(seen[1]).toEqual(seen[0]);
});

test("a name that belongs to no organization answers 404 on every path", async ({
  request,
}) => {
  requireRun();

  for (const path of [
    "/",
    "/login",
    "/home",
    "/nope",
    "/admin",
    "/donor-dashboard",
    "/auth/hand-off?site=x",
    "/api/donor/portal",
  ]) {
    const answer = await request.get(`http://unknown-${tag}.${zone}${path}`, {
      maxRedirects: 0,
    });

    expect(answer.status(), path).toBe(404);
  }
});

test("the account address form fits a narrow screen with larger text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`${bare}/forgot-password/address`);
  await waitForHydratedForm(page);

  const submit = page.getByRole("button", {
    name: "Email me the address of my account",
  });

  await expect(submit).toBeVisible();

  for (const size of ["100%", "200%"]) {
    await page.evaluate(async (value) => {
      document.documentElement.style.fontSize = value;
      await document.fonts.ready;
    }, size);

    const overflow = await submit.evaluate((button) => ({
      page: document.documentElement.scrollWidth - innerWidth,
      labelWidth: button.scrollWidth - button.clientWidth,
      labelHeight: button.scrollHeight - button.clientHeight,
    }));

    expect(overflow, size).toEqual({ page: 0, labelWidth: 0, labelHeight: 0 });
  }
});

test("the shared address mails a person the address of each account, and tells nobody whether it did", async ({
  page,
}) => {
  test.setTimeout(480_000);
  const { mailed: person } = requireRun();
  const nobody = person.email.replace("@", "-nobody@");
  const shown: string[] = [];

  for (const email of [nobody, person.email]) {
    await page.goto(`${bare}/login`);
    await waitForHydratedForm(page);
    await page
      .getByRole("link", { name: "Email me the address of my account" })
      .click();
    await expect(page).toHaveURL(`${bare}/forgot-password/address`);
    await waitForHydratedForm(page);
    await page.getByRole("textbox", { name: "Email" }).fill(email);
    await page
      .getByRole("button", { name: "Email me the address of my account" })
      .click();
    await expect(
      page.getByRole("heading", { name: "Check your email" }),
    ).toBeVisible();

    const words = await page
      .getByRole("main")
      .getByRole("status")
      .ariaSnapshot();

    shown.push(words.replaceAll(email, "ADDRESS"));
  }

  expect(shown[0]).toBe(shown[1]);

  const sentTo = (email: string) =>
    mail
      .stub()
      .sent.filter(({ body }) => body.to[0] === email)
      .map(({ body }) => body);

  await expect
    .poll(() => sentTo(person.email).length, { timeout: 120_000 })
    .toBe(2);
  expect(sentTo(nobody)).toEqual([]);

  for (const [own, other] of [
    [first, second],
    [second, first],
  ] as const) {
    const mine = sentTo(person.email).filter(({ text }) =>
      text.includes(`${own.origin}/login`),
    );

    expect(mine).toHaveLength(1);
    expect(JSON.stringify(mine)).not.toContain(other.label);
  }

  await page.goto(`${first.origin}/forgot-password/address`);
  await expect(page).toHaveURL(`${first.origin}/login`);
});

test("a recovery link opens on the address where it was asked for, and one mailed before on the shared address", async ({
  page,
  browser,
}) => {
  test.setTimeout(480_000);
  const { stack, mailed: person } = requireRun();

  const recoveries = () =>
    mail
      .stub()
      .sent.filter(
        ({ body }) =>
          body.to[0] === person.email &&
          body.subject.startsWith("Reset your password for "),
      )
      .map(({ body }) => /open this link: (\S+)/.exec(body.text)?.[1] ?? "");

  const askFromAnOlderPage = async () => {
    await page.goto(`${first.origin}/forgot-password`);
    await expect(page).toHaveURL(`${first.origin}/login`);

    const status = await page.evaluate(async (email) => {
      const answer = await fetch("/api/auth/recovery", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });

      return answer.status;
    }, person.email);

    expect(status).toBe(200);
  };

  const askedLink = async () => {
    const count = recoveries().length;
    await askFromAnOlderPage();
    await expect
      .poll(() => recoveries().length, { timeout: 120_000 })
      .toBe(count + 1);

    return new URL(recoveries()[count] ?? "");
  };

  await setZone(stack, null);
  const before = await askedLink();
  await setZone(stack, zone ?? null);
  expect(before.origin).toBe(bare);

  const early = await browser.newContext();

  try {
    const opened = await early.newPage();
    const status = await pressCoreLink(opened, before.href, before.pathname);
    expect(status).toBeLessThan(400);
    expect(new URL(opened.url()).origin).toBe(bare);
  } finally {
    await early.close();
  }

  const after = await askedLink();
  expect(after.origin).toBe(first.origin);

  const elsewhere = await pressCoreLink(
    page,
    `${second.origin}${after.pathname}${after.hash}`,
    after.pathname,
  );

  expect(elsewhere).toBe(410);

  const status = await pressCoreLink(page, after.href, after.pathname);
  expect(status).toBeLessThan(400);
  expect(new URL(page.url()).origin).toBe(first.origin);
});
