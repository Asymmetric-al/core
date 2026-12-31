import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  asCaller,
  endClean,
  giftOf,
  IN_MIGRATE_JOB,
  inTx,
  paymentIntent,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  readInteger,
  readRow,
  readRows,
  readStagedGift,
  readText,
} from "../issue-2681/postgres-result";
import { answerOf, reference, settleKit } from "./settle-message-harness";
import type { StoppedItem } from "./settle-message-harness";

function outcomeOfPolicy(answer: Parameters<typeof answerOf>[0]) {
  expect(answer.ok, answer.message).toBe(true);
}

function nextCursor(value: unknown) {
  if (value === null || value === undefined) {
    return null;
  }

  const row = readRow(value);

  return { createdAt: readText(row.createdAt), id: readText(row.id) };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the rules of a decision about a refund or dispute message",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = settleKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    type Gift = Awaited<ReturnType<typeof kit.gift>>;

    async function failedRefund(options: { post?: boolean } = {}) {
      const f = await kit.gift(options);
      const { id } = await kit.refund(f, { status: "failed", currency: "eur" });

      return { f, id, seen: await kit.stopped(f.finance, id) };
    }

    async function outside() {
      const organization = await kit.organization();

      const id = await kit.unmatched({
        A: organization.A,
        pi: paymentIntent(),
      });

      return {
        ...organization,
        id,
        seen: await kit.stopped(organization.finance, id),
      };
    }

    const available = async (f: Gift) =>
      Number(
        readRow(
          (
            await db.query(
              "select private.available_dispute_cents($1,$2,null,null,null) cents",
              [f.A.tenant, f.id],
            )
          ).rows[0],
        ).cents,
      );

    const attention = async (tenant: string) =>
      readRows(
        (
          await db.query(
            "select issue_type,status from public.mission_control_attention_items where tenant_id=$1 order by created_at",
            [tenant],
          )
        ).rows,
      );

    it("keeps the reason in the record of the decision alone, and an audit row without it", () =>
      inTx(db, async () => {
        const { f, id, seen } = await failedRefund();

        answerOf(
          await kit.command(
            f.finance,
            id,
            seen.generation,
            "abandon",
            { seen: seen.message.seen, as: "no_money_moved" },
            { reason: "  Ada Giver told us by phone  " },
          ),
        );
        await expect(kit.decisions(id)).resolves.toEqual([
          {
            outcome: "abandoned",
            reason: "Ada Giver told us by phone",
            generation: seen.generation,
            actor_user_id: f.finance.user,
            assignment_id: f.finance.assignment,
          },
        ]);
        await expect(kit.audit(id)).resolves.toEqual([
          {
            user_id: f.finance.user,
            details: {
              outcome: "abandoned",
              generation: seen.generation,
              assignment_id: f.finance.assignment,
            },
          },
        ]);

        const elsewhere = JSON.stringify([
          await kit.event(id),
          await kit.tasks(id),
        ]);

        expect(elsewhere).not.toContain("Ada Giver");
      }));

    it.each(["ab", "x".repeat(501)])(
      "refuses a reason of the wrong length",
      (reason) =>
        inTx(db, async () => {
          const { f, id, seen } = await failedRefund();

          const answer = await kit.command(
            f.finance,
            id,
            seen.generation,
            "abandon",
            { seen: seen.message.seen, as: "no_money_moved" },
            { reason },
          );

          expect(answer.ok).toBe(false);
          await expect(kit.decisions(id)).resolves.toEqual([]);
        }),
    );

    it.each([
      ["no digest", "abandon", { as: "no_money_moved" }],
      ["a digest that isn't one", "retry", { seen: "yes" }],
      ["no choice", "abandon", { seen: "0".repeat(64) }],
      [
        "a choice with a new try",
        "retry",
        { seen: "0".repeat(64), as: "no_money_moved" },
      ],
      [
        "an identity without a new try",
        "abandon",
        { seen: "0".repeat(64), as: "no_money_moved", identify: true },
      ],
      ["an unknown field", "retry", { seen: "0".repeat(64), force: true }],
      ["an adoption", "adopt", { seen: "0".repeat(64) }],
    ] as const)("refuses %s", (_, action, choice) =>
      inTx(db, async () => {
        const { f, id, seen } = await failedRefund();

        await expect(
          kit.command(f.finance, id, seen.generation, action, { ...choice }),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
      }),
    );

    it("gives a repeated request its first answer and tells another person that it is decided", () =>
      inTx(db, async () => {
        const { f, id, seen } = await failedRefund();
        const other = await staff(db, f.A, "admin");

        expect(answerOf(await kit.settle(f.finance, seen))).toMatchObject({
          replayed: false,
        });
        expect(answerOf(await kit.settle(f.finance, seen))).toEqual({
          outcome: "abandoned",
          replayed: true,
        });

        for (const answer of [
          await kit.settle(other, seen),
          await kit.retry(f.finance, seen),
        ]) {
          expect(answer).toMatchObject({
            ok: false,
            code: "55000",
            hint: "PARKED_ALREADY_DECIDED",
          });
        }

        await expect(kit.decisions(id)).resolves.toHaveLength(1);
        await expect(kit.audit(id)).resolves.toHaveLength(1);
      }));

    it("refuses a decision about an earlier generation or another state", () =>
      inTx(db, async () => {
        const { f, id, seen } = await failedRefund();

        answerOf(await kit.retry(f.finance, seen));
        expect((await kit.run(id)).outcome).toBe("needs_review");
        const now = await kit.stopped(f.finance, id);
        const changed = "0".repeat(64);

        for (const [generation, digest] of [
          [now.generation + 1, now.message.seen],
          [now.generation, changed],
          [now.generation, seen.message.seen],
        ] as const) {
          await expect(
            kit.command(f.finance, id, generation, "abandon", {
              seen: digest,
              as: "no_money_moved",
            }),
          ).resolves.toMatchObject({
            ok: false,
            hint: "PARKED_GENERATION_CHANGED",
          });
        }
      }));

    it("refuses a message Giving still works on", () =>
      inTx(db, async () => {
        const { f, id, seen } = await failedRefund();
        answerOf(await kit.retry(f.finance, seen));
        const attempts = readInteger((await kit.event(id)).attempts);

        for (const [action, extra] of [
          ["retry", {}],
          ["abandon", { as: "no_money_moved" }],
        ] as const) {
          const answer = await kit.command(
            f.finance,
            id,
            attempts + 1,
            action,
            { seen: seen.message.seen, ...extra },
          );

          expect(answer).toMatchObject({
            ok: false,
            hint: "PARKED_GENERATION_CHANGED",
          });
        }
      }));

    it("shows and gives the decision only to a person with the right, in their own organization", () =>
      inTx(db, async () => {
        const { f, id, seen } = await failedRefund();
        const stranger = await staff(db, f.B, "admin");
        const without = await staff(db, f.A, "finance");

        await expect(kit.items(stranger)).resolves.toEqual([]);
        await expect(kit.settle(stranger, seen)).resolves.toMatchObject({
          ok: false,
          code: "P0002",
        });

        for (const answer of [
          await kit.settle(without, seen),
          await kit.retry(without, seen),
          await asCaller(
            db,
            without,
            "select public.parked_provider_work(null,null,50) r",
            [],
          ),
        ]) {
          expect(answer).toMatchObject({ ok: false, code: "42501" });
        }

        await expect(kit.event(id)).resolves.toMatchObject({
          status: "deferred",
        });
      }));

    it("refuses every decision while the organization is suspended", () =>
      inTx(db, async () => {
        const { f, id, seen } = await failedRefund();
        await db.query(
          "update public.tenants set status='suspended' where id=$1",
          [f.A.tenant],
        );

        for (const answer of [
          await kit.settle(f.finance, seen),
          await kit.retry(f.finance, seen),
        ]) {
          expect(answer.ok).toBe(false);
          expect(answer.code).toBe("42501");
        }

        await expect(kit.decisions(id)).resolves.toEqual([]);
      }));

    it("lets a settled message go everywhere that waited for it", () =>
      inTx(db, async () => {
        const f = await kit.gift();

        const { id } = await kit.dispute(f, {
          status: "won",
          currency: "eur",
        });

        const stage = readStagedGift(await giftOf(db, f.id)).id;
        outcomeOfPolicy(
          await asCaller(
            db,
            f.admin,
            "select public.set_auto_posting_enabled($1,true,'Post eligible gifts') r",
            [f.A.tenant],
          ),
        );
        await expect(kit.post(stage)).resolves.toMatchObject({
          outcome: "waiting",
        });
        await expect(attention(f.A.tenant)).resolves.toContainEqual({
          issue_type: "payment_dispute",
          status: "open",
        });

        answerOf(await kit.settle(f.finance, await kit.stopped(f.finance, id)));

        await expect(kit.tasks(id)).resolves.toMatchObject([
          { status: "completed" },
        ]);

        const open = (await attention(f.A.tenant)).filter(
          (row) => row.status === "open",
        );

        expect(open).toEqual([]);
        await expect(available(f)).resolves.toBe(10_000);
        await expect(kit.post(stage)).resolves.toMatchObject({
          outcome: "posted",
        });
        await expect(kit.money(f)).resolves.toMatchObject({
          posted: 10_000,
          refunded: 0,
        });
      }));

    it("keeps the task open while another message on the same payment waits", () =>
      inTx(db, async () => {
        const f = await kit.gift();

        const first = await kit.refund(f, {
          status: "failed",
          currency: "eur",
        });

        const second = await kit.refund(f, { currency: "eur" });

        answerOf(
          await kit.settle(f.finance, await kit.stopped(f.finance, first.id)),
        );
        await expect(kit.openTasks(f.A)).resolves.toHaveLength(1);
        await expect(kit.row(f.finance, second.id)).resolves.toBeDefined();
      }));

    it("keeps the task open while Core still waits for a dispute it holds", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        await kit.dispute(f);

        const failed = await kit.refund(f, {
          status: "failed",
          currency: "eur",
        });

        answerOf(
          await kit.settle(f.finance, await kit.stopped(f.finance, failed.id)),
        );
        await expect(kit.openTasks(f.A)).resolves.toHaveLength(1);
        await expect(kit.tasks(failed.id)).resolves.toMatchObject([
          { issue_type: "payment_dispute", status: "open" },
        ]);
      }));

    it("puts the task of a message tried again back to waiting", () =>
      inTx(db, async () => {
        const { f, id, seen } = await failedRefund();
        await db.query(
          "update public.mission_control_tasks set status='in_progress' where tenant_id=$1",
          [f.A.tenant],
        );
        answerOf(await kit.retry(f.finance, seen));
        await expect(kit.tasks(id)).resolves.toMatchObject([
          {
            status: "open",
            description: "Giving is trying this message again.",
          },
        ]);
      }));

    it.each(["dispute", "refund"] as const)(
      "keeps the money of a %s reserved while the message is tried again",
      (kind) =>
        inTx(db, async () => {
          const f = await kit.gift();
          await kit.refund(f, { amount: 5000 });

          const known = reference("dp");
          await kit.dispute(f, { id: known, amount: 4000 });

          const { id } =
            kind === "dispute"
              ? await kit.dispute(f, { id: known, amount: 6000 })
              : await kit.refund(f, { amount: 6000 });

          const held = await available(f);

          expect(held).toBe(0);
          answerOf(
            await kit.retry(f.finance, await kit.stopped(f.finance, id)),
          );
          await expect(kit.event(id)).resolves.toMatchObject({
            outcome: { review_retry: true },
          });
          await expect(available(f)).resolves.toBe(0);
          expect((await kit.run(id)).outcome).toBe("needs_review");
          await expect(available(f)).resolves.toBe(0);
        }),
    );

    it("holds a gift back from posting while its message is tried again", () =>
      inTx(db, async () => {
        const { f, seen } = await failedRefund();
        const stage = readStagedGift(await giftOf(db, f.id)).id;
        outcomeOfPolicy(
          await asCaller(
            db,
            f.admin,
            "select public.set_auto_posting_enabled($1,true,'Post eligible gifts') r",
            [f.A.tenant],
          ),
        );
        answerOf(await kit.retry(f.finance, seen));
        await expect(kit.post(stage)).resolves.toMatchObject({
          outcome: "waiting",
        });
        await expect(kit.money(f)).resolves.toMatchObject({ posted: null });
      }));

    it("tries a message again each time a person asks, beyond the usual number of attempts", () =>
      inTx(db, async () => {
        const { f, id } = await failedRefund();

        for (let n = 0; n < 10; n += 1) {
          answerOf(
            await kit.retry(f.finance, await kit.stopped(f.finance, id)),
          );
          await expect(kit.due([id])).resolves.toEqual([id]);
          expect((await kit.run(id)).outcome).toBe("needs_review");
        }

        await expect(kit.decisions(id)).resolves.toHaveLength(10);
      }));

    it("lists a new message about a payment that was settled as taken outside Core", () =>
      inTx(db, async () => {
        const { A, finance, id, seen } = await outside();
        answerOf(await kit.settle(finance, seen));

        const pi = readText(
          readRow(
            (
              await db.query(
                "select raw_payload#>>'{data,object,payment_intent}' pi from public.stripe_connect_events where id=$1",
                [id],
              )
            ).rows[0],
          ).pi,
        );

        const next = await kit.unmatched({ A, pi });

        await expect(kit.row(finance, next)).resolves.toBeDefined();
        await expect(kit.openTasks(A)).resolves.toHaveLength(1);
      }));

    it("doesn't touch the case of another account that names the same payment", () =>
      inTx(db, async () => {
        const { A, finance, seen, id } = await outside();
        const other = await outside();
        await db.query("set local session_replication_role=replica");
        await db.query(
          "update public.stripe_connect_events set raw_payload=jsonb_set(raw_payload,'{data,object,payment_intent}',(select raw_payload#>'{data,object,payment_intent}' from public.stripe_connect_events where id=$1)) where id=$2",
          [id, other.id],
        );
        await db.query("set local session_replication_role=origin");
        answerOf(await kit.settle(finance, seen));
        await expect(kit.caseRows(A)).resolves.toMatchObject([
          { resolution: "dismissed" },
        ]);
        await expect(kit.caseRows(other.A)).resolves.toMatchObject([
          { resolution: null },
        ]);
      }));

    it("pages through more stopped messages than one page holds, newest first and each once", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const sent: string[] = [];

        for (let n = 0; n < 5; n += 1) {
          sent.push((await kit.refund(f, { currency: "eur" })).id);
        }

        const found: string[] = [];
        let cursor: { createdAt: string; id: string } | null = null;

        do {
          const page = answerOf(
            await asCaller(
              db,
              f.finance,
              "select public.parked_provider_work($1,$2,2) r",
              [cursor?.createdAt ?? null, cursor?.id ?? null],
            ),
          );

          const items = readRows(Array.isArray(page.items) ? page.items : []);
          found.push(...items.map((row) => readText(row.id)));
          cursor = nextCursor(page.next);
        } while (cursor);

        expect(found).toHaveLength(5);
        expect(new Set(found)).toEqual(new Set(sent));
      }));

    it("doesn't show the provider's IDs or its message", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("re");
        const sent = await kit.refund(f, { id, currency: "eur" });
        const shown: StoppedItem = await kit.stopped(f.finance, sent.id);
        const text = JSON.stringify(shown.message);

        expect(text).not.toContain(id);
        expect(text).not.toContain(f.pi);
        expect(shown.message).not.toHaveProperty("identifies");
        expect(shown.message).not.toHaveProperty("payment");
      }));
  },
);
