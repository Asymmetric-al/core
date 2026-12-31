import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "@playwright/test";
import type { Locator, Page, Request } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { quoteGiftProcessingFee } from "../../packages/api/src/donate/fee-policy";
import { entryAt } from "../../packages/api/tests/fixtures/defined";
import { pressCoreLink } from "./helpers/auth-mail-core";
import { test } from "./helpers/content-policy";
import {
  CORE_DONOR_HOST,
  createDonorLogin,
  createGivingWorld,
  GUEST_GIVING_PORTS,
  givingCounts,
  givingReadback,
  joinAsDonor,
  JOURNEY_INTERNAL_FUND_NOTE,
  JOURNEY_PUBLISHABLE_KEY,
  JOURNEY_WORKER_ALIAS,
  journeyAccounts,
  linkNamedDonor,
  origin,
  paymentIntentsOn,
  removeDonorLogin,
  removeGivingWorld,
  removeLeftWorlds,
  signInOnCore,
  stubStripeAtTheNetwork,
  withImportWorld,
} from "./helpers/guest-giving";
import type { GivingAccounts, GivingWorld } from "./helpers/guest-giving";
import { importConfirmedDonor } from "./helpers/imported-donor";
import { mailStub, sealSenderKey } from "./helpers/n2-on-mail";
import type { MailStub } from "./helpers/n2-on-mail";

const DB_URL = process.env.GUEST_GIVING_E2E_DB_URL ?? "";
const LEVEL_2 = process.env.GIVING_STRIPE_TEST_PROOF === "1";
const EVIDENCE = process.env.GIVING_PROOF_EVIDENCE_DIR ?? "";

const WORDS = {
  notStarted:
    "Your payment didn't start, and your card wasn't charged. Please try again.",
  unconfirmed:
    "We could not confirm what happened to your payment. Check your card or bank statement before you give again.",
  oneEntity: "Each gift goes to one legal entity of this ministry.",
  received: "Your gift was received.",
  alreadyReceived:
    "A gift with these details was already received, so nothing was charged this time. Choose Give again to make another gift.",
  signInUnconfirmed:
    "Your sign-in has ended, and we could not confirm what happened to your payment. Check your card or bank statement before you sign in again to give.",
  noDonorAccount:
    "Your account isn't a donor account with this ministry, so you can't give to it signed in. Nothing was charged.",
  claim: "Verify your email to claim your giving history.",
  lostConnection:
    "We lost the connection before we could confirm your payment. Reload this page to see whether your gift went through before you try again.",
  monthly:
    "Monthly giving isn't available online yet. You can give once now instead.",
  configUnavailable:
    "Giving here is unavailable right now. Nothing was charged.",
  declined:
    "Your card was declined, and you haven't been charged. Check the card details or try another card.",
  toFund: "Your gift goes to a fund of this ministry.",
  notStored:
    "This page couldn't save your gift in this browser, so it took no payment. Allow this site to store data, then try again.",
  openElsewhere:
    "This gift is open in another tab or window. Finish it there, or close that tab and press Give again.",
  purpose: "What your gift is for",
  earlierUnconfirmed:
    "We could not confirm what happened to an earlier payment for this gift. Check your card or bank statement before you give again.",
  termsRefused:
    "The description of what this gift is for has changed, so this attempt took no payment.",
  feeChanged:
    "The card processing fee has changed, so this attempt took no payment. Look at the new total, then choose Give to continue.",
  feeGone:
    "This ministry no longer asks donors to pay the card processing fee, so this attempt took no payment. Look at the new total, then choose Give to continue.",
  termsChanged:
    "The description of what this gift is for has changed, so this attempt took no payment. Read the new description under “What your gift is for”, then choose Give to continue.",
  nobody: "Your gift",
  readingRecipient: "Checking who receives this gift now…",
  recipientUnread:
    "We couldn't check who receives this gift now. What you entered is still here.",
};

type JsonPrimitive = string | number | boolean | null;

type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

type JsonObject = { [key: string]: JsonValue };

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

const jsonObjectSchema: z.ZodType<JsonObject> = z.record(
  z.string(),
  jsonValueSchema,
);

const donatePostSchema = z.looseObject({
  key: z.string().optional(),
  paymentMethod: z.string().optional(),
  isAnonymous: z.boolean().optional(),
  surface: z.string().optional(),
  mode: z.string().optional(),
  sourceSiteId: z.string().optional(),
  coverFees: z.boolean().optional(),
  repeatDecision: z.string().optional(),
  challengeToken: z.string().optional(),
  contact: z.record(z.string(), z.string()).optional(),
  fundTerms: z
    .array(z.strictObject({ fundId: z.string(), digest: z.string() }))
    .optional(),
  missionaryTerms: z
    .strictObject({ digest: z.string(), lines: z.array(z.number()) })
    .optional(),
  lines: z
    .array(
      z.object({
        fundId: z.string().optional(),
        missionaryId: z.string().optional(),
        amountCents: z.number().optional(),
      }),
    )
    .optional(),
});

type DonatePost = z.infer<typeof donatePostSchema>;

const intakeRequestSchema = z.object({
  key: z.string().optional(),
  coverFees: z.boolean().optional(),
  cardRateBps: z.number().optional(),
  repeatDecision: z.string().optional(),
  lines: z.array(z.object({ amountCents: z.number().optional() })).optional(),
});

const intakeAnswerSchema = z.object({
  clientSecret: z.string().optional(),
  connectedAccountId: z.string().optional(),
  amountCents: z.number().optional(),
});

type IntakeAnswer = z.infer<typeof intakeAnswerSchema>;

const claimRefusalCodeSchema = z.object({ code: z.string() });

type StubLog = {
  loads: { key: string; options: JsonObject }[];
  elements: JsonObject[];
  confirms: {
    clientSecret?: string;
    confirmParams?: {
      payment_method_data?: { billing_details?: { email?: string } };
    };
  }[];
  refused: string[];
  retrieves: number;
};

declare global {
  interface Window {
    __resets?: number;
    __issuedTokens?: string[];
    __stripeStubPlan?: JsonObject;
    __stripeStub?: StubLog;
  }
}

function toError(caught: unknown): Error {
  return caught instanceof Error ? caught : new Error(String(caught));
}

function writeEvidenceJson(filename: string, payload: unknown) {
  if (EVIDENCE) {
    writeFileSync(
      path.join(EVIDENCE, filename),
      JSON.stringify(payload, null, 2),
    );
  }
}

async function requireHref(locator: Locator): Promise<string> {
  await expect(locator, "link href").toHaveAttribute("href", /.+/);
  const href = await locator.getAttribute("href");

  if (!href) {
    throw new Error("Expected link to have an href attribute.");
  }

  return href;
}

function requireBox(
  box: { x: number; y: number; width: number; height: number } | null,
  label: string,
) {
  if (!box) {
    throw new Error(`Missing bounding box for ${label}.`);
  }

  return box;
}

async function waitForChallenge(page: Page) {
  await page.waitForFunction(
    () =>
      [
        ...document.querySelectorAll<HTMLInputElement>(
          'input[name="cf-turnstile-response"]',
        ),
      ].some((input) => input.value.length > 0),
    undefined,
    { timeout: 120_000 },
  );
}

let db: Client;
let dbConnected = false;
let world: GivingWorld;
let worldCreated = false;

function proofAccounts(): GivingAccounts {
  return {
    A1: process.env.GIVING_PROOF_ACCOUNT_A1 ?? "",
    A2: process.env.GIVING_PROOF_ACCOUNT_A2 ?? "",
    B1: process.env.GIVING_PROOF_ACCOUNT_B1 ?? "",
  };
}

test.describe.configure({ mode: LEVEL_2 ? "serial" : "default" });

test.beforeAll(async () => {
  test.skip(
    !DB_URL,
    "GUEST_GIVING_E2E_DB_URL names the local stack's database",
  );
  db = new Client({ connectionString: DB_URL });
  await db.connect();
  dbConnected = true;
  const accounts = LEVEL_2 ? proofAccounts() : journeyAccounts();

  if (LEVEL_2) {
    await removeLeftWorlds(db, accounts);
  }

  world = await createGivingWorld(db, accounts);
  worldCreated = true;
});

test.afterAll(async () => {
  if (!dbConnected) {
    return;
  }

  try {
    if (worldCreated && LEVEL_2 && EVIDENCE) {
      writeFileSync(
        path.join(EVIDENCE, "db-readback.json"),
        JSON.stringify(
          { tenants: world.tenants, rows: await givingReadback(db, world) },
          null,
          2,
        ),
      );
    }
  } finally {
    try {
      if (worldCreated) {
        await removeGivingWorld(db, world);
      }
    } finally {
      await db.end();
    }
  }
});

async function describedFund(name: string, note: string) {
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO public.funds
       (tenant_id, legal_entity_id, name, description, public_note, public_visibility, fund_kind, restriction_class)
     SELECT tenant_id, legal_entity_id, $2, $3, $4, 'direct_link_only', 'organization', 'purpose_restricted'
       FROM public.funds
      WHERE id = $1
     RETURNING id`,
    [world.funds.A1, name, JOURNEY_INTERNAL_FUND_NOTE, note],
  );

  const id = inserted.rows[0]?.id;

  if (!id) {
    throw new Error("Expected inserted fund id.");
  }

  return id;
}

async function savedTermsOf(target: string, since = new Date(0)) {
  const saved = await db.query<{ state: string; text: string | null }>(
    `SELECT purpose_snapshot #>> '{donor_terms,state}' AS state,
            purpose_snapshot #>> '{donor_terms,text}' AS text
       FROM public.donation_intake_lines
      WHERE $1 IN (fund_id, missionary_id)
        AND created_at >= $2`,
    [target, since],
  );

  return saved.rows;
}

type Subject = {
  target: string;
  query: string;
  recipient: string;
  shownAs: (words: string) => string;
  write: (words: string | null) => Promise<void>;
  saved: () => ReturnType<typeof savedTermsOf>;
  screens: string;
};

async function fundSubject(name: string, words: string): Promise<Subject> {
  const target = await describedFund(name, words);

  return {
    target,
    query: `fund_id=${target}`,
    recipient: name,
    shownAs: (note) => `${name}\n${note}`,
    write: async (note) => {
      await db.query("UPDATE public.funds SET public_note = $2 WHERE id = $1", [
        target,
        note,
      ]);
    },
    saved: () => savedTermsOf(target),
    screens: "",
  };
}

async function writeStatement(words: string | null) {
  await db.query(
    `INSERT INTO private.missionary_gift_statements
       (tenant_id, legal_entity_id, version, statement, saved_by)
     SELECT m.tenant_id, m.legal_entity_id,
            1 + (SELECT count(*)::int
                   FROM private.missionary_gift_statements AS s
                  WHERE s.tenant_id = m.tenant_id
                    AND s.legal_entity_id = m.legal_entity_id),
            $2, gen_random_uuid()
       FROM public.missionaries AS m
      WHERE m.id = $1`,
    [world.workers.named, words],
  );
}

async function missionarySubject(words: string): Promise<Subject> {
  const target = world.workers.named;
  const { rows } = await db.query<{ now: Date }>("SELECT now()");
  const since = rows[0]?.now;
  await writeStatement(words);

  return {
    target,
    query: `missionary_id=${target}`,
    recipient: JOURNEY_WORKER_ALIAS,
    shownAs: (statement) => statement,
    write: writeStatement,
    saved: () => savedTermsOf(target, since),
    screens: "missionary-",
  };
}

async function expectInsideThePage(page: Page, locator: Locator) {
  const width = await page.evaluate(() => document.documentElement.clientWidth);
  const box = requireBox(await locator.boundingBox(), "words");

  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(
    await locator.evaluate((node) => node.scrollWidth - node.clientWidth),
    "no words are cut off",
  ).toBeLessThanOrEqual(0);
}

async function expectWholeWords(locator: Locator) {
  const broken = await locator.evaluate((node) => {
    const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const words: string[] = [];

    while (texts.nextNode()) {
      const text = texts.currentNode;

      for (const match of (text.textContent ?? "").matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(text, match.index);
        range.setEnd(text, match.index + match[0].length);

        if (range.getClientRects().length > 1) {
          words.push(match[0]);
        }
      }
    }

    return words;
  });

  expect(broken, "no word is broken").toEqual([]);
}

const textOnPage = (locator: Locator) =>
  locator.evaluate((node) => node.textContent);

async function sizeText(page: Page, size: string) {
  await page.evaluate((value) => {
    document.documentElement.style.fontSize = value;
  }, size);
}

async function saveScreen(page: Page, name: string) {
  if (EVIDENCE) {
    await page.screenshot({
      path: path.join(EVIDENCE, `${name}.png`),
      fullPage: true,
    });
  }
}

const checkoutUrl = (host: string, query: string) =>
  `${origin(host)}/checkout?${query}`;

const core = () => origin(CORE_DONOR_HOST);

async function withDonorLogin(
  name: string,
  donorOf: string | null,
  run: (email: string, password: string, loginId: string) => Promise<void>,
) {
  const email = `${name}-${Date.now()}@example.test`;
  const password = `Journey-${Date.now()}-pass!`;
  const login = await createDonorLogin(email, password);
  let primaryError: Error | null = null;

  try {
    if (donorOf) {
      await joinAsDonor(db, login, donorOf);
      await linkNamedDonor(db, login, donorOf, email, "Journey Donor");
    }

    await run(email, password, login);
  } catch (error: unknown) {
    primaryError = toError(error);
  }

  const cleanupErrors: Error[] = [];

  try {
    await db.query("DELETE FROM public.account_links WHERE user_id = $1", [
      login,
    ]);
    await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [login]);
  } catch (error: unknown) {
    cleanupErrors.push(toError(error));
  }

  try {
    await removeDonorLogin(login);
  } catch (error: unknown) {
    cleanupErrors.push(toError(error));
  }

  if (primaryError !== null) {
    throw primaryError;
  }

  if (cleanupErrors.length === 1 && cleanupErrors[0] !== undefined) {
    throw cleanupErrors[0];
  }

  if (cleanupErrors.length > 1) {
    throw new AggregateError(cleanupErrors, "Failed to clean up donor login");
  }
}

function configReads(page: Page) {
  const reads: JsonObject[] = [];
  page.on("request", (request: Request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/checkout/config"
    ) {
      reads.push(
        jsonObjectSchema.parse(JSON.parse(request.postData() ?? "{}")),
      );
    }
  });

  return reads;
}

function donatePosts(page: Page) {
  const posts: DonatePost[] = [];
  page.on("request", (request: Request) => {
    const { pathname } = new URL(request.url());

    if (
      request.method() === "POST" &&
      (pathname === "/api/donate" || pathname === "/api/donate/recurring")
    ) {
      posts.push(
        donatePostSchema.parse(JSON.parse(request.postData() ?? "{}")),
      );
    }
  });

  return posts;
}

async function countResets(page: Page) {
  await page.waitForFunction(() => Boolean(window.turnstile), undefined, {
    timeout: 120_000,
  });
  await page.evaluate(() => {
    const api = window.turnstile;

    if (!api) {
      throw new Error("Missing window.turnstile.");
    }

    const reset = api.reset.bind(api);
    window.__resets = 0;
    api.reset = (widget?: string) => {
      window.__resets = (window.__resets ?? 0) + 1;
      reset(widget);
    };
  });
}

async function waitForReset(page: Page) {
  await page.waitForFunction(() => (window.__resets ?? 0) >= 1);
}

const NUMBERED_CHALLENGE = `(() => {
  const issued = [];
  const widgets = new Map();
  let made = 0;
  window.__issuedTokens = issued;
  const issue = (id) => {
    const widget = widgets.get(id);
    if (!widget) return;
    widget.input.value = "";
    setTimeout(() => {
      if (widgets.get(id) !== widget) return;
      const token = "numbered-challenge-" + (issued.length + 1);
      issued.push(token);
      widget.input.value = token;
      widget.callback(token);
    }, 50);
  };
  window.turnstile = {
    render(container, options) {
      made += 1;
      const id = "numbered-" + made;
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = "cf-turnstile-response";
      container.appendChild(input);
      widgets.set(id, { input, callback: options.callback });
      issue(id);
      return id;
    },
    reset(id) {
      issue(id);
    },
    remove(id) {
      const widget = widgets.get(id);
      if (!widget) return;
      widget.input.remove();
      widgets.delete(id);
    },
  };
})();`;

async function numberChallenges(page: Page) {
  await page
    .context()
    .route(/^https:\/\/challenges\.cloudflare\.com\/turnstile\//, (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/javascript",
        body: NUMBERED_CHALLENGE,
      }),
    );
}

async function issuedTokens(page: Page): Promise<string[]> {
  return await page.evaluate(() => [...(window.__issuedTokens ?? [])]);
}

async function expectNoSeriousAxeViolations(page: Page) {
  await expect(page, "the document has its title before the scan").toHaveTitle(
    /\S/,
  );

  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .exclude("iframe")
    .analyze();

  expect(
    scan.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    ),
  ).toEqual([]);
}

async function typeGuest(
  page: Page,
  email: string,
  names: [string, string] = ["Ada", "Lovelace"],
) {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("First name").fill(names[0]);
  await page.getByLabel("Last name").fill(names[1]);
}

async function verifyBusyStateOnFirstRepeat(
  page: Page,
  give: Locator,
  releaseFirst: () => void,
) {
  try {
    await expect(
      page.locator('[data-checkout-gift][aria-busy="true"]'),
    ).toBeAttached();
    await expect(give).toHaveAttribute("aria-disabled", "true");
    await expect(page.locator("#checkout-amount")).toBeDisabled();
    await expectNoSeriousAxeViolations(page);
  } finally {
    releaseFirst();
  }
}

async function answerIntake(
  page: Page,
  account: string,
  repeat?: { status: number; error: string },
) {
  const secrets = new Map<string, string>();
  await page.context().route("**/api/donate", (route) => {
    if (route.request().method() !== "POST") {
      return route.continue();
    }

    const body = intakeRequestSchema.parse(
      JSON.parse(route.request().postData() ?? "{}"),
    );

    const key = String(body.key);

    if (repeat && secrets.has(key)) {
      return route.fulfill({
        status: repeat.status,
        contentType: "application/json",
        body: JSON.stringify({ error: repeat.error }),
      });
    }

    if (!secrets.has(key)) {
      secrets.set(
        key,
        [`pi_j${secrets.size + 1}`, "secret", "journey"].join("_"),
      );
    }

    const quote = quoteGiftProcessingFee({
      giftAmountCents: (body.lines ?? []).reduce(
        (sum, line) => sum + (line.amountCents ?? 0),
        0,
      ),
      coverFees: body.coverFees === true,
      paymentMethod: "card",
      cardRateBps: body.cardRateBps,
    });

    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        intakeId: "00000000-0000-4000-8000-000000000001",
        clientSecret: secrets.get(key),
        connectedAccountId: account,
        amountCents: quote.chargedAmountCents,
      }),
    });
  });
}

async function expectNoWordsKept(page: Page, words: readonly string[]) {
  const kept = await page.evaluate(() =>
    [localStorage, sessionStorage].flatMap((store) =>
      Object.values<string>(store),
    ),
  );

  expect(kept.join("\n")).toContain('"digest"');

  for (const part of words.flatMap((text) => text.split("\n"))) {
    expect(kept.join("\n")).not.toContain(part);
  }
}

async function giveAfterTheWordsChange(
  page: Page,
  width: number,
  subject: Subject,
  [first, second, third]: readonly [string, string, string],
) {
  const { recipient, shownAs, screens } = subject;
  const email = `purpose-${width}-${Date.now()}@example.test`;
  const before = await givingCounts(db, world.tenants.A);
  const posts = donatePosts(page);
  const purpose = page.getByRole("group", { name: WORDS.purpose });
  const alert = page.locator("form").getByRole("alert");
  const give = page.getByRole("button", { name: /^Give \$/ });
  await page.setViewportSize({ width, height: 900 });
  await page.goto(checkoutUrl(world.hosts.siteA, `${subject.query}&amount=37`));
  await expect(page.getByText(`Your gift goes to ${recipient}.`)).toBeVisible();
  await expect(purpose.getByRole("listitem")).toBeVisible();
  expect(await textOnPage(purpose.getByRole("listitem"))).toBe(shownAs(first));
  await expect(page.getByText(JOURNEY_INTERNAL_FUND_NOTE)).toHaveCount(0);
  await expectInsideThePage(page, purpose);
  await expectNoSeriousAxeViolations(page);
  await saveScreen(page, `${screens}words-${width}`);

  await page.getByLabel("Email").focus();
  await page.keyboard.type(email);
  await page.keyboard.press("Tab");
  await page.keyboard.type("Ada");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Lovelace");
  await waitForChallenge(page);
  await subject.write(second);
  await give.focus();
  await page.keyboard.press("Enter");

  await expect(alert).toHaveText(WORDS.termsChanged);
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(give).toBeFocused();
  await expect(give).toBeEnabled();
  await expect(page.getByText(`Your gift goes to ${recipient}.`)).toBeVisible();
  await expect(purpose).toContainText(second);
  await expect(page.getByText(second)).toHaveCount(1);
  await expect(page.getByText(first)).toHaveCount(0);
  await expect(page.getByLabel("Email")).toHaveValue(email);
  await expect(page.getByLabel("First name")).toHaveValue("Ada");
  await expect(page.getByLabel("Last name")).toHaveValue("Lovelace");
  await expect(page.getByRole("textbox", { name: "Amount (USD)" })).toHaveValue(
    "37.00",
  );
  expect(await givingCounts(db, world.tenants.A)).toEqual(before);
  expect(await subject.saved()).toEqual([]);
  await expectInsideThePage(page, purpose);
  await expectInsideThePage(page, alert);
  await expectNoSeriousAxeViolations(page);
  await saveScreen(page, `${screens}changed-${width}`);

  await sizeText(page, "200%");

  await expectInsideThePage(page, purpose);
  await expectInsideThePage(page, alert);
  await saveScreen(page, `${screens}changed-${width}-text-200`);
  await sizeText(page, "");

  const shown = await textOnPage(purpose.getByRole("listitem"));
  await waitForChallenge(page);
  await give.focus();
  await page.keyboard.press("Enter");
  await expect(alert).toHaveText(WORDS.unconfirmed);
  expect(await subject.saved()).toEqual([{ state: "captured", text: shown }]);
  expect(shown).toBe(shownAs(second));

  await subject.write(third);
  await page.reload();
  await expect(purpose).toContainText(third);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("First name").fill("Ada");
  await page.getByLabel("Last name").fill("Lovelace");
  await waitForChallenge(page);
  await give.focus();
  await give.evaluate((button) => button.scrollIntoView({ block: "end" }));
  await page.keyboard.press("Enter");
  await expect.poll(() => posts.length).toBe(3);
  await expect(alert).toHaveText(WORDS.unconfirmed);
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(give).toBeFocused();
  await expect(purpose).toContainText(third);
  await expect(page.getByText(second)).toHaveCount(0);
  await expectNoWordsKept(page, [first, second, third]);
  await expectInsideThePage(page, purpose);
  await expectInsideThePage(page, alert);
  await expectNoSeriousAxeViolations(page);
  await saveScreen(page, `${screens}return-${width}`);
  expect(await subject.saved()).toEqual([{ state: "captured", text: shown }]);

  const after = await givingCounts(db, world.tenants.A);
  expect(after.gifts - before.gifts).toBe(1);

  return posts;
}

async function nameTheFundAgain(page: Page, width: number, hangs: boolean) {
  const subject = await fundSubject(`Old Wells ${width}`, "Wells.");
  const posts = donatePosts(page);
  let failReading!: () => void;

  const reading = new Promise<void>((resolve) => {
    failReading = resolve;
  });

  let reads = 0;
  await page.route("**/api/checkout/config", async (route) => {
    reads += 1;

    if (reads === 2) {
      await reading;
      await route.abort().catch(() => undefined);

      return;
    }

    await route.continue();
  });
  const alert = page.locator("form").getByRole("alert");
  const give = page.getByRole("button", { name: /^Give \$/ });
  const payment = page.getByRole("list", { name: "Your payment" });
  await page.setViewportSize({ width, height: 900 });
  await page.goto(checkoutUrl(world.hosts.siteA, `${subject.query}&amount=41`));
  await typeGuest(page, `renamed-${width}-${Date.now()}@example.test`);
  await expect(payment).toContainText(`Gift to Old Wells ${width}`);
  await waitForChallenge(page);
  await db.query(
    "UPDATE public.funds SET name = $2, public_note = $3 WHERE id = $1",
    [subject.target, `New Schools ${width}`, "Schools."],
  );
  await give.focus();
  await page.keyboard.press("Enter");

  await expect(alert).toContainText(WORDS.readingRecipient);
  await expect(alert).toContainText(WORDS.termsRefused);
  await expect(page.getByRole("group", { name: WORDS.purpose })).toHaveCount(0);
  await expect(page.getByText(WORDS.nobody, { exact: true })).toHaveCount(2);
  await expect(page.getByText(/Old Wells/)).toHaveCount(0);
  await expect(payment).not.toContainText("Gift to");
  await expect(give).toBeDisabled();
  await expect(give).toBeFocused();
  await expectNoSeriousAxeViolations(page);
  await saveScreen(page, `recipient-reading-${width}`);
  await page.keyboard.press("Enter");

  if (!hangs) {
    failReading();
  }

  const again = page.getByRole("button", { name: "Try again" });
  await expect(alert).toContainText(WORDS.recipientUnread, { timeout: 15_000 });
  failReading();
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(give).toBeDisabled();
  await expect(page.getByText(/Old Wells/)).toHaveCount(0);
  await expectInsideThePage(page, alert);
  await expectNoSeriousAxeViolations(page);
  await saveScreen(page, `recipient-unread-${width}`);
  await sizeText(page, "200%");
  await expectInsideThePage(page, alert);
  await sizeText(page, "");
  await page.keyboard.press("Tab");
  await expect(again).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(alert).toHaveText(WORDS.termsChanged);
  await expect(
    page.getByText(`Your gift goes to New Schools ${width}.`),
  ).toBeVisible();
  await expect(payment).toContainText(`Gift to New Schools ${width}`);
  await expect(give).toBeFocused();
  await expect(give).toBeEnabled();
  expect(reads).toBe(3);
  expect(posts).toHaveLength(1);
  expect(await subject.saved()).toEqual([]);

  await waitForChallenge(page);
  await page.keyboard.press("Enter");
  await expect(alert).toHaveText(WORDS.unconfirmed);
  expect(await subject.saved()).toEqual([
    { state: "captured", text: `New Schools ${width}\nSchools.` },
  ]);

  return posts;
}

type StripePlan = { confirms: (typeof DECLINED | typeof LOST)[] };

async function planStripe(page: Page, plan: StripePlan, thisPageOnly = false) {
  const install = (value: StripePlan) => {
    window.__stripeStubPlan = value;
  };

  const target = thisPageOnly ? page : page.context();
  await target.addInitScript(install, plan);
}

async function stubLog(page: Page): Promise<StubLog> {
  const log = await page.evaluate(() => window.__stripeStub);

  if (!log) {
    throw new Error("Missing window.__stripeStub.");
  }

  return log;
}

async function giveWithTheFeeByKeyboard(page: Page, width: number) {
  await answerIntake(page, world.accounts.A1);
  const posts = donatePosts(page);
  const name = `Clean Water and Community Health Partnership ${width}`;
  const fund = await describedFund(name, "Wells and pumps.");
  const payment = page.getByRole("list", { name: "Your payment" });
  const lines = payment.getByRole("listitem");

  const cover = page.getByRole("checkbox", {
    name: "Add $3.30 for the card processing fee",
    description: "An estimate of what it costs to process your card payment.",
  });

  const top = (part: Locator) =>
    part.evaluate((node) => node.getBoundingClientRect().top + scrollY);

  const amountsLineUp = async () => {
    const ends = await lines.locator("span:last-child").evaluateAll((amounts) =>
      amounts.map((amount) => {
        const range = document.createRange();
        range.selectNodeContents(amount);

        return Math.round(range.getBoundingClientRect().right);
      }),
    );

    expect(new Set(ends).size).toBe(1);
  };

  await page.setViewportSize({ width, height: 900 });
  await page.goto(
    checkoutUrl(world.hosts.siteA, `fund_id=${fund}&amount=100&coverFees=0`),
  );
  await expect(lines).toHaveText([`Gift to ${name}$100.00`, "Total$100.00"]);

  const amount = page.getByRole("textbox", { name: "Amount (USD)" });
  await amount.focus();
  await page.keyboard.press("Tab");
  await expect(cover).toBeFocused();
  const boxTop = await top(cover);
  const scrolled = await page.evaluate(() => scrollY);
  await page.keyboard.press("Space");

  await expect(cover).toBeChecked();
  await expect(cover).toBeFocused();
  await expect(lines).toHaveText([
    `Gift to ${name}$100.00`,
    "Card processing fee$3.30",
    "Total$103.30",
  ]);
  await expect(
    page.locator('[aria-live="polite"]', { hasText: "Total $103.30" }),
  ).toHaveCount(1);
  expect(await top(cover)).toBeCloseTo(boxTop, 0);
  expect(await page.evaluate(() => scrollY)).toBe(scrolled);

  const give = page.getByRole("button", {
    name: "Give $103.30",
    exact: true,
  });

  await expect(give).toBeVisible();
  expect(await top(payment)).toBeLessThan(await top(give));
  await expectInsideThePage(page, payment);
  await amountsLineUp();
  await expectNoSeriousAxeViolations(page);
  await saveScreen(page, `payment-once-${width}`);
  await sizeText(page, "200%");
  await expectInsideThePage(page, payment);
  await expectWholeWords(payment);
  await expectInsideThePage(page, page.locator("#checkout-cover-label"));
  await expectInsideThePage(page, page.locator("#checkout-cover-hint"));
  await amountsLineUp();
  await saveScreen(page, `payment-once-${width}-text-200`);
  await sizeText(page, "");

  await typeGuest(page, `payment-${width}-${Date.now()}@example.test`);
  await waitForChallenge(page);
  await give.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText(WORDS.received)).toBeVisible();
  const [post] = posts;

  return {
    fund,
    lines: post?.lines,
    coverFees: post?.coverFees,
    charged: (await stubLog(page)).elements.at(-1),
  };
}

type CardFeeSetting = { offered: boolean; mode: string; rateBps: number };

async function withCardFee(
  { offered, mode, rateBps }: CardFeeSetting,
  run: () => Promise<void>,
) {
  try {
    await db.query(
      `INSERT INTO public.tenant_fee_cover_config AS c
         (tenant_id, method, enabled, rate_bps, mode, created_by)
       VALUES ($1, 'card', $2, $3, $4, gen_random_uuid())
       ON CONFLICT (tenant_id, method) DO UPDATE
         SET enabled = $2, rate_bps = $3, mode = $4, revision = c.revision + 1`,
      [world.tenants.A, offered, rateBps, mode],
    );
    await run();
  } finally {
    await db.query(
      "DELETE FROM public.tenant_fee_cover_config WHERE tenant_id = $1",
      [world.tenants.A],
    );
  }
}

async function savedLinesOf(fundId: string) {
  const saved = await db.query<{ cents: number; fee: boolean }>(
    `SELECT l.amount::int AS cents, l.is_fee_cover AS fee
       FROM public.donation_intake_lines AS l
      WHERE l.donation_id IN (SELECT donation_id FROM public.donation_intake_lines WHERE fund_id = $1)
      ORDER BY l.is_fee_cover`,
    [fundId],
  );

  return saved.rows;
}

type ChangedFee = {
  setting: CardFeeSetting;
  words: string;
  lines: string[];
  total: string;
};

async function giveAfterTheFeeChanges(
  page: Page,
  width: number,
  { setting, words, lines, total }: ChangedFee,
) {
  const name = `Safe Water ${width} ${total}`;
  const fund = await describedFund(name, "Wells and pumps.");
  const before = await givingCounts(db, world.tenants.A);
  const posts = donatePosts(page);
  const payment = page.getByRole("list", { name: "Your payment" });
  const alert = page.locator("form").getByRole("alert");
  await page.setViewportSize({ width, height: 900 });
  await page.goto(checkoutUrl(world.hosts.siteA, `fund_id=${fund}&amount=100`));
  await expect(payment.getByRole("listitem")).toHaveText([
    `Gift to ${name}$100.00`,
    "Card processing fee$3.30",
    "Total$103.30",
  ]);
  await typeGuest(page, `fee-${width}-${Date.now()}@example.test`);
  await waitForChallenge(page);

  await withCardFee(setting, async () => {
    await page
      .getByRole("button", { name: "Give $103.30", exact: true })
      .focus();
    await page.keyboard.press("Enter");

    await expect(alert).toContainText(words);
    await expect(alert).toBeInViewport({ ratio: 1 });
    await expect(payment.getByRole("listitem")).toHaveText([
      `Gift to ${name}$100.00`,
      ...lines,
      `Total${total}`,
    ]);

    const give = page.getByRole("button", {
      name: `Give ${total}`,
      exact: true,
    });

    await expect(give).toBeFocused();
    expect(await givingCounts(db, world.tenants.A)).toEqual(before);
    expect(await savedLinesOf(fund)).toEqual([]);
    await expectInsideThePage(page, payment);
    await expectInsideThePage(page, alert);
    await expectNoSeriousAxeViolations(page);
    await saveScreen(page, `fee-changed-${width}-${lines.length}`);
    await sizeText(page, "200%");
    await expectInsideThePage(page, payment);
    await expectWholeWords(payment);
    await expectInsideThePage(page, alert);
    await sizeText(page, "");

    await waitForChallenge(page);
    await give.focus();
    await page.keyboard.press("Enter");
    await expect(alert).toHaveText(WORDS.unconfirmed);
  });

  expect(posts).toHaveLength(2);

  return {
    sameKey: posts[1]?.key === posts[0]?.key,
    saved: await savedLinesOf(fund),
  };
}

const DECLINED = { error: { type: "card_error", code: "card_declined" } };
const LOST = { error: { type: "api_connection_error" } };

const missionaryQuery = () => `missionary_id=${world.workers.named}&amount=43`;

async function comeBackAfterTheWordsChanged(
  page: Page,
  giver: {
    url: string;
    open: (tab: Page) => Promise<void>;
    type: (tab: Page) => Promise<void>;
  },
) {
  const accepted = "Your gift supports the missionary you chose.";
  const changed = "Our board decides how gifts for missionaries are used.";
  await writeStatement(accepted);

  try {
    await answerIntake(page, world.accounts.A1, {
      status: 409,
      error: "gift_already_completed",
    });

    const first = await page.context().newPage();
    await planStripe(first, { confirms: [LOST] }, true);
    const firstPosts = donatePosts(first);
    await giver.open(first);
    await expect(first.getByText(accepted)).toBeVisible();
    await giver.type(first);
    await waitForChallenge(first);
    await first.getByRole("button", { name: /^Give \$/ }).click();
    await expect(first.getByText(WORDS.lostConnection)).toBeVisible();
    await first.close();
    await writeStatement(changed);

    const posts = donatePosts(page);
    const purpose = page.getByRole("group", { name: WORDS.purpose });
    const give = page.getByRole("button", { name: /^Give \$/ });
    await page.goto(giver.url);
    await expect(purpose).toContainText(changed);
    await giver.type(page);
    await waitForChallenge(page);
    await expect(page.getByText(accepted)).toHaveCount(0);
    await give.click();
    await expect(page.getByText(WORDS.alreadyReceived)).toBeVisible();
    await expect(page.getByText(accepted)).toHaveCount(0);
    await expectNoWordsKept(page, [accepted, changed]);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.key).toBe(firstPosts[0]?.key);
    expect(posts[0]?.fundTerms).toEqual(firstPosts[0]?.fundTerms);

    return await stubLog(page);
  } finally {
    await writeStatement(null);
  }
}

test.describe("Guest giving with the switch on (Level 1: Stripe.js stubbed at the network)", () => {
  test.skip(LEVEL_2, "Level 2 runs the real Payment Element instead");

  let escaped: string[] = [];

  test.beforeEach(async ({ page }) => {
    escaped = await stubStripeAtTheNetwork(page);
    await page
      .context()
      .route("**/api/checkout/config?read=payment", (route) =>
        route.fulfill({ json: { state: "paid" } }),
      );
  });

  test.afterEach(() => {
    expect(escaped, "no request left for Stripe").toEqual([]);
  });

  test("a website-only name asks only for email, name, Stripe's element and an unticked anonymity choice, and loads Stripe on the connected account with cards only", async ({
    page,
  }) => {
    await page.goto(
      checkoutUrl(
        world.hosts.siteA,
        `fund_id=${world.funds.A1}&amount=25&coverFees=0`,
      ),
    );
    await expect(
      page.getByText(WORDS.oneEntity).filter({ visible: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/designations of different entities/i),
    ).toHaveCount(0);
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("First name")).toBeVisible();
    await expect(page.getByLabel("Last name")).toBeVisible();
    await expect(
      page.getByRole("checkbox", {
        name: "Give anonymously to the missionary and the public",
      }),
    ).not.toBeChecked();
    await expect(page.getByTestId("stripe-stub-payment")).toBeVisible();

    for (const absent of [/country/i, /postal/i, /zip/i, /bank/i, /wallet/i]) {
      await expect(page.getByLabel(absent)).toHaveCount(0);
    }

    await expect(
      page.locator('meta[name="referrer"][content="no-referrer"]'),
    ).toHaveCount(1);

    const stub = await page.evaluate(() => window.__stripeStub);

    expect(stub?.loads[0]?.options).toEqual({
      stripeAccount: world.accounts.A1,
    });
    expect(stub?.elements[0]).toMatchObject({
      mode: "payment",
      currency: "usd",
      amount: 2500,
      allowedPaymentMethodTypes: ["card"],
    });
    await page.getByLabel("Email").focus();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("First name")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Last name")).toBeFocused();
    await expectNoSeriousAxeViolations(page);
  });

  test("the website's Donor Portal hands off to Core's donor name for the name's entry Site, Give signed in carries the gift terms without a port-bearing return, the page links to no path the name refuses, and the hand-off takes a signed-out visitor to Core's sign-in (AL-2671 N5 part 2 PR 1 invariant 4, PR 2 invariant 1)", async ({
    page,
  }) => {
    await page.goto(
      checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.A1}&amount=25`),
    );
    const portal = page.getByRole("link", { name: "Donor Portal" });
    await expect(portal).toHaveAttribute(
      "href",
      `${core()}/auth/hand-off?site=${world.sites.siteA}&to=portal`,
    );
    const giveSignedIn = page.getByRole("link", { name: "Give signed in" });
    await expect(giveSignedIn).toBeVisible();
    const handOff = new URL(await requireHref(giveSignedIn));
    expect(`${handOff.origin}${handOff.pathname}`).toBe(
      `${core()}/auth/hand-off`,
    );
    expect(handOff.searchParams.has("return")).toBe(false);
    expect(Object.fromEntries(handOff.searchParams)).toEqual({
      site: world.sites.siteA,
      to: "checkout",
      fund_id: world.funds.A1,
      amount: "25.00",
    });
    await expect(
      page.locator(
        'a[href^="/login"], a[href^="/register"], a[href^="/donor-dashboard"], a[href^="/auth"]',
      ),
    ).toHaveCount(0);
    await portal.click();
    await expect(page).toHaveURL(new RegExp(`^${core()}/login(?:[?]|$)`));
    await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
  });

  test("a refused return shows Core's error page and Continue keeps the monthly gift on Core", async ({
    page,
  }) => {
    const gift = {
      fund_id: world.funds.A1,
      amount: "25.00",
      frequency: "monthly",
      coverFees: "1",
    };

    const params = new URLSearchParams({
      ...gift,
      site: world.sites.siteA,
      to: "checkout",
      return: `https://${world.hosts.siteA}:${GUEST_GIVING_PORTS.donor}/checkout`,
    });

    const response = await page.goto(
      `${core()}/auth/hand-off?${params.toString()}`,
    );

    expect(response?.status()).toBe(400);
    await expect(
      page.getByRole("heading", { name: "The return link isn’t available" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Continue" }).click();
    await expect(page).toHaveURL(
      (url) => url.origin === core() && url.pathname === "/checkout",
    );
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
      ...gift,
      sourceSiteId: world.sites.siteA,
    });
    await expect(
      page.getByRole("link", { name: "Sign in to give from your account" }),
    ).toBeVisible();
  });

  test("item 48: before Give the page names the recipient the server admitted: a worker's public name, an active public fund's name without internal notes, the general line for an unsafe fund name, and unavailable with no name and one way back for a do-not-publish worker and for hidden/closed/fee-cover funds", async ({
    page,
  }) => {
    const posts = donatePosts(page);
    await page.goto(
      checkoutUrl(
        world.hosts.siteA,
        `missionary_id=${world.workers.named}&amount=25`,
      ),
    );
    await expect(
      page.getByText(`Your gift goes to ${JOURNEY_WORKER_ALIAS}.`),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Give \$/ })).toBeVisible();
    await expect(page.getByText("Journey legal name")).toHaveCount(0);
    await expect(page.getByRole("group", { name: WORDS.purpose })).toHaveCount(
      0,
    );
    await page.goto(
      checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.A1}&amount=25`),
    );
    await expect(
      page.getByText("Your gift goes to Entity A1 fund."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Give \$/ })).toBeVisible();
    await expect(page.getByText(JOURNEY_INTERNAL_FUND_NOTE)).toHaveCount(0);

    for (const [target, forbiddenName] of [
      [`missionary_id=${world.workers.unpublished}`, "Field Team Hidden"],
      [`fund_id=${world.funds.hidden}`, "Hidden Internal Fund"],
      [`fund_id=${world.funds.closed}`, "Closed Legacy Fund"],
      [`fund_id=${world.funds.feeCover}`, "Fee cover"],
    ] as const) {
      await page.goto(checkoutUrl(world.hosts.siteA, `${target}&amount=25`));
      await expect(page.getByText(WORDS.configUnavailable)).toBeVisible();
      await expect(
        page
          .getByRole("alert")
          .filter({ hasText: WORDS.configUnavailable })
          .getByRole("link", { name: /^Back to / }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Give signed in" }),
      ).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Give \$/ })).toHaveCount(
        0,
      );
      await expect(page.getByText(forbiddenName)).toHaveCount(0);
    }

    await page.goto(
      checkoutUrl(
        world.hosts.siteA,
        `fund_id=${world.funds.unsafeName}&amount=25`,
      ),
    );
    await expect(page.getByText(WORDS.toFund)).toBeVisible();
    await expect(page.getByText(/Unsafe/)).toHaveCount(0);
    await expect(page.getByRole("group", { name: WORDS.purpose })).toHaveCount(
      0,
    );
    expect(posts).toHaveLength(0);
  });

  for (const width of [320, 375, 1280]) {
    test(`AL-695: at ${width} wide, by keyboard, the page says what the gift is for; words changed before Give take no gift and keep what the giver typed; the next Give saves exactly the words on the page`, async ({
      page,
    }) => {
      const words = "Wells, pumps and repairs for villages in the north.";
      const before = "Wells and pumps for villages without safe water.";
      const subject = await fundSubject(`Clean Water ${width}`, before);

      const posts = await giveAfterTheWordsChange(page, width, subject, [
        before,
        words,
        "Repairs only, from next year.",
      ]);

      expect(posts).toHaveLength(3);
      expect(posts[1]?.fundTerms).toMatchObject([{ fundId: subject.target }]);
      expect(posts[2]?.fundTerms).toEqual(posts[1]?.fundTerms);
      expect(posts[1]?.fundTerms).not.toEqual(posts[0]?.fundTerms);
      expect(JSON.stringify(posts)).not.toContain(words);
    });

    test(`AL-695: at ${width} wide, by keyboard, a gift toward a missionary shows the organization's statement; a change of it before Give takes no gift, and a gift that isn't settled keeps the words it was accepted with`, async ({
      page,
    }) => {
      const before = `Your gift supports the ministry of the missionary you chose.\nWe report on it at ${width}.`;
      const words = `We use your gift for the missionary you chose.\nQuestions? Ask the office ${width}.`;
      const subject = await missionarySubject(before);

      try {
        const posts = await giveAfterTheWordsChange(page, width, subject, [
          before,
          words,
          `Our board decides how gifts for missionaries are used, ${width}.`,
        ]);

        expect(posts).toHaveLength(3);
        expect(posts[1]?.missionaryTerms).toMatchObject({ lines: [1] });
        expect(posts[2]?.missionaryTerms).toEqual(posts[1]?.missionaryTerms);
        expect(posts[1]?.missionaryTerms).not.toEqual(
          posts[0]?.missionaryTerms,
        );
        expect(posts.flatMap(({ fundTerms }) => fundTerms ?? [])).toEqual([]);
        expect(new Set(posts.map(({ key }) => key)).size).toBe(1);
        expect(JSON.stringify(posts)).not.toContain("missionary you chose");
      } finally {
        await writeStatement(null);
      }
    });
  }

  for (const width of [320, 1280]) {
    test(`AL-695: at ${width} wide, by keyboard, a Fund that got another name and another note while the page was open is named again only once the page has read it, and a reading that ${width === 320 ? "hangs ends and" : "fails"} can be tried again`, async ({
      page,
    }) => {
      const posts = await nameTheFundAgain(page, width, width === 320);
      expect(posts).toHaveLength(2);
      expect(posts[1]?.key).toBe(posts[0]?.key);
    });
  }

  test("AL-695: a guest who closed the tab while the payment was being confirmed, and comes back after the ministry changed its words for missionaries, is led to the first payment and pays no second one", async ({
    page,
  }) => {
    const email = `words-${Date.now()}@example.test`;

    const { confirms } = await comeBackAfterTheWordsChanged(page, {
      url: checkoutUrl(world.hosts.siteA, missionaryQuery()),
      open: async (tab) => {
        await tab.goto(checkoutUrl(world.hosts.siteA, missionaryQuery()));
      },
      type: (tab) => typeGuest(tab, email),
    });

    expect(confirms, "a payment confirmed after the return").toEqual([]);
  });

  test("AL-695: a signed-in donor who closed the tab while the payment was being confirmed, and comes back after the ministry changed its words for missionaries, is led to the first payment and pays no second one", async ({
    page,
  }) => {
    await withDonorLogin("words", world.tenants.A, async (email, password) => {
      const { confirms } = await comeBackAfterTheWordsChanged(page, {
        url: `${core()}/checkout?${missionaryQuery()}`,
        open: (tab) =>
          signInOnCore(tab, email, password, `/checkout?${missionaryQuery()}`),
        type: async (tab) => {
          await expect(tab.getByText(`Giving as ${email}`)).toBeVisible();
        },
      });

      expect(confirms, "a payment confirmed after the return").toEqual([]);
    });
  });

  test("fix round 2, S2: with localStorage refusing every write the page makes (a full store), Give sends no request and takes no payment, and the page says so", async ({
    page,
  }) => {
    await page.context().addInitScript(() => {
      const originalLocalSetItem = Storage.prototype.setItem.bind(
        window.localStorage,
      );

      const originalSessionSetItem = Storage.prototype.setItem.bind(
        window.sessionStorage,
      );

      Object.defineProperty(Storage.prototype, "setItem", {
        configurable: true,
        value(this: Storage, key: string, value: string) {
          if (
            this === window.localStorage &&
            key.startsWith("asym.checkout.")
          ) {
            throw new DOMException(
              "The quota has been exceeded.",
              "QuotaExceededError",
            );
          }

          if (this === window.localStorage) {
            originalLocalSetItem(key, value);

            return;
          }

          originalSessionSetItem(key, value);
        },
      });
    });
    await answerIntake(page, world.accounts.A1);
    const posts = donatePosts(page);
    await page.goto(
      checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.A1}&amount=27`),
    );
    await typeGuest(page, `blocked-${Date.now()}@example.test`);
    await waitForChallenge(page);
    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect(page.getByText(WORDS.notStored)).toBeVisible();
    expect(posts).toHaveLength(0);
    expect((await stubLog(page)).confirms).toHaveLength(0);
  });

  test("fix round 2, S1: two tabs of one browser give the same gift; while the first holds the gift's claim the second sends nothing and says the gift is open there; once the first is received, the second's Give reads already received", async ({
    page,
  }) => {
    await answerIntake(page, world.accounts.A1);
    await planStripe(page, { confirms: [LOST] }, true);
    const second = await page.context().newPage();

    const url = checkoutUrl(
      world.hosts.siteA,
      `fund_id=${world.funds.A1}&amount=31`,
    );

    const email = `claim-${Date.now()}@example.test`;
    const firstPosts = donatePosts(page);
    const secondPosts = donatePosts(second);

    for (const tab of [page, second]) {
      await tab.goto(url);
      await typeGuest(tab, email);
      await waitForChallenge(tab);
    }

    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect(page.getByText(WORDS.lostConnection)).toBeVisible();
    await second.getByRole("button", { name: /^Give \$/ }).click();
    await expect(second.getByText(WORDS.openElsewhere)).toBeVisible();
    expect(firstPosts).toHaveLength(1);
    expect(secondPosts).toHaveLength(0);
    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect(page.getByText(WORDS.received)).toBeVisible();
    await waitForChallenge(second);
    await second.getByRole("button", { name: /^Give \$/ }).click();
    await expect(second.getByText(WORDS.alreadyReceived)).toBeVisible();
    expect(firstPosts).toHaveLength(1);
    expect(secondPosts).toHaveLength(1);
    expect(secondPosts[0]?.key).toBe(firstPosts[0]?.key);
    await second.close();
  });

  test("An unavailable intake keeps one gift key and asks for a fresh challenge on retry", async ({
    page,
  }) => {
    const before = await givingCounts(db, world.tenants.A);
    const posts = donatePosts(page);
    await page.goto(
      checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.A1}&amount=30`),
    );
    await countResets(page);
    await typeGuest(page, `guest-${Date.now()}@example.test`);
    await waitForChallenge(page);
    expect(posts).toHaveLength(0);
    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect(page.getByText(WORDS.unconfirmed)).toBeVisible();
    await expect(page.locator("form").getByRole("alert")).toHaveText(
      WORDS.unconfirmed,
    );
    await expectNoSeriousAxeViolations(page);
    await waitForReset(page);
    await waitForChallenge(page);
    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect.poll(() => posts.length).toBe(2);
    await expect(page.getByText(WORDS.unconfirmed)).toBeVisible();
    await expect(page.getByText(WORDS.notStarted)).toHaveCount(0);
    expect(posts[1]?.key).toBe(posts[0]?.key);
    expect(posts[0]).toMatchObject({
      paymentMethod: "card",
      isAnonymous: false,
      surface: "website",
    });
    expect(Object.keys(posts[0]?.contact ?? {}).sort()).toEqual([
      "email",
      "firstName",
      "lastName",
    ]);
    const after = await givingCounts(db, world.tenants.A);
    expect(after.gifts - before.gifts).toBe(1);
    expect(after.keys - before.keys).toBe(1);
    expect(after.requests - before.requests).toBe(1);
  });

  test("Two tabs retrying an unavailable intake use the same gift key and both show an unconfirmed payment", async ({
    page,
  }) => {
    const before = await givingCounts(db, world.tenants.A);
    const second = await page.context().newPage();

    const url = checkoutUrl(
      world.hosts.siteA,
      `fund_id=${world.funds.A1}&amount=40`,
    );

    const firstPosts = donatePosts(page);
    const secondPosts = donatePosts(second);
    const email = `tabs-${Date.now()}@example.test`;

    for (const tab of [page, second]) {
      await tab.goto(url);
      await typeGuest(tab, email);
      await waitForChallenge(tab);
    }

    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect(page.getByText(WORDS.unconfirmed)).toBeVisible();
    await second.getByRole("button", { name: /^Give \$/ }).click();
    await expect(second.getByText(WORDS.unconfirmed)).toBeVisible();
    await expect(second.getByText(WORDS.notStarted)).toHaveCount(0);
    expect(firstPosts).toHaveLength(1);
    expect(secondPosts).toHaveLength(1);
    expect(secondPosts[0]?.key).toBe(firstPosts[0]?.key);
    const after = await givingCounts(db, world.tenants.A);
    expect(after.gifts - before.gifts).toBe(1);
    expect(after.keys - before.keys).toBe(1);
    await second.close();
  });

  test("a checkout response without monthly support requires an explicit switch to giving once", async ({
    page,
  }) => {
    await page.route("**/api/checkout/config", (route) =>
      route.fulfill({
        json: {
          publishableKey: JOURNEY_PUBLISHABLE_KEY,
          connectedAccountId: world.accounts.A1,
          wayBackHost: null,
        },
      }),
    );
    const posts = donatePosts(page);
    await page.goto(
      checkoutUrl(
        world.hosts.siteA,
        `fund_id=${world.funds.A1}&amount=20&frequency=monthly`,
      ),
    );
    await expect(
      page.getByText(WORDS.monthly).filter({ visible: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Give \$/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Give once instead" }).click();
    await expect(
      page.getByRole("button", { name: "Give $20.00", exact: true }),
    ).toBeVisible();
    expect(posts).toHaveLength(0);
  });

  test("a designation of another organization gets no account and no payment", async ({
    page,
  }) => {
    await page.goto(
      checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.B1}&amount=20`),
    );
    await expect(page.getByText(WORDS.configUnavailable)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Give \$/ })).toHaveCount(0);
  });

  test("a lost answer and a reload each check the same payment with Core", async ({
    page,
  }) => {
    const heldSecret = ["pi_journey", "secret", "held"].join("_");
    await page.addInitScript(() => {
      window.__stripeStubPlan = {
        confirm: { error: { type: "api_connection_error" } },
        retrieve: { paymentIntent: { status: "succeeded" } },
      };
    });
    await page.route("**/api/donate", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              intakeId: "00000000-0000-4000-8000-000000000001",
              clientSecret: heldSecret,
              connectedAccountId: world.accounts.A1,
              amountCents: 2000,
            }),
          })
        : route.continue(),
    );
    const sent: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).hostname.endsWith(".localhost")) {
        sent.push(`${request.url()} ${request.postData() ?? ""}`);
      }
    });
    await page.goto(
      checkoutUrl(
        world.hosts.siteA,
        `fund_id=${world.funds.A1}&amount=20&coverFees=0`,
      ),
    );
    await typeGuest(page, `thanks-${Date.now()}@example.test`);
    await waitForChallenge(page);
    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect(page.getByText(WORDS.received)).toBeVisible();
    await expect(page.getByText(WORDS.lostConnection)).toHaveCount(0);
    expect(
      await page.evaluate(() => window.__stripeStub?.retrieves ?? 0),
    ).toBeGreaterThanOrEqual(1);
    await page.reload();
    await expect(page.getByText(WORDS.received)).toBeVisible();
    await expect(page.getByRole("link", { name: WORDS.claim })).toHaveAttribute(
      "href",
      `${core()}/auth/hand-off?site=${world.sites.siteA}&to=claim`,
    );
    expect(await page.evaluate(() => window.__stripeStub?.retrieves ?? 0)).toBe(
      1,
    );
    expect(sent.filter((line) => line.includes("?read=payment"))).toHaveLength(
      2,
    );
    expect(sent.filter((line) => line.includes(heldSecret))).toEqual([]);
    expect(page.url()).not.toContain("secret");
  });

  test("the amount is typed: select, type, clear, type again and tab away; the form stays and Give waits for a valid amount", async ({
    page,
  }) => {
    await answerIntake(page, world.accounts.A1);
    const posts = donatePosts(page);
    await page.goto(
      checkoutUrl(
        world.hosts.siteA,
        `fund_id=${world.funds.A1}&amount=25&coverFees=0`,
      ),
    );
    await typeGuest(page, `typed-${Date.now()}@example.test`);
    const amount = page.getByLabel("Amount (USD)");
    await amount.click();
    await amount.press("ControlOrMeta+a");
    await amount.pressSequentially("50");
    await expect(
      page.getByRole("button", { name: "Give $50.00" }),
    ).toBeVisible();
    await amount.press("ControlOrMeta+a");
    await amount.press("Backspace");
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByTestId("stripe-stub-payment")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Give/ })).toBeDisabled();
    await amount.pressSequentially("7.5");
    await amount.press("Tab");
    await expect(amount).toHaveValue("7.50");
    await waitForChallenge(page);
    await page.getByRole("button", { name: "Give $7.50" }).click();
    await expect(page.getByText(WORDS.received)).toBeVisible();
    expect(posts[0]?.lines).toEqual([
      { fundId: world.funds.A1, amountCents: 750 },
    ]);
  });

  for (const width of [320, 375, 1280]) {
    test(`AL-705: at ${width} pixels the page says by keyboard what goes to the project and what is the card processing fee, and charges that total`, async ({
      page,
    }) => {
      const { fund, ...given } = await giveWithTheFeeByKeyboard(page, width);

      expect(given).toEqual({
        lines: [{ fundId: fund, amountCents: 10_000 }],
        coverFees: true,
        charged: { update: expect.objectContaining({ amount: 10_330 }) },
      });
    });
  }

  test("AL-705: the box starts as the ministry decided, and no link brings back a fee it doesn't ask for", async ({
    page,
  }) => {
    const payment = page.getByRole("list", { name: "Your payment" });
    const lines = payment.getByRole("listitem");
    const cover = page.getByRole("checkbox", { name: /card processing fee$/ });

    const open = async (link: string) => {
      await page.goto(
        checkoutUrl(
          world.hosts.siteA,
          `fund_id=${world.funds.A1}&amount=100${link}`,
        ),
      );
      await expect(payment).toBeVisible();
    };

    await open("");
    await expect(cover).toBeChecked();
    await expect(cover).toHaveAccessibleName(
      "Add $3.30 for the card processing fee",
    );
    await expect(lines).toHaveCount(3);
    await open("&coverFees=0");
    await expect(cover).not.toBeChecked();
    await expect(lines).toHaveCount(2);

    await withCardFee(
      { offered: true, mode: "optional_opt_in", rateBps: 220 },
      async () => {
        await open("");
        await expect(cover).not.toBeChecked();
        await expect(cover).toHaveAccessibleName(
          "Add $2.56 for the card processing fee",
        );
        await expect(lines).toHaveCount(2);
        await open("&coverFees=1");
        await expect(cover).toBeChecked();
        await expect(lines).toHaveText([
          /^Gift to .+\$100\.00$/,
          "Card processing fee$2.56",
          "Total$102.56",
        ]);
      },
    );

    await withCardFee(
      { offered: false, mode: "optional_opt_out", rateBps: 220 },
      async () => {
        for (const link of ["", "&coverFees=1"]) {
          await open(link);
          await expect(lines).toHaveText([
            /^Gift to .+\$100\.00$/,
            "Total$100.00",
          ]);
          await expect(cover).toHaveCount(0);
          await expect(page.getByText(/processing fee/i)).toHaveCount(0);
          await expect(
            page.getByRole("button", { name: "Give $100.00", exact: true }),
          ).toBeVisible();
        }
      },
    );
  });

  for (const width of [320, 375, 1280]) {
    test(`AL-705: at ${width} pixels, by keyboard, a rate that changed before Give takes no gift, shows the new total, and the next Give saves exactly that`, async ({
      page,
    }) => {
      await expect(
        giveAfterTheFeeChanges(page, width, {
          setting: { offered: true, mode: "optional_opt_out", rateBps: 220 },
          words: WORDS.feeChanged,
          lines: ["Card processing fee$2.56"],
          total: "$102.56",
        }),
      ).resolves.toEqual({
        sameKey: true,
        saved: [
          { cents: 10_000, fee: false },
          { cents: 256, fee: true },
        ],
      });
    });
  }

  test("AL-705: a fee the ministry stopped asking for before Give takes no gift, leaves the page, and the next Give saves the gift alone", async ({
    page,
  }) => {
    await expect(
      giveAfterTheFeeChanges(page, 320, {
        setting: { offered: false, mode: "optional_opt_out", rateBps: 290 },
        words: WORDS.feeGone,
        lines: [],
        total: "$100.00",
      }),
    ).resolves.toEqual({
      sameKey: false,
      saved: [{ cents: 10_000, fee: false }],
    });
  });

  test.describe("by touch", () => {
    test.use({
      hasTouch: true,
      isMobile: true,
      viewport: { width: 320, height: 640 },
    });

    test("AL-705: the fee choice has a full tap target and its label changes the choice", async ({
      page,
    }) => {
      await page.goto(
        checkoutUrl(
          world.hosts.siteA,
          `fund_id=${world.funds.A1}&amount=100&coverFees=0`,
        ),
      );
      const words = "Add $3.30 for the card processing fee";
      const cover = page.getByRole("checkbox", { name: words });
      const label = page.getByText(words, { exact: true });

      await expect(cover).toBeVisible();
      expect((await label.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await label.tap();
      await expect(cover).toBeChecked();
      await label.tap();
      await expect(cover).not.toBeChecked();
    });
  });

  test("AL-705: a monthly gift says 'each month' once, at the total", async ({
    page,
  }) => {
    await page.route("**/api/checkout/config", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          "x-asym-monthly-start": "2027-04-30",
        },
      });
    });
    await page.goto(
      checkoutUrl(
        world.hosts.siteA,
        `fund_id=${world.funds.A1}&amount=100&frequency=monthly&coverFees=1`,
      ),
    );
    const payment = page.getByRole("list", { name: "Your payment" });

    await expect(payment.getByRole("listitem")).toHaveText([
      /^Gift to .+\$100\.00$/,
      "Card processing fee$3.30",
      "Total each month$103.30",
    ]);
    await expect(
      page.getByRole("button", { name: "Give $103.30 monthly", exact: true }),
    ).toBeVisible();
    await expectNoSeriousAxeViolations(page);
    await saveScreen(page, "payment-monthly");
  });

  test("a declined card, then a second card in the same tab: the same open payment is confirmed, with no second request", async ({
    page,
  }) => {
    await answerIntake(page, world.accounts.A1);
    await planStripe(page, { confirms: [DECLINED] });
    const posts = donatePosts(page);
    const config: PromiseWithResolvers<void> = Promise.withResolvers();
    const stripeScript: PromiseWithResolvers<void> = Promise.withResolvers();
    await page.route("**/api/checkout/config", async (route) => {
      await config.promise;
      await route.fallback();
    });
    await page.route("https://js.stripe.com/**/stripe.js", async (route) => {
      await stripeScript.promise;
      await route.fallback();
    });

    const top = (control: Locator) =>
      control.evaluate(
        (element) => element.getBoundingClientRect().top + scrollY,
      );

    const amount = page.getByRole("textbox", { name: "Amount (USD)" });
    const cover = page.getByRole("checkbox", { name: /card processing fee$/ });
    const give = page.getByRole("button", { name: /^Give \$/ });
    const pending = page.getByRole("status", { name: "Loading gift details" });
    const heading = page.getByRole("heading", { name: "Give", exact: true });

    try {
      await page.goto(
        checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.A1}&amount=26`),
        { waitUntil: "domcontentloaded" },
      );
      await expect(pending).toBeVisible();
      await expect(amount).toHaveCount(0);
      await expect(cover).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      const headingTop = await top(heading);
      config.resolve();
      await expect(give).toBeVisible();
      expect.soft(await top(heading)).toBeCloseTo(headingTop, 0);
      const amountTop = await top(amount);
      const coverTop = await top(cover);

      const giveTop = await top(give);
      stripeScript.resolve();
      await expect(page.getByTestId("stripe-stub-payment")).toBeVisible();
      expect.soft(await top(amount)).toBeCloseTo(amountTop, 0);
      expect.soft(await top(cover)).toBeCloseTo(coverTop, 0);
      expect.soft(await top(give)).toBeCloseTo(giveTop, 0);

      await typeGuest(page, `second-card-${Date.now()}@example.test`);
      await waitForChallenge(page);
      await give.click();
      await expect(page.getByText(WORDS.declined)).toBeVisible();
      expect.soft(await top(amount)).toBeCloseTo(amountTop, 0);
      expect.soft(await top(cover)).toBeCloseTo(coverTop, 0);
      expect.soft(await top(give)).toBeCloseTo(giveTop, 0);
      await give.click();
      await expect(page.getByText(WORDS.received)).toBeVisible();
    } finally {
      config.resolve();
      stripeScript.resolve();
    }

    expect(posts).toHaveLength(1);
    const log = await stubLog(page);
    const firstSecret = log.confirms[0]?.clientSecret;
    expect(firstSecret).toBeDefined();
    expect(log.confirms.map((c) => c.clientSecret)).toEqual([
      firstSecret,
      firstSecret,
    ]);
  });

  test("a declined card, then a corrected e-mail, then a second card: the card is tried under a new key", async ({
    page,
  }) => {
    await answerIntake(page, world.accounts.A1);
    await planStripe(page, { confirms: [DECLINED] });
    const posts = donatePosts(page);
    await page.goto(
      checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.A1}&amount=27`),
    );
    await countResets(page);
    const stamp = Date.now();
    await typeGuest(page, `corrected-${stamp}@exmaple.test`);
    await waitForChallenge(page);
    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect(page.getByText(WORDS.declined)).toBeVisible();
    await page.getByLabel("Email").fill(`corrected-${stamp}@example.test`);
    await waitForReset(page);
    await waitForChallenge(page);
    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect(page.getByText(WORDS.received)).toBeVisible();
    expect(posts).toHaveLength(2);
    expect(posts[1]?.key).not.toBe(posts[0]?.key);
    const log = await stubLog(page);
    expect(log.confirms).toHaveLength(2);
    expect(log.confirms[1]?.clientSecret).not.toBe(
      log.confirms[0]?.clientSecret,
    );
  });

  test("two pages of one browser with two different gifts, then the first gift again in a new page: the first gift's key is sent again", async ({
    page,
  }) => {
    await answerIntake(page, world.accounts.A1);
    await planStripe(page, { confirms: [LOST] });
    const email = `two-gifts-${Date.now()}@example.test`;

    const first = checkoutUrl(
      world.hosts.siteA,
      `fund_id=${world.funds.A1}&amount=40`,
    );

    const second = checkoutUrl(
      world.hosts.siteA,
      `fund_id=${world.funds.A1}&amount=41`,
    );

    const keys: unknown[] = [];

    for (const url of [first, second, first]) {
      const tab = await page.context().newPage();
      const posts = donatePosts(tab);
      await tab.goto(url);
      await typeGuest(tab, email);
      await waitForChallenge(tab);
      await tab.getByRole("button", { name: /^Give \$/ }).click();
      await expect.poll(() => posts.length).toBe(1);
      keys.push(posts[0]?.key);
      await tab.close();
    }

    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
  });

  test("after a gift a reload shows the same thank-you; a guest who leaves both names empty can give", async ({
    page,
  }) => {
    await answerIntake(page, world.accounts.A1);
    await page.goto(
      checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.A1}&amount=28`),
    );
    await typeGuest(page, `reload-${Date.now()}@example.test`, ["", ""]);
    await waitForChallenge(page);
    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect(page.getByText(WORDS.received)).toBeVisible();
    expect((await stubLog(page)).refused).toEqual([]);
    await page.reload();
    await expect(page.getByText(WORDS.received)).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveCount(0);
    await expect(page.getByRole("link", { name: WORDS.claim })).toHaveAttribute(
      "href",
      `${core()}/auth/hand-off?site=${world.sites.siteA}&to=claim`,
    );
    await page.getByRole("link", { name: WORDS.claim }).click();
    await expect(page).toHaveURL(`${core()}/auth/claim`);
    await expect(
      page.getByRole("link", { name: "Sign in", exact: true }),
    ).toBeVisible();
  });

  test("the website's Give signed in carries the gift through Core's hand-off and sign-in to Core's checkout, which gives as the account in the designation's organization and offers the guest gift back on the website; the organization's home still answers sign-in with 404 and no session (AL-2671 N5 part 2 PR 2, invariant 1 and carry item 3)", async ({
    page,
  }) => {
    await withDonorLogin(
      "hand-off",
      world.tenants.A,
      async (email, password) => {
        await answerIntake(page, world.accounts.A1);
        const reads = configReads(page);
        const posts = donatePosts(page);
        await page.goto(
          checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.A1}&amount=29`),
        );
        await expect(page.getByLabel("Email")).toBeVisible();
        await page.getByRole("link", { name: "Give signed in" }).click();
        await expect(page).toHaveURL(
          (url) =>
            url.origin === core() &&
            url.pathname === "/checkout" &&
            url.searchParams.get("sourceSiteId") === world.sites.siteA,
        );
        expect(
          Object.fromEntries(
            [...new URL(page.url()).searchParams].filter(
              ([key]) => key !== "return",
            ),
          ),
        ).toEqual({
          fund_id: world.funds.A1,
          amount: "29.00",
          sourceSiteId: world.sites.siteA,
        });

        const signInLink = page.getByRole("link", {
          name: "Sign in to give from your account",
        });

        await expect(signInLink).toBeVisible();
        await expect(page.locator("#checkout-email")).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: /^Give \$/ }),
        ).toHaveCount(0);
        await signInLink.click();
        await expect(page).toHaveURL(
          (url) => url.origin === core() && url.pathname === "/login",
        );
        await page.getByLabel("Email").fill(email);
        await page.getByLabel("Password", { exact: true }).fill(password);
        await page.getByRole("button", { name: "Sign in" }).click();
        await expect(page).toHaveURL(
          (url) =>
            url.origin === core() &&
            url.pathname === "/checkout" &&
            url.searchParams.get("fund_id") === world.funds.A1 &&
            url.searchParams.get("amount") === "29.00" &&
            url.searchParams.get("sourceSiteId") === world.sites.siteA,
        );
        await expect(page.getByText(`Giving as ${email}`)).toBeVisible();
        await expect(page.locator("#checkout-email")).toHaveCount(0);
        await expect(
          page.getByRole("link", { name: "Give as a guest instead" }),
        ).toHaveAttribute(
          "href",
          `https://${world.hosts.siteA}/checkout?fund_id=${world.funds.A1}&amount=29.00`,
        );
        expect(reads.at(-1)).toMatchObject({
          surface: "donor_account",
          sourceSiteId: world.sites.siteA,
        });
        await waitForChallenge(page);
        await page.getByRole("button", { name: /^Give \$/ }).click();
        await expect(page.getByText(WORDS.received)).toBeVisible();
        expect(posts).toHaveLength(1);
        await expect(
          page.getByRole("link", { name: WORDS.claim }),
        ).toHaveAttribute("href", "/auth/claim");
        expect(posts[0]).toMatchObject({
          mode: "signed_in",
          contact: { email },
          sourceSiteId: world.sites.siteA,
        });
      },
    );

    const homeSignIn = await page.request.get(`${origin("127.0.0.1")}/login`, {
      headers: { host: new URL(origin(world.hosts.homeA)).host },
      maxRedirects: 0,
    });

    expect(homeSignIn.status()).toBe(404);
    expect(homeSignIn.headers()["cache-control"]).toBe("no-store");
    expect(homeSignIn.headers()["set-cookie"]).toBeUndefined();
    expect(homeSignIn.headers().location).toBeUndefined();
    expect(await homeSignIn.text()).toBe("");
  });

  test("the website's Give signed in carries a worker gift's every term, 29.50, monthly, the fee choice and a ticked choice to give without a name, through Core's hand-off and a real sign-in to Core's checkout; the website omits the return because its name has a port (AL-2671 N5 part 2 PR 2, review note N9)", async ({
    page,
  }) => {
    await withDonorLogin(
      "hand-off-worker",
      world.tenants.A,
      async (email, password) => {
        await answerIntake(page, world.accounts.A1);
        const posts = donatePosts(page);
        const terms = `missionary_id=${world.workers.named}&amount=29.50&frequency=monthly&coverFees=1`;
        await page.goto(checkoutUrl(world.hosts.siteA, terms));

        const anonymous = page.getByRole("checkbox", {
          name: "Give anonymously to the missionary and the public",
        });

        await anonymous.check();
        await expect(page).toHaveURL(/[?&]anonymous=1(&|$)/);
        await page.reload();
        await expect(anonymous).toBeChecked();
        const giveSignedIn = page.getByRole("link", { name: "Give signed in" });
        await expect(giveSignedIn).toBeVisible();
        const handOff = new URL(await requireHref(giveSignedIn));
        expect(handOff.searchParams.has("return")).toBe(false);
        expect(Object.fromEntries(handOff.searchParams)).toEqual({
          site: world.sites.siteA,
          to: "checkout",
          missionary_id: world.workers.named,
          amount: "29.50",
          frequency: "monthly",
          coverFees: "1",
          anonymous: "1",
        });

        const carried = {
          missionary_id: world.workers.named,
          amount: "29.50",
          frequency: "monthly",
          coverFees: "1",
          anonymous: "1",
          sourceSiteId: world.sites.siteA,
        };

        await giveSignedIn.click();
        await expect(page).toHaveURL(
          (url) => url.origin === core() && url.pathname === "/checkout",
        );
        expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual(
          carried,
        );
        await page
          .getByRole("link", { name: "Sign in to give from your account" })
          .click();
        await expect(page).toHaveURL(
          (url) => url.origin === core() && url.pathname === "/login",
        );
        await page.getByLabel("Email").fill(email);
        await page.getByLabel("Password", { exact: true }).fill(password);
        await page.getByRole("button", { name: "Sign in" }).click();
        await expect(page).toHaveURL(
          (url) => url.origin === core() && url.pathname === "/checkout",
        );
        expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual(
          carried,
        );
        const monthly = page.getByRole("checkbox", { name: "Give monthly" });
        await expect(monthly).toBeChecked();
        await expect(anonymous).toBeChecked();
        await expect(
          page.getByText(/^By giving monthly, you authorize/),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: /^Give \$[\d.]+ monthly$/ }),
        ).toBeVisible();
        expect(posts).toHaveLength(0);
        await monthly.click();
        await expect(monthly).not.toBeChecked();
        await expect(anonymous).toBeChecked();
        await expect(
          page.getByText(/^By giving monthly, you authorize/),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: /^Give \$[\d.]+$/ }),
        ).toBeVisible();
        expect(posts).toHaveLength(0);
        await expect(page.getByText(`Giving as ${email}`)).toBeVisible();
        await expect(
          page.getByText(`Your gift goes to ${JOURNEY_WORKER_ALIAS}.`),
        ).toBeVisible();
        await expect(page.getByLabel("Amount (USD)")).toHaveValue("29.50");
        await expect(
          page.getByRole("checkbox", { name: /card processing fee$/ }),
        ).toBeChecked();
        await waitForChallenge(page);
        await page.getByRole("button", { name: /^Give \$/ }).click();
        await expect(page.getByText(WORDS.received)).toBeVisible();
        expect(posts).toHaveLength(1);
        expect(posts[0]).not.toHaveProperty("cadence");
        expect(posts[0]).toMatchObject({
          mode: "signed_in",
          surface: "donor_account",
          lines: [{ missionaryId: world.workers.named, amountCents: 2950 }],
          coverFees: true,
          isAnonymous: true,
          contact: { email },
          sourceSiteId: world.sites.siteA,
        });
      },
    );
  });

  test("a gift that completed in a closed tab, then this gift again in a new tab: the page says a gift with these details was already received, and Give again makes a second gift under a second key with a second payment", async ({
    page,
  }) => {
    await answerIntake(page, world.accounts.A1, {
      status: 409,
      error: "gift_already_completed",
    });

    const url = checkoutUrl(
      world.hosts.siteA,
      `fund_id=${world.funds.A1}&amount=32`,
    );

    const email = `again-${Date.now()}@example.test`;
    const first = await page.context().newPage();
    await planStripe(first, { confirms: [LOST] }, true);
    const firstPosts = donatePosts(first);
    await first.goto(url);
    await typeGuest(first, email);
    await waitForChallenge(first);
    await first.getByRole("button", { name: /^Give \$/ }).click();
    await expect(first.getByText(WORDS.lostConnection)).toBeVisible();
    await first.close();
    const posts = donatePosts(page);
    await page.goto(url);
    await countResets(page);
    await typeGuest(page, email);
    await waitForChallenge(page);
    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect(page.getByText(WORDS.alreadyReceived)).toBeVisible();
    await page.getByRole("button", { name: "Give again" }).click();
    await waitForReset(page);
    await waitForChallenge(page);
    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect.poll(() => posts.length).toBe(2);
    await expect(page.getByText(WORDS.received)).toBeVisible();
    expect(posts[0]?.key).toBe(firstPosts[0]?.key);
    expect(posts[1]?.key).not.toBe(posts[0]?.key);
    const log = await stubLog(page);
    expect(log.confirms).toHaveLength(1);
  });

  test("a gift received in one tab, then the same gift in a second tab: the same key, the paid payment's replay refused, nothing more charged, already received; Give again makes a new gift", async ({
    page,
  }) => {
    await answerIntake(page, world.accounts.A1);

    const url = checkoutUrl(
      world.hosts.siteA,
      `fund_id=${world.funds.A1}&amount=34`,
    );

    const email = `twice-${Date.now()}@example.test`;
    const firstPosts = donatePosts(page);
    await page.goto(url);
    await typeGuest(page, email);
    await waitForChallenge(page);
    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect(page.getByText(WORDS.received)).toBeVisible();
    const second = await page.context().newPage();
    const secondPosts = donatePosts(second);
    await second.goto(url);
    await countResets(second);
    await typeGuest(second, email);
    await waitForChallenge(second);
    await second.getByRole("button", { name: /^Give \$/ }).click();
    await expect(second.getByText(WORDS.alreadyReceived)).toBeVisible();
    expect(secondPosts[0]?.key).toBe(firstPosts[0]?.key);
    expect((await stubLog(second)).confirms).toHaveLength(1);
    await second.getByRole("button", { name: "Give again" }).click();
    await waitForReset(second);
    await waitForChallenge(second);
    await second.getByRole("button", { name: /^Give \$/ }).click();
    await expect.poll(() => secondPosts.length).toBe(2);
    await expect(second.getByText(WORDS.received)).toBeVisible();
    expect(secondPosts[1]?.key).not.toBe(firstPosts[0]?.key);
    await second.close();
  });

  test("after Give at the bottom of the form the thank-you is on screen below the header and holds focus, and so is the one a reload shows", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 400 });
    await answerIntake(page, world.accounts.A1);
    await page.goto(
      checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.A1}&amount=36`),
    );
    await typeGuest(page, `in-view-${Date.now()}@example.test`);
    await waitForChallenge(page);
    const give = page.getByRole("button", { name: /^Give \$/ });
    await give.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await give.click();
    const thanks = page.getByRole("status").filter({ hasText: WORDS.received });
    await expect(thanks).toBeInViewport();
    await expect(thanks).toBeFocused();

    const nav = requireBox(
      await page.getByRole("banner").locator(":scope > :not(a)").boundingBox(),
      "banner nav",
    );

    const box = requireBox(await thanks.boundingBox(), "thank-you banner");
    expect(box.y).toBeGreaterThanOrEqual(nav.y + nav.height - 1);
    await expect(page.getByLabel("Amount (USD)")).toHaveCount(0);
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    await page.reload();
    const held = page.getByRole("status").filter({ hasText: WORDS.received });
    await expect(held).toBeInViewport();
    await expect(held).toBeFocused();
  });

  test("a gift's key held from a closed tab and no payment in this one: on Core's donor name a 401 says we could not confirm and offers sign-in only (AL-2671 N5 part 2 PR 2, carry item 3)", async ({
    page,
  }) => {
    await withDonorLogin(
      "held-401",
      world.tenants.A,
      async (email, password) => {
        await answerIntake(page, world.accounts.A1, {
          status: 401,
          error: "sign_in_required",
        });
        await signInOnCore(page, email, password, "/checkout");
        const url = `${core()}/checkout?fund_id=${world.funds.A1}&amount=33&sourceSiteId=${world.sites.siteA}`;
        const first = await page.context().newPage();
        await planStripe(first, { confirms: [LOST] }, true);
        const firstPosts = donatePosts(first);
        await first.goto(url);
        await expect(first.getByText(`Giving as ${email}`)).toBeVisible();
        await waitForChallenge(first);
        await first.getByRole("button", { name: /^Give \$/ }).click();
        await expect(first.getByText(WORDS.lostConnection)).toBeVisible();
        await first.close();
        const posts = donatePosts(page);
        await page.goto(url);
        await expect(page.getByText(`Giving as ${email}`)).toBeVisible();
        await waitForChallenge(page);
        await expect(
          page.getByRole("link", { name: "Give as a guest instead" }),
          "the closed tab's payment may exist, so the ready form offers no guest way",
        ).toHaveCount(0);
        await page.getByRole("button", { name: /^Give \$/ }).click();
        await expect(page.getByText(WORDS.signInUnconfirmed)).toBeVisible();
        await expect(
          page.getByRole("link", { name: "Sign in again" }),
        ).toBeVisible();
        await expect(page.getByText("Give as a guest instead")).toHaveCount(0);
        await expect(page.getByText(/wasn't charged/)).toHaveCount(0);
        expect(posts[0]?.key).toBe(firstPosts[0]?.key);
      },
    );
  });

  test("a signed-in gift on Core's donor name confirms with the e-mail the page shows, and is received (AL-2671 N5 part 2 PR 2, carry item 3)", async ({
    page,
  }) => {
    await withDonorLogin(
      "signed-in",
      world.tenants.A,
      async (email, password) => {
        await answerIntake(page, world.accounts.A1);
        const posts = donatePosts(page);
        await signInOnCore(
          page,
          email,
          password,
          `/checkout?fund_id=${world.funds.A1}&amount=31`,
        );
        await expect(page.getByText(`Giving as ${email}`)).toBeVisible();

        const shownLogin = (
          await page
            .getByText(/^Giving as /)
            .first()
            .textContent()
        )
          ?.trim()
          .replace(/^Giving as /, "");

        expect(shownLogin).toBe(email);
        await waitForChallenge(page);
        await page.getByRole("button", { name: /^Give \$/ }).click();
        await expect(page.getByText(WORDS.received)).toBeVisible();
        expect(posts[0]).toMatchObject({
          mode: "signed_in",
          contact: { email },
        });
        const log = await stubLog(page);
        expect(log.refused).toEqual([]);
        expect(log.confirms).toHaveLength(1);
        expect(
          log.confirms[0]?.confirmParams?.payment_method_data?.billing_details
            ?.email,
        ).toBe(shownLogin);
      },
    );
  });

  test("a signed-in gift starts from the donor's own name setting, and the box's value is what is sent (AL-2671)", async ({
    page,
  }) => {
    await withDonorLogin(
      "name-start",
      world.tenants.A,
      async (email, password, loginId) => {
        await db.query(
          `UPDATE public.donors AS d
              SET giving_preferences = '{"defaultAnonymousToRecipient": true}'::jsonb
             FROM public.account_links AS l
            WHERE l.user_id = $1 AND l.tenant_id = $2
              AND d.tenant_id = l.tenant_id AND d.party_id = l.party_id`,
          [loginId, world.tenants.A],
        );
        await answerIntake(page, world.accounts.A1);
        const posts = donatePosts(page);
        await signInOnCore(
          page,
          email,
          password,
          `/checkout?fund_id=${world.funds.A1}&amount=31`,
        );

        const anonymous = page.getByRole("checkbox", {
          name: "Give anonymously to the missionary and the public",
        });

        await expect(anonymous).toBeChecked();
        await expect(anonymous).toHaveAccessibleDescription(
          /your settings hide your name on new gifts/,
        );
        await anonymous.click();
        await expect(anonymous).not.toBeChecked();
        await waitForChallenge(page);
        await page.getByRole("button", { name: /^Give \$/ }).click();
        await expect(page.getByText(WORDS.received)).toBeVisible();
        expect(posts[0]).toMatchObject({
          mode: "signed_in",
          isAnonymous: false,
        });
      },
    );
  });

  test("a signed-in donor can give once after monthly checkout needs an account link", async ({
    page,
  }) => {
    await withDonorLogin(
      "monthly-link",
      null,
      async (email, password, loginId) => {
        await joinAsDonor(db, loginId, world.tenants.A);
        await answerIntake(page, world.accounts.A1);
        const posts = donatePosts(page);
        await signInOnCore(
          page,
          email,
          password,
          `/checkout?fund_id=${world.funds.A1}&amount=31&frequency=monthly&coverFees=0`,
        );

        const monthly = page.getByRole("checkbox", { name: "Give monthly" });
        await expect(monthly).toBeChecked();
        await page.getByLabel("First name").fill("Morgan");
        await page.getByLabel("Last name").fill("Donor");
        await waitForChallenge(page);
        const reply = page.waitForResponse("**/api/donate/recurring");
        await page.getByRole("button", { name: "Give $31.00 monthly" }).click();
        expect((await reply).status()).toBe(403);
        await expect(page.locator("form").getByRole("alert")).toContainText(
          "linked donor account",
        );
        expect((await stubLog(page)).confirms).toHaveLength(0);

        await monthly.click();
        await expect(monthly).not.toBeChecked();
        await waitForChallenge(page);
        await page
          .getByRole("button", { name: "Give $31.00", exact: true })
          .click();
        await expect(page.getByText(WORDS.received)).toBeVisible();
        expect(posts).toHaveLength(2);
        expect(posts[0]).toMatchObject({
          cadence: "monthly",
          mode: "signed_in",
        });
        expect(posts[1]).not.toHaveProperty("cadence");
        expect(entryAt(posts, 1).key).not.toBe(entryAt(posts, 0).key);
        expect((await stubLog(page)).confirms).toHaveLength(1);
      },
    );
  });

  test("a signed-in giver with no donor account in the designation's organization is told so on Core's donor name and offered the guest gift on the organization's website, with no form, no request to give and no payment (AL-2671 N5 part 2 PR 2, owner ruling 1)", async ({
    page,
  }) => {
    await withDonorLogin("no-account", null, async (email, password) => {
      const posts = donatePosts(page);
      await signInOnCore(
        page,
        email,
        password,
        `/checkout?fund_id=${world.funds.A1}&amount=27&sourceSiteId=${world.sites.siteA}`,
      );
      await expect(page.getByText(WORDS.noDonorAccount)).toBeVisible();
      await expect(
        page.getByRole("link", {
          name: `Give as a guest on ${world.hosts.siteA}`,
        }),
      ).toHaveAttribute(
        "href",
        `https://${world.hosts.siteA}/checkout?fund_id=${world.funds.A1}&amount=27.00`,
      );
      await expect(page.getByText(`Giving as ${email}`)).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Give \$/ })).toHaveCount(
        0,
      );
      await expect(page.getByTestId("stripe-stub-payment")).toHaveCount(0);
      await expect(page.getByText(JOURNEY_INTERNAL_FUND_NOTE)).toHaveCount(0);
      expect(posts).toEqual([]);
      await expectNoSeriousAxeViolations(page);
    });
  });

  test("item 61 on Core's donor name: a signed-in repeat gift is asked about on the page; Escape takes no payment and lets the key go; Give again with the same key and a fresh challenge confirms once, each send carrying a challenge issued after the one before it (AL-2671 N5 part 2 PR 2, carry item 3)", async ({
    page,
  }) => {
    await withDonorLogin("repeat", world.tenants.A, async (email, password) => {
      await numberChallenges(page);
      await page.context().route("**/api/donate", (route) => {
        if (route.request().method() !== "POST") {
          return route.continue();
        }

        const body = intakeRequestSchema.parse(
          JSON.parse(route.request().postData() ?? "{}"),
        );

        const cents = body.lines?.[0]?.amountCents ?? 0;

        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(
            body.repeatDecision
              ? {
                  intakeId: "00000000-0000-4000-8000-000000000061",
                  clientSecret: "pi_j61_secret_journey",
                  connectedAccountId: world.accounts.A1,
                  amountCents: cents,
                }
              : {
                  repeatCheck: {
                    state: "paid",
                    priorAmountCents: 3150,
                    minutesAgo: 3,
                    amountCents: cents,
                  },
                },
          ),
        });
      });
      const posts = donatePosts(page);
      await signInOnCore(
        page,
        email,
        password,
        `/checkout?fund_id=${world.funds.A1}&amount=33&coverFees=0`,
      );
      await waitForChallenge(page);
      const give = page.getByRole("button", { name: /^Give \$[\d.,]+$/ });
      await give.click();

      const panel = page.getByRole("region", {
        name: "About your earlier gift",
      });

      await expect(panel).toBeVisible();
      await expect(panel).toBeFocused();
      await expect(panel).toContainText(
        /You started a \$31\.50 gift to .+ about 3 minutes ago\. This page hasn't taken another payment\./,
      );
      await expect(give).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(
        page.getByText("This page didn't take another payment."),
      ).toBeVisible();
      await expect(panel).toBeHidden();

      await waitForChallenge(page);
      await give.click();
      await expect(panel).toBeVisible();
      await waitForChallenge(page);
      await panel
        .getByRole("button", { name: /^Give \$33(\.00)? again$/ })
        .click();
      await expect(page.getByText(WORDS.received)).toBeVisible();
      await expect.poll(() => posts.length).toBe(3);
      expect(posts[1]?.key).not.toBe(posts[0]?.key);
      expect(posts[2]?.key).toBe(posts[1]?.key);
      expect(posts[2]?.repeatDecision).toBe("confirmed_repeat");
      const issued = await issuedTokens(page);

      const order = posts.map((post) =>
        issued.indexOf(String(post.challengeToken)),
      );

      expect(order[0], "the first send's challenge was issued").toBeGreaterThan(
        -1,
      );
      expect(
        order[1],
        "the second send waited for a challenge issued after the first send",
      ).toBeGreaterThan(order[0] ?? Infinity);
      expect(
        order[2],
        "the confirmation waited for a challenge issued after the second send",
      ).toBeGreaterThan(order[1] ?? Infinity);
      const log = await stubLog(page);
      expect(log.confirms).toHaveLength(1);
    });
  });

  test("item 61 fix round on Core's donor name: each of the prompt's three states and the busy state (last list C2) is clean under axe; Tab goes to Confirm then Stop; Stop and Escape give focus back to Give and take no payment (AL-2671 N5 part 2 PR 2, carry item 3)", async ({
    page,
  }) => {
    const {
      promise: firstAnswer,
      resolve: releaseFirst,
    }: PromiseWithResolvers<void> = Promise.withResolvers();

    try {
      await withDonorLogin(
        "repeat3",
        world.tenants.A,
        async (email, password) => {
          const states = [
            {
              state: "paid",
              priorAmountCents: 3300,
              minutesAgo: 3,
              amountCents: 3300,
            },
            {
              state: "processing",
              priorAmountCents: 3300,
              minutesAgo: 1,
              amountCents: 3300,
            },
            { state: "unavailable", amountCents: 3300 },
          ];

          let answered = 0;
          await page.context().route("**/api/donate", async (route) => {
            if (route.request().method() !== "POST") {
              await route.continue();

              return;
            }

            const repeatCheck = states[Math.min(answered, states.length - 1)];
            answered += 1;

            if (answered === 1) {
              await firstAnswer;
            }

            await route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ repeatCheck }),
            });
          });
          await signInOnCore(
            page,
            email,
            password,
            `/checkout?fund_id=${world.funds.A1}&amount=33&coverFees=0`,
          );
          const give = page.getByRole("button", { name: /^Give \$[\d.,]+$/ });

          const panel = page.getByRole("region", {
            name: "About your earlier gift",
          });

          const attempts = [
            [
              "Don't give again",
              "Enter",
              () => verifyBusyStateOnFirstRepeat(page, give, releaseFirst),
            ],
            ["Don't give again", "Escape", () => Promise.resolve()],
            ["Stop here", "Enter", () => Promise.resolve()],
          ] as const;

          for (const [stop, key, beforePanel] of attempts) {
            await waitForChallenge(page);
            await give.click();
            await beforePanel();

            await expect(panel).toBeVisible();
            await expect(panel).toBeFocused();
            await waitForChallenge(page);
            const confirm = panel.getByRole("button").first();
            await expect(confirm).toBeEnabled();
            await expectNoSeriousAxeViolations(page);
            await page.keyboard.press("Tab");
            await expect(confirm).toBeFocused();
            await page.keyboard.press("Tab");
            await expect(
              panel.getByRole("button", { name: stop }),
            ).toBeFocused();
            await page.keyboard.press(key);
            await expect(panel).toBeHidden();
            await expect(
              page.getByText("This page didn't take another payment."),
            ).toBeVisible();
            await expect(give).toBeFocused();
          }

          expect(answered).toBe(3);
          const log = await stubLog(page);
          expect(log.confirms).toHaveLength(0);
        },
      );
    } finally {
      releaseFirst();
    }
  });

  test("a world an interrupted proof left behind is removed before the next run, and an account bound in a tenant the proof did not make stops it with a sentence", async () => {
    const left = await createGivingWorld(db, journeyAccounts());
    await removeLeftWorlds(db, left.accounts);

    const remaining = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.tenants WHERE id = ANY($1::uuid[])",
      [[left.tenants.A, left.tenants.B]],
    );

    expect(remaining.rows[0]?.n).toBe(0);
    const foreign = await createGivingWorld(db, journeyAccounts());
    const slug = `ministry-${foreign.tenants.A.slice(0, 8)}`;
    await db.query("UPDATE public.tenants SET slug = $2 WHERE id = $1", [
      foreign.tenants.A,
      slug,
    ]);

    try {
      await expect(removeLeftWorlds(db, foreign.accounts)).rejects.toThrow(
        `the TEST account ${foreign.accounts.A1} is already bound in tenant ${slug}, which this proof did not make`,
      );

      const kept = await db.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM public.tenants WHERE id = ANY($1::uuid[])",
        [[foreign.tenants.A, foreign.tenants.B]],
      );

      expect(kept.rows[0]?.n).toBe(2);
    } finally {
      await removeGivingWorld(db, foreign);
    }
  });
});

test.describe("AL-2678 WP5 claim B: a signed-in giver adds an organization's giving history to the account by a link mailed to the account's address", () => {
  test.skip(LEVEL_2, "Level 1 only");

  const RUN_KEY = process.env.GUEST_GIVING_RESEND_ENCRYPTION_KEY ?? "";
  const MAIL_PORT = Number(process.env.GUEST_GIVING_MAIL_PORT || 3167);
  const SENDER_KEY = `re_claim_${randomBytes(12).toString("hex")}`;
  const SENDER_EMAIL = "accounts@claim-organization.test";
  const SENDER_NAME = "Claim Organization";
  let stub: MailStub | null = null;
  let savedHosts: string | null = null;

  async function connectSender(tenant: string) {
    await db.query(
      "INSERT INTO public.tenant_email_settings (tenant_id, is_connected, domain_authenticated, default_from_email, default_from_name, resend_api_key_encrypted) VALUES ($1, true, true, $2, $3, $4)",
      [tenant, SENDER_EMAIL, SENDER_NAME, sealSenderKey(SENDER_KEY, RUN_KEY)],
    );
  }

  test.beforeAll(async () => {
    if (!RUN_KEY) {
      expect(
        process.env.CI ?? "",
        "CI runs the claim journey through bun run test:e2e:guest-giving, with its mail catcher",
      ).toBe("");

      return;
    }

    stub = await mailStub(`http://127.0.0.1:${MAIL_PORT}`);

    const savedHostsRow = (
      await db.query<{ rows: string }>(
        "SELECT coalesce(json_agg(h)::text, '[]') AS rows FROM private.core_surface_hosts h",
      )
    ).rows[0];

    if (!savedHostsRow) {
      throw new Error("Expected core_surface_hosts snapshot row.");
    }

    savedHosts = savedHostsRow.rows;
    await db.query(
      "INSERT INTO private.core_surface_hosts (surface, host) VALUES ('donor_account', $1) ON CONFLICT (surface) DO UPDATE SET host = excluded.host",
      [`${CORE_DONOR_HOST}:${GUEST_GIVING_PORTS.donor}`],
    );
    await connectSender(world.tenants.A);
  });

  test.afterAll(async () => {
    await stub?.close();
    stub = null;

    if (!RUN_KEY || !dbConnected) {
      return;
    }

    await db.query(
      "DELETE FROM public.tenant_email_settings WHERE tenant_id = $1",
      [world.tenants.A],
    );

    if (savedHosts !== null) {
      await db.query("DELETE FROM private.core_surface_hosts");
      await db.query(
        "INSERT INTO private.core_surface_hosts SELECT * FROM json_populate_recordset(NULL::private.core_surface_hosts, $1::json)",
        [savedHosts],
      );
    }
  });

  async function giverDonor(tenant: string, email: string) {
    await db.query("BEGIN");

    try {
      await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
        tenant,
      ]);

      const partyRow = (
        await db.query<{ p: string }>(
          "SELECT public.donor_party_for_insert($1, null, 'Claim giver', $2) AS p",
          [tenant, email],
        )
      ).rows[0];

      if (!partyRow) {
        throw new Error(
          "Expected donor_party_for_insert to return a party id.",
        );
      }

      const party = partyRow.p;

      await db.query(
        "SELECT private.insert_giver_donor($1, $2, 'Claim giver', $3, null)",
        [tenant, party, email],
      );
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }
  }

  const mailTo = (email: string) =>
    (stub?.sent ?? []).filter((sent) => sent.body.to[0] === email);

  test("from the website's Donor Portal and Core's sign-in, the claim page sends one link from the organization's sender; pressing it in the same browser and adding the history makes the login the organization's donor, and the link then works no more", async ({
    page,
    browser,
  }) => {
    test.skip(
      !RUN_KEY,
      "outside CI the claim journey needs bun run test:e2e:guest-giving, which sets the mail catcher's key",
    );
    await withDonorLogin("claim", null, async (email, password, loginId) => {
      await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [
        loginId,
      ]);
      await giverDonor(world.tenants.A, email);
      await page.goto(
        `${core()}/auth/hand-off?site=${world.sites.siteA}&to=portal`,
      );
      await expect(page).toHaveURL(
        (url) => url.origin === core() && url.pathname === "/login",
      );
      await signInOnCore(page, email, password, "/auth/claim");
      await page.goto(`${core()}/donor-dashboard`);
      await expect(page).toHaveURL(`${core()}/auth/claim`);
      await joinAsDonor(db, loginId, world.tenants.A);
      await page.goto(`${core()}/donor-dashboard`);
      await expect(page).toHaveURL(`${core()}/auth/claim`);

      const removed = await db.query(
        "DELETE FROM authz.memberships WHERE user_id = $1 AND tenant_id = $2 AND role = 'donor'",
        [loginId, world.tenants.A],
      );

      expect(removed.rowCount).toBe(1);
      await expect(
        page.getByRole("heading", { name: "Add your giving history" }),
      ).toBeVisible();
      await expectNoSeriousAxeViolations(page);

      const asked = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/api/account/claim",
      );

      await page.getByRole("button", { name: "Email me a link" }).click();
      expect((await asked).status()).toBe(200);
      await expect(
        page.getByRole("status").filter({ hasText: "Request received." }),
      ).toBeVisible();

      await expect
        .poll(() => mailTo(email).length, { timeout: 120_000 })
        .toBe(1);
      expect(stub?.refused, "every mail request was well formed").toEqual([]);
      const [sent] = mailTo(email);
      expect(sent).toBeDefined();
      expect(sent?.authorization).toBe(`Bearer ${SENDER_KEY}`);
      expect(sent?.body.from).toBe(`${SENDER_NAME} <${SENDER_EMAIL}>`);
      expect(sent?.body.subject).toBe(
        `Add your giving history with ${SENDER_NAME} to your account`,
      );

      const link =
        /open this link: (\S+)/.exec(sent?.body.text ?? "")?.[1] ?? "";

      expect(sent?.body.html).toContain(`href="${link}"`);
      const url = new URL(link);
      expect(url.origin).toBe(core());
      expect(url.pathname).toMatch(/^\/auth\/link\/[A-Za-z0-9_-]{43}$/);
      expect(url.hash).toMatch(/^#v1\.[A-Za-z0-9_-]{43}$/);

      expect(await pressCoreLink(page, link, url.pathname)).toBe(200);
      await expect(
        page.getByRole("heading", { name: "Add your giving history" }),
      ).toBeVisible();

      const submission = page.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          new URL(request.url()).pathname === url.pathname,
      );

      await page
        .getByRole("button", { name: "Add your giving history" })
        .click();
      await expect(page).toHaveURL(
        (landed) =>
          landed.origin === core() && landed.pathname === "/donor-dashboard",
        { timeout: 120_000 },
      );

      const submitted = await submission;

      const retry = await page.request.fetch(submitted, {
        headers: await submitted.allHeaders(),
        maxRedirects: 0,
      });

      expect(retry.status()).toBe(410);
      expect(await retry.text()).toContain(
        'href="/auth/claim">Check your request</a>',
      );

      const linked = await db.query<{ claims: string[]; donor: boolean }>(
        `SELECT coalesce((SELECT array_agg(c.status ORDER BY c.created_at) FROM public.account_claim_requests c
                            JOIN auth.users u ON u.id = c.requested_by WHERE u.email = $2 AND c.tenant_id = $1), '{}') AS claims,
                EXISTS (SELECT 1 FROM authz.memberships m JOIN auth.users u ON u.id = m.user_id
                         WHERE u.email = $2 AND m.tenant_id = $1 AND m.role = 'donor' AND m.is_active) AS donor`,
        [world.tenants.A, email],
      );

      expect(linked.rows[0]).toEqual({ claims: ["verified"], donor: true });
      await expect(
        page.getByRole("navigation", { name: "Donor workspace" }),
      ).toBeVisible();

      const linkedPage = await page.context().newPage();
      expect(await pressCoreLink(linkedPage, link, url.pathname)).toBe(409);
      await linkedPage.goto(`${core()}/auth/claim`, { waitUntil: "commit" });
      await expect(
        linkedPage.getByRole("paragraph").filter({
          hasText: "Your giving history is already on your account.",
        }),
      ).toBeVisible();

      const portalDocuments: string[] = [];
      linkedPage.on("request", (request) => {
        if (
          request.isNavigationRequest() &&
          request.frame() === linkedPage.mainFrame() &&
          new URL(request.url()).pathname === "/donor-dashboard"
        ) {
          portalDocuments.push(request.url());
        }
      });
      await linkedPage.getByRole("link", { name: "Go to your giving" }).click();
      await expect(
        linkedPage.getByRole("navigation", { name: "Donor workspace" }),
      ).toBeVisible();
      expect(portalDocuments).toEqual([`${core()}/donor-dashboard`]);
      await joinAsDonor(db, loginId, world.tenants.B);
      const dualOrgPage = await page.context().newPage();
      await dualOrgPage.goto(`${core()}/donor-dashboard`, {
        waitUntil: "commit",
      });
      await expect(dualOrgPage).toHaveURL(`${core()}/no-access`);

      const revoked = await db.query(
        "UPDATE authz.memberships SET is_active=false WHERE user_id=$1 AND role='donor' AND is_active",
        [loginId],
      );

      expect(revoked.rowCount).toBe(2);
      await dualOrgPage.goto(`${core()}/auth/claim`, { waitUntil: "commit" });
      await expect(dualOrgPage).toHaveURL(`${core()}/no-access`);
      await dualOrgPage.close();
      await linkedPage.close();

      const elsewhere = await browser.newContext();

      try {
        const signedOut = await elsewhere.newPage();
        await signedOut.goto(`${core()}/auth/claim`);
        await expect(
          signedOut.getByRole("link", { name: "Sign in" }),
        ).toHaveAttribute("href", "/login?next=%2Fauth%2Fclaim");

        const refused = await signedOut.evaluate(async () => {
          const response = await fetch("/api/account/claim", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          });

          const body: unknown = await response.json();

          return { status: response.status, body };
        });

        expect({
          status: refused.status,
          code: claimRefusalCodeSchema.parse(refused.body).code,
        }).toEqual({ status: 401, code: "CLAIM_SIGN_IN" });
      } finally {
        await elsewhere.close();
      }

      expect(mailTo(email)).toHaveLength(1);
    });
  });

  test("AL-2671 FR-114: a donor from an import whose addresses an administrator confirmed opens the one link and sees the imported gift, and the account's other browser is signed out", async ({
    page,
    browser,
  }) => {
    test.skip(
      !RUN_KEY,
      "outside CI the claim journey needs bun run test:e2e:guest-giving, which sets the mail catcher's key",
    );
    await withDonorLogin("imported", null, async (email, password, loginId) => {
      await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [
        loginId,
      ]);
      await withImportWorld(db, async (kept, adminId) => {
        await connectSender(kept.tenants.A);
        await importConfirmedDonor(
          db,
          kept.tenants.A,
          email,
          kept.funds.A1,
          adminId,
        );
        const claimPage = `${core()}/auth/hand-off?site=${kept.sites.siteA}&to=claim`;
        const elsewhere = await browser.newContext();

        try {
          const other = await elsewhere.newPage();
          await other.goto(claimPage);
          await signInOnCore(other, email, password, "/auth/claim");

          await page.goto(claimPage);
          await signInOnCore(page, email, password, "/auth/claim");
          await page.getByRole("button", { name: "Email me a link" }).click();
          await expect(
            page.getByRole("status").filter({ hasText: "Request received." }),
          ).toBeVisible();
          await expect
            .poll(() => mailTo(email).length, { timeout: 120_000 })
            .toBe(1);

          const link =
            /open this link: (\S+)/.exec(
              mailTo(email)[0]?.body.text ?? "",
            )?.[1] ?? "";

          expect(await pressCoreLink(page, link, new URL(link).pathname)).toBe(
            200,
          );
          await page
            .getByRole("button", { name: "Add your giving history" })
            .click();
          await expect(page).toHaveURL(`${core()}/donor-dashboard`, {
            timeout: 120_000,
          });

          await page.goto(`${core()}/donor-dashboard/history`);
          await page.getByRole("combobox", { name: "Year" }).click();
          await page.getByRole("option", { name: "2024" }).click();
          await expect(
            page
              .getByText("Recorded outside Asym")
              .filter({ visible: true })
              .first(),
          ).toBeVisible();

          await other.goto(`${core()}/donor-dashboard`);
          await expect(other).toHaveURL(
            (url) => url.origin === core() && url.pathname === "/login",
          );
        } finally {
          await elsewhere.close();
        }
      });
    });
  });
});

async function enterCard(page: Page, number: string) {
  const frame = page
    .locator('iframe[title="Secure payment input frame"]')
    .first()
    .contentFrame();

  await frame.locator('input[name="number"]').fill(number);
  await frame.locator('input[name="expiry"]').fill("12 / 34");
  await frame.locator('input[name="cvc"]').fill("123");
  const postal = frame.locator('input[name="postalCode"]');

  if (await postal.count()) {
    await postal.fill("10001");
  }
}

async function completeCardCheck(page: Page) {
  const find = async (): Promise<Locator | null> => {
    for (const frame of page.frames()) {
      const button = frame.getByRole("button", { name: /complete/i });

      if (await button.count().catch(() => 0)) {
        return button.first();
      }
    }

    return null;
  };

  await expect
    .poll(async () => (await find()) !== null, { timeout: 120_000 })
    .toBe(true);
  let clicks = 0;
  await expect
    .poll(
      async () => {
        const button = await find();

        if (!button) {
          return true;
        }

        clicks += 1;
        await button.click({ timeout: 5000 }).catch(() => undefined);

        return false;
      },
      { timeout: 120_000, intervals: [1500] },
    )
    .toBe(true);

  if (EVIDENCE) {
    writeFileSync(
      path.join(EVIDENCE, "card-check-clicks.json"),
      JSON.stringify({ clicks }),
    );
  }
}

async function shot(page: Page, name: string) {
  if (!EVIDENCE) {
    return;
  }

  mkdirSync(path.join(EVIDENCE, "screenshots"), { recursive: true });
  await page.screenshot({
    path: path.join(EVIDENCE, "screenshots", `${name}.png`),
    fullPage: true,
  });
}

async function giveWithCard(
  page: Page,
  url: string,
  email: string,
  card: string,
) {
  await page.goto(url);
  await typeGuest(page, email);
  await enterCard(page, card);
  await waitForChallenge(page);
  await page.getByRole("button", { name: /^Give \$/ }).click();
}

function intakeAnswers(page: Page) {
  const answers: Promise<IntakeAnswer>[] = [];
  page.on("response", (response) => {
    if (
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/donate" &&
      response.status() === 200
    ) {
      answers.push(
        response
          .json()
          .then((raw: unknown) => {
            const parsed = intakeAnswerSchema.safeParse(raw);

            return parsed.success ? parsed.data : {};
          })
          .catch(() => ({})),
      );
    }
  });

  return answers;
}

const RECORDED_PAID = `SELECT d.status, d.provider_account_ref, d.livemode, d.amount::int AS amount, d.currency,
       (SELECT p.provider_account_ref
          FROM public.payment_observations AS p
         WHERE p.tenant_id = d.tenant_id
           AND p.donation_id = d.id
           AND p.effect_kind = 'succeeded'
           AND p.payment_object_id = d.stripe_payment_intent_id
         LIMIT 1) AS paid_on
  FROM public.donations AS d
 WHERE d.stripe_payment_intent_id = $1
   AND d.tenant_id = $2
   AND d.intake_format = 'line_based'`;

const NAMES_B1 = `SELECT
  (SELECT count(*)::int FROM public.donations AS d
    WHERE d.tenant_id = ANY($1::uuid[])
      AND (d.fund_id = $2 OR d.provider_account_ref = $3)) AS donations,
  (SELECT count(*)::int FROM public.donation_intake_lines AS l
    WHERE l.tenant_id = ANY($1::uuid[]) AND l.fund_id = $2) AS intake_lines,
  (SELECT count(*)::int FROM public.donation_intake_requests AS r
    WHERE r.tenant_id = ANY($1::uuid[])
      AND (EXISTS (SELECT 1 FROM public.donations AS d
                    WHERE d.id = r.donation_id
                      AND (d.fund_id = $2 OR d.provider_account_ref = $3))
        OR EXISTS (SELECT 1 FROM public.donation_intake_lines AS l
                    WHERE l.donation_id = r.donation_id AND l.fund_id = $2))) AS intake_requests,
  (SELECT count(*)::int FROM public.donation_saga_outbox AS o
    WHERE o.tenant_id = ANY($1::uuid[])
      AND (o.fund_id = $2 OR o.provider_account_ref = $3)) AS provider_requests`;

type RecordedPaidRow = {
  status: string;
  provider_account_ref: string;
  livemode: boolean;
  amount: number;
  currency: string;
  paid_on: string | null;
};

async function readRecordedPaidRows(
  intent: string,
): Promise<RecordedPaidRow[]> {
  return (
    await db.query<RecordedPaidRow>(RECORDED_PAID, [intent, world.tenants.A])
  ).rows;
}

async function expectRecordedPaid(
  answers: Promise<IntakeAnswer>[],
  account: string,
  gifts: number,
  expectedCents?: number,
) {
  const received = await Promise.all(answers);

  for (const answer of received) {
    expect(answer.connectedAccountId).toBe(account);
  }

  const intents = new Map<string, number | undefined>();

  for (const answer of received) {
    const [intent = ""] = (answer.clientSecret ?? "").split("_secret_");
    intents.set(intent, answer.amountCents);
  }

  expect(intents.size).toBe(gifts);

  for (const [intent, amount] of intents) {
    expect(intent).toMatch(/^pi_[A-Za-z0-9]+$/);
    await expect
      .poll(() => readRecordedPaidRows(intent), { timeout: 120_000 })
      .toEqual([
        {
          status: "completed",
          provider_account_ref: account,
          paid_on: account,
          livemode: false,
          amount: expectedCents ?? amount,
          currency: "usd",
        },
      ]);
  }
}

test.describe("Level 2: the real Payment Element on Stripe TEST accounts @manual", () => {
  test.skip(process.env.GIVING_STRIPE_TEST_PROOF !== "1", "opt-in only");

  test("C01 a guest gives on a website-only name and on the home @level2", async ({
    page,
  }) => {
    const answers = intakeAnswers(page);

    for (const host of [world.hosts.siteA, world.hosts.homeA]) {
      await giveWithCard(
        page,
        checkoutUrl(host, `fund_id=${world.funds.A1}&amount=11`),
        `c01-${Date.now()}@example.test`,
        "4242424242424242",
      );
      await expect(page.getByText(WORDS.received)).toBeVisible({
        timeout: 120_000,
      });

      const thanks = page
        .getByRole("status")
        .filter({ hasText: WORDS.received });

      await expect(thanks).toBeInViewport();
      await expect(thanks).toBeFocused();
      await shot(page, `c01-${host.split(".")[0]}`);
    }

    await expectRecordedPaid(answers, world.accounts.A1, 2);
  });

  test("C05 a designation of the second entity pays on that entity's account @level2", async ({
    page,
  }) => {
    const answers = intakeAnswers(page);
    await giveWithCard(
      page,
      checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.A2}&amount=12`),
      `c05-${Date.now()}@example.test`,
      "4242424242424242",
    );
    await expect(page.getByText(WORDS.received)).toBeVisible({
      timeout: 120_000,
    });
    await shot(page, "c05-second-entity");
    await expectRecordedPaid(answers, world.accounts.A2, 1);
  });

  test("C07 a designation of another organization is refused before any payment @level2", async ({
    page,
  }) => {
    await page.goto(
      checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.B1}&amount=13`),
    );
    await expect(page.getByText(WORDS.configUnavailable)).toBeVisible();
    await shot(page, "c07-other-organization");

    const touched = await db.query(NAMES_B1, [
      [world.tenants.A, world.tenants.B],
      world.funds.B1,
      world.accounts.B1,
    ]);

    expect(touched.rows).toEqual([
      {
        donations: 0,
        intake_lines: 0,
        intake_requests: 0,
        provider_requests: 0,
      },
    ]);
  });

  test("C17 two tabs of one browser give one gift: while the first holds the gift's claim the second sends nothing and says the gift is open there; after the first is received, the second's Give charges nothing and reads already received @level2", async ({
    page,
  }) => {
    const since = Math.floor(Date.now() / 1000) - 5;

    const url = checkoutUrl(
      world.hosts.siteA,
      `fund_id=${world.funds.A1}&amount=14`,
    );

    const email = `c17-${Date.now()}@example.test`;
    const second = await page.context().newPage();
    const firstPosts = donatePosts(page);
    const secondPosts = donatePosts(second);
    const answers = intakeAnswers(page);
    const secondAnswers = intakeAnswers(second);

    for (const tab of [page, second]) {
      await tab.goto(url);
      await typeGuest(tab, email);
      await enterCard(tab, "4242424242424242");
      await waitForChallenge(tab);
    }

    const {
      promise: firstHeld,
      resolve: releaseFirst,
    }: PromiseWithResolvers<void> = Promise.withResolvers();

    await page.route("**/api/donate", async (route) => {
      if (route.request().method() === "POST") {
        await firstHeld;
      }

      await route.continue();
    });

    const firstSent = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/api/donate",
      { timeout: 120_000 },
    );

    await page.getByRole("button", { name: /^Give \$/ }).click();

    try {
      await firstSent;
      await second.getByRole("button", { name: /^Give \$/ }).click();
      await expect(second.getByText(WORDS.openElsewhere)).toBeVisible({
        timeout: 120_000,
      });
      expect(secondPosts).toHaveLength(0);
    } finally {
      releaseFirst();
    }

    await expect(page.getByText(WORDS.received)).toBeVisible({
      timeout: 120_000,
    });

    const shown: [Page, string][] = [
      [page, WORDS.received],
      [second, WORDS.openElsewhere],
    ];

    const inView = await Promise.all(
      shown.map(([tab, words]) =>
        tab.getByText(words).evaluate((el) => {
          const r = el.getBoundingClientRect();

          return r.top >= 0 && r.bottom <= window.innerHeight;
        }),
      ),
    );

    await shot(page, "c17-first-tab");
    await shot(second, "c17-second-tab-open-elsewhere");
    await expectRecordedPaid(answers, world.accounts.A1, 1);
    await waitForChallenge(second);
    await second.getByRole("button", { name: /^Give \$/ }).click();
    await expect(second.getByText(WORDS.alreadyReceived)).toBeVisible({
      timeout: 120_000,
    });
    expect(secondPosts).toHaveLength(1);
    expect(secondPosts[0]?.key).toBe(firstPosts[0]?.key);
    await shot(second, "c17-second-tab-after-received");

    writeEvidenceJson("c17-observed.json", {
      firstTab: WORDS.received,
      secondTabWhileClaimed: WORDS.openElsewhere,
      secondTabAfter: WORDS.alreadyReceived,
      inView,
    });

    const third = await page.context().newPage();
    const thirdPosts = donatePosts(third);
    const thirdAnswers = intakeAnswers(third);
    await third.goto(url);
    await typeGuest(third, email);
    await enterCard(third, "4242424242424242");
    await waitForChallenge(third);
    await third.getByRole("button", { name: /^Give \$/ }).click();
    await expect(third.getByText(WORDS.alreadyReceived)).toBeVisible({
      timeout: 120_000,
    });
    expect(thirdPosts[0]?.key).toBe(firstPosts[0]?.key);
    await shot(third, "c17-after-received");
    await expectRecordedPaid(
      [...answers, ...secondAnswers, ...thirdAnswers],
      world.accounts.A1,
      1,
    );

    const charged = (await paymentIntentsOn(world.accounts.A1, since)).filter(
      (intent) => intent.amount === 1400,
    );

    expect(charged).toHaveLength(1);
    await second.close();
    await third.close();
  });

  test("C24 a declined card keeps the payment open, and a good card on the same payment in the same tab is received with no second request @level2", async ({
    page,
  }) => {
    const posts = donatePosts(page);
    const answers = intakeAnswers(page);
    await giveWithCard(
      page,
      checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.A1}&amount=15`),
      `c24-${Date.now()}@example.test`,
      "4000000000000002",
    );
    await expect(page.getByText(WORDS.declined)).toBeVisible({
      timeout: 120_000,
    });
    await shot(page, "c24-declined");
    await enterCard(page, "4242424242424242");
    await page.getByRole("button", { name: /^Give \$/ }).click();
    await expect(page.getByText(WORDS.received)).toBeVisible({
      timeout: 120_000,
    });
    expect(posts).toHaveLength(1);
    await expectRecordedPaid(answers, world.accounts.A1, 1);
    await shot(page, "c24-retried");
  });

  test("C24 a card that asks for a check is received once the check passes, and the run records whether the check left the page @level2", async ({
    page,
  }) => {
    const pages: string[] = [];
    const answers = intakeAnswers(page);
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) {
        pages.push(frame.url());
      }
    });
    await giveWithCard(
      page,
      checkoutUrl(world.hosts.siteA, `fund_id=${world.funds.A1}&amount=16`),
      `c24-3ds-${Date.now()}@example.test`,
      "4000002500003155",
    );
    await completeCardCheck(page);
    await expect(page.getByText(WORDS.received)).toBeVisible({
      timeout: 120_000,
    });
    await shot(page, "c24-card-check");

    const left = pages.some(
      (url) => new URL(url).hostname !== world.hosts.siteA,
    );

    writeEvidenceJson("card-check-navigation.json", {
      leftThePage: left,
      mainFrameAddresses: pages.map((url) => {
        const parsed = new URL(url);

        return `${parsed.origin}${parsed.pathname}`;
      }),
    });

    expect(page.url()).not.toContain("client_secret");
    await expectRecordedPaid(answers, world.accounts.A1, 1);
  });

  test("C30 a signed-in gift on Core's donor name is received, for the $17 its link asked @level2", async ({
    page,
  }) => {
    const posts = donatePosts(page);
    const answers = intakeAnswers(page);
    await withDonorLogin("c30", world.tenants.A, async (email, password) => {
      await signInOnCore(
        page,
        email,
        password,
        `/checkout?fund_id=${world.funds.A1}&amount=17&coverFees=0`,
      );
      await expect(page.getByText(`Giving as ${email}`)).toBeVisible();
      await enterCard(page, "4242424242424242");
      await waitForChallenge(page);
      await page.getByRole("button", { name: /^Give \$17(\.00)?$/ }).click();
      await expect(page.getByText(WORDS.received)).toBeVisible({
        timeout: 120_000,
      });
      await shot(page, "c30-signed-in");
      expect(posts[0]?.lines).toEqual([
        { fundId: world.funds.A1, amountCents: 1700 },
      ]);
      expect((await Promise.all(answers))[0]?.amountCents).toBe(1700);
      await expectRecordedPaid(answers, world.accounts.A1, 1, 1700);
    });
  });

  test("C31 a typed amount is the amount charged, and a reload after success shows the same thank-you @level2", async ({
    page,
  }) => {
    const posts = donatePosts(page);
    const answers = intakeAnswers(page);
    await page.goto(
      checkoutUrl(
        world.hosts.siteA,
        `fund_id=${world.funds.A1}&amount=25&coverFees=0`,
      ),
    );
    await typeGuest(page, `c31-${Date.now()}@example.test`);
    const amount = page.getByLabel("Amount (USD)");
    await amount.click();
    await amount.press("ControlOrMeta+a");
    await amount.pressSequentially("18.5");
    await amount.press("Tab");
    await expect(amount).toHaveValue("18.50");
    await enterCard(page, "4242424242424242");
    await waitForChallenge(page);
    await page.getByRole("button", { name: "Give $18.50" }).click();
    await expect(page.getByText(WORDS.received)).toBeVisible({
      timeout: 120_000,
    });
    expect(posts[0]?.lines).toEqual([
      { fundId: world.funds.A1, amountCents: 1850 },
    ]);
    expect((await Promise.all(answers))[0]?.amountCents).toBe(1850);
    await expectRecordedPaid(answers, world.accounts.A1, 1);
    await page.reload();
    await expect(page.getByText(WORDS.received)).toBeVisible({
      timeout: 120_000,
    });
    await shot(page, "c31-typed-and-reloaded");
  });
});
