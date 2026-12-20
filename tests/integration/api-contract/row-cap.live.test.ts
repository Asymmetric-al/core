/**
 * #2708: the Data API caps every read at the `max_rows` supabase/config.toml
 * declares, as the hosted Data API does. That cap silently truncated gift
 * totals once (1eb444a5f); here it is served for real. Tenant B gets one
 * donor more than the cap; a plain read returns exactly the cap while the
 * exact count reports every row.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";
import { afterAll, assert, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";

import { createTenantFixture, removeTenantFixture } from "./fixtures";
import type { TenantFixture } from "./fixtures";
import {
  adminDatabase,
  claimsOfUser,
  describeLive,
  serviceClient,
} from "./live-stack";
import { mintToken } from "./tokens";
import { paymentAccountsAnswerSchema } from "../../../packages/api/src/admin/payment-accounts/answer";
import { GET } from "../../../packages/api/src/admin/payment-accounts/route";
import { readApiSettings } from "../../../scripts/api-contract/stack.mjs";

import type pg from "pg";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

describeLive("the Data API row cap", (stack) => {
  const { maxRows } = readApiSettings(
    readFileSync(path.join(repoRoot, "supabase/config.toml"), "utf-8"),
  );

  let db: pg.Client;
  let b: TenantFixture;

  beforeAll(async () => {
    db = await adminDatabase(stack);
    b = await createTenantFixture(db);
    // The fixture's donor plus maxRows more: one row over the cap.
    await db.query(
      `insert into public.donors (tenant_id, party_id, name)
       select $1::uuid, public.donor_party_for_insert($1::uuid, null, 'Row cap donor ' || g, null), 'Row cap donor ' || g from generate_series(1, $2::int) g`,
      [b.tenantId, maxRows],
    );
  });

  afterAll(async () => {
    if (db !== undefined) {
      const problems = b === undefined ? [] : await removeTenantFixture(db, b);
      await db.end();
      assert.deepEqual(problems, [], "fixture cleanup");
    }
  });

  test("returns at most the declared max_rows, as the hosted Data API does", async () => {
    const { data, count, error } = await serviceClient(stack)
      .from("donors")
      .select("id", { count: "exact" })
      .eq("tenant_id", b.tenantId);

    expect(error).toBeNull();
    expect(count, "rows that match").toBe(maxRows + 1);
    expect(
      data?.length,
      `rows the Data API returned; supabase/config.toml declares max_rows = ${maxRows}`,
    ).toBe(maxRows);
  });

  async function seedPaymentAccounts() {
    await db.query(
      "update authz.memberships set is_tenant_admin = true where tenant_id = $1 and role = 'staff'",
      [b.tenantId],
    );
    await db.query(
      `with second as (
         insert into public.legal_entities (tenant_id, name, country_code, currency, legal_name)
         values ($1, 'Branch', 'US', 'usd', 'Branch') returning id
       ), versions as (
         select $2::uuid as entity, generate_series(1, $3::int + 1) as version
         union all select id, 1 from second
       ), intents as (
         insert into public.payment_onboarding_intents
           (tenant_id, legal_entity_id, livemode, version, status, reason, created_by, assignment_id, provider_account_id, confirmed_at)
         select $1, entity, false, version, 'confirmed', 'Reconnect', $4, m.id,
                'acct_' || replace(entity::text, '-', '') || version, now()
           from versions cross join authz.memberships m where m.tenant_id = $1 and m.role = 'staff'
         returning *
       ), accounts as (
         insert into public.payment_provider_accounts
           (tenant_id, legal_entity_id, provider_account_id, livemode, onboarding_intent_id, confirmed_at)
         select tenant_id, legal_entity_id, provider_account_id, false, id, confirmed_at from intents
       )
       insert into public.payment_account_bindings
         (tenant_id, legal_entity_id, version, status, provider_account_ref, livemode, onboarding_intent_id)
       select tenant_id, legal_entity_id, version,
              case when legal_entity_id = $2 and version <= $3 then 'disconnected' else 'active' end,
              provider_account_id, false, id from intents`,
      [b.tenantId, b.legalEntityId, maxRows, b.userId],
    );
    await db.query(
      `with pending as (
         insert into public.legal_entities (tenant_id, name, country_code, currency, legal_name)
         select $1, 'Pending ' || g, 'US', 'usd', 'Pending ' || g from generate_series(1, $2::int + 1) g
         returning id
       )
       insert into public.payment_onboarding_intents
         (tenant_id, legal_entity_id, livemode, version, reason, created_by, assignment_id)
       select $1, p.id, false, 1, 'Start', $3, m.id
         from pending p cross join authz.memberships m where m.tenant_id = $1 and m.role = 'staff'`,
      [b.tenantId, maxRows, b.userId],
    );
  }

  test("payment settings retain every reconnect, current account and open intent beyond max_rows", async ({
    onTestFinished,
  }) => {
    onTestFinished(async () => {
      vi.unstubAllGlobals();
      await db.query(
        "delete from public.payment_account_bindings where tenant_id = $1",
        [b.tenantId],
      );
      await db.query(
        "delete from public.payment_provider_accounts where tenant_id = $1",
        [b.tenantId],
      );
      await db.query(
        "delete from public.payment_onboarding_intents where tenant_id = $1",
        [b.tenantId],
      );
    });

    await seedPaymentAccounts();
    const token = mintToken(await claimsOfUser(db, b.userId), stack.jwtSecret);
    const send = fetch;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const url = new URL(request.url);

        if (url.pathname === "/auth/v1/user") {
          return Response.json({ id: b.userId });
        }

        assert.isTrue(url.pathname.startsWith("/rest/v1/"));

        return await send(
          url.href.replace(`${url.origin}/rest/v1`, stack.postgrestUrl),
          request,
        );
      },
    );

    const response = await GET(
      new NextRequest(
        "https://admin.asymmetric.al/api/admin/payment-accounts",
        {
          headers: {
            authorization: `Bearer ${token}`,
            "x-asym-role-class": "staff",
          },
        },
      ),
    );

    expect(response.status).toBe(200);

    const entitySchema =
      paymentAccountsAnswerSchema.shape.legalEntities.element.extend({
        openIntent: z.object({ status: z.literal("open") }).nullable(),
      });

    const { legalEntities } = paymentAccountsAnswerSchema
      .extend({ legalEntities: entitySchema.array() })
      .parse(await response.json());

    const first = legalEntities.find((entity) => entity.id === b.legalEntityId);
    const branch = legalEntities.find((entity) => entity.name === "Branch");
    expect(first?.currentBinding).toMatchObject({
      version: maxRows + 1,
      status: "active",
    });
    expect
      .soft(first?.bindings.map((row) => row.version))
      .toEqual(Array.from({ length: maxRows + 1 }, (_, i) => maxRows + 1 - i));
    expect
      .soft(branch?.currentBinding)
      .toMatchObject({ version: 1, status: "active" });

    expect(legalEntities.filter((entity) => entity.openIntent)).toHaveLength(
      maxRows + 1,
    );
  });
});
