import { expect, test } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { z } from "zod";

import {
  deleteUser,
  readAuthMailEnv,
  removeGiverDonor,
  seedGiverDonor,
  uniqueTestEmail,
  waitForHydratedControl,
  waitForHydratedForm,
  warmUpRoutes,
} from "./helpers/auth-mail";
import type { AuthMailEnv } from "./helpers/auth-mail";
import {
  coreMailFor,
  entrySiteOf,
  pressCoreLink,
} from "./helpers/auth-mail-core";
import {
  bare,
  enter,
  enterPassword,
  first,
  isSignedInAt,
  second,
  setZone,
  zone,
} from "./helpers/donor-account-addresses";
import type { Account } from "./helpers/donor-account-addresses";
import {
  JOURNEY_PUBLISHABLE_KEY,
  stubStripeAtTheNetwork,
} from "./helpers/guest-giving";
import {
  createPerson,
  deletePerson,
  DEMO,
  ownerIds,
  SECOND,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";

const env = readAuthMailEnv();
const mail = coreMailFor(env, () => [DEMO, SECOND]);
const GENERATED = "donor-login.invalid";

const missionControl = `http://localhost:${process.env.AUTH_MAIL_ADMIN_PORT || 3130}`;

const mailboxes: string[] = [];
const givers: { tenantId: string; donorId: string }[] = [];
const mailed = new Map<string, number>();

let staff: Person | null = null;

const sessionSchema = z.object({
  user: z.object({ id: z.string(), email: z.string() }).nullable(),
});

const mailpitSchema = z.object({ messages_count: z.number() });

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

  if (!env?.dbUrl || !staff) {
    throw new Error("The person of this run was not created.");
  }

  return { stack: env, dbUrl: env.dbUrl, staff };
}

const loginsOf = (stack: AuthMailEnv, email: string) =>
  ownerIds(
    stack,
    `select u.id from auth.users u where lower(u.email) = $1
      union
     select d.user_id from private.donor_logins d where d.mailbox = $1 and d.user_id is not null`,
    [email],
  );

async function donorIn(dbUrl: string, email: string, at: Account) {
  givers.push({
    tenantId: at.tenantId,
    donorId: await seedGiverDonor(dbUrl, email, at.tenantId),
  });
}

function mailbox(word: string) {
  const email = uniqueTestEmail(`separate-${word}`);
  mailboxes.push(email);

  return email;
}

test.beforeAll(async () => {
  test.setTimeout(600_000);

  if (!env?.dbUrl || !zone || test.info().project.name !== "auth-mail-donor") {
    return;
  }

  staff = await createPerson(env, "separate-staff", [
    { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
  ]);
  mailboxes.push(staff.email);
  await setZone(env, zone);
  await warmUpRoutes(bare, [
    "/login",
    "/checkout",
    "/no-access",
    "/forgot-password/reset",
    "/donor-dashboard",
    "/donor-dashboard/settings",
    "/api/auth/session",
    "/api/donor/portal",
  ]);
});

test.afterAll(async () => {
  if (!env?.dbUrl || !zone || test.info().project.name !== "auth-mail-donor") {
    return;
  }

  for (const { tenantId, donorId } of givers) {
    await removeGiverDonor(env.dbUrl, donorId, tenantId);
  }

  for (const email of mailboxes) {
    for (const userId of await loginsOf(env, email)) {
      if (userId !== staff?.userId) {
        await deleteUser(env, userId);
      }
    }
  }

  await deletePerson(env, staff);
  await setZone(env, null);

  for (const email of mailboxes) {
    expect(
      await loginsOf(env, email),
      "nothing of the mailbox is left",
    ).toEqual([]);
  }
});

async function nextMail(email: string, at: Account) {
  const count = (mailed.get(email) ?? 0) + 1;
  mailed.set(email, count);
  const sent = await mail.link(email, count);
  expect(new URL(sent.link).origin).toBe(at.origin);

  return sent;
}

async function accountAddressMailed(email: string) {
  const count = (mailed.get(email) ?? 0) + 1;
  mailed.set(email, count);

  const mails = () =>
    mail.stub().sent.filter(({ body }) => body.to[0] === email);

  await expect.poll(() => mails().length, { timeout: 120_000 }).toBe(count);

  return /sign in here: (\S+)/.exec(mails().at(-1)?.body.text ?? "")?.[1] ?? "";
}

async function askForMail(page: Page, email: string) {
  await waitForHydratedForm(page);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(
    page.getByRole("heading", { name: "Check your email" }),
  ).toBeVisible();
}

async function signInByMail(page: Page, at: Account, email: string) {
  await page.goto(`${at.origin}/login`);
  await askForMail(page, email);
  const { link, path } = await nextMail(email, at);
  expect(await pressCoreLink(page, link, path)).toBe(303);
}

const postTo = (page: Page, path: string, body: Record<string, string>) =>
  page.evaluate(
    async ([address, sent]) => {
      const answer = await fetch(address, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(sent),
      });

      return answer.status;
    },
    [path, body] as const,
  );

async function signOutWithNoPortalPageOpen(page: Page, at: Account) {
  await page.goto(`${at.origin}/api/auth/session`);
  expect(await postTo(page, "/api/auth/signout", {})).toBe(200);
}

const atPath = (at: Account, path: string) => (url: URL) =>
  url.origin === at.origin && url.pathname === path;

async function setFirstPassword(page: Page, at: Account, password: string) {
  await expect(page).toHaveURL(atPath(at, "/donor-dashboard"));
  await waitForHydratedForm(page);
  await page.getByRole("link", { name: "Set a password" }).click();
  await expect(
    page.getByRole("heading", { name: "Choose a new password" }),
  ).toBeVisible();
  await waitForHydratedForm(page);
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Confirm new password").fill(password);

  const saved = page.waitForResponse(
    (answer) => new URL(answer.url()).pathname === "/api/auth/password",
  );

  await page.getByRole("button", { name: "Save new password" }).click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByLabel("New password", { exact: true })).toBeHidden();
  await expect(async () => {
    await page.goto(`${at.origin}/donor-dashboard`);
  }).toPass({ timeout: 120_000 });
  await expect(page).toHaveURL(atPath(at, "/donor-dashboard"));
}

async function expectRefused(
  browserContext: BrowserContext,
  at: Account,
  credentials: { email: string; password: string },
) {
  const page = await browserContext.newPage();
  await page.goto(`${at.origin}/login`);
  await waitForHydratedForm(page);
  await enterPassword(page, credentials);
  await expect(
    page.getByText(/^We couldn’t sign you in with that email and password/),
  ).toBeVisible();
  expect(await isSignedInAt(browserContext, at.origin)).toBe(false);
  await page.close();
}

async function openIn(context: BrowserContext, address: string) {
  const page = await context.newPage();

  try {
    const answer = await page.goto(address);

    if (!answer) {
      throw new Error(`No answer from ${address}`);
    }

    return { status: answer.status(), body: await answer.text() };
  } finally {
    await page.close();
  }
}

const portalStatus = async (context: BrowserContext, origin: string) =>
  (await openIn(context, `${origin}/api/donor/portal`)).status;

async function whoAt(context: BrowserContext, origin: string) {
  const answer = await openIn(context, `${origin}/api/auth/session`);
  const { user } = sessionSchema.parse(JSON.parse(answer.body));

  return user;
}

function hear(context: BrowserContext) {
  const heard: Promise<string>[] = [];

  context.on("requestfinished", (request) => {
    if (new URL(request.url()).pathname.startsWith("/_next/static/")) {
      return;
    }

    heard.push(
      (async () => {
        const response = await request.response();
        const headers = JSON.stringify(await response?.allHeaders());
        const body = await response?.text().catch(() => "");

        return `${request.url()}\n${headers}\n${body ?? ""}`;
      })(),
    );
  });

  return async () => (await Promise.all(heard)).join("\n");
}

test("one mailbox has a login of its own at each organization: password, reset, other devices and a new address at one leave the other alone", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const { stack, dbUrl } = requireRun();
  const email = mailbox("mailbox");
  const newEmail = mailbox("mailbox-new");
  const ofFirst = "a phrase for the first";
  const ofSecond = "a phrase for the second";
  const reset = "a later phrase for the first";
  await donorIn(dbUrl, email, first);
  await donorIn(dbUrl, email, second);

  const here = await browser.newContext();
  const elsewhere = await browser.newContext();

  try {
    const heard = [hear(here), hear(elsewhere)];
    const page = await here.newPage();
    const other = await here.newPage();
    await signInByMail(page, first, email);
    await setFirstPassword(page, first, ofFirst);
    expect(await isSignedInAt(here, second.origin)).toBe(false);
    await signInByMail(other, second, email);
    await setFirstPassword(other, second, ofSecond);

    const own = await whoAt(here, first.origin);
    const others = await whoAt(here, second.origin);
    expect([own?.email, others?.email]).toEqual([email, email]);
    expect(own?.id).not.toBe(others?.id);
    await expect(loginsOf(stack, email)).resolves.toHaveLength(2);

    await expectRefused(elsewhere, first, { email, password: ofSecond });
    await expectRefused(elsewhere, second, { email, password: ofFirst });
    const away = await elsewhere.newPage();
    await enter(away, first.origin, { email, password: ofFirst });
    await enter(away, second.origin, { email, password: ofSecond });

    expect(await postTo(page, "/api/auth/recovery", { email })).toBe(200);
    const recovery = await nextMail(email, first);
    expect(await pressCoreLink(page, recovery.link, recovery.path)).toBe(200);
    await page.getByLabel("New password").fill(reset);
    await page.getByRole("button", { name: "Save new password" }).click();
    await expect(page).toHaveURL(atPath(first, "/donor-dashboard"));
    expect(await portalStatus(elsewhere, first.origin)).toBe(401);
    expect(await portalStatus(elsewhere, second.origin)).toBe(200);
    expect(await portalStatus(here, second.origin)).toBe(200);

    await enter(away, first.origin, { email, password: reset });
    await page.goto(`${first.origin}/donor-dashboard/settings`);

    const security = page.getByRole("tab", { name: /security/i });
    await waitForHydratedControl(security);
    await security.click();
    await expect(security).toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "Sign out other devices" }).click();
    await expect(
      page.getByText("You’re signed out everywhere else."),
    ).toBeVisible();
    expect(await portalStatus(elsewhere, first.origin)).toBe(401);
    expect(await portalStatus(elsewhere, second.origin)).toBe(200);

    const form = page.getByRole("form", { name: "Change sign-in email" });
    await form.getByLabel("New sign-in email").fill(newEmail);
    await form.getByLabel("Current password").fill(reset);
    await form.getByRole("button", { name: "Request email change" }).click();
    await expect(form.getByRole("status")).toContainText("Request received.");
    const toCurrent = await nextMail(email, first);
    const toNew = await nextMail(newEmail, first);

    for (const { link, path } of [toCurrent, toNew]) {
      expect(await pressCoreLink(page, link, path)).toBe(200);
      await page.getByRole("button", { name: "Confirm" }).click();
    }

    await expect(
      page.getByRole("heading", { name: "Your sign-in e-mail is changed" }),
    ).toBeVisible();
    expect((await whoAt(here, first.origin))?.email).toBe(newEmail);
    expect((await whoAt(here, second.origin))?.email).toBe(email);
    expect(await portalStatus(here, second.origin)).toBe(200);

    const later = await browser.newContext();

    try {
      await expectRefused(later, first, { email, password: reset });
      await expectRefused(later, second, {
        email: newEmail,
        password: ofSecond,
      });
      const fresh = await later.newPage();
      await enter(fresh, first.origin, { email: newEmail, password: reset });
      await enter(fresh, second.origin, { email, password: ofSecond });
    } finally {
      await later.close();
    }

    for (const words of heard) {
      expect(await words()).not.toContain(GENERATED);
    }

    expect(JSON.stringify(mail.stub().sent)).not.toContain(GENERATED);

    for (const recipient of [email, newEmail, GENERATED]) {
      const caught = await fetch(
        `${stack.mailUrl}/api/v1/search?query=${encodeURIComponent(`to:"${recipient}"`)}`,
      );

      expect(
        mailpitSchema.parse(await caught.json()).messages_count,
        "the sign-in server itself mails nobody",
      ).toBe(0);
    }
  } finally {
    await here.close();
    await elsewhere.close();
  }
});

test("a staff member who gives is signed in to Mission Control and to the donor account side by side, with a login for each", async ({
  page,
  context,
}) => {
  test.setTimeout(600_000);
  const { dbUrl, staff: person } = requireRun();
  await donorIn(dbUrl, person.email, first);
  await page.goto(`${missionControl}/login`);
  await waitForHydratedForm(page);
  await page.getByLabel("Email").fill(person.email);
  await page.getByLabel("Password", { exact: true }).fill(person.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(
    (url) =>
      url.origin === missionControl && !url.pathname.startsWith("/login"),
  );

  const donor = await context.newPage();
  await expectRefused(context, first, person);
  await signInByMail(donor, first, person.email);
  await expect(donor).toHaveURL(atPath(first, "/donor-dashboard"));

  const working = await whoAt(context, missionControl);
  const giving = await whoAt(context, first.origin);
  expect(working).toEqual({ id: person.userId, email: person.email });
  expect(giving?.email).toBe(person.email);
  expect(giving?.id).not.toBe(person.userId);

  expect(await postTo(donor, "/api/auth/signout", {})).toBe(200);
  expect(await portalStatus(context, first.origin)).toBe(401);
  expect((await whoAt(context, missionControl))?.id).toBe(person.userId);
});

test("the mails and the checkout of the shared address lead to the organization's own address and begin no session before it, so signing out there ends all of it", async ({
  page,
  context,
}) => {
  test.setTimeout(600_000);
  const { stack, dbUrl } = requireRun();
  const email = mailbox("shared");
  const password = "a phrase for this account";
  await donorIn(dbUrl, email, first);
  await signInByMail(page, first, email);
  await setFirstPassword(page, first, password);
  await signOutWithNoPortalPageOpen(page, first);
  await context.clearCookies();

  await page.goto(`${bare}/login`);
  expect(await postTo(page, "/api/auth/account-address", { email })).toBe(200);
  await page.goto(await accountAddressMailed(email));
  await expect(page).toHaveURL((url) => url.origin === first.origin);
  expect(await isSignedInAt(context, bare)).toBe(false);

  expect(await postTo(page, "/api/auth/recovery", { email })).toBe(200);
  const { link, path } = await nextMail(email, first);
  expect(await pressCoreLink(page, link, path)).toBe(200);
  await page.getByLabel("New password").fill(`${password} again`);
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page).toHaveURL(atPath(first, "/donor-dashboard"));

  const arrival = new URLSearchParams({
    site: await entrySiteOf(stack, DEMO),
    to: "checkout",
    amount: "25",
  });

  await page.goto(`${bare}/auth/hand-off?${arrival.toString()}`);
  await expect(page).toHaveURL(atPath(first, "/checkout"));
  await waitForHydratedForm(page);
  expect(await portalStatus(context, first.origin)).toBe(200);
  expect(await isSignedInAt(context, bare)).toBe(false);

  expect(await postTo(page, "/api/auth/signout", {})).toBe(200);
  expect(await portalStatus(context, first.origin)).toBe(401);
  expect(await portalStatus(context, bare)).toBe(401);
});

test("a signed-out donor signs in on the organization's address and is asked for the card there, with the gift and the login of that organization", async ({
  page,
  context,
}) => {
  test.setTimeout(600_000);
  const { stack, dbUrl } = requireRun();
  const email = mailbox("checkout");
  await donorIn(dbUrl, email, first);
  const toStripe = await stubStripeAtTheNetwork(page);
  const configReads: string[] = [];
  const visited = new Set<string>();

  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) {
      visited.add(new URL(frame.url()).origin);
    }
  });

  await context.route("https://challenges.cloudflare.com/**", (route) =>
    route.abort(),
  );
  await context.route("**/api/checkout/config", async (route) => {
    configReads.push(new URL(route.request().url()).origin);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        publishableKey: JOURNEY_PUBLISHABLE_KEY,
        connectedAccountId: "acct_separatelogins",
        wayBackHost: null,
        recipientName: first.fund,
      }),
    });
  });

  const arrival = new URLSearchParams({
    site: await entrySiteOf(stack, DEMO),
    to: "checkout",
    fund_id: first.fundId,
    amount: "25",
  });

  await page.goto(`${first.origin}/auth/hand-off?${arrival.toString()}`);
  await expect(page).toHaveURL(atPath(first, "/login"));
  await askForMail(page, email);
  await nextMail(email, first);

  const text = mail.stub().sent.findLast(({ body }) => body.to[0] === email)
    ?.body.text;

  await page
    .getByLabel("Code from the email")
    .fill(/asked: (\d{4} \d{4})/.exec(text ?? "")?.[1] ?? "");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  await expect(page).toHaveURL(atPath(first, "/checkout"));
  expect(new URL(page.url()).searchParams.get("fund_id")).toBe(first.fundId);
  await expect(page.getByText(`Giving as ${email}`)).toBeVisible();
  await expect(page.getByTestId("stripe-stub-payment")).toBeVisible();
  await expect(page.getByRole("button", { name: "Give $25.00" })).toBeEnabled();

  expect([...visited]).toEqual([first.origin]);
  expect(new Set(configReads)).toEqual(new Set([first.origin]));
  expect(toStripe).toEqual([]);
  expect(await page.content()).not.toContain(GENERATED);
  expect((await whoAt(context, first.origin))?.email).toBe(email);
  expect(await isSignedInAt(context, bare)).toBe(false);
  expect(await loginsOf(stack, email)).toHaveLength(1);
});
