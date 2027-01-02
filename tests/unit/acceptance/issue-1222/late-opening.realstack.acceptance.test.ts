import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  GET,
  POST,
} from "../../../../packages/api/src/field-accounts/opening-corrections";
import { jsonObjectSchema } from "../../../../packages/database/types/json";

import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  append,
  openAccount,
  covered,
  onAccount,
  onControl,
} from "../issue-1140/occurrences-harness";
import { givingKit } from "../issue-3702/openings-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { effectsKit } from "../issue-1041/accounting-effects-harness";
import {
  chargeOf,
  disputedInParts,
  giftOn,
  movedTo,
  processorFor,
  refunded,
  refundFailed,
  refundOf,
} from "../issue-1148/support-cycle-gifts";
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import { firstLine } from "../issue-1144/cutover-gifts-harness";
import { committed, source } from "../issue-1144/support-sources-harness";
import {
  balances,
  change,
  closedRows,
  cyclesFor,
  flush,
  itemRows,
  settleAgain,
  settlementOf,
  supportAccount,
} from "../issue-1148/support-cycle-harness";
import { denied, migration } from "../issue-1217/records-harness";
import {
  changedFunction,
  colleague,
  otherPolicy,
  link,
  linkWithoutAccount,
  moved,
  movedWithoutMoney,
  posted,
  recorded,
  scope,
  serviceFor,
  shadowOrg,
  stopLink,
  withAccounts,
  ZONE,
} from "../issue-1219/opening-shadow-harness";
import type { OwnScope, ShadowOrg } from "../issue-1219/opening-shadow-harness";
import { reviewed, sampleSchedules } from "../issue-1221/start-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  staff,
  role,
} from "../issue-2681/wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const db = new Client({ connectionString: ADMIN_URL });

async function start(org: OwnScope) {
  await sampleSchedules(db);
  const { opening, command } = await reviewed(db, org);

  const result = await serviceFor(db, org.finance).startFieldAccounts(command);
  expect(result).toMatchObject({ outcome: "applied" });
  await flush(db);

  return opening;
}

async function lateGift(org: ShadowOrg) {
  const { gift, lines } = await posted(
    db,
    org,
    [{ amount: 7319, fund: org.water }],
    { on: "2026-02-25" },
  );

  await flush(db);

  return { gift, line: readText(lines[0]) };
}

async function review(org: OwnScope) {
  const result = await serviceFor(db, org.finance).readOpeningCorrections(
    scope(org),
  );

  if (result.outcome !== "found" || !result.items[0]?.reviewedSha256) {
    throw new Error(`No proved correction: ${JSON.stringify(result)}`);
  }

  const { giftId, reviewedSha256 } = result.items[0];

  return { ...scope(org), giftId, reviewedSha256, commandId: randomUUID() };
}

async function lateProviderGift(amounts: readonly number[]) {
  const org = await withAccounts(
    db,
    await effectsKit(db).books({ ready: false, confirmed: false }),
  );

  await start(org);
  const service = serviceFor(db, org.finance);

  const gift = await giftOn(
    db,
    org,
    "2026-02-25",
    amounts.map((amount) => ({ amount, fund: org.water })),
  );

  await flush(db);

  return { org, gift, service };
}

describe.skipIf(!ADMIN_URL)(
  "Late predecessor facts through FieldAccountOperationsService",
  () => {
    const BASE =
      "https://admin.example.test/api/admin/field-accounts/opening-corrections";

    let signedIn: FieldAccountCaller | null = null;
    let broken: string | null = null;

    const requests = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a person first");
      }

      const who = signedIn;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) =>
          broken
            ? { data: null, error: { code: broken, message: "broken" } }
            : await callFieldAccounts(db, who, name, args),
      );
    });

    const signIn = (
      who: FieldAccountCaller,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      broken = null;
      requests.select(fieldAccountCallerOf(who, kind));
    };

    const read = async (query: string) =>
      await GET(
        new NextRequest(`${BASE}?${query}`, { headers: requests.headers() }),
      );

    const send = (address: string, body: JsonObject) =>
      new NextRequest(address, {
        method: "POST",
        headers: { ...requests.headers(), "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const write = async (body: JsonObject, query = "") =>
      await POST(send(`${BASE}${query}`, body));

    const answered = async (response: Response): Promise<JsonObject> => {
      expect(response.headers.get("cache-control")).toBe("private, no-store");

      const { requestId, ...body } = jsonObjectSchema.parse(
        await response.json(),
      );

      expect(requestId).toBeTypeOf(response.ok ? "undefined" : "string");

      return { status: response.status, ...body };
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("uses the private, uncached Finance route for review, retry and reproof", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const query = new URLSearchParams(scope(org)).toString();
        signIn(org.finance);
        await expect(answered(await read(query))).resolves.toMatchObject({
          status: 404,
        });
        await start(org);
        await lateGift(org);
        const command = await review(org);
        await expect(answered(await read(query))).resolves.toMatchObject({
          status: 200,
          items: [{ reviewedSha256: command.reviewedSha256 }],
        });
        await expect(
          answered(await read(`${query}&currency=usd`)),
        ).resolves.toMatchObject({ status: 404 });
        await expect(
          answered(await write({ ...command, amountMinor: "8000" })),
        ).resolves.toMatchObject({ status: 400 });
        await expect(
          answered(await write({ ...command, reviewedSha256: "f".repeat(64) })),
        ).resolves.toMatchObject({ status: 409, code: "stale" });
        await expect(answered(await write(command))).resolves.toMatchObject({
          status: 200,
          outcome: "applied",
        });
        broken = "08006";
        await expect(answered(await write(command))).resolves.toMatchObject({
          status: 503,
        });
        signIn(org.finance);
        await expect(answered(await write(command))).resolves.toMatchObject({
          status: 200,
          outcome: "exact_replay",
        });
        await role(db, null);
        signIn(await staff(db, org, "development"), "development");
        expect((await read(query)).status).toBe(403);
        expect((await write(command)).status).toBe(403);
      }));

    it("preserves the first close and counts an earlier gift once in the next close", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);

        const opening = await start(org);

        const cycles = cyclesFor(db, org);
        await cycles.closeNext();

        const closed = await closedRows(db, org.tenant);

        const { gift } = await lateGift(org);

        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "0",
        });

        const service = serviceFor(db, org.finance);

        const command = await review(org);

        expect(command.giftId).toBe(gift);

        const receipt = await service.correctOpening(command);

        expect(receipt).toMatchObject({ outcome: "applied", version: 1 });

        await expect(service.correctOpening(command)).resolves.toEqual({
          ...receipt,
          outcome: "exact_replay",
        });

        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "7319",
        });

        await expect(closedRows(db, org.tenant)).resolves.toEqual(closed);
        await cycles.closeNext();

        await expect(itemRows(db, org.tenant)).resolves.toEqual([
          {
            number: 2,
            position: 1,
            timing: "late",
            kind: "gift",
            day: "2026-02-25",
          },
        ]);

        const { rows } = await db.query(
          `SELECT c.manifest_id, c.previous_sha256, p.position_minor::text AS original,
      (SELECT count(*)::int FROM private.field_account_gift_work WHERE tenant_id=$1) AS waiting,
      (SELECT count(*)::int FROM public.audit_logs WHERE tenant_id=$1 AND action='field_account_opening_corrected') AS audits
      FROM private.field_account_opening_successors AS c
      JOIN private.field_account_opening_manifest_positions AS p USING(tenant_id,manifest_id)
      WHERE c.tenant_id=$1 AND p.field_account_id=$2`,
          [org.tenant, org.y],
        );

        expect(readRow(rows[0])).toEqual({
          manifest_id: opening.manifestId,
          previous_sha256: opening.manifestSha256,
          original: "0",
          waiting: 0,
          audits: 1,
        });
      }));

    it("hides the queue before start and checks the person, live assignment, entity and currency even on retries", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const service = serviceFor(db, org.finance);
        await expect(
          service.readOpeningCorrections(scope(org)),
        ).resolves.toEqual(denied);
        await start(org);
        await lateGift(org);
        const command = await review(org);
        await role(db, null);
        const separate = serviceFor(db, await colleague(db, org));
        const other = serviceFor(db, await staff(db, org, "development"));
        await expect(other.readOpeningCorrections(scope(org))).resolves.toEqual(
          denied,
        );
        await expect(other.correctOpening(command)).resolves.toEqual(denied);

        for (const wrong of [
          { currency: "eur" },
          { legalEntityId: randomUUID() },
        ]) {
          await expect(
            service.readOpeningCorrections({ ...scope(org), ...wrong }),
          ).resolves.toEqual(denied);
          await expect(
            service.correctOpening({ ...command, ...wrong }),
          ).resolves.toEqual(denied);
        }

        await expect(
          service.correctOpening({ ...command, accountId: org.x }),
        ).resolves.toEqual({ outcome: "invalid" });
        await expect(separate.correctOpening(command)).resolves.toEqual({
          outcome: "stale",
        });
        await expect(service.correctOpening(command)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(separate.correctOpening(command)).resolves.toEqual(denied);
        await expect(
          service.correctOpening({
            ...command,
            reviewedSha256: "a".repeat(64),
          }),
        ).resolves.toEqual({ outcome: "semantic_conflict" });
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active=false, revoked_at=now() WHERE id=$1",
          [org.finance.assignment],
        );
        await expect(
          service.readOpeningCorrections(scope(org)),
        ).resolves.toEqual(denied);
        await expect(service.correctOpening(command)).resolves.toEqual(denied);
      }));

    it("rejects stale review after a refund and appends both facts together, preserving evidence against rollback", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);
        const gift = await lateGift(org);
        const command = await review(org);
        const service = serviceFor(db, org.finance);
        await role(db, null);
        await change(db, org, gift, -1200, "2026-03-15", "refund_reversal");
        await flush(db);
        await expect(service.correctOpening(command)).resolves.toEqual({
          outcome: "stale",
        });
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "0",
        });
        await expect(
          service.readOpeningCorrections(scope(org)),
        ).resolves.toMatchObject({
          version: 0,
          items: [
            { changes: [{ amountMinor: "7319" }, { amountMinor: "-1200" }] },
          ],
        });
        await expect(
          service.correctOpening(await review(org)),
        ).resolves.toMatchObject({ outcome: "applied", version: 1 });
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "6119",
        });
        await role(db, null);

        for (const table of [
          "field_account_opening_successors",
          "field_account_opening_corrections",
        ]) {
          for (const statement of [
            `UPDATE private.${table} SET tenant_id=tenant_id`,
            `DELETE FROM private.${table}`,
            `TRUNCATE private.${table} CASCADE`,
          ]) {
            await expect(attempt(db, statement)).resolves.toMatchObject({
              ok: false,
            });
          }
        }

        await expect(
          attempt(
            db,
            migration(
              "rollback_",
              "20270357366931_al1222_opening_corrections.sql",
            ),
          ),
        ).resolves.toMatchObject({ ok: false, code: "23514" });
      }));

    async function count(org: OwnScope) {
      const command = await review(org);
      await expect(
        serviceFor(db, org.finance).correctOpening(command),
      ).resolves.toMatchObject({ outcome: "applied" });
      await flush(db);
    }

    async function settledBalances(org: OwnScope) {
      await expect(
        serviceFor(db, org.finance).readOpeningCorrections(scope(org)),
      ).resolves.toMatchObject({ items: [] });

      return await balances(db, org.tenant);
    }

    async function transfer(
      org: ShadowOrg,
      gift: string,
      line: string,
      from: string,
      to: string,
      amount: number,
      day: string,
      revision = 1,
    ) {
      await role(db, null);
      await db.query(
        `WITH move AS (
        INSERT INTO public.posted_gift_successors (tenant_id,posted_gift_id,revision,command_id,command_digest,action,posted_gift_line_id,previous_fund_id,fund_id,reason,actor_user_id,actor_assignment_id,created_at)
        VALUES ($1,$2,$8,gen_random_uuid(),decode(repeat('01',32),'hex'),'fund_correction',$3,$4,$5,'Changed designation',$6,$7,$9) RETURNING *)
        INSERT INTO public.posted_gift_entries (tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key,created_at,effective_at)
        SELECT m.tenant_id,m.posted_gift_id,m.posted_gift_line_id,$10,'usd','correction_delta',e.amount,m.id::text||e.suffix,m.created_at,m.created_at FROM move m CROSS JOIN (VALUES (-$11::int,':from'),($11::int,':to')) e(amount,suffix)`,
        [
          org.tenant,
          gift,
          line,
          from,
          to,
          org.finance.user,
          org.finance.assignment,
          revision,
          day.includes("T") ? day : `${day}T15:00:00Z`,
          org.entity,
          amount,
        ],
      );
      await flush(db);
    }

    it("counts the supported part of a late split and records why the other part stayed out", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);
        await posted(
          db,
          org,
          [
            { amount: 10_000, fund: org.water },
            { amount: 5000, fund: org.loose },
          ],
          { on: "2026-02-26" },
        );
        await flush(db);
        await count(org);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.y]: "10000",
          [org.x]: "0",
        });
        await role(db, null);

        const result = await db.query(
          "SELECT content::jsonb->'excluded' AS excluded FROM private.field_account_opening_successors WHERE tenant_id=$1",
          [org.tenant],
        );

        expect(readRow(result.rows[0]).excluded).toMatchObject([
          { reason: "not_linked", amountMinor: "5000" },
        ]);
        await cyclesFor(db, org).closeNext();
      }));

    it("removes a counted late share immediately when it leaves support, even after a refund", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);
        const g = await lateGift(org);
        await count(org);
        await transfer(
          org,
          g.gift,
          g.line,
          org.water,
          org.loose,
          7319,
          "2026-03-16",
        );
        await expect(settledBalances(org)).resolves.toEqual({
          [org.y]: "0",
          [org.x]: "0",
        });
        await role(db, null);
        await change(db, org, g, -7319, "2026-03-17", "refund_reversal");
        await flush(db);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.y]: "0",
          [org.x]: "0",
        });
        await cyclesFor(db, org).closeNext();
      }));

    it.each([
      ["2026-02-20", "2026-03-16", 1],
      ["2026-02-10", "2026-04-20", 2],
    ] as const)(
      "counts an excluded gift of %s only on arrival on %s",
      (on, day, number) =>
        inTx(db, async () => {
          const org = await shadowOrg(db);

          const g = await posted(db, org, [{ amount: 5000, fund: org.loose }], {
            on,
            at: `${on}T15:00:00Z`,
          });

          await flush(db);
          await start(org);
          const cycles = cyclesFor(db, org);

          if (number === 2) {
            await cycles.closeNext();
          }

          const closed = await closedRows(db, org.tenant);
          const line = readText(g.lines[0]);
          await transfer(org, g.gift, line, org.loose, org.water, 5000, day);
          await count(org);
          await expect(settledBalances(org)).resolves.toEqual({
            [org.y]: "5000",
            [org.x]: "0",
          });
          await expect(closedRows(db, org.tenant)).resolves.toEqual(closed);
          await cycles.closeNext();
          await expect(itemRows(db, org.tenant)).resolves.toMatchObject([
            { number, kind: "gift_moved", day },
          ]);
          await role(db, null);
          await db.query("SAVEPOINT on_water");
          await change(
            db,
            org,
            { gift: g.gift, line },
            -5000,
            "2026-04-22",
            "refund_reversal",
          );
          await flush(db);
          await expect(settledBalances(org)).resolves.toEqual({
            [org.y]: "0",
            [org.x]: "0",
          });
          await role(db, null);
          await db.query("ROLLBACK TO on_water");
          await transfer(
            org,
            g.gift,
            line,
            org.water,
            org.loose,
            5000,
            "2026-04-21",
            2,
          );
          await expect(settledBalances(org)).resolves.toEqual({
            [org.y]: "0",
            [org.x]: "0",
          });
          await role(db, null);
          await change(
            db,
            org,
            { gift: g.gift, line },
            -5000,
            "2026-04-22",
            "refund_reversal",
          );
          await flush(db);
          await expect(settledBalances(org)).resolves.toEqual({
            [org.y]: "0",
            [org.x]: "0",
          });
        }),
    );

    it("keeps late general gifts and excluded refunds off the review page", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);

        const g = await posted(db, org, [{ amount: 5000, fund: org.loose }], {
          on: "2026-02-20",
          at: "2026-02-20T15:00:00Z",
        });

        await flush(db);
        await start(org);
        await posted(db, org, [{ amount: 20_000, fund: org.loose }], {
          on: "2026-02-25",
        });
        await change(
          db,
          org,
          { gift: g.gift, line: readText(g.lines[0]) },
          -1234,
          "2026-03-22",
          "refund_reversal",
        );
        await flush(db);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.y]: "0",
          [org.x]: "0",
        });
      }));

    it.each([true, false])(
      "uses a first link before the count with fee cover %s",
      (fee) =>
        inTx(db, async () => {
          const org = await shadowOrg(db);
          await start(org);
          await posted(
            db,
            org,
            [
              { amount: 1000, fund: org.water },
              { amount: 3000, fund: org.loose },
              ...(fee ? [{ amount: 135, fund: org.fee, fee: true }] : []),
            ],
            { on: "2026-02-26" },
          );
          await flush(db);
          const old = await review(org);
          await link(db, org, org.x, source("fund", org.loose));
          await flush(db);
          await expect(
            serviceFor(db, org.finance).correctOpening(old),
          ).resolves.toMatchObject({ outcome: "stale" });
          await count(org);
          await expect(settledBalances(org)).resolves.toEqual({
            [org.y]: "1000",
            [org.x]: "3000",
          });
        }),
    );

    it("counts two of three shares and ignores a refund of only the general share", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);

        const g = await posted(
          db,
          org,
          [
            { amount: 1000, fund: org.water },
            { amount: 3000, fund: org.loose },
            { amount: 4000, missionary: org.worker },
          ],
          { on: "2026-02-26" },
        );

        await flush(db);
        await count(org);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.y]: "1000",
          [org.x]: "4000",
        });
        await role(db, null);
        await change(
          db,
          org,
          { gift: g.gift, line: readText(g.lines[1]) },
          -3000,
          "2026-03-22",
          "refund_reversal",
        );
        await flush(db);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.y]: "1000",
          [org.x]: "4000",
        });
        await cyclesFor(db, org).closeNext();
      }));

    it("takes the supported share out immediately on a whole dispute", () =>
      inTx(db, async () => {
        const org = await withAccounts(
          db,
          await effectsKit(db).books({ ready: false, confirmed: false }),
        );

        await start(org);

        const gift = await giftOn(db, org, "2026-02-25", [
          { amount: 8000, fund: org.water },
          { amount: 4000, fund: org.loose },
        ]);

        await flush(db);
        await count(org);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.y]: "8000",
          [org.x]: "0",
        });
        await role(db, null);
        await givingKit(db).dispute(org, gift.stage, {
          status: "lost",
          cents: 12_000,
          at: "2026-03-20T15:00:00Z",
          created: "2026-03-20T15:00:00Z",
        });
        await flush(db);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.y]: "0",
          [org.x]: "0",
        });
      }));

    it.each([113, 787, 1249])(
      "matches a per-account model after every late designation change, seed %i",
      (seed) =>
        inTx(db, async () => {
          const org = await shadowOrg(db);
          const other = await addFund(db, org, "Other work");
          await link(db, org, org.x, source("fund", other));
          await start(org);
          let state = seed;

          const draw = () => {
            state = (state * 48_271) % 2_147_483_647;

            return state;
          };

          let amount = (draw() % 15_000) + 100;
          let from = org.water;

          const g = await posted(db, org, [{ amount, fund: from }], {
            on: "2026-02-26",
          });

          await flush(db);
          await count(org);
          await expect(settledBalances(org)).resolves.toEqual({
            [org.y]: String(amount),
            [org.x]: "0",
          });

          for (let step = 1; step <= 10; step++) {
            if (step % 4 === 0) {
              const refund = 1 + (draw() % Math.floor(amount / 2));
              await role(db, null);
              await change(
                db,
                org,
                { gift: g.gift, line: readText(g.lines[0]) },
                -refund,
                `2026-03-${10 + step}`,
                "refund_reversal",
                `2026-03-${10 + step}T18:00:00Z`,
              );
              await flush(db);
              amount -= refund;
            }

            await expect(settledBalances(org)).resolves.toEqual({
              [org.y]: String(from === org.water ? amount : 0),
              [org.x]: String(from === other ? amount : 0),
            });

            const previous = from;

            const choices = [org.water, other, org.loose].filter(
              (fund) => fund !== previous,
            );

            const to = readText(
              [other, org.loose, org.water][step - 1] ?? choices[draw() % 2],
            );

            await transfer(
              org,
              g.gift,
              readText(g.lines[0]),
              from,
              to,
              amount,
              `2026-03-${10 + step}`,
              step,
            );

            if (to !== org.loose) {
              await count(org);
            }

            await expect(settledBalances(org)).resolves.toEqual({
              [org.y]: String(to === org.water ? amount : 0),
              [org.x]: String(to === other ? amount : 0),
            });
            from = to;
          }

          await cyclesFor(db, org).closeNext();
        }),
      30_000,
    );

    it("allows a mixed gift and keeps an unexplained overlap visible", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);

        const missing = await posted(
          db,
          org,
          [
            { amount: 100, fund: org.water },
            { amount: 200, fund: org.loose },
          ],
          { on: "2026-02-21" },
        );

        await flush(db);
        const extra = await lateGift(org);
        await role(db, null);
        await append(db, org, {
          gift: extra.gift,
          entries: [
            onAccount(org.y, extra.line, 7319),
            onControl(extra.line, -7319),
          ],
          coverage: [covered(extra.line)],
        });
        await flush(db);
        const safe = await lateGift(org);
        const service = serviceFor(db, org.finance);
        const result = await service.readOpeningCorrections(scope(org));

        if (result.outcome !== "found") {
          throw new Error("Missing review");
        }

        expect(result.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              giftId: missing.gift,
              cause: null,
            }),
            expect.objectContaining({
              giftId: extra.gift,
              cause: "overlap",
              changes: [],
              reviewedSha256: null,
            }),
          ]),
        );

        const reviewedSha256 = result.items.find(
          (item) => item.giftId === safe.gift,
        )?.reviewedSha256;

        await expect(
          service.correctOpening({
            ...scope(org),
            giftId: safe.gift,
            reviewedSha256: reviewedSha256 ?? null,
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "14638",
        });
      }));

    it.each(["open", "closed", "later"])(
      "a first link after a departure counts the arrival on the move day, %s",
      (scenario) =>
        inTx(db, async () => {
          const org = await shadowOrg(db);
          await start(org);
          const g = await lateGift(org);
          await count(org);
          await transfer(
            org,
            g.gift,
            g.line,
            org.water,
            org.loose,
            7319,
            "2026-03-16",
          );

          if (scenario !== "open") {
            await cyclesFor(db, org).closeNext();
          }

          const account =
            scenario === "later"
              ? await openAccount(db, org, "New worker", { first: false })
              : org.x;

          await link(db, org, account, source("fund", org.loose));
          await flush(db);
          const service = serviceFor(db, org.finance);
          await expect(
            service.readOpeningCorrections(scope(org)),
          ).resolves.toMatchObject({
            items: [{ changes: [{ amountMinor: "7319", day: "2026-03-16" }] }],
          });
          await expect(cyclesFor(db, org).review()).resolves.toMatchObject({
            holds: [{ code: "gift_before_start" }],
          });
          await count(org);
          await expect(settledBalances(org)).resolves.toEqual({
            [org.x]: "0",
            [account]: "7319",
            [org.y]: "0",
          });
          await change(db, org, g, -7319, "2026-03-17", "refund_reversal");
          await flush(db);
          await expect(settledBalances(org)).resolves.toEqual({
            [org.x]: "0",
            [account]: "0",
            [org.y]: "0",
          });
          await cyclesFor(db, org).closeNext();
        }),
    );

    it.each(["before", "after", "moved"])(
      "leaves the original outside on a first link, refund or move %s",
      (order) =>
        inTx(db, async () => {
          const org = await shadowOrg(db);

          const g = await posted(db, org, [{ amount: 5000, fund: org.loose }], {
            on: "2026-02-10",
            at: "2026-02-10T15:00:00Z",
          });

          const line = readText(g.lines[0]);
          await flush(db);
          await start(org);

          const connect = async () => {
            await link(db, org, org.x, source("fund", org.loose));
            await flush(db);
          };

          if (order === "before") {
            await connect();
          }

          if (order !== "moved") {
            await change(
              db,
              org,
              { gift: g.gift, line },
              -1000,
              "2026-03-10",
              "refund_reversal",
              "2026-03-10T15:00:00Z",
            );
            await flush(db);

            if (order === "after") {
              await connect();
            }
          }

          await expect(settledBalances(org)).resolves.toEqual({
            [org.x]: "0",
            [org.y]: "0",
          });
          await expect(cyclesFor(db, org).review()).resolves.toMatchObject({
            holds: [],
          });
          const amount = order === "moved" ? 5000 : 4000;
          await transfer(
            org,
            g.gift,
            line,
            org.loose,
            org.water,
            amount,
            "2026-03-16",
          );
          await expect(
            serviceFor(db, org.finance).readOpeningCorrections(scope(org)),
          ).resolves.toMatchObject({
            items: [
              { changes: [{ amountMinor: String(amount), day: "2026-03-16" }] },
            ],
          });
          await count(org);

          if (order === "moved") {
            await connect();
          }

          await expect(settledBalances(org)).resolves.toEqual({
            [org.x]: "0",
            [org.y]: String(amount),
          });
          await expect(cyclesFor(db, org).review()).resolves.toMatchObject({
            holds: [],
          });
          await transfer(
            org,
            g.gift,
            line,
            org.water,
            org.loose,
            amount,
            "2026-03-18",
            2,
          );
          await count(org);
          await expect(settledBalances(org)).resolves.toEqual({
            [org.x]: String(amount),
            [org.y]: "0",
          });
          await cyclesFor(db, org).closeNext();
        }),
    );

    it("leaves only the unlinked worker share waiting and removes a departure immediately", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const own = await addFund(db, org, "Nia's work");
        const worker = await addMissionary(db, org, "Nia");
        await role(db, null);
        await db.query(
          "UPDATE public.funds SET missionary_id=$2,fund_kind='missionary' WHERE id=$1",
          [own, worker],
        );
        await start(org);

        const g = await posted(
          db,
          org,
          [
            { amount: 10_000, fund: org.water },
            { amount: 5000, fund: own },
          ],
          { on: "2026-02-25" },
        );

        await flush(db);
        await count(org);
        await expect(balances(db, org.tenant)).resolves.toMatchObject({
          [org.y]: "10000",
        });
        const service = serviceFor(db, org.finance);
        await expect(
          service.readOpeningCorrections(scope(org)),
        ).resolves.toMatchObject({
          items: [{ cause: "missing_link", reviewedSha256: null }],
        });
        await expect(cyclesFor(db, org).review()).resolves.toMatchObject({
          holds: [],
        });
        await transfer(
          org,
          g.gift,
          readText(g.lines[0]),
          org.water,
          own,
          10_000,
          "2026-03-16",
        );
        await expect(balances(db, org.tenant)).resolves.toMatchObject({
          [org.y]: "0",
        });
        await link(db, org, org.x, source("fund", own));
        await flush(db);
        await expect(cyclesFor(db, org).review()).resolves.toMatchObject({
          holds: [{ code: "gift_before_start" }],
        });
        await count(org);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.x]: "15000",
          [org.y]: "0",
        });
        await cyclesFor(db, org).closeNext();
      }));

    it("counts the arrival and departure of a newly linked original together", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);

        const g = await posted(
          db,
          org,
          [
            { amount: 10_000, fund: org.water },
            { amount: 5000, fund: org.loose },
          ],
          { on: "2026-02-25" },
        );

        await flush(db);
        await count(org);
        await transfer(
          org,
          g.gift,
          readText(g.lines[1]),
          org.loose,
          org.water,
          5000,
          "2026-03-16",
        );
        await count(org);
        await link(db, org, org.x, source("fund", org.loose));
        await flush(db);
        await expect(
          serviceFor(db, org.finance).readOpeningCorrections(scope(org)),
        ).resolves.toMatchObject({
          items: [
            {
              changes: [
                { day: "2026-02-25", amountMinor: "5000" },
                { day: "2026-03-16", amountMinor: "-5000" },
              ],
            },
          ],
        });
        await count(org);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "15000",
        });
        await cyclesFor(db, org).closeNext();
      }));

    it("leaves a share already moved between general Funds before opening outside until its next move", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const second = await addFund(db, org, "Other general work");

        const gift = await posted(
          db,
          org,
          [{ amount: 5000, fund: org.loose }],
          { on: "2026-02-10", at: "2026-02-10T16:00:00Z" },
        );

        const line = readText(gift.lines[0]);
        await transfer(
          org,
          gift.gift,
          line,
          org.loose,
          second,
          5000,
          "2026-02-15",
        );
        await start(org);
        await link(db, org, org.x, source("fund", second));
        await flush(db);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "0",
        });
        await transfer(
          org,
          gift.gift,
          line,
          second,
          org.water,
          5000,
          "2026-03-16",
          2,
        );
        await count(org);
        await stopLink(db, org, source("fund", second, 1));
        await flush(db);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "5000",
        });
        await cyclesFor(db, org).closeNext();
      }));

    it("keeps an unmoved original outside when its Fund first links after start", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);

        await posted(db, org, [{ amount: 700, fund: org.loose }], {
          on: "2026-02-23",
          at: "2026-02-23T15:00:00Z",
        });

        await flush(db);
        await start(org);
        await link(db, org, org.y, source("fund", org.loose));
        await flush(db);
        await expect(
          serviceFor(db, org.finance).readOpeningCorrections(scope(org)),
        ).resolves.toMatchObject({
          version: 0,
          items: [],
        });
      }));

    it.each(["same request", "another request", "refund"] as const)(
      "serializes a correction racing %s",
      async (race) => {
        await withTwoSessions(db, async ({ org: base, s1, s2, pid }) => {
          const { org, gift, command } = await committed(db, async () => {
            const own = await withAccounts(db, base);
            await start(own);
            const late = await lateGift(own);
            const proposal = await review(own);
            await role(db, null);
            await flush(db);
            await db.query(`
            ALTER TABLE private.field_records_schedules DISABLE TRIGGER field_records_schedules_no_mutate;
            DELETE FROM private.field_records_schedules WHERE xmin = pg_current_xact_id()::text::xid;
            ALTER TABLE private.field_records_schedules ENABLE ALWAYS TRIGGER field_records_schedules_no_mutate;`);

            return { org: own, gift: late, command: proposal };
          });

          const first = await serviceFor(s1, org.finance).correctOpening(
            command,
          );

          expect(first).toMatchObject({ outcome: "applied", version: 1 });

          const second =
            race === "refund"
              ? change(
                  s2,
                  org,
                  gift,
                  -1200,
                  "2026-03-15",
                  "refund_reversal",
                ).then(async () => await flush(s2))
              : serviceFor(s2, org.finance).correctOpening(
                  race === "same request"
                    ? command
                    : { ...command, commandId: randomUUID() },
                );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await s1.query("COMMIT");
          const result = await second;

          const expected = {
            "same request": { ...first, outcome: "exact_replay" },
            "another request": { outcome: "stale" },
            refund: undefined,
          };

          expect(result).toEqual(expected[race]);

          await s2.query("COMMIT");
          await expect(balances(db, org.tenant)).resolves.toEqual({
            [org.x]: "0",
            [org.y]: race === "refund" ? "6119" : "7319",
          });
          await expect(
            committed(db, () =>
              serviceFor(db, org.finance).correctOpening(command),
            ),
          ).resolves.toEqual({ ...first, outcome: "exact_replay" });
        });
      },
    );

    it("refuses a review when the assessment policy has changed since the read", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);
        await lateGift(org);
        const command = await review(org);
        await otherPolicy(db, org);
        await expect(
          serviceFor(db, org.finance).correctOpening(command),
        ).resolves.toEqual({ outcome: "stale" });
      }));

    it("keeps a later dispute loss on its own day in the opening correction", () =>
      inTx(db, async () => {
        const org = await withAccounts(
          db,
          await effectsKit(db).books({ ready: false, confirmed: false }),
        );

        const opening = await start(org);

        const gift = await giftOn(db, org, "2026-02-25", [
          { amount: 10_000, fund: org.water },
        ]);

        const { dispute, loseMore } = await disputedInParts(db, org, gift);
        await flush(db);
        await loseMore();
        await flush(db);
        await flush(db);

        const { rows } = await db.query(
          `SELECT fact ->> 'day' AS day, fact ->> 'amountMinor' AS amount,
                  jsonb_typeof(fact -> 'evidence') = 'object' AS proved
             FROM jsonb_array_elements(private.field_account_correction_proof(
               $1,$2,$3,$5) -> 'facts') AS fact
            WHERE split_part(fact ->> 'providerSource', '/', 1) = $4
            ORDER BY day`,
          [org.tenant, gift.gift, opening.manifestId, dispute, ZONE],
        );

        expect(rows).toEqual([
          { day: "2026-11-14", amount: "-6000", proved: true },
          { day: "2026-12-10", amount: "-2000", proved: true },
        ]);
      }));

    it("retains the charge and refund independently for a provider gift, once each", () =>
      inTx(db, async () => {
        const books = await effectsKit(db).books({
          ready: false,
          confirmed: false,
        });

        const org = await withAccounts(db, books);
        await start(org);
        const day = "2026-02-25";

        const paid = await giftOn(db, org, day, [
          { amount: 10_000, fund: org.water },
        ]);

        await flush(db);
        const action = await review(org);
        const service = serviceFor(db, org.finance);
        const result = await service.correctOpening(action);
        expect(result).toMatchObject({ outcome: "applied", version: 1 });
        const refundDay = "2026-03-12";
        await role(db, null);
        const refund = await refunded(db, org, paid, 1000, refundDay);
        await flush(db);
        await expect(service.correctOpening(action)).resolves.toEqual({
          ...result,
          outcome: "exact_replay",
        });
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "9000",
        });
        const charge = chargeOf(paid, day, 10_000, 320);
        const debit = refundOf(paid, refund, refundDay, 1000);
        await processorFor(db, org).counts(charge, debit);
        const cycles = cyclesFor(db, org);
        await cycles.closeNext();
        await expect(settlementOf(db, org.tenant)).resolves.toEqual([
          {
            number: 1,
            kind: "gift",
            day,
            settlement: "available",
            component_id: charge.id,
            revision: 1,
          },
          {
            number: 1,
            kind: "gift_reversal",
            day: refundDay,
            settlement: "available",
            component_id: debit.id,
            revision: 1,
          },
        ]);
      }));

    it("applies a distinct refund while an earlier reinstatement awaits fresh Finance review", () =>
      inTx(db, async () => {
        const { org, gift, service } = await lateProviderGift([10_000]);
        const cycles = cyclesFor(db, org);
        await service.correctOpening(await review(org));
        await role(db, null);
        const first = await refunded(db, org, gift, 1000, "2026-03-12");
        await flush(db);
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "9000",
        });
        await cycles.closeNext();
        const closed = await closedRows(db, org.tenant);
        await refundFailed(db, org, gift, 1000, "2026-04-10", first);
        await flush(db);
        const pending = await review(org);
        await role(db, null);
        await refunded(db, org, gift, 2000, "2026-04-12");
        await flush(db);
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "7000",
        });
        await settleAgain(db, org.tenant, gift.gift);
        await expect(service.correctOpening(pending)).resolves.toEqual({
          outcome: "stale",
        });
        await expect(
          service.readOpeningCorrections(scope(org)),
        ).resolves.toMatchObject({
          version: 3,
          items: [
            {
              changes: [
                {
                  kind: "gift_reinstated",
                  day: "2026-04-10",
                  amountMinor: "1000",
                },
              ],
            },
          ],
        });
        const fresh = await review(org);
        const receipt = await service.correctOpening(fresh);
        expect(receipt).toMatchObject({ outcome: "applied", version: 4 });
        await settleAgain(db, org.tenant, gift.gift);
        await expect(service.correctOpening(fresh)).resolves.toEqual({
          ...receipt,
          outcome: "exact_replay",
        });
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "8000",
        });
        await expect(closedRows(db, org.tenant)).resolves.toEqual(closed);
        await cycles.closeNext();
        await expect(itemRows(db, org.tenant)).resolves.toMatchObject([
          { number: 1, kind: "gift", day: "2026-02-25" },
          { number: 1, kind: "gift_reversal", day: "2026-03-12" },
          { number: 2, kind: "gift_reversal", day: "2026-04-12" },
          { number: 2, kind: "gift_reinstated", day: "2026-04-10" },
        ]);
      }));

    it.each([
      {
        amounts: [10_000],
        first: 1000,
        refunds: [10_000],
        counted: "9000",
        version: 2,
        final: "0",
      },
      {
        amounts: [10_000],
        first: 1000,
        refunds: [6000, 4000],
        counted: "3000",
        version: 3,
        final: "0",
      },
      {
        amounts: [10_000],
        first: 10_000,
        refunds: [2000],
        counted: "0",
        version: 2,
        final: "8000",
      },
      {
        amounts: [5000, 5000],
        first: 1,
        refunds: [9999],
        counted: "9999",
        version: 2,
        final: "1",
      },
    ])(
      "keeps every share of refunds $refunds with any reinstatement needed by lines $amounts on one account",
      ({ amounts, first, refunds, counted, version, final }) =>
        inTx(db, async () => {
          const { org, gift, service } = await lateProviderGift(amounts);
          await service.correctOpening(await review(org));
          await role(db, null);
          const failed = await refunded(db, org, gift, first, "2026-03-09");
          await flush(db);
          await refundFailed(db, org, gift, first, "2026-04-10", failed);
          await flush(db);
          const previous = await review(org);
          await role(db, null);

          for (const amount of refunds) {
            await refunded(db, org, gift, amount, "2026-03-17");
          }

          await flush(db);
          await settleAgain(db, org.tenant, gift.gift);
          await expect(balances(db, org.tenant)).resolves.toEqual({
            [org.x]: "0",
            [org.y]: counted,
          });
          await expect(service.correctOpening(previous)).resolves.toEqual({
            outcome: "stale",
          });
          await expect(
            service.readOpeningCorrections(scope(org)),
          ).resolves.toMatchObject({
            version,
            items: [
              {
                changes: [
                  {
                    kind: "gift_reinstated",
                    amountMinor: String(first),
                    day: "2026-04-10",
                  },
                  ...amounts.map(() => ({
                    kind: "gift_reversal",
                    day: "2026-03-17",
                  })),
                ],
              },
            ],
          });
          const cycles = cyclesFor(db, org);
          await expect(cycles.review()).resolves.toMatchObject({
            holds: [{ code: "gift_before_start" }],
          });
          const action = await review(org);
          const result = await service.correctOpening(action);
          expect(result).toMatchObject({
            outcome: "applied",
            version: version + 1,
          });
          await settleAgain(db, org.tenant, gift.gift);
          await expect(service.correctOpening(action)).resolves.toEqual({
            ...result,
            outcome: "exact_replay",
          });
          await expect(balances(db, org.tenant)).resolves.toEqual({
            [org.x]: "0",
            [org.y]: final,
          });
          await expect(
            service.readOpeningCorrections(scope(org)),
          ).resolves.toMatchObject({ version: version + 1, items: [] });
          await cycles.closeNext();
          await cycles.closeNext();
        }),
    );

    it.each([
      { amounts: [10_000], held: 6500, later: 3500, remaining: [2500] },
      {
        amounts: [5000, 5000],
        held: 6001,
        later: 3999,
        remaining: [1001, 1000],
      },
    ])(
      "applies the covered refund of $later after holding every share of $held",
      ({ amounts, held, later, remaining }) =>
        inTx(db, async () => {
          const { org, gift, service } = await lateProviderGift(amounts);
          await service.correctOpening(await review(org));
          await role(db, null);
          const first = await refunded(db, org, gift, 4000, "2026-03-09");
          await flush(db);
          await refundFailed(db, org, gift, 4000, "2026-03-10", first);
          await flush(db);
          await refunded(db, org, gift, held, "2026-03-11");
          await flush(db);
          await expect(balances(db, org.tenant)).resolves.toEqual({
            [org.x]: "0",
            [org.y]: "6000",
          });
          const pending = await review(org);
          await role(db, null);
          await refunded(db, org, gift, later, "2026-03-12");
          await flush(db);
          await expect(balances(db, org.tenant)).resolves.toEqual({
            [org.x]: "0",
            [org.y]: String(6000 - later),
          });
          await settleAgain(db, org.tenant, gift.gift);

          const shares = await db.query(
            `SELECT sum(e.amount_minor)::int AS counted
               FROM private.field_account_entries AS e
               JOIN public.posted_gift_lines AS l
                 ON l.tenant_id = e.tenant_id AND l.id = e.posted_gift_line_id
              WHERE e.tenant_id = $1 AND e.posted_gift_id = $2 AND e.field_account_id = $3
              GROUP BY l.line_number ORDER BY l.line_number`,
            [org.tenant, gift.gift, org.y],
          );

          expect(shares.rows).toEqual(
            remaining.map((counted) => ({ counted })),
          );
          await expect(service.correctOpening(pending)).resolves.toEqual({
            outcome: "stale",
          });
          await expect(
            service.readOpeningCorrections(scope(org)),
          ).resolves.toMatchObject({
            version: 3,
            items: [
              {
                changes: [
                  ...amounts.map(() => ({
                    kind: "gift_reinstated",
                    day: "2026-03-10",
                    amountMinor: String(4000 / amounts.length),
                  })),
                  ...amounts.map(() => ({
                    kind: "gift_reversal",
                    day: "2026-03-11",
                  })),
                ],
              },
            ],
          });
          const action = await review(org);
          const result = await service.correctOpening(action);
          expect(result).toMatchObject({ outcome: "applied", version: 4 });
          await settleAgain(db, org.tenant, gift.gift);
          await expect(service.correctOpening(action)).resolves.toEqual({
            ...result,
            outcome: "exact_replay",
          });
          await expect(balances(db, org.tenant)).resolves.toEqual({
            [org.x]: "0",
            [org.y]: "0",
          });
          await cyclesFor(db, org).closeNext();
          await expect(itemRows(db, org.tenant)).resolves.toMatchObject([
            { kind: "gift", day: "2026-02-25" },
            { kind: "gift_reversal", day: "2026-03-09" },
            { kind: "gift_reversal", day: "2026-03-12" },
            { kind: "gift_reinstated", day: "2026-03-10" },
            { kind: "gift_reversal", day: "2026-03-11" },
          ]);
        }),
    );

    it("gives the corrections read a minute like the opening read", async () => {
      const { rows } = await db.query(
        "SELECT 'statement_timeout=60s' = ANY(proconfig) AS allowed FROM pg_proc WHERE oid='public.read_field_account_opening_corrections(uuid,uuid,text,uuid)'::regprocedure",
      );

      expect(rows).toEqual([{ allowed: true }]);
    });

    it.each([15_000, 3000, -15_000])(
      "keeps one date for a shared Giving refund of %i across a first link",
      (cents) =>
        inTx(db, async () => {
          const org = await withAccounts(
            db,
            await effectsKit(db).books({ ready: false, confirmed: false }),
          );

          await start(org);

          const gift = await giftOn(db, org, "2026-02-25", [
            { amount: 10_000, fund: org.water },
            { amount: 5000, fund: org.loose },
          ]);

          await flush(db);
          await count(org);

          const id = await refunded(
            db,
            org,
            gift,
            Math.abs(cents),
            "2026-03-17",
          );

          await flush(db);

          if (cents < 0) {
            await refundFailed(db, org, gift, -cents, "2026-03-18", id);
            await flush(db);
            await count(org);
          }

          await link(db, org, org.x, source("fund", org.loose));
          await flush(db);
          await role(db, null);
          await db.query("SAVEPOINT provider_day");
          await changedFunction(db, "private.gift_change_happened_at", [
            "SELECT COALESCE(CASE",
            "SELECT interval '2 days' + COALESCE(CASE",
          ]);

          const list = await serviceFor(db, org.finance).readOpeningCorrections(
            scope(org),
          );

          if (list.outcome !== "found") {
            throw new Error("The shared refund was not available for review");
          }

          expect(
            list.items[0]?.changes.find(
              (entry) => entry.kind === "gift_reversal",
            )?.day,
          ).toBe("2026-03-17");
          await db.query("ROLLBACK TO provider_day");
          await count(org);
          await expect(settledBalances(org)).resolves.toEqual({
            [org.y]: String(10_000 - (2 * Math.max(0, cents)) / 3),
            [org.x]: String(5000 - Math.max(0, cents) / 3),
          });

          const { rows } = await db.query(
            "SELECT entry_kind FROM private.field_account_provider_dates WHERE tenant_id=$1 ORDER BY entry_kind",
            [org.tenant],
          );

          expect(rows).toHaveLength(cents < 0 ? 2 : 1);
          await cyclesFor(db, org).closeNext();
        }),
    );

    it("remembers a counted move stamped just before midnight after the work row clears", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);

        const g = await posted(db, org, [{ amount: 5000, fund: org.loose }], {
          on: "2026-02-10",
          at: "2026-02-10T15:00:00Z",
        });

        await flush(db);
        await start(org);
        await transfer(
          org,
          g.gift,
          readText(g.lines[0]),
          org.loose,
          org.water,
          5000,
          "2026-03-01T05:59:58Z",
        );
        await count(org);
        await settleAgain(db, org.tenant, g.gift);
        await link(db, org, org.x, source("fund", org.loose));
        await settleAgain(db, org.tenant, g.gift);
        await flush(db);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "5000",
        });
        await cyclesFor(db, org).closeNext();
      }));

    it("keeps an old move outside when a sibling share is counted and the destination gets a link", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const other = await addFund(db, org, "General work");

        const g = await posted(
          db,
          org,
          [
            { amount: 5000, fund: org.loose },
            { amount: 4500, fund: org.loose },
          ],
          { on: "2026-02-10", at: "2026-02-10T15:00:00Z" },
        );

        await transfer(
          org,
          g.gift,
          readText(g.lines[0]),
          org.loose,
          other,
          5000,
          "2026-02-15",
        );
        await start(org);
        await transfer(
          org,
          g.gift,
          readText(g.lines[1]),
          org.loose,
          org.water,
          4500,
          "2026-03-12",
          2,
        );
        await count(org);
        await link(db, org, org.x, source("fund", other));
        await flush(db);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "4500",
        });
        await cyclesFor(db, org).closeNext();
      }));

    it("refuses a round trip that overdraws a share even when both final balances agree", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const other = await addFund(db, org, "Other work");
        await link(db, org, org.x, source("fund", other));
        await start(org);
        const g = await lateGift(org);
        await count(org);
        await transfer(
          org,
          g.gift,
          g.line,
          org.water,
          other,
          7320,
          "2026-03-12",
        );
        await transfer(
          org,
          g.gift,
          g.line,
          other,
          org.water,
          7320,
          "2026-03-13",
          2,
        );
        await expect(
          serviceFor(db, org.finance).readOpeningCorrections(scope(org)),
        ).resolves.toMatchObject({
          items: [{ cause: "coverage_gap", reviewedSha256: null }],
        });
      }));

    it.each(["x2", "x5", "x7", "x8", "seed203"] as const)(
      "clears waiting count for an old left-out gift after a link and shared refund (%s)",
      (story) =>
        inTx(db, async () => {
          const org = await shadowOrg(db);
          const second = await addFund(db, org, "Second general");

          const g = await posted(
            db,
            org,
            [
              { amount: 4000, fund: org.loose },
              { amount: 1000, fund: second },
            ],
            { on: "2026-02-10", at: "2026-02-10T15:00:00Z" },
          );

          await flush(db);
          await start(org);
          await link(db, org, org.x, source("fund", org.loose));

          if (story !== "x5" && story !== "seed203") {
            await linkWithoutAccount(db, org, source("fund", second));
          }

          const refKey = randomUUID();
          await role(db, null);
          await db.query(
            `INSERT INTO public.posted_gift_entries
               (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
                entry_kind, amount_delta_cents, source_key, created_at, effective_at)
             SELECT $1, $2, s.line, $3, 'usd', 'refund_reversal', s.delta,
                    $4 || '/' || s.line::text, '2026-03-12T15:00:00Z', '2026-03-12T15:00:00Z'
               FROM unnest($5::uuid[], $6::bigint[]) AS s(line, delta)`,
            [org.tenant, g.gift, org.entity, refKey, g.lines, [-4000, -1000]],
          );
          await flush(db);

          if (story === "x7") {
            await role(db, null);
            await db.query(
              `INSERT INTO private.field_accounts
               SELECT (jsonb_populate_record(a, jsonb_build_object(
                 'id', gen_random_uuid(),
                 'support_assignment_id', s.id,
                 'command_id', gen_random_uuid(),
                 'created_at', now()
               ))).*
                 FROM private.field_accounts AS a
                 JOIN private.field_support_assignments AS s
                   ON s.tenant_id = a.tenant_id AND s.label = 'Field abroad'
                WHERE a.id = $1`,
              [org.x],
            );
            await settleAgain(db, org.tenant, g.gift);
            await flush(db);
          }

          if (story === "x8" || story === "seed203") {
            await role(db, null);
            await db.query(
              `INSERT INTO public.posted_gift_entries
                 (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
                  entry_kind, amount_delta_cents, source_key, created_at, effective_at)
               SELECT $1, $2, s.line, $3, 'usd', 'refund_reinstatement', s.delta,
                      $4 || '/' || s.line::text, '2026-03-13T15:00:00Z', '2026-03-13T15:00:00Z'
                 FROM unnest($5::uuid[], $6::bigint[]) AS s(line, delta)`,
              [org.tenant, g.gift, org.entity, refKey, g.lines, [4000, 1000]],
            );
            await flush(db);
          }

          if (story === "seed203") {
            await transfer(
              org,
              g.gift,
              readText(g.lines[0]),
              org.loose,
              org.water,
              4000,
              "2026-03-14",
            );
            await count(org);
          }

          await settleAgain(db, org.tenant, g.gift);
          await flush(db);
          await expect(
            serviceFor(db, org.finance).readOpeningCorrections(scope(org)),
          ).resolves.toMatchObject({ outcome: "found", items: [] });
          await role(db, null);

          const { rows } = await db.query(
            `SELECT amount_minor, pending_count
               FROM private.field_account_live_balance($1, $2)`,
            [org.tenant, org.x],
          );

          expect(rows).toEqual([{ amount_minor: "0", pending_count: "0" }]);
          await expect(settledBalances(org)).resolves.toMatchObject({
            [org.x]: "0",
            [org.y]: story === "seed203" ? "4000" : "0",
          });
          await cyclesFor(db, org).closeNext();
        }),
    );

    it("keeps a late gift on Finance's list when its fund is linked to an assignment without an account in the currency", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await linkWithoutAccount(db, org, source("fund", org.loose));
        await start(org);
        await posted(db, org, [{ amount: 5000, fund: org.loose }], {
          on: "2026-02-26",
        });
        await flush(db);
        await expect(
          serviceFor(db, org.finance).readOpeningCorrections(scope(org)),
        ).resolves.toMatchObject({
          outcome: "found",
          items: [{ cause: "missing_link", reviewedSha256: null }],
        });
        await cyclesFor(db, org).closeNext();
      }));

    it("holds the second of two later refunds when their combined sum would overdraw an earlier waiting refund", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);

        const g = await posted(
          db,
          org,
          [
            { amount: 10_000, fund: org.water },
            { amount: 5000, fund: org.loose },
          ],
          { on: "2026-02-25" },
        );

        await flush(db);
        await count(org);
        await link(db, org, org.x, source("fund", org.loose));
        const sharedKey = randomUUID();
        await role(db, null);
        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
              entry_kind, amount_delta_cents, source_key, created_at, effective_at)
           SELECT $1, $2, s.line, $3, 'usd', 'refund_reversal', s.delta,
                  $4 || '/' || s.line::text, '2026-03-11T15:00:00Z', '2026-03-11T15:00:00Z'
             FROM unnest($5::uuid[], $6::bigint[]) AS s(line, delta)`,
          [org.tenant, g.gift, org.entity, sharedKey, g.lines, [-6000, -3000]],
        );
        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
              entry_kind, amount_delta_cents, source_key, created_at, effective_at)
           SELECT $1, $2, s.line, $3, 'usd', 'refund_reinstatement', s.delta,
                  $4 || '/' || s.line::text, '2026-03-12T15:00:00Z', '2026-03-12T15:00:00Z'
             FROM unnest($5::uuid[], $6::bigint[]) AS s(line, delta)`,
          [org.tenant, g.gift, org.entity, sharedKey, g.lines, [6000, 3000]],
        );
        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
              entry_kind, amount_delta_cents, source_key, created_at, effective_at)
           VALUES
             ($1, $2, $3, $4, 'usd', 'refund_reversal', -3000, $5, '2026-03-13T15:00:00Z', '2026-03-13T15:00:00Z'),
             ($1, $2, $3, $4, 'usd', 'refund_reversal', -3000, $6, '2026-03-14T15:00:00Z', '2026-03-14T15:00:00Z')`,
          [
            org.tenant,
            g.gift,
            readText(g.lines[0]),
            org.entity,
            randomUUID(),
            randomUUID(),
          ],
        );
        await flush(db);
        await expect(balances(db, org.tenant)).resolves.toMatchObject({
          [org.y]: "7000",
          [org.x]: "0",
        });
        await count(org);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.y]: "4000",
          [org.x]: "5000",
        });
        await cyclesFor(db, org).closeNext();
      }));

    it("records no_account_in_currency for a linked fund without an account in the currency", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await linkWithoutAccount(db, org, source("fund", org.loose));
        await start(org);
        await posted(
          db,
          org,
          [
            { amount: 10_000, fund: org.water },
            { amount: 5000, fund: org.loose },
          ],
          { on: "2026-02-26" },
        );
        await flush(db);
        await count(org);
        await role(db, null);

        const result = await db.query(
          "SELECT content::jsonb->'excluded' AS excluded FROM private.field_account_opening_successors WHERE tenant_id=$1",
          [org.tenant],
        );

        expect(readRow(result.rows[0]).excluded).toMatchObject([
          { reason: "no_account_in_currency", amountMinor: "5000" },
        ]);
        await cyclesFor(db, org).closeNext();
      }));

    it.each([7320, 7318])(
      "refuses a balanced departure of %i that disagrees with the share",
      (amount) =>
        inTx(db, async () => {
          const org = await shadowOrg(db);
          await start(org);
          const g = await lateGift(org);
          await count(org);
          const gift = { gift: g.gift, lines: [g.line] };
          const at = "2026-03-16T15:00:00Z";
          const move = await movedWithoutMoney(db, org, gift, org.loose, at);
          await recorded(db, org, gift, -amount, { at, key: `${move}:from` });
          await recorded(db, org, gift, amount, { at, key: `${move}:to` });
          await flush(db);
          await expect(
            serviceFor(db, org.finance).readOpeningCorrections(scope(org)),
          ).resolves.toMatchObject({
            items: [{ cause: "coverage_gap", reviewedSha256: null }],
          });
          await expect(balances(db, org.tenant)).resolves.toMatchObject({
            [org.y]: "7319",
          });
        }),
    );

    it("refuses unequal halves of a move even when the destination is outside", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);
        const g = await lateGift(org);
        await count(org);
        const gift = { gift: g.gift, lines: [g.line] };
        const at = "2026-03-16T15:00:00Z";
        const move = await movedWithoutMoney(db, org, gift, org.loose, at);
        await recorded(db, org, gift, -7319, { at, key: `${move}:from` });
        await recorded(db, org, gift, 7318, { at, key: `${move}:to` });
        await flush(db);
        await expect(
          serviceFor(db, org.finance).readOpeningCorrections(scope(org)),
        ).resolves.toMatchObject({
          items: [{ cause: "coverage_gap", reviewedSha256: null }],
        });
        await expect(balances(db, org.tenant)).resolves.toMatchObject({
          [org.y]: "7319",
        });
      }));

    it("keeps a single full refund intact while a newly linked share awaits review", () =>
      inTx(db, async () => {
        const org = await withAccounts(
          db,
          await effectsKit(db).books({ ready: false, confirmed: false }),
        );

        await start(org);

        const gift = await giftOn(db, org, "2026-02-25", [
          { amount: 10_000, fund: org.water },
          { amount: 5000, fund: org.loose },
        ]);

        await flush(db);
        await count(org);
        await link(db, org, org.x, source("fund", org.loose));
        await refunded(db, org, gift, 15_000, "2026-03-17");
        await flush(db);
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.y]: "10000",
          [org.x]: "0",
        });
        await count(org);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.y]: "0",
          [org.x]: "0",
        });
        await expect(
          db.query(
            "SELECT count(*)::int AS total FROM private.field_account_occurrences WHERE posted_gift_id=$1 AND kind='gift_reversal'",
            [gift.gift],
          ),
        ).resolves.toMatchObject({ rows: [{ total: 1 }] });
      }));

    it("keeps all shares of a refund together when one share needs an unapproved move", () =>
      inTx(db, async () => {
        const books = await effectsKit(db).books({
          ready: false,
          confirmed: false,
        });

        const org = await withAccounts(db, books);
        await link(db, org, org.x, source("fund", org.loose));
        await start(org);
        const service = serviceFor(db, org.finance);

        const gift = await giftOn(db, org, "2026-02-25", [
          { amount: 5000, fund: org.water },
          { amount: 5000, fund: org.loose },
        ]);

        await flush(db);
        await service.correctOpening(await review(org));
        await role(db, null);

        await moved(
          db,
          org,
          { gift: gift.gift, lines: [await firstLine(db, gift.gift)] },
          5000,
          {
            fund: org.loose,
            at: "2026-03-16T18:00:00Z",
          },
        );

        await flush(db);
        await refunded(db, org, gift, 2000, "2026-03-17");
        await flush(db);
        await settleAgain(db, org.tenant, gift.gift);
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "5000",
          [org.y]: "5000",
        });
        await expect(
          service.readOpeningCorrections(scope(org)),
        ).resolves.toMatchObject({
          version: 1,
          items: [
            {
              changes: [
                { kind: "gift_moved", amountMinor: "-5000" },
                { kind: "gift_moved", amountMinor: "5000" },
                { kind: "gift_reversal", amountMinor: "-1000" },
                { kind: "gift_reversal", amountMinor: "-1000" },
              ],
            },
          ],
        });
        await expect(
          service.correctOpening(await review(org)),
        ).resolves.toMatchObject({
          outcome: "applied",
          version: 2,
        });
        await settleAgain(db, org.tenant, gift.gift);
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "8000",
          [org.y]: "0",
        });
      }));

    it("keeps a backdated posting with an earlier recording stamp out of the opening", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);

        const { gift } = await posted(
          db,
          org,
          [{ amount: 900, fund: org.water }],
          { on: "2026-02-25", at: "2026-02-25T18:00:00Z" },
        );

        await flush(db);
        const service = serviceFor(db, org.finance);
        await expect(
          service.readOpeningCorrections(scope(org)),
        ).resolves.toMatchObject({
          items: [
            { giftId: gift, cause: "coverage_gap", reviewedSha256: null },
          ],
        });
        await expect(
          service.correctOpening({
            ...scope(org),
            commandId: randomUUID(),
            reviewedSha256: "a".repeat(64),
            giftId: gift,
          }),
        ).resolves.toEqual({ outcome: "stale" });
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "0",
        });
      }));

    it("permits only an exact covered gift to pass the original overlap check", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);
        await lateGift(org);
        const action = await review(org);
        await serviceFor(db, org.finance).correctOpening(action);
        await flush(db);

        const overlap = async () => {
          const { rows } = await db.query(
            "SELECT 'opening_overlaps' = ANY (private.field_account_opening_faults($1,$2,'usd',true)) AS blocked",
            [org.tenant, org.entity],
          );

          return readRow(rows[0]).blocked;
        };

        await expect(overlap()).resolves.toBe(false);
        await db.query("SAVEPOINT authentic");
        await db.query(
          "ALTER TABLE private.field_account_opening_corrections DISABLE TRIGGER field_account_opening_corrections_no_mutate",
        );
        await db.query(
          "DELETE FROM private.field_account_opening_corrections WHERE tenant_id=$1",
          [org.tenant],
        );
        await expect(overlap()).resolves.toBe(true);
        await db.query("ROLLBACK TO SAVEPOINT authentic");
        await db.query(
          "ALTER TABLE private.field_account_opening_successors DISABLE TRIGGER field_account_opening_successors_no_mutate",
        );
        await db.query(
          `UPDATE private.field_account_opening_successors
             SET content=jsonb_set(content::jsonb,'{facts,0,amountMinor}','"7318"')::text,
                 successor_sha256=private.field_account_digest(jsonb_set(content::jsonb,'{facts,0,amountMinor}','"7318"')::text)
           WHERE tenant_id=$1`,
          [org.tenant],
        );
        await expect(overlap()).resolves.toBe(true);
      }));

    it("records an entire move once, then follows the proved arrival for a later refund", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await link(db, org, org.x, source("fund", org.loose));
        await start(org);
        const gift = await lateGift(org);
        const service = serviceFor(db, org.finance);
        await service.correctOpening(await review(org));
        await role(db, null);
        await moved(db, org, { gift: gift.gift, lines: [gift.line] }, 7319, {
          fund: org.loose,
          at: "2026-03-16T18:00:00Z",
        });
        await flush(db);
        const action = await review(org);
        await expect(service.correctOpening(action)).resolves.toMatchObject({
          outcome: "applied",
          version: 2,
        });
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "7319",
          [org.y]: "0",
        });
        await change(db, org, gift, -1200, "2026-03-17", "refund_reversal");
        await flush(db);
        await db.query(
          "SELECT private.process_field_account_gift($1, $2, true)",
          [org.tenant, gift.gift],
        );
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "6119",
          [org.y]: "0",
        });
        await expect(
          service.readOpeningCorrections(scope(org)),
        ).resolves.toMatchObject({ version: 3, items: [] });
      }));

    it("closes a proved move to a later account and takes a subsequent refund there", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);
        const gift = await lateGift(org);
        const service = serviceFor(db, org.finance);
        await service.correctOpening(await review(org));

        const arrival = await supportAccount(db, org, "New field", {
          first: false,
          openedOn: "2026-03-11",
        });

        const move = await movedWithoutMoney(
          db,
          org,
          { gift: gift.gift, lines: [gift.line] },
          arrival.fund,
          "2026-03-16T18:00:00Z",
        );

        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
              entry_kind, amount_delta_cents, source_key, effective_at, created_at)
           SELECT s.tenant_id, s.posted_gift_id, s.posted_gift_line_id, $2, 'usd',
                  'correction_delta', e.amount, s.id::text || e.suffix, s.created_at, s.created_at
             FROM public.posted_gift_successors AS s
            CROSS JOIN (VALUES (-7319, ':from'), (7319, ':to')) AS e(amount, suffix)
            WHERE s.id = $1`,
          [move, org.entity],
        );
        await flush(db);
        const cycles = cyclesFor(db, org);
        await expect(cycles.review()).resolves.toMatchObject({
          holds: [{ code: "gift_before_start" }],
        });
        const action = await review(org);
        await expect(service.correctOpening(action)).resolves.toMatchObject({
          outcome: "applied",
          version: 2,
        });
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "0",
          [arrival.account]: "7319",
        });
        await cycles.closeNext();
        const closed = await closedRows(db, org.tenant);
        await change(db, org, gift, -1200, "2026-04-17", "refund_reversal");
        await flush(db);
        await settleAgain(db, org.tenant, gift.gift);
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "0",
          [arrival.account]: "6119",
        });
        await expect(closedRows(db, org.tenant)).resolves.toEqual(closed);
        await cycles.closeNext();
        await expect(itemRows(db, org.tenant)).resolves.toMatchObject([
          { number: 1, kind: "gift", day: "2026-02-25" },
          { number: 1, kind: "gift_moved", day: "2026-03-16" },
          { number: 2, kind: "gift_reversal", day: "2026-04-17" },
        ]);
      }));

    it.each([
      "before approval",
      "via an opened account",
      "via a later account",
    ] as const)("follows a complete move to a later account %s", (route) =>
      inTx(db, async () => {
        const { org, gift, service } = await lateProviderGift([7319]);
        const secondHop = route !== "before approval";

        const intermediate =
          route === "via a later account"
            ? await supportAccount(db, org, "North field", {
                first: false,
                openedOn: "2026-03-11",
              })
            : { account: org.x, fund: org.loose };

        if (route === "via an opened account") {
          await link(db, org, org.x, source("fund", org.loose));
        }

        if (secondHop) {
          await service.correctOpening(await review(org));
          await movedTo(db, org, gift.gift, intermediate.fund);
          await flush(db);
        }

        const earlier = await review(org);

        const last = await supportAccount(db, org, "South field", {
          first: false,
          openedOn: "2026-03-12",
        });

        await movedTo(db, org, gift.gift, last.fund);
        await flush(db);
        await expect(service.correctOpening(earlier)).resolves.toEqual({
          outcome: "stale",
        });
        const action = await review(org);
        await expect(balances(db, org.tenant)).resolves.toMatchObject({
          [org.y]: secondHop ? "7319" : "0",
          [last.account]: "0",
        });
        const result = await service.correctOpening(action);
        expect(result).toMatchObject({
          outcome: "applied",
          version: secondHop ? 2 : 1,
        });
        await settleAgain(db, org.tenant, gift.gift);
        await expect(service.correctOpening(action)).resolves.toEqual({
          ...result,
          outcome: "exact_replay",
        });
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "0",
          [intermediate.account]: "0",
          [last.account]: "7319",
        });
        await expect(
          service.readOpeningCorrections(scope(org)),
        ).resolves.toMatchObject({ items: [] });
      }),
    );

    it("records an original gift directly to a later account", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);

        const later = await supportAccount(db, org, "Later account", {
          first: false,
          openedOn: "2026-03-07",
        });

        await posted(db, org, [{ amount: 7319, fund: later.fund }], {
          on: "2026-02-25",
        });
        await flush(db);
        await count(org);
        await expect(settledBalances(org)).resolves.toMatchObject({
          [later.account]: "7319",
        });
        await cyclesFor(db, org).closeNext();
      }));

    it("records a move that predates the destination when its first link covers the move", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);
        const gift = await lateGift(org);
        const service = serviceFor(db, org.finance);
        await service.correctOpening(await review(org));

        const arrival = await supportAccount(db, org, "Later work", {
          first: false,
          openedOn: "2026-03-18",
        });

        await moved(db, org, { gift: gift.gift, lines: [gift.line] }, 7319, {
          fund: arrival.fund,
          at: "2026-03-16T18:00:00Z",
        });
        await flush(db);
        await count(org);
        await expect(settledBalances(org)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "0",
          [arrival.account]: "7319",
        });
        await cyclesFor(db, org).closeNext();
      }));

    it.each([true, false])(
      "counts a split after a new account takes the first link, worker share %s",
      (worker) =>
        inTx(db, async () => {
          const org = await shadowOrg(db);

          const fund = worker
            ? await addFund(db, org, "Own", await addMissionary(db, org, "Nia"))
            : org.loose;

          if (worker) {
            await role(db, null);
            await db.query(
              "UPDATE public.funds SET fund_kind='missionary' WHERE id=$1",
              [fund],
            );
          }

          await start(org);
          await posted(
            db,
            org,
            [
              { amount: 10_000, fund: org.water },
              { amount: 5000, fund },
            ],
            { on: "2026-02-26" },
          );
          await flush(db);

          if (worker) {
            await count(org);
          }

          const account = await openAccount(db, org, "New worker", {
            first: false,
          });

          await link(db, org, account, source("fund", fund));
          await flush(db);
          await count(org);
          await expect(settledBalances(org)).resolves.toEqual({
            [org.x]: "0",
            [org.y]: "10000",
            [account]: "5000",
          });
          await cyclesFor(db, org).closeNext();
        }),
    );

    it("keeps both private tables, the occurrence writer and the worker helper closed to request roles", () =>
      inTx(db, async () => {
        for (const who of [
          "authenticated",
          "anon",
          "service_role",
          "tenant_guard",
        ]) {
          await role(db, who);

          for (const sql of [
            "SELECT * FROM private.field_account_opening_successors",
            "SELECT * FROM private.field_account_opening_corrections",
            "SELECT private.append_field_account_correction(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)",
            "SELECT private.try_adverse_field_account_correction(NULL,NULL,NULL,NULL,NULL)",
          ]) {
            await expect(attempt(db, sql)).resolves.toMatchObject({
              ok: false,
              code: "42501",
            });
          }
        }
      }));

    it("records a reversal on the proved line immediately without a second approval", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await start(org);

        const gift = await lateGift(org);

        const command = await review(org);

        await expect(
          serviceFor(db, org.finance).correctOpening(command),
        ).resolves.toMatchObject({ outcome: "applied" });
        await role(db, null);
        await change(db, org, gift, -1200, "2026-03-15", "refund_reversal");
        await flush(db);

        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "6119",
        });

        await expect(
          serviceFor(db, org.finance).readOpeningCorrections(scope(org)),
        ).resolves.toMatchObject({ outcome: "found", items: [], version: 2 });
      }));
  },
);
