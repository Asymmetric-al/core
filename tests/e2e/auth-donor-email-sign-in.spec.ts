import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";

import {
  deleteUser,
  findUserIdByEmail,
  readAuthMailEnv,
  removeGiverDonor,
  seedGiverDonor,
  uniqueTestEmail,
  waitForHydratedForm,
  warmUpRoutes,
} from "./helpers/auth-mail";
import {
  CORE_SENDER_NAME,
  coreMailFor,
  entrySiteOf,
  pressCoreLink,
} from "./helpers/auth-mail-core";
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
  zone,
} from "./helpers/donor-account-addresses";
import type { Account } from "./helpers/donor-account-addresses";
import { waitForMotionToEnd } from "./helpers/overlay";
import {
  createPerson,
  deletePerson,
  DEMO,
  SECOND,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";

const env = readAuthMailEnv();
const mail = coreMailFor(env, () => [DEMO, SECOND]);
const NARROW = { width: 320, height: 720 };
const WIDE = { width: 1280, height: 800 };
const mailboxes: string[] = [];
const givers: string[] = [];

let both: Person | null = null;

const mailbox = (word: string) => {
  const email = uniqueTestEmail(`sign-in-${word}`);
  mailboxes.push(email);

  return email;
};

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

  if (!env?.dbUrl || !both) {
    throw new Error("The person of this run was not created.");
  }

  return { stack: env, dbUrl: env.dbUrl, both };
}

test.beforeAll(async () => {
  test.setTimeout(600_000);

  if (!env?.dbUrl || !zone || test.info().project.name !== "auth-mail-donor") {
    return;
  }

  both = await createPerson(env, "sign-in-both", [
    { role: "donor", tenantId: DEMO },
    { role: "donor", tenantId: SECOND },
  ]);
  await setZone(env, zone);
  await giveOnce(env, both, first);
  await giveOnce(env, both, second);
  await warmUpRoutes(bare, [
    "/login",
    "/register",
    "/no-access",
    "/auth/claim",
    "/forgot-password/reset",
    "/donor-dashboard",
    "/donor-dashboard/settings",
    "/api/auth/session",
  ]);
});

test.afterAll(async () => {
  if (!env?.dbUrl || !zone || test.info().project.name !== "auth-mail-donor") {
    return;
  }

  await setZone(env, null);

  for (const donorId of givers) {
    await removeGiverDonor(env.dbUrl, donorId);
  }

  for (const email of mailboxes) {
    const userId = await findUserIdByEmail(env, email);

    if (userId) {
      await deleteUser(env, userId);
    }
  }

  await removeGift(env, first);
  await removeGift(env, second);
  await deletePerson(env, both);
});

async function expectAccessible(page: Page) {
  await waitForMotionToEnd(page.locator("html"));

  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  expect(violations.map(({ id, nodes }) => [id, nodes[0]?.html])).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    "nothing is wider than the window",
  ).toBe(true);
}

async function tabTo(page: Page, name: string) {
  const target = page.getByRole("button", { name, exact: true });

  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(target).toBeFocused({ timeout: 100 });
  }).toPass({ timeout: 10_000, intervals: [0] });
}

async function askForMail(page: Page, email: string) {
  await waitForHydratedForm(page);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(
    page.getByRole("heading", { name: "Check your email" }),
  ).toBeVisible();
}

async function mailedTo(email: string, at: Account, count = 1) {
  const sent = await mail.link(email, count);
  expect(new URL(sent.link).origin).toBe(at.origin);
  expect(sent.subject).toBe(`Sign in to ${CORE_SENDER_NAME}`);

  const text = mail
    .stub()
    .sent.filter(({ body }) => body.to[0] === email)
    .at(count - 1)?.body.text;

  const code = /asked: (\d{4} \d{4})/.exec(text ?? "")?.[1];

  if (!code) {
    throw new Error("The mail has no code.");
  }

  return { ...sent, code };
}

async function enterCode(page: Page, code: string) {
  await page.getByLabel("Code from the email").fill(code);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

const signedInAs = (page: Page, email: string) =>
  page.getByText(`You’re signed in as ${email}.`);

const at = (origin: string, path: string) => (url: URL) =>
  url.origin === origin && url.pathname === path;

async function contextsOf(
  open: () => Promise<BrowserContext>,
  work: (asking: BrowserContext, other: BrowserContext) => Promise<void>,
) {
  const contexts = [await open(), await open()] as const;

  try {
    await work(...contexts);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
}

async function giveRecord(dbUrl: string, email: string) {
  givers.push(await seedGiverDonor(dbUrl, email));
}

for (const { name, viewport, prepare, path, heading } of [
  {
    name: "a phone, with a giving record that waits",
    viewport: NARROW,
    prepare: giveRecord,
    path: "/donor-dashboard",
    heading: /./,
  },
  {
    name: "a desktop, without a giving record",
    viewport: WIDE,
    prepare: async () => {},
    path: "/no-access",
    heading: "No giving history yet",
  },
]) {
  test(`a person signs in by the keyboard with the code of the mail, on ${name}`, async ({
    page,
    context,
  }) => {
    test.setTimeout(480_000);
    const { dbUrl } = requireRun();
    const email = mailbox("code");
    await prepare(dbUrl, email);
    await page.setViewportSize(viewport);
    await page.goto(`${first.origin}/login`);
    await waitForHydratedForm(page);
    await expect(page).toHaveTitle(new RegExp(first.name));
    await expect(
      page.getByRole("heading", { name: `Sign in to ${first.name}` }),
    ).toBeVisible();
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
    await expectAccessible(page);

    await page.getByLabel("Email", { exact: true }).focus();
    await page.keyboard.insertText(email);
    await tabTo(page, "Email me a link");
    await page.keyboard.press("Enter");
    const step = page.getByRole("heading", { name: "Check your email" });
    await expect(step).toBeFocused();
    await expect(
      page.getByText(
        `If we can send to ${email}, a link and a code are on their way.`,
      ),
    ).toBeVisible();
    await expectAccessible(page);
    const { code } = await mailedTo(email, first);

    await page.reload();
    await waitForHydratedForm(page);
    await expect(step).toBeVisible();
    await expect(
      page.getByText(
        "If we can send to your address, a link and a code are on their way.",
      ),
    ).toBeVisible();

    const field = page.getByLabel("Code from the email");
    await field.focus();
    await page.keyboard.insertText(
      code === "0000 0000" ? "0000 0001" : "0000 0000",
    );
    await page.keyboard.press("Enter");
    await expect(
      page.getByText("That code didn’t work. Check it, or send a new email."),
    ).toBeVisible();
    await expect(field).toBeFocused();
    await expectAccessible(page);
    expect(await isSignedInAt(context, first.origin)).toBe(false);

    await field.press("ControlOrMeta+A");
    await page.keyboard.insertText(code);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(at(first.origin, path));
    expect(await isSignedInAt(context, first.origin)).toBe(true);
    await expect(
      page.getByRole("heading", { name: heading, level: 1 }),
    ).toBeVisible();
    await expectAccessible(page);
    await expect(signedInAs(page, email)).toHaveCount(0);
  });
}

test("a link opened in another browser signs in only that one, which says once who is signed in", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  requireRun();
  const email = mailbox("other-browser");

  await contextsOf(
    () => browser.newContext({ viewport: NARROW }),
    async (asking, other) => {
      const page = await asking.newPage();
      await page.goto(`${first.origin}/login`);
      await askForMail(page, email);
      const { link, path } = await mailedTo(email, first);

      const opened = await other.newPage();
      expect(await pressCoreLink(opened, link, path)).toBe(303);
      await expect(opened).toHaveURL(at(first.origin, "/no-access"));
      await expect(signedInAs(opened, email)).toBeVisible();
      await expect(
        opened.getByRole("button", { name: "Not you? Sign out" }),
      ).toBeVisible();
      await expectAccessible(opened);
      await opened.reload();
      await waitForHydratedForm(opened);
      await expect(
        opened.getByRole("heading", { name: "No giving history yet" }),
      ).toBeVisible();
      await expect(signedInAs(opened, email)).toHaveCount(0);
      expect(await isSignedInAt(other, first.origin)).toBe(true);

      expect(await isSignedInAt(asking, first.origin)).toBe(false);
      await page.goto(`${first.origin}/donor-dashboard`);
      await expect(page).toHaveURL(at(first.origin, "/login"));
      await waitForHydratedForm(page);
      await expect(signedInAs(page, email)).toHaveCount(0);

      const replay = await asking.newPage();
      expect(await pressCoreLink(replay, link, path)).toBe(410);
      expect(await isSignedInAt(asking, first.origin)).toBe(false);
    },
  );
});

async function openMailInOtherBrowser(
  asking: BrowserContext,
  other: BrowserContext,
  email: string,
) {
  const page = await asking.newPage();
  await page.goto(`${first.origin}/login`);
  await askForMail(page, email);
  const { link, path } = await mailedTo(email, first);

  const opened = await other.newPage();
  expect(await pressCoreLink(opened, link, path)).toBe(303);

  return opened;
}

async function signOutFromNotice(
  opened: Page,
  asking: BrowserContext,
  email: string,
) {
  await expect(signedInAs(opened, email)).toBeVisible();
  expect(await isSignedInAt(opened.context(), first.origin)).toBe(true);
  expect(await isSignedInAt(asking, first.origin)).toBe(false);

  await opened.getByRole("button", { name: "Not you? Sign out" }).click();
  await expect(opened).toHaveURL(at(first.origin, "/login"));
  await expect
    .poll(() => isSignedInAt(opened.context(), first.origin))
    .toBe(false);
  expect(await isSignedInAt(asking, first.origin)).toBe(false);
}

test("a linked donor opening a link in another browser can identify the account and sign out on the dashboard", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const { stack } = requireRun();
  const org = account(DEMO, first.label, "Portal arrival");

  const donor = await createPerson(stack, "portal-link", [
    { role: "donor", tenantId: org.tenantId },
  ]);

  try {
    await giveOnce(stack, donor, org);
    await contextsOf(
      () => browser.newContext({ viewport: NARROW }),
      async (asking, other) => {
        const opened = await openMailInOtherBrowser(asking, other, donor.email);
        await expect(opened).toHaveURL(at(first.origin, "/donor-dashboard"));
        await expect(opened).toHaveTitle(first.name);

        const welcome = opened.getByRole("heading", {
          level: 1,
          name: /^Welcome back/,
        });

        await expect(welcome).toBeVisible();
        await signOutFromNotice(opened, asking, donor.email);
        await opened.goto(`${first.origin}/donor-dashboard`);
        await expect(opened).toHaveURL(at(first.origin, "/login"));
        await expect(
          opened.getByRole("heading", { name: `Sign in to ${first.name}` }),
        ).toBeVisible();
        await expect(welcome).toHaveCount(0);
        await expect(signedInAs(opened, donor.email)).toHaveCount(0);
      },
    );
  } finally {
    await removeGift(stack, org);
    await deletePerson(stack, donor);
  }
});

test("an unlinked donor opening a link in another browser can identify the account and sign out on the claim page", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const { stack } = requireRun();

  const donor = await createPerson(stack, "claim-link", [
    { role: "donor", tenantId: first.tenantId },
  ]);

  try {
    await contextsOf(
      () => browser.newContext({ viewport: NARROW }),
      async (asking, other) => {
        const opened = await openMailInOtherBrowser(asking, other, donor.email);
        await expect(opened).toHaveURL(at(first.origin, "/auth/claim"));
        await expect(opened).toHaveTitle(
          `Add your giving history | ${first.name}`,
        );
        await expect(
          opened.getByRole("heading", {
            level: 1,
            name: "Add your giving history",
          }),
        ).toBeVisible();
        await signOutFromNotice(opened, asking, donor.email);
        await opened.goto(`${first.origin}/auth/claim`);
        await expect(
          opened.getByRole("link", { name: "Sign in", exact: true }),
        ).toBeVisible();
        await expect(signedInAs(opened, donor.email)).toHaveCount(0);
      },
    );
  } finally {
    await deletePerson(stack, donor);
  }
});

test("a suspended organization's donor can identify the account and sign out after opening the link in another browser", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const { stack } = requireRun();
  const org = account(DEMO, first.label, "Monthly gifts");

  const donor = await createPerson(stack, "suspended-link", [
    { role: "donor", tenantId: org.tenantId },
  ]);

  try {
    await giveOnce(stack, donor, org);
    await contextsOf(
      () => browser.newContext({ viewport: NARROW }),
      async (asking, other) => {
        const page = await asking.newPage();
        await page.goto(`${org.origin}/login`);
        await askForMail(page, donor.email);
        const { link, path } = await mailedTo(donor.email, org);

        const opened = await other.newPage();

        const suspend = await withOwner(stack, (db) =>
          db.query(
            "update public.tenants set status = 'suspended' where id = $1 and status = 'active'",
            [org.tenantId],
          ),
        );

        expect(suspend.rowCount).toBe(1);

        try {
          expect(await pressCoreLink(opened, link, path)).toBe(303);
          await expect(opened).toHaveURL(at(org.origin, "/auth/monthly-gifts"));
          await expect(signedInAs(opened, donor.email)).toBeVisible();
          await opened
            .getByRole("button", { name: "Not you? Sign out" })
            .click();
          await expect.poll(() => isSignedInAt(other, org.origin)).toBe(false);
          expect(await isSignedInAt(asking, org.origin)).toBe(false);
        } finally {
          await withOwner(stack, (db) =>
            db.query(
              "update public.tenants set status = 'active' where id = $1",
              [org.tenantId],
            ),
          );
        }
      },
    );
  } finally {
    await removeGift(stack, org);
    await deletePerson(stack, donor);
  }
});

test("one browser signs in to two organizations side by side, each by its own mail", async ({
  page,
  context,
}) => {
  test.setTimeout(480_000);
  const { both: person } = requireRun();

  await page.goto(`${first.origin}/login`);
  await askForMail(page, person.email);
  const own = await mailedTo(person.email, first);

  const other = await context.newPage();
  await other.goto(`${second.origin}/login`);
  await expect(
    other.getByRole("heading", { name: `Sign in to ${second.name}` }),
  ).toBeVisible();
  await askForMail(other, person.email);
  const others = await mailedTo(person.email, second, 2);

  await enterCode(other, own.code);
  await expect(
    other.getByText("That code didn’t work. Check it, or send a new email."),
  ).toBeVisible();
  await enterCode(other, others.code);
  await expect(other).toHaveURL(at(second.origin, "/donor-dashboard"));
  expect(await isSignedInAt(context, first.origin)).toBe(false);

  expect(await pressCoreLink(page, own.link, own.path)).toBe(303);
  await expect(page).toHaveURL(at(first.origin, "/donor-dashboard"));
  await expect(page).toHaveTitle(first.name);
  await expect(other).toHaveTitle(second.name);
  expect(await isSignedInAt(context, first.origin)).toBe(true);
  expect(await isSignedInAt(context, second.origin)).toBe(true);
  await waitForHydratedForm(page);
  await expect(signedInAs(page, person.email)).toHaveCount(0);
  await other.reload();
  await expect(other).toHaveURL(at(second.origin, "/donor-dashboard"));
  await expect(other).toHaveTitle(second.name);
});

test("two requests of one browser each lead to where they were going", async ({
  page,
}) => {
  test.setTimeout(480_000);
  const { dbUrl } = requireRun();
  const email = mailbox("two-requests");
  await giveRecord(dbUrl, email);

  const loginFor = async (next: string) => {
    await page.goto(`${first.origin}/login?${new URLSearchParams({ next })}`);
    await waitForHydratedForm(page);
  };

  const askAgainFor = async (next: string) => {
    await loginFor(next);
    await page.getByRole("button", { name: "Send a new email" }).click();
    await askForMail(page, email);
  };

  await loginFor("/donor-dashboard/settings");
  await askForMail(page, email);
  await mailedTo(email, first);

  for (const count of [2, 3]) {
    await askAgainFor("/donor-dashboard/settings");
    await mailedTo(email, first, count);
  }

  await askAgainFor("/auth/monthly-gifts");
  const { code } = await mailedTo(email, first, 3);
  await enterCode(page, code);
  await expect(page).toHaveURL(at(first.origin, "/donor-dashboard/settings"));
});

test("a mailed link that needs an account leads a signed-out person to sign in, and opens when it is pressed again", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const { both: person } = requireRun();
  const newEmail = uniqueTestEmail("sign-in-new-address");

  await contextsOf(
    () => browser.newContext({ viewport: WIDE }),
    async (inside, outside) => {
      const page = await inside.newPage();
      await enter(page, first.origin, person);
      await page.goto(`${first.origin}/donor-dashboard/settings`);
      await waitForHydratedForm(page);
      await expect(page).toHaveTitle(first.name);
      await page.getByRole("tab", { name: /security/i }).click();
      const form = page.getByRole("form", { name: "Change sign-in email" });
      await form.getByLabel("New sign-in email").fill(newEmail);
      await form.getByLabel("Current password").fill(person.password);
      await form.getByRole("button", { name: "Request email change" }).click();
      const { link, path } = await mail.link(newEmail);
      expect(new URL(link).origin).toBe(first.origin);

      const opened = await outside.newPage();
      expect(await pressCoreLink(opened, link, path)).toBe(401);
      await opened.getByRole("link", { name: "Sign in" }).click();
      await expect(opened).toHaveURL(`${first.origin}/login`);
      await waitForHydratedForm(opened);
      await enterPassword(opened, person);
      await expect(opened).toHaveURL(at(first.origin, "/donor-dashboard"));

      expect(await pressCoreLink(opened, link, path)).toBe(200);
      await expect(
        opened.getByRole("heading", {
          name: "Confirm your new sign-in e-mail",
        }),
      ).toBeVisible();
    },
  );
});

test("a mailed link waits while the organization's name cannot be read", async ({
  page,
  context,
}) => {
  test.setTimeout(480_000);
  const { stack } = requireRun();
  const email = mailbox("no-name");
  await page.goto(`${first.origin}/login`);
  await askForMail(page, email);
  const { link, path } = await mailedTo(email, first);

  const nameThem = (tenant: string, sender: string) =>
    withOwner(stack, async (db) => {
      await db.query("update public.tenants set name = $2 where id = $1", [
        first.tenantId,
        tenant,
      ]);
      await db.query(
        "update public.tenant_email_settings set default_from_name = $2 where tenant_id = $1",
        [first.tenantId, sender],
      );
    });

  try {
    await nameThem("", "");
    const answer = await page.goto(link);
    expect(answer?.status()).toBe(503);
    await expect(
      page.getByRole("heading", { name: "We can’t open this link right now" }),
    ).toBeVisible();
    await expect(page.getByRole("button")).toHaveCount(0);
    expect(await page.title()).not.toMatch(/core/i);
  } finally {
    await nameThem(first.name, CORE_SENDER_NAME);
  }

  const later = await context.newPage();
  expect(await pressCoreLink(later, link, path)).toBe(303);
  await expect(later).toHaveURL(at(first.origin, "/no-access"));
});

test("the shared address keeps today's sign-in page", async ({ page }) => {
  test.setTimeout(480_000);
  requireRun();
  await page.goto(`${bare}/login`);
  await waitForHydratedForm(page);
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Email me a link" }),
  ).toHaveCount(0);
});

test("a person who came to register with a gift waiting ends in the checkout with that gift", async ({
  page,
}) => {
  test.setTimeout(480_000);
  const { stack, dbUrl } = requireRun();
  const email = mailbox("gift");
  await giveRecord(dbUrl, email);
  const siteId = await entrySiteOf(stack, DEMO);

  const arrival = new URLSearchParams({
    site: siteId,
    to: "checkout",
    fund_id: first.fundId,
    amount: "25",
  });

  const handOff = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/auth/hand-off",
  );

  await page.goto(`${first.origin}/auth/hand-off?${arrival.toString()}`);
  const gift = (await (await handOff).allHeaders()).location ?? "";
  const checkout = new URL(gift, first.origin);
  expect(checkout.pathname).toBe("/checkout");
  expect(checkout.searchParams.get("fund_id")).toBe(first.fundId);

  const next = `${checkout.pathname}${checkout.search}`;
  await page.goto(`${first.origin}/register?${new URLSearchParams({ next })}`);
  await expect(page).toHaveURL(at(first.origin, "/login"));
  await askForMail(page, email);
  const { code } = await mailedTo(email, first);
  await enterCode(page, code);
  await expect(page).toHaveURL(at(first.origin, "/checkout"));
  const terms = new URL(page.url()).searchParams;
  expect(terms.get("fund_id")).toBe(first.fundId);
  expect(terms.get("amount")).toBe("25.00");
  expect(terms.get("sourceSiteId")).toBe(siteId);
});

const holdSavedAnswer = (page: Page) =>
  page.addInitScript(() => {
    const send = window.fetch;

    window.fetch = async (input, init) => {
      const answer = await send(input, init);
      const { url } = answer;

      if (!url.endsWith("/api/auth/password") || !answer.body) {
        return answer;
      }

      const held = new TransformStream<Uint8Array, Uint8Array>({
        start: () =>
          new Promise((resolve) => {
            setTimeout(resolve, 3000);
          }),
      });

      return new Response(answer.body.pipeThrough(held), answer);
    };
  });

test("after a sign-in by mail a password is set once, without the old one", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const { dbUrl } = requireRun();
  const email = mailbox("password");
  const password = "a phrase of my own";
  await giveRecord(dbUrl, email);

  await contextsOf(
    () => browser.newContext({ viewport: WIDE }),
    async (asking, other) => {
      const page = await asking.newPage();
      const offer = page.getByRole("link", { name: "Set a password" });
      await holdSavedAnswer(page);
      await page.goto(`${first.origin}/login`);
      await askForMail(page, email);
      await enterCode(page, (await mailedTo(email, first)).code);
      await expect(page).toHaveURL(at(first.origin, "/donor-dashboard"));
      await offer.click();
      await expect(
        page.getByRole("heading", { name: "Choose a new password" }),
      ).toBeVisible();
      await waitForHydratedForm(page);
      await expectAccessible(page);
      await page.getByLabel("New password", { exact: true }).fill(password);
      await page.getByLabel("Confirm new password").fill(password);
      await page.getByRole("button", { name: "Save new password" }).click();
      await expect(page).toHaveURL(at(first.origin, "/donor-dashboard"));

      await page.reload();
      await waitForHydratedForm(page);
      await expect(offer).toHaveCount(0);

      const again = await page.evaluate(async () => {
        const answer = await fetch("/api/auth/password", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ newPassword: "another phrase of mine" }),
        });

        return answer.status;
      });

      expect(again).toBeGreaterThanOrEqual(400);

      const later = await other.newPage();
      await enter(later, first.origin, { email, password });
      await expect(later).toHaveURL(at(first.origin, "/donor-dashboard"));
      await waitForHydratedForm(later);
      await expect(
        later.getByRole("link", { name: "Set a password" }),
      ).toHaveCount(0);
    },
  );
});
