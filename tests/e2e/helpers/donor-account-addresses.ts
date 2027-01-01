import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";

import { donorAccountZoneOf, waitForHydratedForm } from "./auth-mail";
import type { AuthMailEnv } from "./auth-mail";
import {
  DEMO,
  ORGANIZATION_NAME,
  SECOND,
  withOwner,
} from "./request-scope-reads";
import type { Person } from "./request-scope-reads";

const port = Number(process.env.AUTH_MAIL_DONOR_PORT || 3105);

export const zone = donorAccountZoneOf(port);
export const bare = `http://localhost:${port}`;

export interface Account {
  tenantId: string;
  label: string;
  origin: string;
  name: string;
  fundId: string;
  fund: string;
  giftId: string;
  donorId: string;
}

export const tag = randomUUID().slice(0, 6);

export const account = (
  tenantId: string,
  label: string,
  fund: string,
): Account => ({
  tenantId,
  label,
  origin: `http://${label}.${zone ?? "account.localhost"}`,
  name: tenantId === DEMO ? ORGANIZATION_NAME[DEMO] : ORGANIZATION_NAME[SECOND],
  fundId: randomUUID(),
  fund: `${fund} ${tag}`,
  giftId: randomUUID(),
  donorId: randomUUID(),
});

export const first = account(DEMO, "give-hope-demo", "Quillwater wells");
export const second = account(SECOND, "harbor-light-mission", "Tamarisk boats");

export async function setZone(stack: AuthMailEnv, value: string | null) {
  await withOwner(stack, (db) =>
    db.query(
      "update private.core_surface_hosts set account_zone = $1 where surface = 'donor_account'",
      [value],
    ),
  );
}

export async function giveOnce(
  stack: AuthMailEnv,
  person: Person,
  at: Account,
) {
  await withOwner(stack, async (db) => {
    await db.query("begin");
    await db.query(
      "insert into public.funds (id, tenant_id, name, legal_entity_id) select $1, tenant_id, $3, id from public.legal_entities where tenant_id = $2",
      [at.fundId, at.tenantId, at.fund],
    );
    await db.query(
      `insert into public.donors (id, tenant_id, party_id, name, email, profile_id)
       values ($1, $2, public.donor_party_for_insert($2, $5, $3, null), $3, $4, $5)`,
      [at.donorId, at.tenantId, person.name, person.email, person.userId],
    );
    await db.query(
      `insert into public.account_links (tenant_id, user_id, party_id, linked_via)
       select tenant_id, profile_id, party_id, 'profile_backfill' from public.donors where id = $1
       on conflict do nothing`,
      [at.donorId],
    );
    await db.query(
      "insert into public.donations (id, tenant_id, donor_id, fund_id, amount) values ($1, $2, $3, $4, 40)",
      [at.giftId, at.tenantId, at.donorId, at.fundId],
    );
    await db.query("commit");
  });
}

export async function removeGift(stack: AuthMailEnv, at: Account) {
  await withOwner(stack, async (db) => {
    const { rows } = await db.query<{ party_id: string }>(
      "select party_id from public.donors where id = $1",
      [at.donorId],
    );

    await db.query("delete from public.donations where id = $1", [at.giftId]);

    for (const { party_id: party } of rows) {
      await db.query("delete from public.account_links where party_id = $1", [
        party,
      ]);
    }

    await db.query("delete from public.donors where id = $1", [at.donorId]);
    await db.query(
      "delete from public.giving_target_entity_locks where fund_id = $1",
      [at.fundId],
    );
    await db.query("delete from public.funds where id = $1", [at.fundId]);
  });
}

type Credentials = Pick<Person, "email" | "password">;

export async function enterPassword(page: Page, person: Credentials) {
  await page
    .getByRole("button", { name: "Use a password instead" })
    .click({ timeout: 60_000 });
  await page
    .getByLabel("Email", { exact: true })
    .fill(person.email, { timeout: 60_000 });
  await page
    .getByLabel("Password", { exact: true })
    .fill(person.password, { timeout: 60_000 });
  await page
    .getByRole("button", { name: "Sign in" })
    .click({ timeout: 60_000 });
}

export async function enter(page: Page, origin: string, person: Credentials) {
  const away = (url: URL) => !url.pathname.startsWith("/login");

  await expect(async () => {
    await page.goto(`${origin}/login`);

    if (away(new URL(page.url()))) {
      return;
    }

    await waitForHydratedForm(page);
    await enterPassword(page, person);
    await page.waitForURL(away, { timeout: 60_000 });
  }).toPass({ timeout: 240_000 });
}

export const isSignedInAt = async (context: BrowserContext, origin: string) =>
  (await context.cookies(origin)).some(
    ({ name, domain }) =>
      domain === new URL(origin).hostname &&
      /^(?:__Host-)?sb-.+-auth-token(?:\.\d+)?$/.test(name),
  );
