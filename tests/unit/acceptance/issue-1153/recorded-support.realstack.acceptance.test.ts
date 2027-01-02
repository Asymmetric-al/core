import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { GET as ownSupport } from "../../../../packages/api/src/field-accounts/own-accounts";
import {
  GET,
  POST,
} from "../../../../packages/api/src/field-accounts/publication";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
  fieldAccountsFor,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  currentGrantVersion,
  adding,
  missionary,
  withdrawing,
} from "../issue-1133/people-harness";
import {
  assignmentFor,
  setting,
  source,
} from "../issue-1144/support-sources-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { readRow, readRowId, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  asCaller,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { NOTHING, linkOf } from "./support-publication-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1153 recorded support through the caller's session",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = postingKit(db);
    let actor: FieldAccountCaller;

    const requests = staffRequests(
      "caller-token",
      async (url, request) =>
        await staffRpc(
          url,
          request,
          actor.user,
          actor.tenant,
          async (name, args) => await callFieldAccounts(db, actor, name, args),
        ),
    );

    const url =
      "https://admin.example.test/api/admin/field-accounts/publication";

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function flush() {
      await role(db, null);
      await db.query(
        "SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED",
      );
    }

    async function setup() {
      const { A, admin } = await kit.world();
      const finance = await staff(db, A, "finance");

      await role(db, null);
      await db.query(
        `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
         VALUES ($1,$2,'legal_entity',$3)`,
        [A.tenant, finance.assignment, A.entity],
      );
      const org = { ...A, finance };
      const x = await assignmentFor(db, org, "Private assignment");
      const y = await assignmentFor(db, org, "Protected destination", false);
      const first = await missionary(db, org);
      const second = await missionary(db, org);
      const { service } = fieldAccountsFor(db, finance);

      for (const viewer of [first, second]) {
        await expect(
          service.saveSupportPerson(adding(x, viewer.worker)),
        ).resolves.toMatchObject({ access: "given" });
      }

      await expect(
        service.saveSupportPerson(
          adding(y, first.worker, { giveAccess: false }),
        ),
      ).resolves.toMatchObject({ outcome: "applied" });

      for (const [id, target] of [
        [x, source("missionary", first.worker)],
        [y, source("fund", A.fund)],
      ] as const) {
        await expect(
          service.setSupportSources(setting(A.entity, id, [target])),
        ).resolves.toMatchObject({ outcome: "applied" });
      }

      await kit.directCorrections(admin);
      await flush();
      await db.query(`CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
      p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
      OUT started_at timestamptz, OUT cutover_zone text)
      RETURNS record LANGUAGE sql STABLE SET search_path='' AS $$
      SELECT '2000-01-01'::timestamptz, 'UTC'::text $$`);

      const publish = async (profile: string, expectedVersion = 0) => {
        await expect(
          service.savePublication({
            legalEntityId: A.entity,
            commandId: randomUUID(),
            profile,
            expectedVersion,
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await role(db, null);
      };

      const read = (viewer = first) =>
        fieldAccountsFor(db, viewer).service.listOwnSupportAccounts();

      return { A, admin, finance, first, second, x, service, publish, read };
    }

    it("only projects the granted side and checks current naming for each viewer and historical line", () =>
      inTx(db, async () => {
        const { A, admin, first, second, x, service, publish, read } =
          await setup();

        const staged = await kit.stage(A, admin, {
          lines: [{ amount: 10_000, missionary: first.worker }],
        });

        const gift = (await kit.approve(staged)).posted_gift_id;
        await flush();
        await db.query(
          `UPDATE public.donors SET ministry_assignment_id=$2,
     giving_preferences='{"defaultAnonymousToRecipient":false}' WHERE id=$1`,
          [staged.giver.id, first.worker],
        );
        await kit.event(staged, "refund", "succeeded", 2500);
        await flush();
        await expect(read()).resolves.toEqual(NOTHING);
        await role(db, null);
        await publish("activity_only");
        await db.query("SAVEPOINT activity");
        await db.query(`CREATE OR REPLACE FUNCTION private.field_account_live_balance(p_tenant_id uuid,p_field_account_id uuid)
     RETURNS TABLE (amount_minor numeric,pending_count bigint) LANGUAGE plpgsql STABLE SET search_path='' AS $$
     BEGIN RAISE EXCEPTION 'an activity-only read must never compute the balance'; END $$`);

        const menu = await asCaller(
          db,
          first,
          "SELECT public.read_own_support_accounts($1) AS r",
          [A.tenant],
          {
            "x-asym-tenant": A.tenant,
            "x-asym-assignment": first.assignment,
            "x-asym-support-view": "entry",
          },
        );

        expect(menu.rows).toEqual([{ r: { outcome: "offered" } }]);

        const raw = await callFieldAccounts(
          db,
          first,
          "read_own_support_accounts",
          { p_tenant_id: A.tenant },
        );

        const day: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u);

        const activity = (supporter: string | null) => [
          {
            kind: "gift_reversal",
            amountMinor: "-2500",
            supporter,
            occurredOn: day,
          },
          {
            kind: "gift",
            amountMinor: "10000",
            supporter,
            occurredOn: day,
          },
        ];

        expect(raw.error).toBeNull();
        expect(raw.data).toMatchObject({
          accounts: [
            {
              status: "published",
              activity: activity(`Ada ${staged.giver.last}`),
            },
          ],
        });
        expect(JSON.stringify(raw.data)).not.toMatch(
          /balance|pending|total|Private assignment|Protected destination|@|processor|reason/iu,
        );

        for (const hidden of [gift, staged.giver.id, first.worker, x]) {
          expect(JSON.stringify(raw.data)).not.toContain(hidden);
        }

        await expect(read(second)).resolves.toMatchObject({
          answer: { accounts: [{ activity: activity(null) }] },
        });
        await role(db, null);
        await db.query(
          `UPDATE public.parties AS p SET security_level='restricted', security_level_source='manual', public_alias='Protected alias'
            FROM public.donors AS d WHERE d.id=$1 AND p.id=d.party_id AND p.tenant_id=d.tenant_id`,
          [staged.giver.id],
        );
        await expect(read()).resolves.toMatchObject({
          answer: { accounts: [{ activity: activity(null) }] },
        });
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT activity");
        await publish("balance_and_activity", 1);
        await kit.correct(admin, gift, "anonymity_correction", {
          anonymous: true,
        });
        await flush();
        await expect(read()).resolves.toMatchObject({
          answer: {
            accounts: [
              {
                currency: "usd",
                balance: { amountMinor: "7500", pendingCount: "0" },
                activity: activity(null),
              },
            ],
          },
        });
        await role(db, null);

        const lineId = readRowId(
          (
            await db.query(
              "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id=$1",
              [gift],
            )
          ).rows[0],
        );

        await kit.correct(admin, gift, "fund_correction", {
          lineId,
          fundId: A.fund,
        });
        await flush();
        const moved = await read();
        expect(moved).toMatchObject({
          answer: {
            accounts: [
              {
                balance: { amountMinor: "0" },
                activity: [
                  { kind: "gift_moved", amountMinor: "-7500", supporter: null },
                  ...activity(null),
                ],
              },
            ],
          },
        });
        expect(JSON.stringify(moved)).not.toContain(A.fund);
        await expect(
          service.saveSupportPerson(
            withdrawing(
              x,
              first.assignment,
              await currentGrantVersion(db, x, first.assignment),
            ),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(read()).resolves.toEqual({
          outcome: "not_permitted_or_not_found",
        });
        await expect(read(second)).resolves.toMatchObject({
          answer: { accounts: [{ status: "published" }] },
        });
      }));

    it("keeps sibling currency accounts separate and suppresses an earlier balance on the next read", () =>
      inTx(db, async () => {
        const { A, admin, finance, x, first, publish, read } = await setup();

        await db.query(
          `INSERT INTO private.field_account_default_currencies
             (tenant_id, legal_entity_id, version, currency, effective_from, confirmed_by, confirmed_by_assignment_id, command_id)
           VALUES ($1,$2,2,'jpy',now(),$3,$4,$5)`,
          [A.tenant, A.entity, finance.user, finance.assignment, randomUUID()],
        );
        await db.query(
          `INSERT INTO private.field_accounts
             (tenant_id, legal_entity_id, support_assignment_id, currency, currency_version)
           VALUES ($1,$2,$3,'jpy',2)`,
          [A.tenant, A.entity, x],
        );
        await publish("balance_and_activity");

        const staged = await kit.stage(A, admin, {
          lines: [{ amount: 1234, missionary: first.worker }],
        });

        await kit.approve(staged);
        await flush();
        await expect(read()).resolves.toMatchObject({
          answer: {
            accounts: [
              {
                currency: "jpy",
                exponent: 0,
                balance: { amountMinor: "0", pendingCount: "0" },
                activity: [],
              },
              {
                currency: "usd",
                exponent: 2,
                balance: { amountMinor: "1234", pendingCount: "0" },
                activity: [{ kind: "gift", amountMinor: "1234" }],
              },
            ],
          },
        });
        await publish("activity_only", 1);

        const activity = await read();

        expect(activity).toMatchObject({
          answer: {
            accounts: [
              { currency: "jpy", activity: [] },
              { currency: "usd", activity: [{ amountMinor: "1234" }] },
            ],
          },
        });
        expect(JSON.stringify(activity)).not.toMatch(/balance|pending|total/iu);
      }));

    it("returns pending work separately and keeps activity when a balance cannot be read", () =>
      inTx(db, async () => {
        const { A, admin, first, publish, read } = await setup();
        await publish("balance_and_activity");
        await db.query(
          "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT forced_failure CHECK(false) NOT VALID",
        );

        const staged = await kit.stage(A, admin, {
          lines: [{ amount: 1234, missionary: first.worker }],
        });

        await kit.approve(staged);
        await flush();
        await expect(read()).resolves.toMatchObject({
          answer: {
            accounts: [
              {
                balance: { amountMinor: "0", pendingCount: "1" },
                activity: [],
              },
            ],
          },
        });
        await role(db, null);
        await db.query(`CREATE OR REPLACE FUNCTION private.field_account_live_balance(p_tenant_id uuid,p_field_account_id uuid)
     RETURNS TABLE (amount_minor numeric,pending_count bigint) LANGUAGE sql STABLE SET search_path='' AS $$
     SELECT NULL::numeric, NULL::bigint WHERE FALSE $$`);
        await expect(read()).resolves.toMatchObject({
          answer: { accounts: [{ balance: null, activity: [] }] },
        });
      }));

    it("keeps counting gifts and refunds while the view is off, and shows them all once it is on again", () =>
      inTx(db, async () => {
        const { A, admin, first, second, publish, read } = await setup();
        await publish("balance_and_activity");

        const give = async (amount: number) => {
          await role(db, null);

          const staged = await kit.stage(A, admin, {
            lines: [{ amount, missionary: first.worker }],
          });

          await kit.approve(staged);
          await flush();

          return staged;
        };

        await give(1000);
        await expect(read()).resolves.toMatchObject({
          answer: {
            accounts: [
              {
                balance: { amountMinor: "1000" },
                activity: [{ kind: "gift" }],
              },
            ],
          },
        });

        await role(db, null);
        await publish("hidden", 1);
        const later = await give(2500);
        await kit.event(later, "refund", "succeeded", 500);
        await flush();

        for (const viewer of [first, second]) {
          await expect(linkOf(db, viewer)).resolves.toEqual({
            outcome: "not_found",
          });
          await expect(read(viewer)).resolves.toEqual(NOTHING);
        }

        await role(db, null);
        await publish("balance_and_activity", 2);

        for (const viewer of [first, second]) {
          await expect(read(viewer)).resolves.toMatchObject({
            answer: {
              accounts: [
                {
                  balance: { amountMinor: "3000", pendingCount: "0" },
                  activity: [
                    { kind: "gift_reversal", amountMinor: "-500" },
                    { kind: "gift", amountMinor: "2500" },
                    { kind: "gift", amountMinor: "1000" },
                  ],
                },
              ],
            },
          });
        }
      }));

    it("shows a late refund of a gift from before the start only as pending beside a published balance", () =>
      inTx(db, async () => {
        const { A, admin, first, second, x, publish, read } = await setup();

        const startAt = (instant: string) =>
          db.query(`CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
      p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
      OUT started_at timestamptz, OUT cutover_zone text)
      RETURNS record LANGUAGE sql STABLE SET search_path='' AS $$
      SELECT ${instant}::timestamptz, 'UTC'::text $$`);

        await startAt("NULL");

        const staged = await kit.stage(A, admin, {
          lines: [{ amount: 10_000, missionary: first.worker }],
        });

        const gift = (await kit.approve(staged)).posted_gift_id;
        await flush();

        const { rows } = await db.query(
          "SELECT quote_literal(clock_timestamp()) AS now",
        );

        await startAt(readText(readRow(rows[0]).now));
        await kit.event(staged, "refund", "succeeded", 2500);
        await flush();

        for (const viewer of [first, second]) {
          await expect(read(viewer)).resolves.toEqual(NOTHING);
        }

        await role(db, null);
        await publish("activity_only");
        const activity = await read();
        expect(activity).toMatchObject({
          answer: { accounts: [{ status: "published", activity: [] }] },
        });
        expect(JSON.stringify(activity)).not.toMatch(/balance|pending|total/iu);
        await role(db, null);
        await publish("balance_and_activity", 1);

        for (const viewer of [first, second]) {
          await role(db, null);

          const raw = await callFieldAccounts(
            db,
            viewer,
            "read_own_support_accounts",
            { p_tenant_id: A.tenant },
          );

          expect(raw.data).toMatchObject({
            accounts: [
              {
                status: "published",
                balance: { amountMinor: "0", pendingCount: "1" },
                activity: [],
              },
            ],
          });

          const told = JSON.stringify(raw.data);
          expect(told).not.toMatch(
            /refund|reversal|opening|2500|10000|7500|reason/iu,
          );

          for (const hidden of [
            gift,
            staged.giver.id,
            staged.giver.last,
            first.worker,
            x,
          ]) {
            expect(told).not.toContain(hidden);
          }
        }
      }));

    it("uses the same guarded read and write behind private HTTP responses", () =>
      inTx(db, async () => {
        const { A, finance, first } = await setup();
        actor = finance;
        requests.select(fieldAccountCallerOf(finance, "finance"));

        const get = async () =>
          await GET(new NextRequest(url, { headers: requests.headers() }));

        const initial = await get();
        expect(initial.headers.get("cache-control")).toBe("private, no-store");
        await expect(initial.json()).resolves.toMatchObject({
          legalEntities: [{ id: A.entity, version: 0, profile: null }],
        });

        const post = () =>
          POST(
            new NextRequest(url, {
              method: "POST",
              headers: {
                ...requests.headers(),
                "content-type": "application/json",
              },
              body: JSON.stringify({
                legalEntityId: A.entity,
                commandId: randomUUID(),
                profile: "balance_and_activity",
                expectedVersion: 0,
              }),
            }),
          );

        const saved = await post();
        expect(saved.headers.get("cache-control")).toBe("private, no-store");
        await expect(saved.json()).resolves.toMatchObject({
          outcome: "applied",
        });
        expect((await post()).status).toBe(409);
        actor = first;
        requests.select({
          ...fieldAccountCallerOf(first, "finance"),
          role: "missionary",
          staffRole: null,
        });
        const sessions = scopedClient.mock.calls.length;
        expect((await get()).status).toBe(403);
        expect((await post()).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);

        const link = await ownSupport(
          new NextRequest(
            "https://missionary.example.test/api/missionary/support",
            {
              headers: {
                ...requests.headers(),
                "x-asym-support-view": "entry",
              },
            },
          ),
        );

        expect(link.headers.get("cache-control")).toBe("private, no-store");
        await expect(link.json()).resolves.toEqual({ state: "offered" });

        const own = await ownSupport(
          new NextRequest(
            "https://missionary.example.test/api/missionary/support",
            { headers: requests.headers() },
          ),
        );

        expect(own.headers.get("cache-control")).toBe("private, no-store");
        await expect(own.json()).resolves.toMatchObject({
          state: "found",
          accounts: [{ status: "published", balance: { amountMinor: "0" } }],
        });
      }));
  },
);
