import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { pressCoreLink } from "./helpers/auth-mail-core";
import { journeySteps } from "./helpers/one-gift/journey-steps";
import { startProviders } from "./helpers/one-gift/providers";
import type { Providers } from "./helpers/one-gift/providers";
import { digestOf, matchesReceipt } from "./helpers/one-gift/receipt";
import { requiredSetting } from "./helpers/one-gift/settings";
import {
  giveAsGuest,
  notify,
  openSession,
  openVisitor,
  seeReceived,
  surface,
} from "./helpers/one-gift/surfaces";
import type { Session } from "./helpers/one-gift/surfaces";
import { runWorker, startWorker } from "./helpers/one-gift/workers";
import {
  addPicture,
  createOneGiftWorld,
  PAGE_PATH,
  publishWorkerPage,
  SENDER,
  serverApi,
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
  receipt: { url: "", facts: "", sha256: "" },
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

const donationOf = async (payment: string) =>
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
    [world.tenant, payment],
  );

const stagedOf = async (donation: string) =>
  await row(
    z.object({ id: z.string(), status: z.string(), updated_at: z.string() }),
    `SELECT id, status, to_json(updated_at) #>> '{}' AS updated_at
       FROM public.staged_gifts WHERE tenant_id = $1 AND donation_id = $2`,
    [world.tenant, donation],
  );

const postedOf = async (donation: string) =>
  (
    await row(
      z.object({ id: z.string() }),
      "SELECT id FROM public.posted_gifts WHERE tenant_id = $1 AND donation_id = $2",
      [world.tenant, donation],
    )
  ).id;

async function approve(donation: string) {
  const staged = await stagedOf(donation);

  const approved = await finance.ask("/api/admin/contributions/approve", {
    stagedGiftId: staged.id,
    expectedUpdatedAt: staged.updated_at,
    idempotencyKey: randomUUID(),
    reason: "Checked against the payment",
  });

  expect(approved.status(), await approved.text()).toBe(200);

  return await postedOf(donation);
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

  await administrator.prove();

  const zoned = await (
    await administrator.data()
  ).command("set_legal_entity_tax_time_zone", {
    p_tenant_id: world.tenant,
    p_legal_entity_id: world.entity,
    p_time_zone: "America/Chicago",
    p_reason: "The office is there",
  });

  expect(zoned.status, JSON.stringify(zoned.body)).toBe(200);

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

  for (const words of [
    WORDS.aboutHero,
    WORDS.richHeading,
    `${world.worker.name} writes about the year's work.`,
    WORDS.featureTitle,
    WORDS.ctaHeadline,
    WORDS.faqQuestion,
    WORDS.statLabel,
    WORDS.quote,
  ]) {
    await expect(page.getByText(words).first()).toBeVisible();
  }

  const image = page.getByRole("img", { name: "Workers in the field" });
  await image.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      image.evaluate((node) =>
        node instanceof HTMLImageElement ? node.naturalWidth : 0,
      ),
    )
    .toBeGreaterThan(0);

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
      sha256: z.string(),
      n: z.number(),
    }),
    `SELECT facts.id, facts.total_amount_cents AS total, file.sha256,
            (count(*) OVER ())::int AS n
       FROM public.gift_receipt_facts AS facts
       JOIN public.gift_receipt_files AS file
         ON file.tenant_id = facts.tenant_id AND file.facts_id = facts.id
      WHERE facts.tenant_id = $1 AND facts.posted_gift_id = $2`,
    [world.tenant, gift.posted],
  );

  expect(facts).toMatchObject({ total: GIFT_CENTS, n: 1 });
  const original = requireValue(mails[0], "the original receipt email");

  expect(matchesReceipt(original.attachments, facts.sha256)).toBe(true);
  gift.receipt = { url: "", facts: facts.id, sha256: facts.sha256 };
});

test(journeySteps.claim, async ({ browser }) => {
  donor = await openVisitor(browser, providers);
  const { page } = donor;

  await page.goto(
    `${surface.portal}/auth/hand-off?site=${world.site.id}&to=portal`,
  );
  await expect(page).toHaveURL((url) => url.pathname === "/login");
  await page.goto(`${surface.portal}/login?next=%2Fauth%2Fclaim`);
  await page.getByLabel("Email").fill(world.giver.email);
  await page.getByLabel("Password", { exact: true }).fill(world.giver.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/auth/claim");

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
  await expect(page.locator("body")).not.toContainText(monthly.last);
  await page.goto(`/${world.tenant}/donors`);
  await expect(page.getByText(world.giver.last).first()).toBeVisible();
  await expect(page.locator("body")).not.toContainText(monthly.last);

  const seen = await (
    await missionary.data()
  ).rows(
    "donors",
    `select=name,email&email=eq.${encodeURIComponent(monthly.email)}`,
  );

  expect(JSON.stringify(seen.body)).not.toContain(monthly.last);
});

test(journeySteps.isolation, async () => {
  const paths = [
    `/api/admin/contributions?search=${encodeURIComponent(world.giver.last)}`,
    `/api/admin/contribution-operations/posted-changes?giftId=${gift.posted}`,
    `/api/admin/contributions/${gift.donation}/receipt-file`,
    `/api/admin/contributions/${gift.donation}/receipt-file/pdf`,
  ];

  for (const path of paths) {
    const ours = await finance.ask(path);
    expect(ours.status(), `our finance person reads ${path}`).toBe(200);

    const theirs = await other.ask(path);
    const text = await theirs.text();
    expect(text, path).not.toContain(world.giver.last);
    expect(text, path).not.toContain(world.giver.email);
    expect(text, path).not.toContain("%PDF-");

    if (path !== paths[0]) {
      expect(theirs.status(), path).toBe(404);
    }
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
    const filter = `select=tenant_id&tenant_id=eq.${world.tenant}`;
    const held = await server.rows(table, filter);
    expect(held.status, `${table} holds rows of ours`).toBe(200);
    expect(z.array(z.unknown()).parse(held.body).length).toBeGreaterThan(0);

    const own = await ours.rows(table, filter);
    const read = await theirs.rows(table, filter);

    if (own.status === 200) {
      expect(read, `${table} shows the other organization nothing`).toEqual({
        status: 200,
        body: [],
      });
    } else {
      expect(own.status, `${table} is closed to every person`).toBe(403);
      expect(read.status, `${table} is closed to every person`).toBe(403);
    }
  }

  expect(
    await ours.rows("donations", `select=id&id=eq.${gift.donation}`),
  ).toEqual({ status: 200, body: [{ id: gift.donation }] });

  const crossed = await other.context.request.get(
    `/api/admin/contributions?search=${encodeURIComponent(world.giver.last)}`,
    { headers: { "x-asym-tenant": world.tenant } },
  );

  expect([401, 403, 404, 409]).toContain(crossed.status());

  await other.page.goto(`/${world.tenant}/contributions/${gift.donation}`);
  await expect(other.page.locator("body")).not.toContainText(world.giver.last);
  await other.page.goto(`/${world.other}/contributions`);
  await expect(other.page.locator("body")).not.toContainText(world.giver.last);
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
  const warm = `/api/admin/contributions?search=${encodeURIComponent(world.giver.last)}`;
  expect((await finance.ask(warm)).status()).toBe(200);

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
  expect([401, 403]).toContain(refused.status());
  expect(await refused.text()).not.toContain(world.giver.last);

  expect(
    (await stillHeld.rows("donations", `select=id&id=eq.${gift.donation}`))
      .body,
    "the token they still hold reads nothing",
  ).toEqual([]);

  await finance.page.goto(`/${world.tenant}/contributions/${gift.donation}`);
  await expect(finance.page.locator("body")).not.toContainText(
    world.giver.last,
  );

  for (const address of [
    `${surface.workspace}/${world.tenant}`,
    `${surface.portal}/donor-dashboard/history`,
  ]) {
    await finance.page.goto(address);
    await expect(finance.page.locator("body")).not.toContainText(
      world.giver.last,
    );
  }

  expect((await administrator.ask(warm)).status()).toBe(200);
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
      doNotPublish: true,
      reason: "The place is no longer safe",
    },
  );

  expect(restricted.status(), await restricted.text()).toBe(200);

  const page = await fetch(pageUrl());
  expect(page.status).toBe(404);
  expect(await page.text()).not.toContain(world.worker.name);
  expect((await fetch(pictureUrl(), { headers })).status).toBe(404);
  expect((await fetch(pictureUrl())).status).toBe(404);
});

test(journeySteps.providers, () => {
  expect(providers.unexpected).toEqual([]);
});
