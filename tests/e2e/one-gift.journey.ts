import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { pressCoreLink } from "./helpers/auth-mail-core";
import { journeySteps } from "./helpers/one-gift/journey-steps";
import { PAGE_BLOCKS } from "./helpers/one-gift/page-blocks";
import { startProviders } from "./helpers/one-gift/providers";
import type { Providers } from "./helpers/one-gift/providers";
import {
  digestOf,
  matchesReceipt,
  printedReceipt,
} from "./helpers/one-gift/receipt";
import { requiredSetting } from "./helpers/one-gift/settings";
import {
  giveAsGuest,
  notify,
  openSession,
  openVisitor,
  seeReceived,
  signInToPortal,
  surface,
} from "./helpers/one-gift/surfaces";
import type { Session } from "./helpers/one-gift/surfaces";
import { runWorker, startWorker } from "./helpers/one-gift/workers";
import {
  addPicture,
  createOneGiftWorld,
  openNeighbourPortalAccount,
  PAGE_PATH,
  publishWorkerPage,
  SENDER,
  serverApi,
  storedFile,
  useCoreDonorName,
} from "./helpers/one-gift/world";
import type { OneGiftWorld } from "./helpers/one-gift/world";
import { WORDS } from "./helpers/public-release";
import { requireValue } from "./helpers/require-value";

const GIFT_CENTS = 10_000;
const REFUND_CENTS = 3000;

const gift = {
  donation: "",
  posted: "",
  payment: "",
  receipt: { file: "", key: "", facts: "", sha256: "" },
};

let db: Client;
let world: OneGiftWorld;
let providers: Providers;
let picture = "";
let restoreDonorName: (() => Promise<void>) | null = null;
let finance: Session;
let administrator: Session;
let missionary: Session;
let other: Session;
let visitor: Awaited<ReturnType<typeof openVisitor>> | null = null;
let donor: Awaited<ReturnType<typeof openVisitor>> | null = null;

const pictureUrl = () =>
  `${surface.website(world.site.host)}/api/media/${picture}?variant=w960`;

const pageUrl = () => `${surface.website(world.site.host)}${PAGE_PATH}`;

async function row<T extends z.ZodType>(
  schema: T,
  sql: string,
  values: unknown[],
): Promise<z.infer<T>> {
  const { rows } = await db.query(sql, values);

  return schema.parse(rows[0]);
}

const count = async (sql: string, values: unknown[]) =>
  (
    await row(
      z.object({ n: z.number() }),
      `SELECT count(*)::int AS n FROM ${sql}`,
      values,
    )
  ).n;

const listSchema = z.object({
  rows: z.array(z.object({ id: z.string(), donorName: z.string() })),
});

const partnersSchema = z.object({
  donors: z.array(
    z.object({
      name: z.string(),
      email: z.string(),
      is_anonymous: z.boolean(),
    }),
  ),
  hasMore: z.literal(false),
});

const searchFor = (words: string) =>
  `/api/admin/contributions?q=${encodeURIComponent(words)}`;

const receiptOf = async (facts: string) =>
  await row(
    z.object({ id: z.string(), key: z.string(), sha256: z.string() }),
    "SELECT id, storage_key AS key, sha256 FROM public.gift_receipt_files WHERE tenant_id = $1 AND facts_id = $2",
    [world.tenant, facts],
  );

function expectNone(text: string, words: readonly string[], where: string) {
  for (const word of words) {
    expect(text, `${where} does not hold "${word}"`).not.toContain(word);
  }
}

async function expectHidden(
  page: Page,
  words: readonly string[],
  where: string,
) {
  expectNone(await page.content(), words, where);
}

async function seeNoAccess(page: Page) {
  await expect(page).toHaveURL((url) => url.pathname === "/no-access");
  await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
  await expectHidden(page, ourWords(), "the refusal page");
}

const ourWords = () => [world.giver.last, world.giver.email, world.worker.name];

const donationOf = async (payment: string, tenant = world.tenant) =>
  await row(
    z.object({
      id: z.string(),
      site_id: z.string(),
      legal_entity_id: z.string(),
      payment_account_binding_id: z.string(),
      provider_account_ref: z.string(),
      missionary_id: z.string(),
      is_anonymous: z.boolean(),
      cents: z.number(),
      status: z.string(),
    }),
    `SELECT id, site_id, legal_entity_id, payment_account_binding_id, provider_account_ref,
            (SELECT line.missionary_id FROM public.donation_intake_lines AS line
              WHERE line.tenant_id = gift.tenant_id AND line.donation_id = gift.id
                AND NOT line.is_fee_cover) AS missionary_id,
            is_anonymous, round(amount)::int AS cents, status
       FROM public.donations AS gift WHERE tenant_id = $1 AND stripe_payment_intent_id = $2`,
    [tenant, payment],
  );

const stagedOf = async (donation: string, tenant = world.tenant) =>
  await row(
    z.object({ id: z.string(), status: z.string(), updated_at: z.string() }),
    `SELECT id, status, to_json(updated_at) #>> '{}' AS updated_at
       FROM public.staged_gifts WHERE tenant_id = $1 AND donation_id = $2`,
    [tenant, donation],
  );

const postedOf = async (donation: string, tenant = world.tenant) =>
  (
    await row(
      z.object({ id: z.string() }),
      "SELECT id FROM public.posted_gifts WHERE tenant_id = $1 AND donation_id = $2",
      [tenant, donation],
    )
  ).id;

async function approve(
  donation: string,
  staff = finance,
  tenant = world.tenant,
) {
  const staged = await stagedOf(donation, tenant);

  const approved = await staff.ask("/api/admin/contributions/approve", {
    stagedGiftId: staged.id,
    expectedUpdatedAt: staged.updated_at,
    idempotencyKey: randomUUID(),
    reason: "Checked against the payment",
  });

  expect(approved.status(), await approved.text()).toBe(200);

  return await postedOf(donation, tenant);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  db = new Client({ connectionString: requiredSetting("ONE_GIFT_DB_URL") });
  await db.connect();
  providers = await startProviders();
  world = await createOneGiftWorld(db);
  restoreDonorName = await useCoreDonorName(db);

  finance = await openSession(
    browser,
    world,
    surface.missionControl,
    world.finance,
  );
  administrator = await openSession(
    browser,
    world,
    surface.missionControl,
    world.administrator,
  );
  missionary = await openSession(
    browser,
    world,
    surface.workspace,
    world.missionary,
  );
  other = await openSession(
    browser,
    world,
    surface.missionControl,
    world.otherStaff,
  );

  for (const [staff, tenant, entity] of [
    [administrator, world.tenant, world.entity],
    [other, world.other, world.neighbour.entity],
  ] as const) {
    await staff.prove();

    const zoned = await (
      await staff.data()
    ).command("set_legal_entity_tax_time_zone", {
      p_tenant_id: tenant,
      p_legal_entity_id: entity,
      p_time_zone: "America/Chicago",
      p_reason: "The office is there",
    });

    expect(zoned.status, JSON.stringify(zoned.body)).toBe(200);
  }

  picture = await addPicture(db, world);
  await publishWorkerPage(world, await administrator.data(), picture);
});

test.afterAll(async () => {
  await restoreDonorName?.();
  await providers?.close();
  await db?.end();
});

test(journeySteps.guest, async ({ browser }) => {
  visitor = await openVisitor(browser, providers);
  const { page } = visitor;

  const answer = await page.goto(pageUrl());
  expect(answer?.status()).toBe(200);

  for (const [type, { shows, pictures = [] }] of Object.entries(PAGE_BLOCKS)) {
    const parts = shows(page, { workerName: world.worker.name });
    expect(parts.length + pictures.length, type).toBeGreaterThan(0);

    for (const part of parts) {
      await expect(part, `the ${type} block`).toBeVisible();
    }

    for (const name of pictures) {
      const image = page.getByRole("img", { name, exact: true });
      await image.scrollIntoViewIfNeeded();
      await expect
        .poll(
          () =>
            image.evaluate((node) =>
              node instanceof HTMLImageElement ? node.naturalWidth : 0,
            ),
          { message: `the picture "${name}" of the ${type} block loads` },
        )
        .toBeGreaterThan(0);
    }
  }

  for (const host of [world.secondSite.host, world.otherSite.host]) {
    const elsewhere = await fetch(`${surface.website(host)}${PAGE_PATH}`);
    expect(elsewhere.status, `${host} does not hold this page`).toBe(404);
  }

  await page.getByRole("link", { name: WORDS.ctaLabel }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/checkout");
  await giveAsGuest(page, world.giver);

  const payments = [...providers.stripe.payments.values()];
  expect(payments).toHaveLength(1);
  const payment = requireValue(payments[0], "the gift's payment");
  expect(payment).toMatchObject({
    account: world.account,
    amount: GIFT_CENTS,
    status: "succeeded",
  });
  expect(visitor.escaped).toEqual([]);

  const donation = await donationOf(payment.id);
  expect(donation).toMatchObject({
    site_id: world.site.id,
    legal_entity_id: world.entity,
    provider_account_ref: world.account,
    missionary_id: world.worker.id,
    is_anonymous: false,
  });
  expect(donation.payment_account_binding_id).not.toBe("");

  gift.payment = payment.id;
  gift.donation = donation.id;
});

test(journeySteps.webhook, async () => {
  const payment = requireValue(
    providers.stripe.payments.get(gift.payment),
    "the payment",
  );

  const first = await notify(
    world.account,
    "payment_intent.succeeded",
    providers.stripe.paymentObject(payment),
  );

  expect(first.status, first.text).toBe(200);
  expect((await donationOf(gift.payment)).status).toBe("completed");
  const staged = await stagedOf(gift.donation);

  const waiting = requireValue(visitor, "the visitor's open page");
  await seeReceived(waiting.page);
  await waiting.context.close();

  const again = await notify(
    world.account,
    "payment_intent.succeeded",
    providers.stripe.paymentObject(payment),
    first.id,
  );

  expect(again.status, again.text).toBe(200);
  expect(await stagedOf(gift.donation)).toEqual(staged);
  expect(
    await count("public.staged_gifts WHERE tenant_id = $1", [world.tenant]),
  ).toBe(1);
  expect(
    await count("public.posted_gifts WHERE tenant_id = $1", [world.tenant]),
  ).toBe(0);
});

test(journeySteps.approval, async () => {
  const { page } = finance;
  await page.goto(`/${world.tenant}/contributions/${gift.donation}`);
  await page.getByRole("button", { name: "Approve and post" }).click();

  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Approve and post" })
    .click();
  await expect(
    page.getByRole("dialog").getByText("Posted", { exact: true }).first(),
  ).toBeVisible();

  gift.posted = await postedOf(gift.donation);

  await runWorker("receipts");

  const held = providers.mail.holdNext(world.giver.email);
  const killed = startWorker("mail");

  const message = await Promise.race([
    held,
    killed.ended.then(({ output }) => {
      const sent = providers.mail.captured.map(({ to }) => to.join(", "));

      throw new Error(
        `The mail worker ended before the kill; mail went to [${sent.join(", ")}]:\n${output}`,
      );
    }),
  ]);

  killed.child.kill("SIGKILL");
  expect((await killed.ended).signal).toBe("SIGKILL");

  const log = async () =>
    await row(
      z.object({ status: z.string() }),
      "SELECT status FROM public.email_send_logs WHERE tenant_id = $1 AND idempotency_key = $2",
      [world.tenant, message.key],
    );

  expect((await log()).status).toBe("submitting");

  await runWorker("mail");
  expect(
    providers.mail.requestsTo(world.giver.email),
    "a message in flight is not sent again at once",
  ).toHaveLength(1);

  await db.query(
    "UPDATE public.email_send_logs SET claimed_at = claimed_at - interval '11 minutes' WHERE tenant_id = $1 AND idempotency_key = $2",
    [world.tenant, message.key],
  );
  await runWorker("mail");

  expect((await log()).status).toBe("sent");
  expect(providers.mail.requestsTo(world.giver.email)).toEqual([
    { key: message.key, to: [world.giver.email] },
    { key: message.key, to: [world.giver.email] },
  ]);
  const mails = providers.mail.to(world.giver.email);
  expect(mails).toHaveLength(1);
  expect(mails[0]?.from).toBe(SENDER);
  expect(`${mails[0]?.subject} ${mails[0]?.text}`).toMatch(/receipt/i);

  await runWorker("receipts");
  await runWorker("mail");
  expect(providers.mail.to(world.giver.email)).toHaveLength(1);

  const facts = await row(
    z.object({
      id: z.string(),
      total: z.coerce.number(),
      n: z.number(),
    }),
    `SELECT facts.id, facts.total_amount_cents AS total,
            (count(*) OVER ())::int AS n
       FROM public.gift_receipt_facts AS facts
      WHERE facts.tenant_id = $1 AND facts.posted_gift_id = $2`,
    [world.tenant, gift.posted],
  );

  expect(facts).toMatchObject({ total: GIFT_CENTS, n: 1 });
  const original = requireValue(mails[0], "the original receipt email");

  const file = await receiptOf(facts.id);

  expect(matchesReceipt(original.attachments, file.sha256)).toBe(true);
  gift.receipt = {
    file: file.id,
    key: file.key,
    facts: facts.id,
    sha256: file.sha256,
  };
});

test(journeySteps.claim, async ({ browser }) => {
  donor = await openVisitor(browser, providers);
  const { page } = donor;

  await page.goto(
    `${surface.portal}/auth/hand-off?site=${world.site.id}&to=portal`,
  );
  await expect(page).toHaveURL((url) => url.pathname === "/login");
  await signInToPortal(page, world.giver, "/auth/claim");

  const before = providers.mail.to(world.giver.email).length;
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect
    .poll(() => providers.mail.to(world.giver.email).length)
    .toBe(before + 1);

  const mail = requireValue(
    providers.mail.to(world.giver.email).at(-1),
    "the claim mail",
  );

  const link = requireValue(
    /open this link: (\S+)/.exec(mail.text)?.[1],
    "the link in the claim mail",
  );

  expect(new URL(link).origin).toBe(surface.portal);
  expect(await pressCoreLink(page, link, new URL(link).pathname)).toBe(200);
  await page.getByRole("button", { name: "Add your giving history" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/donor-dashboard");

  await page.goto(`${surface.portal}/donor-dashboard/history`);
  const shown = page.getByRole("row").filter({ hasText: world.worker.name });
  await expect(shown).toHaveCount(1);
  await expect(shown).toContainText("$100.00");
  await expect(shown).toContainText("Paid");

  const receipt = await page.request.get(
    `${surface.portal}/api/donor/receipt-files/${gift.posted}`,
  );

  expect(receipt.status(), await receipt.text()).toBe(200);
  expect(digestOf(await receipt.body())).toBe(gift.receipt.sha256);
});

test(journeySteps.workspace, async () => {
  const { page } = missionary;
  await page.goto(`/${world.tenant}`);

  const entry = page
    .getByRole("listitem")
    .filter({ hasText: world.giver.last });

  await expect(entry.first()).toContainText("$100");
});

test(journeySteps.monthly, async ({ browser }) => {
  const monthly = {
    email: `monthly-${world.tag}@example.test`,
    first: "Quillon",
    last: `Hidden ${world.tag}`,
    anonymous: true,
  };

  const second = await openVisitor(browser, providers);
  await second.page.goto(
    `${surface.website(world.secondSite.host)}/checkout?missionary_id=${world.worker.id}&amount=25&coverFees=0&frequency=monthly`,
  );
  await giveAsGuest(second.page, monthly);

  const subscription = requireValue(
    [...providers.stripe.subscriptions.values()][0],
    "the subscription",
  );

  const first = requireValue(
    providers.stripe.invoice(subscription.firstInvoice),
    "the first invoice",
  );

  const renewal = providers.stripe.renew(subscription);

  for (const invoice of [first, renewal]) {
    const told = await notify(
      world.account,
      "invoice.paid",
      providers.stripe.invoiceObject(invoice),
    );

    expect(told.status, told.text).toBe(200);
  }

  await seeReceived(second.page);
  await second.context.close();
  await runWorker("money");

  for (const invoice of [first, renewal]) {
    const donation = await donationOf(invoice.payment);
    expect(donation).toMatchObject({
      site_id: world.secondSite.id,
      missionary_id: world.worker.id,
      is_anonymous: true,
      status: "completed",
    });
    await approve(donation.id);
  }

  await runWorker("receipts");
  await runWorker("mail");
  expect(
    providers.mail.to(monthly.email),
    "one receipt for each month",
  ).toHaveLength(2);

  const { page } = missionary;
  await page.goto(`/${world.tenant}`);
  await expect(
    page.getByRole("listitem").filter({ hasText: "$25" }),
  ).toHaveCount(2);

  const hidden = [monthly.first, monthly.last, monthly.email];
  await expectHidden(page, hidden, "the home page");

  const answer = await missionary.ask("/api/missionary/donors");
  const body = await answer.text();
  expect(answer.status(), body).toBe(200);

  const { donors } = partnersSchema.parse(JSON.parse(body));
  expect(donors, "only the giver who gave openly is a partner").toEqual([
    {
      name: `${world.giver.first} ${world.giver.last}`,
      email: world.giver.email,
      is_anonymous: false,
    },
  ]);
  expectNone(body, hidden, "the partners API");

  await page.goto(`/${world.tenant}/donors`);
  await expect(page.getByText(world.giver.last).first()).toBeVisible();
  await expectHidden(page, hidden, "the partners page");
});

async function giveNextDoor(browser: Browser) {
  const { neighbour } = world;
  const guest = await openVisitor(browser, providers);
  await guest.page.goto(
    `${surface.website(world.otherSite.host)}/checkout?missionary_id=${neighbour.worker.id}&amount=40&coverFees=0`,
  );
  await giveAsGuest(guest.page, neighbour.giver);
  await guest.context.close();

  const payment = requireValue(
    [...providers.stripe.payments.values()].find(
      ({ account }) => account === neighbour.account,
    ),
    "the neighbour's payment",
  );

  const told = await notify(
    neighbour.account,
    "payment_intent.succeeded",
    providers.stripe.paymentObject(payment),
  );

  expect(told.status, told.text).toBe(200);

  const donation = (await donationOf(payment.id, world.other)).id;
  const posted = await approve(donation, other, world.other);
  await runWorker("receipts");
  await runWorker("mail");
  await openNeighbourPortalAccount(db, world);

  return { donation, posted };
}

test(journeySteps.isolation, async ({ browser }) => {
  const { neighbour } = world;
  const theirGift = await giveNextDoor(browser);

  for (const [staff, name, donation, foreign] of [
    [finance, world.giver.last, gift.donation, neighbour.giver.last],
    [other, neighbour.giver.last, theirGift.donation, world.giver.last],
  ] as const) {
    const own = await staff.ask(searchFor(name));
    expect(own.status()).toBe(200);
    expect(
      listSchema.parse(await own.json()).rows.map(({ id }) => id),
      "a search finds the gift of the searcher's own organization",
    ).toEqual([donation]);

    const across = await staff.ask(searchFor(foreign));
    expect(across.status()).toBe(200);
    expect(
      listSchema.parse(await across.json()).rows,
      "the same search for the other organization's giver finds nothing",
    ).toEqual([]);
  }

  const pathsOf = ({ donation, posted }: typeof theirGift) => [
    `/api/admin/contribution-operations/posted-changes?giftId=${posted}`,
    `/api/admin/contributions/${donation}/receipt-file`,
    `/api/admin/contributions/${donation}/receipt-file/pdf`,
  ];

  for (const path of pathsOf(theirGift)) {
    expect((await other.ask(path)).status(), `they read ${path}`).toBe(200);
  }

  for (const path of pathsOf(gift)) {
    expect((await finance.ask(path)).status(), `we read ${path}`).toBe(200);

    const refused = await other.ask(path);
    const text = await refused.text();
    expect(refused.status(), path).toBe(404);
    expectNone(text, [...ourWords(), "%PDF-"], path);
  }

  const ours = await finance.data();
  const theirs = await other.data();
  const server = serverApi(world);

  for (const table of [
    "donations",
    "staged_gifts",
    "posted_gifts",
    "gift_receipt_facts",
    "donors",
    "parties",
    "email_send_logs",
  ]) {
    const filter = (tenant: string) =>
      `select=tenant_id&tenant_id=eq.${tenant}`;

    for (const tenant of [world.tenant, world.other]) {
      const held = await server.rows(table, filter(tenant));
      expect(held.status, `${table} holds rows of both`).toBe(200);
      expect(
        z.array(z.unknown()).parse(held.body).length,
        `${table} holds rows of both`,
      ).toBeGreaterThan(0);
    }

    const ourOwn = await ours.rows(table, filter(world.tenant));
    const theirOwn = await theirs.rows(table, filter(world.other));
    const read = await theirs.rows(table, filter(world.tenant));

    if (ourOwn.status === 200) {
      expect(theirOwn.status, `${table} answers them`).toBe(200);
      expect(
        z.array(z.unknown()).parse(theirOwn.body).length,
        `${table} shows them their own rows`,
      ).toBeGreaterThan(0);
      expect(read, `${table} shows them none of ours`).toEqual({
        status: 200,
        body: [],
      });
    } else {
      expect(
        [ourOwn.status, theirOwn.status, read.status],
        `${table} is closed to every person`,
      ).toEqual([403, 403, 403]);
    }
  }

  const crossed = await other.ask(searchFor(world.giver.last), undefined, {
    "x-asym-tenant": world.tenant,
  });

  expect(crossed.status(), "their session with our tenant in the header").toBe(
    401,
  );
  expectNone(await crossed.text(), ourWords(), "the refusal");

  const { page } = other;
  await page.goto(`/${world.other}/contributions`);
  await expect(page.getByText(neighbour.giver.last).first()).toBeVisible();
  await expectHidden(page, ourWords(), "their list of gifts");
  await page.goto(`/${world.other}/contributions/${theirGift.donation}`);
  await expect(
    page.getByRole("dialog").getByText(neighbour.giver.last).first(),
  ).toBeVisible();
  await page.goto(`/${world.other}/contributions/${gift.donation}`);
  await expect(
    page.getByRole("dialog").getByText("Couldn't load this contribution"),
  ).toBeVisible({ timeout: 60_000 });
  await expectHidden(
    page,
    ourWords(),
    "our gift's id in their Mission Control",
  );
  await page.goto(`/${world.tenant}/contributions/${gift.donation}`);
  await seeNoAccess(page);

  const theirWorkspace = await openSession(
    browser,
    world,
    surface.workspace,
    neighbour.missionary,
  );

  await theirWorkspace.page.goto(`/${world.other}`);
  await expect(
    theirWorkspace.page
      .getByRole("listitem")
      .filter({ hasText: neighbour.giver.last })
      .first(),
  ).toContainText("$40");
  await expectHidden(
    theirWorkspace.page,
    ourWords(),
    "their missionary's home page",
  );

  const partners = await theirWorkspace.ask("/api/missionary/donors");
  expect(partners.status(), await partners.text()).toBe(200);
  expect(
    partnersSchema
      .parse(await partners.json())
      .donors.map(({ email }) => email),
  ).toEqual([neighbour.giver.email]);
  await theirWorkspace.context.close();

  const theirPortal = await openVisitor(browser, providers);
  await signInToPortal(
    theirPortal.page,
    neighbour.giver,
    "/donor-dashboard/history",
  );

  const theirRow = theirPortal.page
    .getByRole("row")
    .filter({ hasText: neighbour.worker.name });

  await expect(theirRow).toHaveCount(1);
  await expect(theirRow).toContainText("$40.00");
  await expectHidden(theirPortal.page, ourWords(), "their giver's history");

  for (const [posted, status] of [
    [theirGift.posted, 200],
    [gift.posted, 404],
  ] as const) {
    const file = await theirPortal.page.request.get(
      `${surface.portal}/api/donor/receipt-files/${posted}`,
    );

    expect(file.status(), `receipt file of ${posted}`).toBe(status);
  }

  await theirPortal.context.close();
});

test(journeySteps.refund, async () => {
  const revisionSchema = z.object({ revision: z.number() });
  const path = "/api/admin/contribution-operations/posted-changes";
  const view = await finance.ask(`${path}?giftId=${gift.posted}`);

  const { revision } = revisionSchema.parse(await view.json());

  const change = {
    giftId: gift.posted,
    revision,
    action: "refund",
    proposal: { amountCents: REFUND_CENTS },
  };

  const preview = await finance.ask(`${path}/preview`, change);
  expect(preview.status(), await preview.text()).toBe(200);

  const { version } = z
    .object({ version: z.string() })
    .parse(await preview.json());

  const mailsBefore = providers.mail.to(world.giver.email).length;
  await finance.prove();

  const applied = await finance.ask(path, {
    ...change,
    key: randomUUID(),
    execute: true,
    reviewedVersion: version,
    reason: "The giver asked for part of it back",
    confirmed: true,
  });

  expect(applied.status(), await applied.text()).toBe(200);

  await expect
    .poll(
      () =>
        count(
          "public.money_due_work(100) WHERE tenant_id = $1 AND kind = 'refund_operation'",
          [world.tenant],
        ),
      { timeout: 180_000, intervals: [5000] },
    )
    .toBe(1);
  await runWorker("money");
  const refunds = [...providers.stripe.refunds.values()];
  expect(refunds).toHaveLength(1);
  const refund = requireValue(refunds[0], "the refund at Stripe");
  expect(refund).toMatchObject({
    payment: gift.payment,
    amount: REFUND_CENTS,
    account: world.account,
  });

  const told = await notify(
    world.account,
    "refund.created",
    providers.stripe.refundObject(refund),
  );

  expect(told.status, told.text).toBe(200);
  await runWorker("money");
  await runWorker("receipts");
  await runWorker("mail");

  const { rows } = await db.query<{
    id: string;
    total: string;
    version: number;
    sha256: string | null;
  }>(
    `SELECT facts.id, facts.total_amount_cents::text AS total, facts.facts_version AS version, file.sha256
       FROM public.gift_receipt_facts AS facts
       LEFT JOIN public.gift_receipt_files AS file
         ON file.tenant_id = facts.tenant_id AND file.facts_id = facts.id
      WHERE facts.tenant_id = $1 AND facts.posted_gift_id = $2
      ORDER BY facts.facts_version`,
    [world.tenant, gift.posted],
  );

  expect(rows).toHaveLength(2);
  expect(rows[0], "the original receipt is as it was").toEqual({
    id: gift.receipt.facts,
    total: String(GIFT_CENTS),
    version: 1,
    sha256: gift.receipt.sha256,
  });
  expect(rows[1]).toMatchObject({
    total: String(GIFT_CENTS - REFUND_CENTS),
    version: 2,
  });

  const successor = requireValue(
    rows[1]?.sha256,
    "the replacement receipt file",
  );

  const delivered = providers.mail.to(world.giver.email).slice(mailsBefore);

  expect(successor).not.toBe(gift.receipt.sha256);
  expect(delivered).toHaveLength(1);

  const correction = requireValue(delivered[0], "the correction email");

  expect(matchesReceipt(correction.attachments, successor)).toBe(true);

  const portal = requireValue(donor, "the signed-in giver").page;

  const portalFile = await portal.request.get(
    `${surface.portal}/api/donor/receipt-files/${gift.posted}`,
  );

  expect(portalFile.status(), await portalFile.text()).toBe(200);
  const corrected = await portalFile.body();
  expect(digestOf(corrected), "the portal gives the successor").toBe(successor);

  const staffPath = `/api/admin/contributions/${gift.donation}/receipt-file`;
  const state = await finance.ask(staffPath);
  expect(state.status(), await state.text()).toBe(200);
  expect(await state.json()).toMatchObject({ state: "ready", factsVersion: 2 });

  const staffFile = await finance.ask(`${staffPath}/pdf`);
  expect(staffFile.status(), await staffFile.text()).toBe(200);
  expect(
    digestOf(await staffFile.body()),
    "Mission Control gives the successor",
  ).toBe(successor);

  const name = `${world.giver.first} ${world.giver.last}`;

  const replacement = await receiptOf(
    requireValue(rows[1], "the replacement receipt").id,
  );

  expect(replacement.id).not.toBe(gift.receipt.file);
  expect(printedReceipt(corrected)).toEqual({
    fileId: replacement.id,
    donor: name,
    gift: "$70.00",
    lines: ["$70.00"],
  });

  const retained = await storedFile(world, "gift-files", gift.receipt.key);
  expect(digestOf(retained), "the original file is still stored").toBe(
    gift.receipt.sha256,
  );
  expect(printedReceipt(retained)).toEqual({
    fileId: gift.receipt.file,
    donor: name,
    gift: "$100.00",
    lines: ["$100.00"],
  });

  await portal.goto(`${surface.portal}/donor-dashboard/history`);
  const shown = portal.getByRole("row").filter({ hasText: world.worker.name });
  await expect(shown).toHaveCount(1);
  await expect(shown).toContainText("$30.00 refunded");

  await missionary.page.goto(`/${world.tenant}`);
  await expect(
    missionary.page
      .getByRole("listitem")
      .filter({ hasText: world.giver.last })
      .first(),
  ).toContainText("$70");

  await finance.page.goto(`/${world.tenant}/contributions/${gift.donation}`);
  await expect(finance.page.getByText("$70.00").first()).toBeVisible();
});

test(journeySteps.revocation, async () => {
  const stillHeld = await finance.data();
  const ownGift = `select=id&id=eq.${gift.donation}`;
  const warm = searchFor(world.giver.last);
  const screen = `/${world.tenant}/contributions/${gift.donation}`;

  const found = async (staff: Session) => {
    const answer = await staff.ask(warm);
    expect(answer.status(), await answer.text()).toBe(200);

    return listSchema.parse(await answer.json()).rows.map(({ id }) => id);
  };

  expect(await found(finance)).toEqual([gift.donation]);
  expect(await stillHeld.rows("donations", ownGift)).toEqual({
    status: 200,
    body: [{ id: gift.donation }],
  });

  const { page } = finance;
  await page.goto(screen);
  await expect(
    page.getByRole("dialog").getByText(world.giver.last).first(),
  ).toBeVisible();

  await page.goto("about:blank");

  await administrator.prove();

  const revoked = await administrator.ask("/api/admin/members/revoke", {
    membershipId: requireValue(
      world.finance.rows[`${world.tenant}:staff`],
      "the finance membership",
    ),
    reason: "Left the organization",
  });

  expect(revoked.status(), await revoked.text()).toBe(200);

  const refused = await finance.ask(warm);
  const text = await refused.text();
  expect(refused.status(), text).toBe(401);
  expectNone(text, ourWords(), "the refusal");

  expect(
    await stillHeld.rows("donations", ownGift),
    "the token they still hold reads nothing",
  ).toEqual({ status: 200, body: [] });

  await page.goto(screen);
  await seeNoAccess(page);

  expect(await found(administrator)).toEqual([gift.donation]);
});

test(journeySteps.withdrawal, async () => {
  const image = await fetch(pictureUrl());
  expect(image.status).toBe(200);
  const etag = requireValue(image.headers.get("etag"), "the picture's ETag");
  const headers = { "if-none-match": etag };
  expect((await fetch(pictureUrl(), { headers })).status).toBe(304);
  expect((await fetch(pageUrl())).status).toBe(200);

  await administrator.prove();

  const restricted = await administrator.ask(
    `/api/admin/workers/${world.worker.id}/restrict`,
    {
      level: "restricted",
      alias: "Field Team East",
      reason: "The place is no longer safe",
    },
  );

  expect(restricted.status(), await restricted.text()).toBe(200);
  expect(
    await row(
      z.object({ level: z.string(), do_not_publish: z.boolean() }),
      "SELECT security_level AS level, do_not_publish FROM public.parties WHERE tenant_id = $1 AND id = $2",
      [world.tenant, world.worker.party],
    ),
    "the level alone does it",
  ).toEqual({ level: "restricted", do_not_publish: false });

  const page = await fetch(pageUrl());
  expect(page.status).toBe(404);
  expect(await page.text()).not.toContain(world.worker.name);
  expect((await fetch(pictureUrl(), { headers })).status).toBe(404);
  expect((await fetch(pictureUrl())).status).toBe(404);
});

test(journeySteps.providers, () => {
  expect(providers.unexpected).toEqual([]);
});
