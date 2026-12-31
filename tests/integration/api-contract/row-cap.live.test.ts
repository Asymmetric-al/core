/**
 * #2708: the Data API caps every read at the `max_rows` supabase/config.toml
 * declares, as the hosted Data API does. That cap silently truncated gift
 * totals once (1eb444a5f); here it is served for real. Tenant B gets one
 * donor more than the cap; a plain read returns exactly the cap while the
 * exact count reports every row.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import {
  createTenantFixture,
  membershipIdForRole,
  removeTenantFixture,
} from "./fixtures";
import type { TenantFixture } from "./fixtures";
import {
  adminDatabase,
  claimsOfUser,
  describeLive,
  serviceClient,
  userClient,
} from "./live-stack";
import { mintToken } from "./tokens";
import { paymentAccountsAnswerSchema } from "../../../packages/api/src/admin/payment-accounts/answer";
import { GET } from "../../../packages/api/src/admin/payment-accounts/route";
import { supabaseSupportHubAdapter } from "../../../packages/api/src/admin/support-hub/adapter/supabase";
import { runWithSupportHubRequestContext } from "../../../packages/api/src/admin/support-hub/request-context";
import { listSupportTickets } from "../../../packages/api/src/admin/support/service";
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

  async function readPaymentAccounts(
    beforePage?: (
      url: URL,
      request: Request,
      sessionId: string,
    ) => void | Promise<void>,
  ) {
    const claims = await claimsOfUser(db, b.userId);
    const token = mintToken(claims, stack.jwtSecret);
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

        if (
          url.pathname === "/rest/v1/payment_account_bindings" ||
          url.pathname === "/rest/v1/payment_onboarding_intents"
        ) {
          await beforePage?.(url, request, claims.session_id);
        }

        return await send(
          url.href.replace(`${url.origin}/rest/v1`, stack.postgrestUrl),
          request,
        );
      },
    );

    return await GET(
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
  }

  describe("payment settings", () => {
    beforeAll(seedPaymentAccounts);
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    afterAll(async () => {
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

    it.each([null, 137])(
      "retains every reconnect, current account and open intent with page limit %s",
      async (limit) => {
        const response = await readPaymentAccounts((url) => {
          if (limit !== null) {
            url.searchParams.set("limit", String(limit));
          }
        });

        expect(response.status).toBe(200);

        const entitySchema =
          paymentAccountsAnswerSchema.shape.legalEntities.element.extend({
            openIntent: z.object({ status: z.literal("open") }).nullable(),
          });

        const { legalEntities } = paymentAccountsAnswerSchema
          .extend({ legalEntities: entitySchema.array() })
          .parse(await response.json());

        const first = legalEntities.find(
          (entity) => entity.id === b.legalEntityId,
        );

        const branch = legalEntities.find((entity) => entity.name === "Branch");
        expect(first?.currentBinding).toMatchObject({
          version: maxRows + 1,
          status: "active",
        });
        expect
          .soft(first?.bindings.map((row) => row.version))
          .toEqual(
            Array.from({ length: maxRows + 1 }, (_, i) => maxRows + 1 - i),
          );
        expect
          .soft(branch?.currentBinding)
          .toMatchObject({ version: 1, status: "active" });

        expect(
          legalEntities.filter((entity) => entity.openIntent),
        ).toHaveLength(maxRows + 1);
      },
    );

    it.each(["payment_account_bindings", "payment_onboarding_intents"])(
      "rejects a partial %s read when RLS hides a later page",
      async (table) => {
        const response = await readPaymentAccounts((url, request) => {
          if (
            url.pathname === `/rest/v1/${table}` &&
            url.searchParams.has("id")
          ) {
            request.headers.set("x-asym-assignment", b.donorId);
          }
        });

        expect(response.status).toBe(503);
        z.strictObject({
          error: z.literal(
            "Unable to load all payment accounts. Refresh and try again.",
          ),
          requestId: z.string().min(1),
        }).parse(await response.json());
      },
    );

    it("reports an expired staff session when access ends between pages", async () => {
      let expired = false;

      const response = await readPaymentAccounts(
        async (url, _request, sessionId) => {
          if (!expired && url.searchParams.has("id")) {
            expired = true;
            await db.query(
              "update auth.sessions set not_after = now() - interval '1 minute' where id = $1",
              [sessionId],
            );
          }
        },
      );

      expect(expired).toBe(true);
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({
        code: "SESSION_EXPIRED",
      });
    });
  });

  describe("Support lists", () => {
    beforeAll(async () => {
      await db.query(
        `insert into public.support_tickets
           (tenant_id, public_id, created_by, queue_id, subject, summary, updated_at)
         select $1, 'CAP-' || g, $2, 'donor_care', 'Ticket ' || g, '', '2026-01-01T00:00:00Z'::timestamptz + make_interval(mins => g)
           from generate_series(1, $3::int + 1) g`,
        [b.tenantId, b.userId, maxRows],
      );
      await db.query(
        `insert into public.support_inboxes
           (tenant_id, id, name, inbound_address, from_address, from_name)
         values ($1, 'inbox-cap', 'Care', 'care@example.test', 'care@example.test', 'Care')`,
        [b.tenantId],
      );
      await db.query(
        `insert into public.support_labels (tenant_id, id, name, slug)
         values ($1, 'label-cap', 'Receipts', 'receipts')`,
        [b.tenantId],
      );
      await db.query(
        `with conversations as (
           insert into public.support_conversations
             (tenant_id, id, inbox_id, subject, external_contact_email)
           select $1, 'conversation-' || lpad(g::text, 5, '0'), 'inbox-cap', 'Conversation ' || g, 'c' || g || '@example.test'
             from generate_series(1, $2::int + 1) g
           returning tenant_id, id
         )
         insert into public.support_conversation_labels (tenant_id, conversation_id, label_id)
         select tenant_id, id, 'label-cap' from conversations`,
        [b.tenantId, maxRows],
      );
    });

    afterAll(async () => {
      for (const table of [
        "support_conversation_labels",
        "support_conversations",
        "support_agents",
        "support_teams",
        "support_labels",
        "support_inboxes",
        "support_tickets",
      ]) {
        await db.query(`delete from public.${table} where tenant_id = $1`, [
          b.tenantId,
        ]);
      }
    });

    async function supportClient(role: "staff" | "donor") {
      return await userClient(stack, db, b.userId, {
        "x-asym-assignment": await membershipIdForRole(
          db,
          b.userId,
          b.tenantId,
          role,
        ),
        "x-asym-tenant": b.tenantId,
      });
    }

    it("lists every ticket past the cap once, newest first", async () => {
      const tickets = await listSupportTickets(
        await supportClient("staff"),
        b.tenantId,
      );

      expect(tickets.map((ticket) => ticket.id)).toEqual(
        Array.from(
          { length: maxRows + 1 },
          (_, index) => `CAP-${maxRows + 1 - index}`,
        ),
      );
    });

    it("lists every conversation past the cap once with its label", async () => {
      const conversations = await runWithSupportHubRequestContext(
        { tenantId: b.tenantId, sessionClient: await supportClient("staff") },
        () => supabaseSupportHubAdapter.conversations.list({}),
      );

      expect(conversations.map((row) => row.id)).toEqual(
        Array.from(
          { length: maxRows + 1 },
          (_, index) => `conversation-${String(index + 1).padStart(5, "0")}`,
        ),
      );
      expect(conversations.map((row) => row.labels.length)).toEqual(
        Array.from({ length: maxRows + 1 }, () => 1),
      );
    });

    it("returns the conversation beyond the cap and its label only on the staff assignment", async () => {
      const id = `conversation-${String(maxRows + 1).padStart(5, "0")}`;

      const detail = async (role: "staff" | "donor") =>
        await runWithSupportHubRequestContext(
          { tenantId: b.tenantId, sessionClient: await supportClient(role) },
          () => supabaseSupportHubAdapter.conversations.get(id),
        );

      await expect(detail("staff")).resolves.toMatchObject({
        id,
        tenantId: b.tenantId,
        labels: [{ id: "label-cap", tenantId: b.tenantId }],
      });
      await expect(detail("donor")).resolves.toBeNull();
    });

    it("reads back current assignments and literal label IDs after staff writes", async () => {
      const conversationId = "conversation-00001";
      const assigneeAgentId = 'agent,("former")';
      const teamId = "team +&";
      const labelId = 'label,("one")\\';

      await db.query(
        `insert into public.support_agents (tenant_id, id, user_id, name, email)
         values ($1, $2, $3, 'Case worker', 'worker@internal')`,
        [b.tenantId, assigneeAgentId, b.userId],
      );
      await db.query(
        `insert into public.support_teams (tenant_id, id, name, slug, initials)
         values ($1, $2, 'Support', 'support', 'S')`,
        [b.tenantId, teamId],
      );
      await db.query(
        `update public.support_conversations set team_id = $2
         where tenant_id = $1 and id = $3`,
        [b.tenantId, teamId, conversationId],
      );
      await db.query(
        `insert into public.support_labels (tenant_id, id, name, slug)
         values ($1, $2, 'New', 'new')`,
        [b.tenantId, labelId],
      );

      const { conversations } = supabaseSupportHubAdapter;

      await runWithSupportHubRequestContext(
        { tenantId: b.tenantId, sessionClient: await supportClient("staff") },
        async () => {
          const assigned = await conversations.assign({
            requestId: randomUUID(),
            conversationId,
            assigneeAgentId,
            expectedAssigneeAgentId: null,
          });

          expect(assigned.assignee).toMatchObject({
            id: assigneeAgentId,
            email: "worker@internal",
          });
          expect(assigned.team).toMatchObject({ id: teamId });

          const added = await conversations.toggleLabel({
            conversationId,
            labelId,
            mode: "add",
          });

          expect(added.labels.map(({ id }) => id)).toEqual([
            "label-cap",
            labelId,
          ]);

          await db.query(
            `update public.support_agents set name = 'Renamed', is_active = false
             where tenant_id = $1 and id = $2`,
            [b.tenantId, assigneeAgentId],
          );
          await db.query(
            `update public.support_labels set name = 'Reviewed' where tenant_id = $1 and id = $2`,
            [b.tenantId, labelId],
          );

          const removed = await conversations.toggleLabel({
            conversationId,
            labelId: "label-cap",
            mode: "remove",
          });

          expect(removed.assignee).toMatchObject({
            id: assigneeAgentId,
            name: "Renamed",
          });
          expect(removed.labels).toMatchObject([
            { id: labelId, name: "Reviewed" },
          ]);

          const unassigned = await conversations.assign({
            requestId: randomUUID(),
            conversationId,
            assigneeAgentId: null,
            expectedAssigneeAgentId: assigneeAgentId,
          });

          expect(unassigned).toMatchObject({
            assignee: null,
            team: { id: teamId },
          });
        },
      );
    });
  });
});
