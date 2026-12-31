import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import type { Page, Route } from "@playwright/test";
import { z } from "zod";

import { STRIPE_API_VERSION } from "../../../packages/api/src/stripe/api-version";
import { assertStripeTestModeKey } from "../../../packages/api/src/stripe/test-mode-key";

import type pg from "pg";

const createdLoginSchema = z.object({ id: z.string() });

const stripePaymentIntentsSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.string(),
        amount: z.number(),
        status: z.string(),
        livemode: z.boolean(),
      }),
    )
    .optional(),
});

export interface GivingReadbackRow {
  donation_id: string;
  tenant_id: string;
  status: string;
  amount: number;
  currency: string;
  site_id: string | null;
  entry_surface: string | null;
  provider_account_ref: string | null;
  livemode: boolean;
  payment_method: string | null;
  has_donor: boolean;
  stripe_payment_intent_id: string | null;
  paid_on: string | null;
}

export const GUEST_GIVING_PORTS = {
  donor: Number(process.env.GUEST_GIVING_DONOR_PORT || 3165),
  admin: Number(process.env.GUEST_GIVING_ADMIN_PORT || 3166),
};

export const TURNSTILE_TEST_KEYS = {
  site: "1x00000000000000000000AA",
  secret: "1x0000000000000000000000000000000AA",
};

export const JOURNEY_PUBLISHABLE_KEY = [
  "pk",
  "test",
  "guestgivingjourney",
].join("_");

export type GivingAccounts = { A1: string; A2: string; B1: string };

export type GivingWorld = {
  tenants: { A: string; B: string };
  hosts: { siteA: string; homeA: string; siteB: string };
  sites: { siteA: string; homeA: string; siteB: string };
  funds: {
    A1: string;
    A2: string;
    B1: string;
    hidden: string;
    closed: string;
    feeCover: string;
    unsafeName: string;
  };
  workers: { named: string; unpublished: string };
  accounts: GivingAccounts;
};

export const JOURNEY_WORKER_ALIAS = "Field Team North";
export const JOURNEY_INTERNAL_FUND_NOTE = "Internal staff note never shown";

const PROOFS =
  "control_proved_at, attached_at, routing_proved_at, https_proved_at, sign_in_ready_at, activation_proved_at";

const label = () => randomUUID().replaceAll("-", "").slice(0, 10);

export function journeyAccounts(): GivingAccounts {
  const account = () => `acct_e2e${label()}`;

  return { A1: account(), A2: account(), B1: account() };
}

export const origin = (host: string) =>
  `http://${host}:${GUEST_GIVING_PORTS.donor}`;

async function entityWithAccount(
  db: pg.Client,
  tenant: string,
  name: string,
  account: string,
): Promise<{ entity: string; fund: string; feeCover: string }> {
  const entity = randomUUID();
  const intent = randomUUID();
  const fund = randomUUID();
  const feeCover = randomUUID();
  await db.query(
    `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
     VALUES ($1, $2, $3, 'US', 'usd', $3 || ' Inc.')`,
    [entity, tenant, name],
  );
  await db.query(
    `INSERT INTO public.payment_onboarding_intents
       (id, tenant_id, legal_entity_id, livemode, version, status, reason, created_by, assignment_id,
        provider_account_id, confirmed_at, confirmed_by_event)
     VALUES ($1, $2, $3, false, 1, 'confirmed', 'Guest giving journey', gen_random_uuid(), gen_random_uuid(),
             $4, now(), 'evt_guest_giving_journey')`,
    [intent, tenant, entity, account],
  );
  await db.query(
    `INSERT INTO public.payment_provider_accounts
       (tenant_id, legal_entity_id, provider_account_id, livemode, onboarding_intent_id, confirmed_at)
     VALUES ($1, $2, $3, false, $4, now())`,
    [tenant, entity, account, intent],
  );
  await db.query(
    `INSERT INTO public.payment_account_bindings
       (id, tenant_id, legal_entity_id, version, status, provider_account_ref, livemode,
        onboarding_intent_id, activated_at)
     VALUES (gen_random_uuid(), $1, $2, 1, 'active', $3, false, $4, now())`,
    [tenant, entity, account, intent],
  );
  await db.query(
    `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, description, public_visibility)
     VALUES ($1, $2, $3, $4 || ' fund', $5, 'direct_link_only')`,
    [fund, tenant, entity, name, JOURNEY_INTERNAL_FUND_NOTE],
  );
  await db.query(
    `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, system_purpose)
     VALUES ($1, $2, $3, 'Fee cover', 'fee_cover')`,
    [feeCover, tenant, entity],
  );

  return { entity, fund, feeCover };
}

async function workerOf(
  db: pg.Client,
  tenant: string,
  entity: string,
  alias: string,
  doNotPublish: boolean,
): Promise<string> {
  const party = randomUUID();
  await db.query(
    `INSERT INTO public.parties
       (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
     VALUES ($1, $2, 'Journey legal name', $3, 'standard', 'manual', $4)`,
    [party, tenant, alias, doNotPublish],
  );

  const inserted = await db.query<{ id: string }>(
    `INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
     VALUES ($1, $2, $3) RETURNING id`,
    [tenant, entity, party],
  );

  const workerId = inserted.rows[0]?.id;

  if (!workerId) {
    throw new Error("Expected inserted missionary id.");
  }

  return workerId;
}

async function siteWithName(
  db: pg.Client,
  tenant: string,
  host: string,
  surfaces: string[],
  isDefault: boolean,
): Promise<string> {
  const inserted = await db.query<{ id: string }>(
    "INSERT INTO public.sites (tenant_id, name, is_default) VALUES ($1, $2, $3) RETURNING id",
    [tenant, host.split(".")[0], isDefault],
  );

  const site = inserted.rows[0]?.id;

  if (!site) {
    throw new Error("Expected inserted site id.");
  }

  await db.query(
    `INSERT INTO public.site_domains (host, tenant_id, site_id, surfaces, expected_project, ${PROOFS})
     VALUES ($1, $2, $3, $4::text[], 'donor', now(), now(), now(), now(), now(), now())`,
    [host, tenant, site, surfaces],
  );
  await db.query("UPDATE public.sites SET primary_domain = $2 WHERE id = $1", [
    site,
    host,
  ]);

  return site;
}

export async function createGivingWorld(
  db: pg.Client,
  accounts: GivingAccounts,
): Promise<GivingWorld> {
  const run = label();
  const tenants = { A: randomUUID(), B: randomUUID() };

  const hosts = {
    siteA: `gg${run}-site-a.localhost`,
    homeA: `gg${run}-home-a.localhost`,
    siteB: `gg${run}-site-b.localhost`,
  };

  await db.query("BEGIN");

  try {
    for (const [side, tenant] of Object.entries(tenants)) {
      await db.query(
        "INSERT INTO public.tenants (id, name, slug) VALUES ($1, $2, $3)",
        [
          tenant,
          `Guest giving ${side} ${run}`,
          `gg-${run}-${side.toLowerCase()}`,
        ],
      );
    }

    const a1 = await entityWithAccount(db, tenants.A, "Entity A1", accounts.A1);
    const a2 = await entityWithAccount(db, tenants.A, "Entity A2", accounts.A2);
    const b1 = await entityWithAccount(db, tenants.B, "Entity B1", accounts.B1);
    const hiddenFund = randomUUID();
    const closedFund = randomUUID();
    const unsafeNameFund = randomUUID();
    await db.query(
      `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, public_visibility, is_active)
       VALUES ($1, $4, $5, 'Hidden Internal Fund', 'hidden', true),
              ($2, $4, $5, 'Closed Legacy Fund', 'listed', false),
              ($3, $4, $5, $6, 'direct_link_only', true)`,
      [
        hiddenFund,
        closedFund,
        unsafeNameFund,
        tenants.A,
        a1.entity,
        "Unsafe\u202EFund",
      ],
    );

    const workers = {
      named: await workerOf(
        db,
        tenants.A,
        a1.entity,
        JOURNEY_WORKER_ALIAS,
        false,
      ),
      unpublished: await workerOf(
        db,
        tenants.A,
        a1.entity,
        "Field Team Hidden",
        true,
      ),
    };

    const homeA = await siteWithName(
      db,
      tenants.A,
      hosts.homeA,
      ["website", "donor_account"],
      true,
    );

    const siteA = await siteWithName(
      db,
      tenants.A,
      hosts.siteA,
      ["website"],
      false,
    );

    const siteB = await siteWithName(
      db,
      tenants.B,
      hosts.siteB,
      ["website"],
      true,
    );

    await db.query(
      "INSERT INTO public.donor_portal_hosts (tenant_id, primary_domain) VALUES ($1, $2)",
      [tenants.A, hosts.homeA],
    );
    await db.query(
      "INSERT INTO public.donor_account_brands (tenant_id, display_name) VALUES ($1, $2)",
      [tenants.A, `Guest giving A ${run}`],
    );
    await db.query("COMMIT");

    return {
      tenants,
      hosts,
      sites: { siteA, homeA, siteB },
      funds: {
        A1: a1.fund,
        A2: a2.fund,
        B1: b1.fund,
        hidden: hiddenFund,
        closed: closedFund,
        feeCover: a1.feeCover,
        unsafeName: unsafeNameFund,
      },
      workers,
      accounts,
    };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function removeTenants(db: pg.Client, tenants: string[]) {
  const tables = (
    await db.query<{ name: string }>(
      `SELECT pg_catalog.format('%I.%I', c.table_schema, c.table_name) AS name
         FROM information_schema.columns AS c
         JOIN information_schema.tables AS t
           ON t.table_schema = c.table_schema
          AND t.table_name = c.table_name
          AND t.table_type = 'BASE TABLE'
        WHERE c.column_name = 'tenant_id'
          AND c.table_schema IN ('public', 'private', 'authz')`,
    )
  ).rows.map((row) => row.name);

  await db.query("BEGIN");

  try {
    await db.query("SET LOCAL session_replication_role = replica");
    await db.query(
      "ALTER TABLE private.missionary_gift_statements DISABLE TRIGGER missionary_gift_statements_no_mutate",
    );

    for (const table of tables) {
      await db.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, [
        tenants,
      ]);
    }

    await db.query(
      "ALTER TABLE private.missionary_gift_statements ENABLE ALWAYS TRIGGER missionary_gift_statements_no_mutate",
    );

    await db.query("DELETE FROM public.tenants WHERE id = ANY($1::uuid[])", [
      tenants,
    ]);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function removeGivingWorld(db: pg.Client, world: GivingWorld) {
  await removeTenants(db, [world.tenants.A, world.tenants.B]);
}

export async function withImportWorld(
  db: pg.Client,
  run: (world: GivingWorld, adminId: string) => Promise<void>,
) {
  const world = await createGivingWorld(db, journeyAccounts());
  const adminId = randomUUID();

  try {
    await run(world, adminId);
  } finally {
    const posted = await db.query(
      "SELECT 1 FROM public.posted_gifts WHERE tenant_id = $1 LIMIT 1",
      [world.tenants.A],
    );

    if (posted.rowCount === 0) {
      await removeGivingWorld(db, world);
      await db.query("DELETE FROM auth.users WHERE id = $1", [adminId]);
    } else {
      await removeTenants(db, [world.tenants.B]);
    }
  }
}

const PROOF_TENANT = /^gg-([0-9a-f]{10})-(a|b)$/;

export async function removeLeftWorlds(
  db: pg.Client,
  accounts: GivingAccounts,
) {
  const bound = (
    await db.query<{ account: string; slug: string }>(
      `SELECT a.provider_account_id AS account, t.slug
         FROM public.payment_provider_accounts AS a
         JOIN public.tenants AS t ON t.id = a.tenant_id
        WHERE a.provider_account_id = ANY($1::text[])
          AND a.livemode = false`,
      [[accounts.A1, accounts.A2, accounts.B1]],
    )
  ).rows;

  const order = [accounts.A1, accounts.A2, accounts.B1];
  bound.sort((x, y) => order.indexOf(x.account) - order.indexOf(y.account));
  const foreign = bound.find((row) => !PROOF_TENANT.test(row.slug));

  if (foreign) {
    throw new Error(
      `the TEST account ${foreign.account} is already bound in tenant ${foreign.slug}, which this proof did not make: remove that binding from this disposable stack (or that tenant) and run the proof again`,
    );
  }

  const runs = [
    ...new Set(
      bound.flatMap((row) => {
        const match = PROOF_TENANT.exec(row.slug);

        return match?.[1] ? [match[1]] : [];
      }),
    ),
  ];

  if (runs.length === 0) {
    return;
  }

  const tenants = (
    await db.query<{ id: string }>(
      "SELECT id FROM public.tenants WHERE slug = ANY($1::text[])",
      [runs.flatMap((run) => [`gg-${run}-a`, `gg-${run}-b`])],
    )
  ).rows.map((row) => row.id);

  await removeTenants(db, tenants);
}

export async function givingCounts(db: pg.Client, tenant: string) {
  const result = await db.query<{
    gifts: number;
    keys: number;
    requests: number;
  }>(
    `SELECT (SELECT count(*)::int FROM public.donations WHERE tenant_id = $1 AND intake_format = 'line_based') AS gifts,
            (SELECT count(*)::int FROM public.donation_intake_requests WHERE tenant_id = $1) AS keys,
            (SELECT count(*)::int FROM public.donation_saga_outbox WHERE tenant_id = $1 AND kind = 'provider_request') AS requests`,
    [tenant],
  );

  const row = result.rows[0];

  if (!row) {
    throw new Error("Expected giving counts row.");
  }

  return row;
}

export async function givingReadback(
  db: pg.Client,
  world: GivingWorld,
): Promise<GivingReadbackRow[]> {
  return (
    await db.query<GivingReadbackRow>(
      `SELECT d.id AS donation_id, d.tenant_id, d.status, d.amount::int, d.currency, d.site_id,
              d.entry_surface, d.provider_account_ref, d.livemode, d.payment_method,
              d.donor_id IS NOT NULL AS has_donor, d.stripe_payment_intent_id,
              (SELECT p.provider_account_ref
                 FROM public.payment_observations AS p
                WHERE p.tenant_id = d.tenant_id
                  AND p.donation_id = d.id
                  AND p.effect_kind = 'succeeded'
                  AND p.payment_object_id = d.stripe_payment_intent_id
                ORDER BY p.created_at
                LIMIT 1) AS paid_on
         FROM public.donations AS d
        WHERE d.tenant_id = ANY($1::uuid[]) AND d.intake_format = 'line_based'
        ORDER BY d.created_at`,
      [[world.tenants.A, world.tenants.B]],
    )
  ).rows;
}

function localAuth() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  const host = url ? new URL(url).hostname : "";

  if (!key || !["127.0.0.1", "localhost", "::1"].includes(host)) {
    throw new Error(
      "A signed-in journey needs the local stack's Auth (NEXT_PUBLIC_SUPABASE_URL on this machine and SUPABASE_SERVICE_ROLE_KEY).",
    );
  }

  return {
    url,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
  };
}

export async function createDonorLogin(
  email: string,
  password: string,
): Promise<string> {
  const auth = localAuth();

  const created = await fetch(`${auth.url}/auth/v1/admin/users`, {
    method: "POST",
    headers: auth.headers,
    body: JSON.stringify({ email, password, email_confirm: true }),
  });

  if (created.status !== 200) {
    throw new Error(`creating the journey login answered ${created.status}`);
  }

  return createdLoginSchema.parse(await created.json()).id;
}

export async function removeDonorLogin(id: string) {
  const auth = localAuth();

  const removed = await fetch(`${auth.url}/auth/v1/admin/users/${id}`, {
    method: "DELETE",
    headers: auth.headers,
  });

  if (!removed.ok && removed.status !== 404) {
    throw new Error(`removing the journey login answered ${removed.status}`);
  }
}

export const CORE_DONOR_HOST = "localhost";

export async function joinAsDonor(db: pg.Client, user: string, tenant: string) {
  await db.query(
    `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
     VALUES ($1, $2, 'donor', true)`,
    [user, tenant],
  );
}

export async function linkNamedDonor(
  db: pg.Client,
  user: string,
  tenant: string,
  email: string,
  name: string,
) {
  const party = randomUUID();
  await db.query(
    `INSERT INTO public.parties (id, tenant_id, display_name)
     VALUES ($1, $2, $3)`,
    [party, tenant, name],
  );
  await db.query(
    `INSERT INTO public.donors (tenant_id, party_id, name, email)
     VALUES ($1, $2, $3, $4)`,
    [tenant, party, name, email],
  );
  await db.query(
    `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
     VALUES ($1, $2, $3, 'account_claim')`,
    [tenant, user, party],
  );
}

export async function signInOnCore(
  page: Page,
  email: string,
  password: string,
  next: string,
) {
  const core = origin(CORE_DONOR_HOST);
  await page.goto(`${core}/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  const landing = new URL(next, core);
  await page.waitForURL((url) => url.pathname === landing.pathname);
  const landed = new URL(page.url());
  expect(landed.origin).toBe(landing.origin);

  const compareParam = (
    left: [string, string],
    right: [string, string],
  ): number =>
    left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]);

  expect([...landed.searchParams].sort(compareParam)).toEqual(
    [...landing.searchParams].sort(compareParam),
  );
}

export const STRIPE_JS_STUB = `(() => {
  const log = (window.__stripeStub = window.__stripeStub || { loads: [], elements: [], paymentElements: [], confirms: [], refused: [], retrieves: 0 });
  const INTENTS = "__stripeStubIntents";
  const intents = {
    get(secret) {
      try { return JSON.parse(localStorage.getItem(INTENTS) || "{}")[secret]; } catch (_) { return undefined; }
    },
    set(secret, state) {
      try {
        const all = JSON.parse(localStorage.getItem(INTENTS) || "{}");
        all[secret] = state;
        localStorage.setItem(INTENTS, JSON.stringify(all));
      } catch (_) {}
    },
  };
  const plan = () => window.__stripeStubPlan || {};
  const nextConfirm = () => {
    const p = plan();
    if (Array.isArray(p.confirms) && p.confirms.length) return p.confirms.shift();
    return p.confirm || { paymentIntent: { status: "succeeded" } };
  };
  const stateAfter = (answer) => {
    if (answer.paymentIntent) return { status: answer.paymentIntent.status };
    const error = answer.error || {};
    if (error.type === "card_error") return { status: "requires_payment_method", last_payment_error: { code: error.code, type: error.type } };
    return null;
  };
  function Stripe(key, options) {
    log.loads.push({ key, options: options || {} });
    return {
      _registerWrapper() {},
      registerAppInfo() {},
      createToken() { return Promise.resolve({ error: { message: "stub" } }); },
      createPaymentMethod() { return Promise.resolve({ error: { message: "stub" } }); },
      confirmCardPayment() { return Promise.resolve({ error: { message: "stub" } }); },
      elements(options) {
        log.elements.push(options || {});
        let amount = options && options.amount;
        return {
          stubAmount: () => amount,
          create(type, createOptions) {
            log.paymentElements.push(createOptions || {});
            const handlers = {};
            let box;
            const unmount = () => box?.remove();
            return {
              mount(node) {
                const target = typeof node === "string" ? document.querySelector(node) : node;
                box = document.createElement("div");
                box.setAttribute("data-testid", "stripe-stub-" + type);
                box.textContent = "Card details (Stripe.js stub)";
                if (target) target.appendChild(box);
                setTimeout(() => {
                  if (!box.isConnected) return;
                  const event = plan().elementEvents?.shift() ?? "ready";
                  (handlers[event] || []).forEach((cb) => cb({ elementType: type }));
                }, 0);
              },
              on(event, cb) { (handlers[event] = handlers[event] || []).push(cb); return this; },
              off(event, cb) { handlers[event] = (handlers[event] || []).filter((x) => x !== cb); return this; },
              update(next) { if (next) log.paymentElements.push(next); }, unmount, destroy: unmount, focus() {}, blur() {}, clear() {},
            };
          },
          getElement() { return null; },
          update(options) { amount = options?.amount ?? amount; log.elements.push({ update: options }); },
          submit() { return Promise.resolve({}); },
          fetchUpdates() { return Promise.resolve({}); },
        };
      },
      confirmPayment(args) {
        const confirmParams = (args && args.confirmParams) || {};
        log.confirms.push({ clientSecret: args && args.clientSecret, confirmParams, redirect: args && args.redirect });
        const fields = ((log.paymentElements[log.paymentElements.length - 1] || {}).fields || {}).billingDetails || {};
        const details = ((confirmParams.payment_method_data || {}).billing_details) || {};
        for (const field of Object.keys(fields)) {
          const given = details[field];
          if (fields[field] === "never" && !(typeof given === "string" && given !== "")) {
            log.refused.push(field);
            return Promise.reject(new Error("IntegrationError: billing_details." + field + " is required when fields.billingDetails." + field + " is never"));
          }
        }
        const prior = args && args.clientSecret ? intents.get(args.clientSecret) : undefined;
        if (prior && prior.status === "succeeded")
          return Promise.resolve({ error: { type: "invalid_request_error", code: "payment_intent_unexpected_state", message: "This PaymentIntent has already succeeded." } });
        const answer = nextConfirm();
        const state = stateAfter(answer) || prior || { status: "requires_payment_method", last_payment_error: null };
        if (args && args.clientSecret) intents.set(args.clientSecret, { ...state, amount: args.elements?.stubAmount?.() });
        return Promise.resolve(answer);
      },
      retrievePaymentIntent(clientSecret) {
        log.retrieves += 1;
        const p = plan();
        if (p.retrieve) return Promise.resolve(p.retrieve);
        return Promise.resolve({ paymentIntent: intents.get(clientSecret) || { status: "requires_payment_method", last_payment_error: null } });
      },
    };
  }
  Stripe.version = "endive";
  window.Stripe = Stripe;
})();`;

const STRIPE_HOSTS =
  /(^|\.)stripe\.(com|network)$|(^|\.)stripecdn\.com$|(^|\.)hcaptcha\.com$/;

export async function stubStripeAtTheNetwork(page: Page): Promise<string[]> {
  const escaped: string[] = [];
  await page.context().route(
    (url) => STRIPE_HOSTS.test(url.hostname),
    async (route: Route) => {
      const url = new URL(route.request().url());

      if (
        url.hostname === "js.stripe.com" &&
        url.pathname.endsWith("/stripe.js")
      ) {
        await route.fulfill({
          status: 200,
          contentType: "application/javascript",
          body: STRIPE_JS_STUB,
        });

        return;
      }

      escaped.push(`${url.hostname}${url.pathname}`);
      await route.abort();
    },
  );

  return escaped;
}

export async function paymentIntentsOn(
  account: string,
  since: number,
): Promise<{ id: string; amount: number; status: string }[]> {
  const key = assertStripeTestModeKey(process.env.STRIPE_SECRET_KEY ?? "");

  const query = new URLSearchParams({
    "created[gte]": String(since),
    limit: "100",
  });

  const response = await fetch(
    `https://api.stripe.com/v1/payment_intents?${query}`,
    {
      headers: {
        authorization: `Bearer ${key}`,
        "stripe-version": STRIPE_API_VERSION,
        "stripe-account": account,
      },
    },
  );

  if (!response.ok) {
    throw new Error(
      `Stripe answered ${response.status} for the PaymentIntents of ${account}`,
    );
  }

  const page = stripePaymentIntentsSchema.parse(await response.json());

  return (page.data ?? []).map((intent) => {
    if (intent.livemode) {
      throw new Error(`${intent.id} on ${account} is not in test mode`);
    }

    return { id: intent.id, amount: intent.amount, status: intent.status };
  });
}
