import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addEntity } from "../issue-1041/accounting-doorway-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { withdrawAccess } from "../issue-1139/support-roles-harness";
import { openAccount } from "../issue-1140/occurrences-harness";
import { instant } from "../issue-1144/cutover-gifts-harness";
import {
  setDirectly,
  settingArguments,
  source,
} from "../issue-1144/support-sources-harness";
import {
  answersAfter,
  held,
  kindOf,
  plantSchedule,
  startsOf,
  statesAfter,
} from "../issue-1217/records-harness";
import { moved } from "../issue-1219/opening-shadow-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { behindTheGuards } from "./support-cycle-gifts";
import {
  NONE,
  objections,
  plantSchedules,
  proved,
  queueSinceTheStart,
  runWorker,
  sealedWorld,
  startFrom,
  startOf,
  startedWorld,
  waitingGifts,
} from "./sealed-start-harness";
import type { SealedWorld } from "./sealed-start-harness";
import {
  ZONE,
  balances,
  change,
  closedRows,
  cycleOrg,
  cyclesFor,
  flush,
  frozen,
  give,
  giveLines,
  itemRows,
  lineRows,
  link,
  supportAccount,
  uncovered,
} from "./support-cycle-harness";

const FIRST_INSTANT = "2026-03-01T05:00:00Z";

const ONE_SECOND_EARLIER = "2026-03-01T04:59:59Z";

const NOT_STARTED = { at: null, zone: null };

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const REFUND = "refund_reversal";

const ENTRIES = "public.posted_gift_entries";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1148 with AL-1218 and AL-1144: cycles that begin with a sealed opening",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const statementsOf = async (
      { cycles }: Pick<SealedWorld, "cycles">,
      number: number,
    ) => {
      const read = await cycles.service.readSupportCycleStatements({
        ...cycles.scope,
        number: String(number),
      });

      if (read.outcome !== "found") {
        throw new Error(`No statements: ${JSON.stringify(read)}`);
      }

      const { close, statements } = read.answer;

      return {
        stated: {
          close,
          lines: statements.map((line) => ({
            ...line,
            balanceNow: null,
            pendingNow: null,
          })),
        },
        now: Object.fromEntries(
          statements.map(({ label, balanceNow, pendingNow }) => [
            label,
            { balanceNow, pendingNow },
          ]),
        ),
      };
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("starts at the first instant of the sealed day, counts nothing older, and names the opening in the first close", () =>
      inTx(db, async () => {
        const { org, ana, water, cycles } = await sealedWorld(db);
        const nobody = await addFund(db, org, "For nobody yet");
        await plantSchedules(db);
        await giveLines(
          db,
          org,
          "2026-02-28",
          [{ fund: nobody, amount: 900 }],
          ONE_SECOND_EARLIER,
        );
        await giveLines(
          db,
          org,
          "2026-03-01",
          [{ fund: ana.fund, amount: 5000 }],
          FIRST_INSTANT,
        );
        const proof = await proved(db, org);

        await expect(startOf(db, org)).resolves.toEqual(NOT_STARTED);
        await expect(startFrom(db, org, proof)).resolves.toEqual({
          queued: 1,
          readers: [],
        });
        await expect(startOf(db, org)).resolves.toEqual({
          at: new Date(FIRST_INSTANT),
          zone: ZONE,
        });
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [ana.account]: "0",
          [water.account]: "0",
        });
        await expect(runWorker(db)).resolves.toEqual({ failures: 0 });
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [ana.account]: "5000",
          [water.account]: "0",
        });
        await expect(cycles.review()).resolves.toMatchObject({
          state: "ready_for_close",
          holds: [],
          review: {
            number: 1,
            zone: ZONE,
            startsOn: "2026-03-01",
            through: "2026-03-31",
            accounts: 2,
            items: 1,
            accountSide: { opening: "0", closing: "5000" },
            unlinked: { funds: { count: 0, amountMinor: "0" } },
            audit: {
              openingBasis: "no_prior_position",
              openingManifestId: proof.opening.manifestId,
              openingManifestSha256: proof.opening.manifestSha256,
              previousCursor: 0,
            },
          },
        });
        await cycles.closeNext();
        await expect(uncovered(db, org.tenant)).resolves.toEqual([]);
      }));

    it("refuses the start for exactly what changed since the proof, and leaves nothing started", () =>
      inTx(db, async () => {
        const world = await sealedWorld(db);
        const { org, ana, reader } = world;
        const nobody = await addFund(db, org, "For nobody yet");
        const withoutSchedules = await proved(db, org);

        await expect(startFrom(db, org, withoutSchedules)).resolves.toEqual({
          refused: { ...NONE, records: ["no_reviewed_schedule"] },
        });

        await plantSchedules(db);
        const proof = await proved(db, org, 1);
        await expect(objections(db, org, proof)).resolves.toEqual(NONE);

        for (const { what, make, refused } of [
          {
            what: "another Field Account",
            make: () => openAccount(db, org, "Newer", { first: false }),
            refused: {
              opening: ["manifest_differs"],
              readers: ["readers_changed"],
            },
          },
          {
            what: "a fund that counts for an account",
            make: () => link(db, org, ana.assignment, "fund", nobody),
            refused: { comparison: ["links_changed"] },
          },
          {
            what: "an older gift in support",
            make: () =>
              giveLines(
                db,
                org,
                "2026-02-28",
                [{ fund: ana.fund, amount: 900 }],
                ONE_SECOND_EARLIER,
              ),
            refused: { opening: ["earlier_support"] },
          },
          {
            what: "a schedule for closed cycles",
            make: async () => {
              const now = await instant(db);
              await plantSchedule(db, "support_cycle", {
                version: 2,
                effectiveFrom: now,
                previousEffectiveFrom: "2000-01-01T00:00:00Z",
                recordedAt: now,
              });
            },
            refused: { records: ["records_rules_changed"] },
          },
          {
            what: "who can open an account",
            make: () => withdrawAccess(db, org.finance, ana.assignment, reader),
            refused: { readers: ["readers_changed"] },
          },
        ]) {
          await flush(db);
          await db.query("SAVEPOINT changed");
          await make();
          await expect(startFrom(db, org, proof), what).resolves.toEqual({
            refused: { ...NONE, ...refused },
          });
          await expect(startOf(db, org), what).resolves.toEqual(NOT_STARTED);
          await expect(waitingGifts(db, org), what).resolves.toEqual([]);
          await db.query("ROLLBACK TO SAVEPOINT changed");
        }

        await expect(startFrom(db, org, proof)).resolves.toEqual({
          queued: 0,
          readers: [],
        });
      }));

    it("keeps a closed statement as it was while refunds, a late gift and a moved fund change the balance", () =>
      inTx(db, async () => {
        const world = await startedWorld(db);
        const { org, ana, water, cycles } = world;
        const given = await give(db, org, ana.fund, 10_000, "2026-03-10");
        await give(db, org, water.fund, 700, "2026-03-20");
        await flush(db);
        await change(db, org, given, -1000, "2026-03-25", REFUND);
        await cycles.closeNext();
        const first = await statementsOf(world, 1);
        const locked = await frozen(db, org.tenant);

        expect(first.now).toEqual({
          "Ana and Bo": { balanceNow: "9000", pendingNow: 0 },
          "Clean water": { balanceNow: "700", pendingNow: 0 },
        });

        await change(db, org, given, -2500, "2026-04-05", REFUND);
        await change(db, org, given, -500, "2026-03-28", REFUND);
        await give(db, org, water.fund, 300, "2026-03-31");
        await flush(db);
        await expect(
          setDirectly(
            db,
            org.finance,
            settingArguments(org, water.assignment, [
              source("fund", ana.fund, 1),
            ]),
          ),
        ).resolves.toMatchObject({ data: { outcome: "applied" } });
        await flush(db);
        await giveLines(
          db,
          org,
          "2026-04-12",
          [{ fund: ana.fund, amount: 4000 }],
          await instant(db),
        );
        await change(db, org, given, -200, "2026-04-20", REFUND);
        await flush(db);

        const now = {
          "Ana and Bo": { balanceNow: "5800", pendingNow: 0 },
          "Clean water": { balanceNow: "5000", pendingNow: 0 },
        };

        await expect(statementsOf(world, 1)).resolves.toEqual({
          ...first,
          now,
        });
        await expect(frozen(db, org.tenant)).resolves.toEqual(locked);
        await cycles.closeNext();
        await expect(statementsOf(world, 1)).resolves.toEqual({
          ...first,
          now,
        });
        await expect(frozen(db, org.tenant)).resolves.toEqual(
          expect.arrayContaining(locked),
        );
        await expect(lineRows(db, org.tenant, 2)).resolves.toEqual([
          {
            account: ana.account,
            opening: "9000",
            increase: "0",
            decrease: "-3200",
            closing: "5800",
            items: 3,
            late: 1,
            late_minor: "-500",
          },
          {
            account: water.account,
            opening: "700",
            increase: "4300",
            decrease: "0",
            closing: "5000",
            items: 2,
            late: 1,
            late_minor: "300",
          },
        ]);
        await expect(uncovered(db, org.tenant)).resolves.toEqual([]);
      }));

    it("counts a gift once, however often the start queues it, the worker tries it or Finance sends the close", () =>
      inTx(db, async () => {
        const { org, ana, water, cycles } = await sealedWorld(db);
        await plantSchedules(db);
        const given = await give(db, org, ana.fund, 5000, "2026-03-10");
        const proof = await proved(db, org);
        const waiting = [{ gift: given.gift, reason: "start_busy" }];

        await expect(startFrom(db, org, proof)).resolves.toMatchObject({
          queued: 1,
        });
        await expect(queueSinceTheStart(db, org)).resolves.toBe(0);
        await expect(waitingGifts(db, org)).resolves.toEqual(waiting);
        await change(db, org, given, -800, "2026-03-12", REFUND);
        await expect(waitingGifts(db, org)).resolves.toEqual([]);

        for (const queued of [1, 1]) {
          await expect(queueSinceTheStart(db, org)).resolves.toBe(queued);
          await expect(waitingGifts(db, org)).resolves.toEqual(waiting);
          await expect(runWorker(db)).resolves.toEqual({ failures: 0 });
          await expect(waitingGifts(db, org)).resolves.toEqual([]);
        }

        await expect(balances(db, org.tenant)).resolves.toEqual({
          [ana.account]: "4200",
          [water.account]: "0",
        });

        const reviewed = await cycles.review();
        const commandId = randomUUID();

        await expect(cycles.close(reviewed, commandId)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(cycles.close(reviewed, commandId)).resolves.toMatchObject({
          outcome: "exact_replay",
        });
        await expect(cycles.close(reviewed)).resolves.toMatchObject({
          outcome: "already_closed",
        });
        await expect(itemRows(db, org.tenant)).resolves.toEqual([
          {
            number: 1,
            position: 1,
            timing: "in_cycle",
            kind: "gift",
            day: "2026-03-10",
          },
          {
            number: 1,
            position: 2,
            timing: "in_cycle",
            kind: "gift_reversal",
            day: "2026-03-12",
          },
        ]);
        await expect(closedRows(db, org.tenant)).resolves.toHaveLength(1);
      }));

    it("asks Finance about an older gift that is moved into support after the start, and closes nothing until then", () =>
      inTx(db, async () => {
        const { org, ana, water, cycles } = await sealedWorld(db);
        const nobody = await addFund(db, org, "For nobody yet");
        await plantSchedules(db);

        const older = await giveLines(
          db,
          org,
          "2026-02-28",
          [{ fund: nobody, amount: 900 }],
          ONE_SECOND_EARLIER,
        );

        await startFrom(db, org, await proved(db, org));
        await moved(db, org, older, 900, {
          fund: ana.fund,
          at: "2026-03-05T15:00:00Z",
        });

        await flush(db);
        await behindTheGuards(
          db,
          [ENTRIES],
          `UPDATE ${ENTRIES} SET effective_at = created_at WHERE posted_gift_id = $1`,
          [older.gift],
        );

        await expect(waitingGifts(db, org)).resolves.toEqual([
          { gift: older.gift, reason: "needs_opening" },
        ]);
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [ana.account]: "0",
          [water.account]: "0",
        });
        await expect(cycles.review()).resolves.toMatchObject({
          state: "needs_finance_review",
          reviewedSha256: null,
          holds: [
            {
              code: "gift_before_start",
              count: 1,
              gifts: [{ giftId: older.gift, givenOn: "2026-02-28" }],
            },
          ],
        });
      }));

    it("starts one Legal Entity and currency of one organization, and its proof starts no other", () =>
      inTx(db, async () => {
        const { org, ana, water, cycles, proof } = await startedWorld(db);
        const elsewhere = await cycleOrg(db);
        const second = { ...org, entity: await addEntity(db, org.tenant) };

        for (const other of [second, elsewhere]) {
          const { fund } = await supportAccount(db, other, "Elsewhere");
          await give(db, other, fund, 900, "2026-03-10");
          await expect(objections(db, other, proof)).resolves.toEqual({
            opening: ["manifest_not_current"],
            comparison: ["shadow_not_current"],
            records: ["records_rules_changed"],
            readers: ["readers_changed"],
          });
          await expect(startOf(db, other)).resolves.toEqual(NOT_STARTED);
          await expect(cyclesFor(db, other).review()).resolves.toMatchObject({
            state: "not_started",
            review: null,
          });
          await expect(waitingGifts(db, other)).resolves.toEqual([]);
        }

        await give(db, org, ana.fund, 5000, "2026-03-10");
        await cycles.closeNext();
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [ana.account]: "5000",
          [water.account]: "0",
        });

        const stranger = fieldAccountsFor(db, elsewhere.finance).service;
        const scope = { legalEntityId: org.entity, currency: "usd" };
        await expect(stranger.readSupportCycles(scope)).resolves.toEqual(
          NOT_FOUND,
        );
        await expect(
          stranger.readSupportCycleStatements({ ...scope, number: "1" }),
        ).resolves.toEqual(NOT_FOUND);
      }));

    it("keeps the openings and the closed cycles for as long as the accounts rest on them, and no row of the work list", () =>
      inTx(db, async () => {
        const { org, ana, water, cycles } = await sealedWorld(db);
        await plantSchedules(db);
        await give(db, org, ana.fund, 5000, "2026-03-10");
        await proved(db, org);
        const proof = await proved(db, org, 1);

        const openings = async () => ({
          opening: await statesAfter(db, org, "opening_manifest", "8 years"),
          comparison: await statesAfter(db, org, "opening_shadow", "8 years"),
        });

        const waiting = async () =>
          (await kindOf(db, org.finance, "gift_retry")).total;

        const replaced = { "usd:1": "period_over", "usd:2": "not_started" };
        await expect(openings()).resolves.toEqual({
          opening: replaced,
          comparison: replaced,
        });
        await startFrom(db, org, proof);
        const relied = { ...replaced, "usd:1": "kept" };
        await expect(openings()).resolves.toEqual({
          opening: relied,
          comparison: relied,
        });

        await expect(waiting()).resolves.toBe(1);
        await runWorker(db);
        await expect(waiting()).resolves.toBe(0);

        await cycles.closeNext();
        await flush(db);

        const { rows } = await db.query(
          "SELECT to_jsonb(closed_at) AS at FROM private.field_account_closes WHERE tenant_id = $1",
          [org.tenant],
        );

        const closedAt = readText(readRow(rows[0]).at);

        await expect(startsOf(db, org, "support_cycle")).resolves.toEqual({
          "usd:1": closedAt,
          [`usd:1:${ana.account}`]: closedAt,
          [`usd:1:${water.account}`]: closedAt,
          "usd:open": null,
          [`usd:open:${ana.account}`]: null,
          [`usd:open:${water.account}`]: null,
        });
        await held(db, org, { supportAssignmentId: ana.assignment });
        await expect(
          answersAfter(db, org, "support_cycle", "8 years"),
        ).resolves.toMatchObject({
          "usd:1": { state: "kept", held: false },
          [`usd:1:${ana.account}`]: { state: "kept", held: true },
          [`usd:1:${water.account}`]: { state: "kept", held: false },
          "usd:open": { state: "not_started", held: false },
        });
        await expect(
          answersAfter(db, org, "opening_manifest", "8 years"),
        ).resolves.toMatchObject({
          "usd:1": { state: "kept", held: true },
          "usd:2": { state: "not_started", held: true },
        });
      }));

    it("shows a missionary the live balance until access is withdrawn, which changes no balance and no statement", () =>
      inTx(db, async () => {
        const world = await startedWorld(db);
        const { org, ana, water, reader, cycles } = world;
        const own = fieldAccountsFor(db, reader).service;

        await expect(
          fieldAccountsFor(db, org.finance).service.savePublication({
            legalEntityId: org.entity,
            expectedVersion: 0,
            profile: "balance_and_activity",
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "applied" });

        const given = await give(db, org, ana.fund, 5000, "2026-03-10");
        await cycles.closeNext();
        await change(db, org, given, -800, "2026-04-02", REFUND);
        await flush(db);

        await expect(own.listOwnSupportAccounts()).resolves.toMatchObject({
          outcome: "found",
          answer: {
            accounts: [
              {
                fieldAccountId: ana.account,
                status: "published",
                balance: { amountMinor: "4200", pendingCount: "0" },
                activity: [
                  { kind: "gift_reversal", amountMinor: "-800" },
                  { kind: "gift", amountMinor: "5000" },
                ],
              },
            ],
          },
        });

        const before = await statementsOf(world, 1);
        await withdrawAccess(db, org.finance, ana.assignment, reader);

        await expect(own.listOwnSupportAccounts()).resolves.toEqual(NOT_FOUND);
        await expect(statementsOf(world, 1)).resolves.toEqual(before);
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [ana.account]: "4200",
          [water.account]: "0",
        });
      }));
  },
);
