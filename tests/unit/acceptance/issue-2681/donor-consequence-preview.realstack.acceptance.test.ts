import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";

import { donorChangeEffect } from "../../../../packages/api/src/admin/contribution-operations/posted-change-effect";
import { postedChangeEffectSchema } from "../../../../packages/api/src/admin/contribution-operations/types";
import type { PostedChangeAction } from "../../../../packages/api/src/admin/contribution-operations/types";
import { portalDonations } from "../issue-2671/donor-portal-gifts";
import type { Stage } from "./donor-giving-posting-harness";
import {
  readCommand,
  readInteger,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";
import { beforeOnlinePaymentLimit } from "./gift-payment-migration";
import { ledgerKit } from "./void-order-line-names-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  claim,
  feeFund,
  inTx,
  report,
  shownWithFee,
  staff,
  worker,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";

const MIGRATION = "20270357366756_al2671_donor_consequence_preview.sql";
const LATER_MIGRATION = "20270357366772_al3702_dispute_above_balance.sql";

const PREVIEW = "select public.preview_posted_gift_change($1,$2,$3,$4,$5) r";

const transactionBody = (file: string) => {
  const sql = readFileSync(`supabase/migrations/${file}`, "utf-8");

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "what the donor will see, before a correction is confirmed (AL-2671)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = ledgerKit(db);
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    type Gift = {
      A: Side;
      B: Side;
      admin: Staff;
      adminB: Staff;
      gift: string;
      donor: string;
      stage?: Stage;
    };

    const posted = async (amounts: number[], fee = 0) => {
      const world = await kit.world();
      await kit.directCorrections(world.admin);
      await kit.rows(
        "insert into private.staff_refund_activation(tenant_id) values($1)",
        [world.A.tenant],
      );

      const stage = await kit.stage(world.A, world.admin, {
        lines: [
          ...amounts.map((amount) => ({ amount })),
          ...(fee > 0
            ? [{ amount: fee, fund: await feeFund(db, world.A), fee: true }]
            : []),
        ],
      });

      const { posted_gift_id: gift } = await kit.approve(stage);

      return { ...world, stage, gift, donor: stage.giver.id };
    };

    const imported = async (amounts: number[]) => {
      const world = await kit.world();
      await kit.directCorrections(world.admin);
      const gift = await kit.importedGift(world.A, amounts);

      return { ...world, gift: gift.id, donor: gift.donor };
    };

    const newFund = async (side: Side, name: string, missionary?: string) =>
      readRowId(
        (
          await kit.rows(
            `insert into public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility)
             values($1,$2,$3,$4,'direct_link_only') returning id`,
            [side.tenant, side.entity, name, missionary ?? null],
          )
        )[0],
      );

    const ask = async (
      who: Staff,
      g: Gift,
      change:
        | { action: PostedChangeAction; proposal: JsonObject }
        | { request: string },
      revision?: number,
    ) =>
      await asCaller(db, who, PREVIEW, [
        g.gift,
        revision ?? (await kit.revision(g.A.tenant, g.gift)),
        "request" in change ? null : change.action,
        "request" in change ? null : change.proposal,
        "request" in change ? change.request : null,
      ]);

    const effectOf = (answer: Awaited<ReturnType<typeof ask>>) => {
      expect(answer.ok, answer.message).toBe(true);

      return postedChangeEffectSchema.parse(
        donorChangeEffect(z.json().parse(readCommand(answer.rows[0]))),
      );
    };

    type Login = Awaited<ReturnType<typeof kit.login>>;

    const donorSees = async (g: Gift, login: Login) => {
      const [seen, ...others] = await portalDonations(db, login);
      expect(others).toEqual([]);

      if (!seen) {
        throw new Error("Expected the gift in the donor's history");
      }

      expect(seen.id).toBe(g.stage?.donation ?? g.gift);

      return {
        amount: seen.amountCents,
        refunded: seen.refundedAmountCents,
        anonymous: seen.isAnonymous === true,
        status: seen.status,
        shown: {
          label: seen.designation.name,
          purposes: (seen.purposes ?? []).map(({ name, amountCents }) => ({
            name,
            amountCents,
          })),
          feeCoverCents: seen.feeCoverCents ?? 0,
        },
      };
    };

    const receiptNow = async (gift: string) =>
      readRows(
        await kit.rows(
          `select id, facts_version::int as version, fact_reason as reason
             from public.gift_receipt_facts where posted_gift_id=$1
            order by facts_version desc limit 1`,
          [gift],
        ),
      )[0] ?? null;

    type Receipt = Awaited<ReturnType<typeof receiptNow>>;

    const receiptChange = (before: Receipt, after: Receipt) => {
      if (!before || before.reason === "void") {
        return "none";
      }

      if (after?.version === before.version) {
        return "unchanged";
      }

      return after?.reason === "void" ? "withdrawn" : "replaced";
    };

    const queueRefund = async (g: Gift, proposal: JsonObject) => {
      const done = await asCaller(
        db,
        g.admin,
        "select public.apply_posted_gift_item($1,$2,'refund',$3,$4,'Reviewed change',true) r",
        [
          g.gift,
          randomUUID(),
          proposal,
          await kit.revision(g.A.tenant, g.gift),
        ],
      );

      expect(done.ok, done.message).toBe(true);

      return {
        operation: readText(readCommand(done.rows[0]).id),
        cents: readInteger(proposal.amountCents),
      };
    };

    const settleRefund = async (
      g: Gift,
      { operation, cents }: Awaited<ReturnType<typeof queueRefund>>,
      status: "succeeded" | "failed" = "succeeded",
    ) => {
      if (!g.stage) {
        throw new Error("Expected an online gift");
      }

      const lease = await claim(db, operation, 900);
      const id = `re_${randomUUID().replaceAll("-", "")}`;
      await expect(
        report(db, operation, Number(lease.attempt), {
          result: "succeeded",
          provider_object_id: id,
        }),
      ).resolves.toMatchObject({ outcome: "linked" });

      const { reduced } = await kit.event(g.stage, "refund", status, cents, id);

      expect(reduced).toMatchObject({ outcome: "applied" });
    };

    const apply = async (
      g: Gift,
      action: PostedChangeAction,
      proposal: JsonObject,
    ) => {
      if (action !== "refund") {
        await kit.correct(g.admin, g.gift, action, proposal);

        return;
      }

      await settleRefund(g, await queueRefund(g, proposal));
    };

    const expectPreviewThenDonorSees = async (
      g: Gift,
      login: Login,
      action: PostedChangeAction,
      proposal: JsonObject,
    ) => {
      const seenBefore = await donorSees(g, login);
      const receiptBefore = await receiptNow(g.gift);
      const revision = await kit.revision(g.A.tenant, g.gift);
      const effect = effectOf(await ask(g.admin, g, { action, proposal }));

      expect(effect).toMatchObject({
        giftId: g.gift,
        currency: "usd",
        revision,
        action,
      });
      await expect(kit.revision(g.A.tenant, g.gift)).resolves.toBe(revision);
      await apply(g, action, proposal);
      const receiptAfter = await receiptNow(g.gift);
      expect(effect.receipt).toBe(receiptChange(receiptBefore, receiptAfter));

      if (effect.receipt === "unchanged") {
        expect(receiptAfter).toEqual(receiptBefore);
      }

      const seen = await donorSees(g, login);

      switch (effect.action) {
        case "amount_correction":
        case "fund_correction":
        case "designation_correction": {
          expect({ amount: effect.amount, shown: effect.shown }).toEqual({
            amount: { from: seenBefore.amount, to: seen.amount },
            shown: { from: seenBefore.shown, to: seen.shown },
          });
          break;
        }

        case "refund": {
          expect(effect.refunded).toEqual({
            from: seenBefore.refunded,
            to: seen.refunded,
          });
          expect(effect.later).toBeNull();
          expect(seen.amount).toBe(seenBefore.amount);
          break;
        }

        case "anonymity_correction": {
          expect(effect.anonymous).toEqual({
            from: seenBefore.anonymous,
            to: seen.anonymous,
          });
          break;
        }

        case "imported_void": {
          expect(effect.voided).toBe(true);
          expect(seen.status).toBe("Voided");
          break;
        }

        default: {
          throw new Error("Unexpected action");
        }
      }

      return effect;
    };

    it("says what the donor then sees for a new amount, a refund on top and a lost dispute", () =>
      inTx(db, async () => {
        const g = await posted([10_000]);
        const user = await kit.login(g.A, g.donor);

        const first = await expectPreviewThenDonorSees(
          g,
          user,
          "amount_correction",
          { amountCents: 7500 },
        );

        expect(first).toMatchObject({
          amount: { from: 10_000, to: 7500 },
          shown: { to: { purposes: [] } },
          receipt: "replaced",
        });
        await expectPreviewThenDonorSees(g, user, "refund", {
          amountCents: 1500,
        });
        await expectPreviewThenDonorSees(g, user, "amount_correction", {
          amountCents: 5000,
        });
        expect(
          (await kit.event(g.stage, "dispute", "lost", 700)).reduced,
        ).toMatchObject({ outcome: "applied" });
        await expectPreviewThenDonorSees(g, user, "amount_correction", {
          amountCents: 4000,
        });
        await expectPreviewThenDonorSees(g, user, "refund", {
          amountCents: 500,
        });
      }));

    it("counts only the gift's part of a dispute that was above what was left", () =>
      inTx(db, async () => {
        const g = await posted([10_000]);
        const user = await kit.login(g.A, g.donor);
        const { id } = await kit.event(g.stage, "refund", "succeeded", 3500);
        await kit.event(g.stage, "dispute", "lost", 10_000);
        await kit.event(g.stage, "refund", "failed", 3500, id);
        await expect(
          expectPreviewThenDonorSees(g, user, "fund_correction", {
            fundId: await newFund(g.A, "Clean Water"),
          }),
        ).resolves.toMatchObject({ amount: { from: 10_000, to: 10_000 } });
      }));

    it("takes the receipt back only when a refund leaves nothing of the gift", () =>
      inTx(db, async () => {
        const g = await posted([6000, 3900], 100);
        const user = await kit.login(g.A, g.donor);
        await expect(
          expectPreviewThenDonorSees(g, user, "refund", { amountCents: 9999 }),
        ).resolves.toMatchObject({ receipt: "replaced" });
        await expect(
          expectPreviewThenDonorSees(g, user, "refund", { amountCents: 1 }),
        ).resolves.toMatchObject({ receipt: "withdrawn" });
      }));

    it.each([0, 100])(
      "reads two lines for one purpose as one, unless a card fee of %i cents stands beside them",
      (fee) =>
        inTx(db, async () => {
          const g = await posted([6000, 4000], fee);
          const user = await kit.login(g.A, g.donor);
          const one = { label: "R1a fund", purposes: [], feeCoverCents: 0 };
          await expect(
            expectPreviewThenDonorSees(g, user, "amount_correction", {
              amountCents: 5000 + fee,
            }),
          ).resolves.toMatchObject({
            shown: {
              from: fee ? shownWithFee(6000, 4000) : one,
              to: fee ? shownWithFee(3000, 2000) : one,
            },
          });
        }),
    );

    it("names the purposes as the donor reads them, into a split, within it, and out of it", () =>
      inTx(db, async () => {
        const g = await posted([6000, 4000], 100);
        const user = await kit.login(g.A, g.donor);
        const water = await newFund(g.A, "Clean Water");
        const lineId = await kit.lineId(g.gift, 2);
        const alone = shownWithFee(6000, 4000);

        const splitWith = (name: string) => ({
          label: "2 purposes",
          purposes: [alone.purposes[0], { name, amountCents: 4000 }],
          feeCoverCents: 100,
        });

        for (const [action, proposal, from, to] of [
          ["fund_correction", { fundId: water, lineId }, alone, "Clean Water"],
          [
            "designation_correction",
            { designation: "  Wells in the north ", lineId },
            splitWith("Clean Water"),
            "Wells in the north",
          ],
          [
            "fund_correction",
            { fundId: g.A.fund, lineId },
            splitWith("Wells in the north"),
            null,
          ],
        ] as const) {
          await expect(
            expectPreviewThenDonorSees(g, user, action, proposal),
          ).resolves.toMatchObject({
            shown: { from, to: to === null ? alone : splitWith(to) },
          });
        }

        await expectPreviewThenDonorSees(g, user, "fund_correction", {
          fundId: water,
          lineId,
        });
        await expect(
          expectPreviewThenDonorSees(g, user, "amount_correction", {
            amountCents: 101,
          }),
        ).resolves.toMatchObject({
          amount: { from: 10_100, to: 101 },
          shown: { from: splitWith("Clean Water"), to: shownWithFee(1) },
        });
      }));

    it("names a worker, and never the name of a worker who may not be shown", () =>
      inTx(db, async () => {
        const g = await posted([6000, 4000]);
        const user = await kit.login(g.A, g.donor);
        const partner = await worker(db, g.A, "standard", "Partner North");
        const hidden = await worker(db, g.A, "restricted", "Partner South");
        const lineId = await kit.lineId(g.gift, 1);

        const shown: unknown[] = [];

        for (const missionary of [partner, hidden]) {
          const effect = await expectPreviewThenDonorSees(
            g,
            user,
            "fund_correction",
            {
              fundId: await newFund(g.A, "Private fund label", missionary),
              lineId,
            },
          );

          assert(effect.action === "fund_correction");
          shown.push(effect.shown.to.purposes[0]?.name);
        }

        await expectPreviewThenDonorSees(g, user, "designation_correction", {
          designation: "Name of the hidden worker",
          lineId,
        });
        expect(shown).toEqual(["Partner North", "Partner South"]);
      }));

    it("says what a refund does by itself, and what follows if the waiting one goes through too", () =>
      inTx(db, async () => {
        const savepoint = async (run: () => Promise<void>) => {
          await kit.rows("savepoint order_of_refunds");
          await run();
          await kit.rows("rollback to savepoint order_of_refunds");
        };

        const g = await posted([10_000]);
        const user = await kit.login(g.A, g.donor);
        const waiting = await queueRefund(g, { amountCents: 500 });
        const proposal = { amountCents: 9500 };

        const effect = effectOf(
          await ask(g.admin, g, { action: "refund", proposal }),
        );

        expect(effect).toMatchObject({
          refunded: { from: 0, to: 9500 },
          receipt: "replaced",
          later: {
            waitingCents: 500,
            refundedCents: 10_000,
            receipt: "withdrawn",
          },
        });
        expect(
          effectOf(
            await ask(g.admin, g, {
              action: "refund",
              proposal: { amountCents: 1000 },
            }),
          ),
        ).toMatchObject({
          refunded: { from: 0, to: 1000 },
          later: { refundedCents: 1500, receipt: "replaced" },
        });

        const before = await receiptNow(g.gift);
        const own = await queueRefund(g, proposal);

        const now = async () => ({
          refunded: (await donorSees(g, user)).refunded,
          receipt: receiptChange(before, await receiptNow(g.gift)),
        });

        const alone = { refunded: 9500, receipt: "replaced" };
        const both = { refunded: 10_000, receipt: "withdrawn" };

        await savepoint(async () => {
          await settleRefund(g, own);
          await expect(now()).resolves.toEqual(alone);
          await settleRefund(g, waiting);
          await expect(now()).resolves.toEqual(both);
        });
        await savepoint(async () => {
          await settleRefund(g, waiting);
          await expect(now()).resolves.toEqual({
            refunded: 500,
            receipt: "replaced",
          });
          await settleRefund(g, own);
          await expect(now()).resolves.toEqual(both);
        });
        await savepoint(async () => {
          await settleRefund(g, waiting, "failed");
          await expect(now()).resolves.toEqual({
            refunded: 0,
            receipt: "unchanged",
          });
          await settleRefund(g, own);
          await expect(now()).resolves.toEqual(alone);
        });
      }));

    it("keeps the reason of each receipt version for a refund, a lost dispute and its reinstatement", () =>
      inTx(db, async () => {
        const g = await posted([10_000]);

        const reasons = async () =>
          (
            await kit.rows(
              "select fact_reason as reason from public.gift_receipt_facts where posted_gift_id=$1 order by facts_version",
              [g.gift],
            )
          )
            .slice(1)
            .map((row) => readText(row.reason));

        const part = await kit.event(g.stage, "dispute", "lost", 700);
        await expect(reasons()).resolves.toEqual(["dispute"]);
        await kit.event(g.stage, "dispute", "won", 700, part.id);
        await expect(reasons()).resolves.toEqual(["dispute", "dispute"]);
        await kit.event(g.stage, "refund", "succeeded", 300);
        const rest = await kit.event(g.stage, "dispute", "lost", 9700);
        await kit.event(g.stage, "dispute", "won", 9700, rest.id);
        await expect(reasons()).resolves.toEqual([
          "dispute",
          "dispute",
          "refund",
          "void",
          "dispute",
        ]);
      }));

    it("says when a gift becomes anonymous, named again, or stays as it is", () =>
      inTx(db, async () => {
        const g = await posted([10_000]);
        const user = await kit.login(g.A, g.donor);

        const receipt = await receiptNow(g.gift);
        expect(receipt).not.toBeNull();

        const shown: unknown[] = [];

        for (const anonymous of [true, true, false]) {
          const effect = await expectPreviewThenDonorSees(
            g,
            user,
            "anonymity_correction",
            { anonymous },
          );

          expect(effect.receipt).toBe("unchanged");
          await expect(receiptNow(g.gift)).resolves.toEqual(receipt);
          shown.push(effect);
        }

        expect(shown).toMatchObject([
          { anonymous: { from: false, to: true } },
          { anonymous: { from: true, to: true } },
          { anonymous: { from: true, to: false } },
        ]);
      }));

    it("says that a gift from another system has no receipt, and shows its void", () =>
      inTx(db, async () => {
        const g = await imported([5000, 2500]);
        const user = await kit.login(g.A, g.donor);
        await expect(
          expectPreviewThenDonorSees(g, user, "amount_correction", {
            amountCents: 6000,
          }),
        ).resolves.toMatchObject({ receipt: "none" });
        await expect(
          expectPreviewThenDonorSees(g, user, "imported_void", {}),
        ).resolves.toMatchObject({ receipt: "none", voided: true });
        expect(
          (
            await ask(g.admin, g, {
              action: "anonymity_correction",
              proposal: { anonymous: true },
            })
          ).code,
        ).toBe("55000");
      }));

    it("refuses what the command refuses, with the same words", () =>
      inTx(db, async () => {
        const g = await posted([6000, 4000]);
        const lineId = await kit.lineId(g.gift, 1);

        const refused: [PostedChangeAction, JsonObject][] = [
          ["amount_correction", { amountCents: 0 }],
          ["amount_correction", { amountCents: "100" }],
          ["amount_correction", { amountCents: 5000, note: "x" }],
          ["fund_correction", { fundId: "x", lineId }],
          ["fund_correction", { fundId: g.A.fund, lineId, note: "x" }],
          ["designation_correction", { designation: 1, lineId }],
          ["designation_correction", { designation: "A", lineId, note: "x" }],
          ["anonymity_correction", { anonymous: true, note: "x" }],
          ["fund_correction", { fundId: g.A.fund, lineId }],
          ["fund_correction", { fundId: g.A.fund }],
          ["designation_correction", { designation: "  ", lineId }],
          ["anonymity_correction", { anonymous: "yes" }],
          ["imported_void", {}],
        ];

        for (const [action, proposal] of refused) {
          const previewed = await ask(g.admin, g, { action, proposal });

          const command = await asCaller(
            db,
            g.admin,
            "select public.correct_posted_gift($1,$2,$3,$4,$5,'Reviewed change',true) r",
            [
              g.gift,
              await kit.revision(g.A.tenant, g.gift),
              randomUUID(),
              action,
              proposal,
            ],
          );

          expect(previewed.ok, `${action} preview`).toBe(false);
          expect(command.ok, `${action} command`).toBe(false);
          expect(
            { code: previewed.code, message: previewed.message },
            `${action} ${JSON.stringify(proposal)}`,
          ).toEqual({ code: command.code, message: command.message });
        }

        await expect(
          ask(g.admin, g, {
            action: "fund_correction",
            proposal: { fundId: g.B.fund, lineId },
          }),
        ).resolves.toMatchObject({
          ok: false,
          code: "22023",
          message: "Choose a fund this gift can move to.",
        });

        const refusedRefund = async (proposal: JsonObject) => {
          const shown = await ask(g.admin, g, { action: "refund", proposal });

          const command = await asCaller(
            db,
            g.admin,
            "select public.apply_posted_gift_item($1,$2,'refund',$3,$4,'Reviewed change',true) r",
            [
              g.gift,
              randomUUID(),
              proposal,
              await kit.revision(g.A.tenant, g.gift),
            ],
          );

          expect(shown.ok).toBe(false);
          expect({ code: shown.code, message: shown.message }).toEqual({
            code: command.code,
            message: command.message,
          });

          return shown.message;
        };

        const refusedRefunds: [JsonObject, string][] = [
          [{ amountCents: 10_001 }, "Refund exceeds available balance"],
          [{ amountCents: 0 }, "Invalid refund amount"],
          [{ amountCents: 100, note: "x" }, "Invalid refund amount"],
          [{ amountCents: 100, lines: [] }, "Invalid refund allocations"],
          [
            { amountCents: 100, lines: { [lineId]: "100" } },
            "Invalid refund allocations",
          ],
        ];

        for (const [proposal, message] of refusedRefunds) {
          await expect(refusedRefund(proposal)).resolves.toBe(message);
        }

        expect(
          (
            await ask(g.admin, g, {
              action: "refund",
              proposal: { amountCents: 100, lines: { [lineId]: 100 } },
            })
          ).ok,
        ).toBe(true);

        const unavailable: [string, unknown[]][] = [
          [
            `update public.payment_account_bindings b set status='disconnected'
               from public.donations d
              where d.id=$1 and b.id=d.payment_account_binding_id`,
            [g.stage.donation],
          ],
          [
            "delete from private.staff_refund_activation where tenant_id=$1",
            [g.A.tenant],
          ],
        ];

        for (const [sql, args] of unavailable) {
          await kit.rows("savepoint availability");
          await kit.rows("set local session_replication_role=replica");
          await kit.rows(sql, args);
          await kit.rows("set local session_replication_role=origin");
          await expect(refusedRefund({ amountCents: 100 })).resolves.toBe(
            "Refund unavailable",
          );
          await kit.rows("rollback to savepoint availability");
        }
      }));

    it("answers only the staff who may ask, request or decide, inside their organization", () =>
      inTx(db, async () => {
        const g = await posted([10_000]);
        const finance = await staff(db, g.A, "finance");
        const development = await staff(db, g.A, "development");
        const mobilizer = await staff(db, g.A, "mobilizer");
        const donor = await kit.login(g.A, g.donor);

        const change = {
          action: "amount_correction" as const,
          proposal: { amountCents: 7500 },
        };

        const refund = {
          action: "refund" as const,
          proposal: { amountCents: 100 },
        };

        const request = async (who: Staff) => {
          const asked = await asCaller(
            db,
            who,
            "select public.request_contribution_change($1,'amount_correction',$2,'Bank statement',true,$3,false) r",
            [g.gift, { amountCents: 7500, reviewedRevision: 0 }, randomUUID()],
          );

          expect(asked.ok, asked.message).toBe(true);

          return { request: readText(readCommand(asked.rows[0]).id) };
        };

        const asked = await request(development);
        const expected = effectOf(await ask(g.admin, g, change));
        expect(effectOf(await ask(development, g, change))).toEqual(expected);
        expect(effectOf(await ask(finance, g, change))).toEqual(expected);
        expect(effectOf(await ask(development, g, asked))).toEqual(expected);
        expect(effectOf(await ask(g.admin, g, asked))).toEqual(expected);

        const capabilities = async (who: Staff) =>
          readRows(
            await kit.rows(
              "select unnest(authz.assignment_capabilities($1)) as name",
              [who.assignment],
            ),
          ).map((row) => readText(row.name));

        expect(
          (await ask(finance, g, asked)).ok,
          "deciding takes the decision capability",
        ).toBe(
          (await capabilities(finance)).includes(
            "contributions.approve_corrections",
          ),
        );
        const refundEffect = effectOf(await ask(g.admin, g, refund));
        expect(effectOf(await ask(finance, g, refund))).toEqual(refundEffect);
        expect((await ask(development, g, refund)).code).toBe("42501");
        expect((await ask(mobilizer, g, asked)).code).toBe("42501");
        expect((await ask(donor, g, change)).code).toBe("42501");
        expect((await ask(g.adminB, g, change)).code).toBe("P0002");
        expect((await ask(g.adminB, g, asked)).code).toBe("P0002");
        expect((await ask(g.admin, g, { request: randomUUID() })).code).toBe(
          "P0002",
        );
        expect((await ask(g.admin, g, change, 7)).code).toBe("40001");
        expect((await ask(g.admin, g, asked, 7)).code).toBe("40001");
      }));

    it("writes nothing", () =>
      inTx(db, async () => {
        const g = await posted([6000, 3900], 100);

        const written = async () =>
          new Map(
            (
              await kit.rows(
                `select relid::regclass::text as name, (n_tup_ins+n_tup_upd+n_tup_del)::int as writes
                   from pg_stat_xact_all_tables where n_tup_ins+n_tup_upd+n_tup_del>0`,
              )
            ).map((row) => [readText(row.name), readInteger(row.writes)]),
          );

        const writtenBy = async (run: () => Promise<{ ok: boolean }>) => {
          const before = await written();
          expect((await run()).ok).toBe(true);

          return [...(await written())]
            .flatMap(([name, writes]) => {
              const added = writes - (before.get(name) ?? 0);

              return added === 0 ? [] : [`${name}: ${added}`];
            })
            .toSorted();
        };

        expect((await written()).get("posted_gifts")).toBeGreaterThan(0);

        const signingIn = await writtenBy(() =>
          asCaller(db, g.admin, "select 1"),
        );

        for (const [action, proposal] of [
          ["amount_correction", { amountCents: 5000 }],
          ["refund", { amountCents: 5000 }],
          ["anonymity_correction", { anonymous: true }],
        ] as const) {
          await expect(
            writtenBy(() => ask(g.admin, g, { action, proposal })),
          ).resolves.toEqual(signingIn);
        }
      }));

    it("refuses a correction while a refund waits for Stripe, as the command does", () =>
      inTx(db, async () => {
        const g = await posted([10_000]);
        const water = await newFund(g.A, "Clean Water");

        const requester = await staff(db, g.A, "mobilizer");

        const hide = {
          action: "anonymity_correction",
          proposal: { anonymous: true },
        } as const;

        const asksFirst = await ask(requester, g, hide);
        expect(effectOf(asksFirst)).toMatchObject({
          anonymous: { from: false, to: true },
        });
        const noRefundWaits = readCommand(asksFirst.rows[0]);

        const queued = await asCaller(
          db,
          g.admin,
          "select public.apply_posted_gift_item($1,$2,'refund',$3,$4,'Reviewed change',true) r",
          [
            g.gift,
            randomUUID(),
            { amountCents: 500 },
            await kit.revision(g.A.tenant, g.gift),
          ],
        );

        expect(queued.ok, queued.message).toBe(true);

        const asked = await ask(g.admin, g, {
          action: "fund_correction",
          proposal: { fundId: water },
        });

        expect(asked).toMatchObject({
          ok: false,
          code: "55000",
          message: "Refund pending for this gift",
        });
        expect(
          effectOf(
            await ask(g.admin, g, {
              action: "anonymity_correction",
              proposal: { anonymous: true },
            }),
          ),
        ).toMatchObject({ anonymous: { from: false, to: true } });

        expect(
          readCommand((await ask(requester, g, hide)).rows[0]),
          "a requester's answer, version included, is the same while a refund waits",
        ).toEqual(noRefundWaits);
        expect(
          effectOf(
            await ask(g.admin, g, {
              action: "refund",
              proposal: { amountCents: 9500 },
            }),
          ),
        ).toMatchObject({
          refunded: { from: 0, to: 9500 },
          receipt: "replaced",
          later: { waitingCents: 500, receipt: "withdrawn" },
        });
        await expect(
          ask(g.admin, g, {
            action: "refund",
            proposal: { amountCents: 9501 },
          }),
        ).resolves.toMatchObject({
          ok: false,
          message: "Refund exceeds available balance",
        });
      }));

    it("restores the earlier functions on rollback and applies again", () =>
      inTx(db, async () => {
        const functions = () =>
          kit.rows(
            `select p.oid::regprocedure::text as name, md5(pg_get_functiondef(p.oid)) as body,
                    p.proacl::text as grants, p.proowner::regrole::text as owner
               from pg_proc p join pg_namespace n on n.oid=p.pronamespace
              where n.nspname in ('public','private','tenant_guard')
                and p.proname in ('write_posted_correction','book_gift_effect','receipt_version_reason','receipt_change',
                                  'posted_change_effect','preview_posted_gift_change')
              order by 1`,
          );

        const forward = await functions();
        expect(forward).toHaveLength(7);
        await db.query(transactionBody(`rollback_${LATER_MIGRATION}`));
        await beforeOnlinePaymentLimit(db, async () => {
          await db.query(transactionBody(`rollback_${MIGRATION}`));
          const back = await functions();
          expect(back.map((row) => row.name)).toHaveLength(2);
          expect(back.map(({ grants, owner }) => ({ grants, owner }))).toEqual(
            forward
              .filter((row) => back.some((kept) => kept.name === row.name))
              .map(({ grants, owner }) => ({ grants, owner })),
          );
          await db.query(transactionBody(MIGRATION));
        });
        await db.query(transactionBody(LATER_MIGRATION));
        await expect(functions()).resolves.toEqual(forward);
      }));
  },
);
