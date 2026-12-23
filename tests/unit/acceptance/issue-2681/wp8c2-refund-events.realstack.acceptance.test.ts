import { randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  assert,
  beforeAll,
  afterAll,
  afterEach,
  describe,
  it,
  test,
  expect,
} from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  endClean,
  inTx,
  feeFund,
  seedTwoTenants,
  giftIntake,
  pay,
  giftOf,
  claimEvent,
  role,
  replica,
  storeEvent,
  attempt,
  staff,
  asCaller,
  outcomeOf,
  existingDonor,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";

import {
  accepted,
  noAnswer,
  provider,
  recordsOf,
  mailDeps,
  serviceClient,
} from "./wp8b-3-p3-harness";
import { receiptFiles, receiptTransport } from "./wp8b-3-mail-file-fixture";
import { sendStagedGiftReceipt } from "../../../../packages/api/src/giving/receipts";
import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("deferred refund accounting", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const files = receiptFiles(db);
  const { receiptClient, verifyTransport } = receiptTransport();

  const mailClient = () => ({
    ...serviceClient(ADMIN_URL),
    storage: files.storage,
  });

  beforeAll(() => db.connect());

  afterEach(verifyTransport);

  afterAll(() => endClean(db));

  async function rpc(sql: string, args: unknown[]) {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const result = await attempt(db, sql, args);
    await role(db, null);

    if (!result.ok) {
      throw new Error(`${result.code} ${result.message}`);
    }

    return readCommand(result.rows[0]);
  }

  async function fixture(lines: number[], post: boolean, hasFee = false) {
    const { A, B } = await seedTwoTenants(db);
    await db.query(
      "update public.legal_entities set tax_id='99-0011223' where id=$1",
      [A.entity],
    );
    const admin = await staff(db, A, "admin");
    outcomeOf(
      await asCaller(
        db,
        admin,
        "select public.set_auto_posting_enabled($1,true,$2) r",
        [A.tenant, "Post clean gifts"],
      ),
    );
    const email = `${randomUUID()}@example.test`;
    const donor = await existingDonor(db, A, { name: "Ada Giver", email });
    const fee = hasFee ? await feeFund(db, A) : undefined;

    const intake = await giftIntake(db, A, {
      lines: lines.map((amount, i) =>
        fee && i === lines.length - 1
          ? { amount, fund: fee, fee: true }
          : { amount },
      ),
      contact: { email, first: "Ada", last: "Giver" },
    });

    const { pi } = await pay(db, intake);
    const gift = readStagedGift(await giftOf(db, intake.donationId));

    const posted = post
      ? await rpc("select public.auto_post_staged_gift($1) r", [gift.id])
      : undefined;

    expect(posted?.outcome).toBe(post ? "posted" : undefined);

    const held = post
      ? await db.query(
          "update private.receipt_reissues set mail_disposition='held' where tenant_id=$1 and previous_facts_id is null and mail_disposition is null",
          [A.tenant],
        )
      : undefined;

    expect(
      held?.rowCount,
      "D-18, AL-2681 RC1-9: the posted gift's first target is held as one posted before the hold lifted, so a staff send still owns it",
    ).toBe(post ? 1 : undefined);

    return {
      A,
      B,
      pi,
      donor,
      admin,
      stage: gift.id,
      donation: intake.donationId,
    };
  }

  async function event(
    side: Side,
    pi: string,
    amount: number,
    id = `re_${randomUUID().replaceAll("-", "")}`,
    status = "succeeded",
  ) {
    const type = status === "failed" ? "refund.failed" : "refund.updated";

    const e = await storeEvent(db, side, {
      type,
      payload: (base) => ({
        ...base,
        data: {
          object: {
            object: "refund",
            id,
            amount,
            currency: "usd",
            status,
            payment_intent: pi,
          },
        },
      }),
    });

    const c = await claimEvent(db, e.id);
    await expect(
      rpc("select public.defer_payment_event($1,$2) r", [e.id, c.attempt]),
    ).resolves.toMatchObject({ outcome: "deferred" });

    return { event: e.id, refund: id };
  }

  async function drain(id: string) {
    const claim = await rpc("select public.claim_deferred_refund($1) r", [id]);
    expect(claim).toMatchObject({ claimed: true });

    return await rpc("select public.reduce_deferred_refund($1,$2) r", [
      id,
      claim.attempt,
    ]);
  }

  async function totals(tenant: string, donor: string) {
    return readRow(
      (
        await db.query(
          "select given_cents::int,gift_count::int from public.donor_portal_login_lifetime($1,$2,null)",
          [tenant, donor],
        )
      ).rows[0],
    );
  }

  it("nets one confirmed refund once, even after suspension, and reinstates only the original allocations after failure", () =>
    inTx(db, async () => {
      const f = await fixture([6000, 4000], true);
      const a = await event(f.A, f.pi, 3000);
      await db.query(
        "update public.tenants set status='suspended' where id=$1",
        [f.A.tenant],
      );
      await db.query(
        "update public.payment_account_bindings set status='restricted' where id=$1",
        [f.A.binding],
      );
      await drain(a.event);

      const entries = await db.query(
        "select e.amount_delta_cents::int cents,e.actor_user_id from public.posted_gift_entries e join public.posted_gift_lines l on l.id=e.posted_gift_line_id where e.tenant_id=$1 order by l.line_number",
        [f.A.tenant],
      );

      expect(entries.rows).toEqual([
        { cents: -1800, actor_user_id: null },
        { cents: -1200, actor_user_id: null },
      ]);
      await drain((await event(f.A, f.pi, 3000, a.refund)).event);
      await expect(totals(f.A.tenant, f.donor)).resolves.toEqual({
        given_cents: 7000,
        gift_count: 1,
      });
      await drain((await event(f.A, f.pi, 3000, a.refund, "failed")).event);

      const reinstated = await db.query(
        "select e.amount_delta_cents::int cents from public.posted_gift_entries e join public.posted_gift_lines l on l.id=e.posted_gift_line_id where e.tenant_id=$1 and e.entry_kind='refund_reinstatement' order by l.line_number",
        [f.A.tenant],
      );

      expect(
        reinstated.rows.map((row) => readRow(row).cents),
        "Frozen suite, strengthened only (AL-2671 lane A4, wp8c-2 #4): the totals alone cannot show that each line gets back exactly what its own reversal took",
      ).toEqual([1800, 1200]);
      await drain((await event(f.A, f.pi, 3000, a.refund)).event);
      await expect(totals(f.A.tenant, f.donor)).resolves.toEqual({
        given_cents: 10_000,
        gift_count: 1,
      });
    }));

  it("a signed refund on one organization's account that names another organization's payment changes neither gift and waits for evidence", () =>
    inTx(db, async () => {
      const a = await fixture([10_000], true);
      const b = await fixture([6000, 4000], true);

      const records = async (f: typeof a) =>
        readRow(
          (
            await db.query(
              `select
                (select to_jsonb(d) from public.donations d where d.id=$2) donation,
                (select to_jsonb(s) from public.staged_gifts s where s.id=$3) stage,
                (select jsonb_agg(to_jsonb(p) order by p.id) from public.posted_gifts p where p.donation_id=$2) gift,
                (select jsonb_agg(to_jsonb(l) order by l.id) from public.posted_gift_lines l where l.tenant_id=$1) lines,
                (select jsonb_agg(to_jsonb(e) order by e.id) from public.posted_gift_entries e where e.tenant_id=$1) entries,
                (select jsonb_agg(to_jsonb(r) order by r.refund_id) from private.gift_refunds r where r.tenant_id=$1 or r.donation_id=$2) refunds,
                (select jsonb_agg(to_jsonb(o) order by o.id) from public.payment_observations o where o.tenant_id=$1 or o.donation_id=$2) observations`,
              [f.A.tenant, f.donation, f.stage],
            )
          ).rows[0],
        );

      const before = { a: await records(a), b: await records(b) };
      expect(before.a.gift).not.toBeNull();
      expect(before.b.gift).not.toBeNull();
      expect(before.b.refunds).toBeNull();

      const foreign = await event(a.A, b.pi, 3000);
      await expect(drain(foreign.event)).resolves.toMatchObject({
        outcome: "waiting_for_evidence",
      });
      expect({ a: await records(a), b: await records(b) }).toEqual(before);

      const stored = await db.query(
        "select tenant_id,processing_status,processing_outcome->>'outcome' outcome from public.stripe_connect_events where id=$1",
        [foreign.event],
      );

      expect(stored.rows).toEqual([
        {
          tenant_id: a.A.tenant,
          processing_status: "deferred",
          outcome: "waiting_for_evidence",
        },
      ]);

      const own = await event(b.A, b.pi, 3000, foreign.refund);
      await expect(drain(own.event)).resolves.toMatchObject({
        outcome: "applied",
      });
      await expect(totals(b.A.tenant, b.donor)).resolves.toEqual({
        given_cents: 7000,
        gift_count: 1,
      });
      await expect(records(a)).resolves.toEqual(before.a);
    }));

  it.each([4000, 10_000])(
    "applies a pre-post refund of %i at the original posting boundary",
    (amount) =>
      inTx(db, async () => {
        const f = await fixture([10_000], false);
        await drain((await event(f.A, f.pi, amount)).event);
        const stage = await giftOf(db, f.donation);
        expect(stage?.status).toBe(amount === 10_000 ? "refunded" : "posted");
        await expect(totals(f.A.tenant, f.donor)).resolves.toEqual({
          given_cents: 10_000 - amount,
          gift_count: amount === 10_000 ? 0 : 1,
        });

        const facts = await db.query(
          "select total_amount_cents::int cents from public.gift_receipt_facts where tenant_id=$1 order by facts_version",
          [f.A.tenant],
        );

        expect(readRows(facts.rows).at(-1)?.cents).toBe(
          amount === 10_000 ? undefined : 6000,
        );
      }),
  );

  it("uses the stored named allocation and leaves a remaining fee visible until full refund", () =>
    inTx(db, async () => {
      const f = await fixture([100, 3], true, true);

      const gift = readRowId(
        (
          await db.query(
            "select id from public.posted_gifts where donation_id=$1",
            [f.donation],
          )
        ).rows[0],
      );

      const line = readRowId(
        (
          await db.query(
            "select id from public.posted_gift_lines where posted_gift_id=$1 and not is_fee_cover",
            [gift],
          )
        ).rows[0],
      );

      const a = await event(f.A, f.pi, 100);
      await db.query(
        "insert into private.gift_refunds(tenant_id,donation_id,account,livemode,refund_id,amount,currency,state,named_lines) values($1,$2,$3,false,$4,100,'usd','pending',$5)",
        [f.A.tenant, f.donation, f.A.account, a.refund, { [line]: 100 }],
      );
      await drain(a.event);
      await expect(totals(f.A.tenant, f.donor)).resolves.toEqual({
        given_cents: 3,
        gift_count: 1,
      });
      await drain((await event(f.A, f.pi, 3)).event);
      await expect(totals(f.A.tenant, f.donor)).resolves.toEqual({
        given_cents: 0,
        gift_count: 0,
      });
      expect(
        (
          await db.query(
            "select fact_reason,total_amount_cents::int cents from public.gift_receipt_facts where posted_gift_id=$1 order by facts_version desc limit 1",
            [gift],
          )
        ).rows[0],
      ).toEqual({ fact_reason: "void", cents: 0 });
      await drain((await event(f.A, f.pi, 100, a.refund, "failed")).event);
      await expect(totals(f.A.tenant, f.donor)).resolves.toEqual({
        given_cents: 100,
        gift_count: 1,
      });
    }));

  it("rounds the fee with the designated cents, breaks ties consistently, and clamps a second refund to the remaining lines", () =>
    inTx(db, async () => {
      const f = await fixture([2, 2, 1], true, true);
      await drain((await event(f.A, f.pi, 3)).event);

      const lines = () =>
        db.query(
          "select l.line_number,(l.amount+coalesce(sum(e.amount_delta_cents),0))::int cents from public.posted_gift_lines l left join public.posted_gift_entries e on e.posted_gift_line_id=l.id where l.tenant_id=$1 group by l.id order by l.line_number",
          [f.A.tenant],
        );

      expect((await lines()).rows.map((r) => readRow(r).cents)).toEqual([
        1, 1, 0,
      ]);
      await drain((await event(f.A, f.pi, 2)).event);
      expect((await lines()).rows.map((r) => readRow(r).cents)).toEqual([
        0, 0, 0,
      ]);
    }));

  it("fences old and foreign attempts and reuses a task only while staff can still act on it", () =>
    inTx(db, async () => {
      const f = await fixture([10_000], true);
      const a = await event(f.A, f.pi, 100);

      const taskFor = async (id: string) =>
        readRow(
          (
            await db.query(
              "select task_id from public.mission_control_task_links where tenant_id=$1 and record_type='stripe_connect_event' and record_id=$2",
              [f.A.tenant, id],
            )
          ).rows[0],
        ).task_id;

      const task = await taskFor(a.event);
      await expect(
        rpc("select public.claim_deferred_refund($1) r", [a.event]),
      ).resolves.toMatchObject({ claimed: true });
      await expect(
        rpc("select public.reduce_deferred_refund($1,1) r", [a.event]),
      ).rejects.toThrow("55000");
      await expect(
        rpc("select tenant_guard.reduce_deferred_refund($1,$2,2) r", [
          f.B.tenant,
          a.event,
        ]),
      ).rejects.toThrow("42501");
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "select count(*)::int n from public.posted_gift_entries where tenant_id=$1",
                [f.B.tenant],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
      await db.query(
        "update public.mission_control_tasks set status='in_progress' where id=$1",
        [task],
      );
      const b = await event(f.A, f.pi, 100);
      await expect(taskFor(b.event)).resolves.toBe(task);
      await db.query(
        "update public.mission_control_tasks set status='completed',completed_at=now() where id=$1",
        [task],
      );
      const c = await event(f.A, f.pi, 100);
      await expect(taskFor(c.event)).resolves.not.toBe(task);
    }));

  async function commit<T>(fn: () => Promise<T>) {
    await db.query("begin");

    try {
      const r = await fn();
      await db.query("commit");

      return r;
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
  }

  it.each(["sent", "accepted after refund", "lost response"])(
    "links one correction when a receipt has a %s outcome (D-18, AL-2681 RC1-9: a later money target is released, and a fresh send of a head whose file is not ready waits)",
    async (variant) => {
      const f = await commit(() => fixture([10_000], true));
      await files.readyFile(f.A.tenant, f.stage);

      const release = Promise.withResolvers<undefined>();
      const called = Promise.withResolvers<undefined>();

      const fake = provider([
        async () => {
          called.resolve(undefined);
          await release.promise;

          return variant === "lost response" ? noAnswer() : accepted();
        },
      ]);

      const sending = sendStagedGiftReceipt({
        supabaseAdmin: receiptClient(mailClient()),
        tenantId: f.A.tenant,
        stagedGiftId: readText(f.stage),
        mail: mailDeps(ADMIN_URL, fake.send),
      });

      try {
        await Promise.race([
          called.promise,
          sending.then(() => {
            throw new Error("receipt never submitted");
          }),
        ]);

        if (variant === "sent") {
          release.resolve(undefined);
          await sending;
        }

        const before = readRow((await recordsOf(db, f.A.tenant))[0]);
        expect(before.status).toBe(variant === "sent" ? "sent" : "submitting");

        const correctionLinks = async () => ({
          corrections: readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from private.refund_receipt_corrections where tenant_id=$1 and delivery_id=$2",
                  [f.A.tenant, before.id],
                )
              ).rows[0],
            ).n,
          ),
          targets: (
            await db.query(
              `select g.donation_id, f.facts_version, f.total_amount_cents::int as cents,
                    q.mail_reason, q.mail_disposition
             from private.receipt_reissues q
             join public.gift_receipt_facts f on f.tenant_id=q.tenant_id and f.id=q.successor_facts_id
             join public.posted_gifts g on g.tenant_id=f.tenant_id and g.id=f.posted_gift_id
             where q.tenant_id=$1 and g.donation_id=$2 and q.previous_facts_id is null
               and f.facts_version > 1`,
              [f.A.tenant, f.donation],
            )
          ).rows,
        });

        const successor = {
          corrections: 0,
          targets: [
            {
              donation_id: f.donation,
              facts_version: 2,
              cents: 6000,
              mail_reason: "money",
              mail_disposition: null,
            },
          ],
        };

        const a = await commit(async () => {
          const e = await event(f.A, f.pi, 4000);
          await drain(e.event);

          return e;
        });

        const beforeRelease =
          variant === "sent" ? await correctionLinks() : undefined;

        expect(beforeRelease).toEqual(
          variant === "sent" ? successor : undefined,
        );

        release.resolve(undefined);
        await sending.catch(() => undefined);
        await commit(async () => {
          await drain((await event(f.A, f.pi, 4000, a.refund)).event);
        });
        const after = readRow((await recordsOf(db, f.A.tenant))[0]);
        expect(after).toMatchObject({
          id: before.id,
          request_digest: before.request_digest,
          consent: before.consent,
          status: variant === "lost response" ? "unknown" : "sent",
        });
        await expect(correctionLinks()).resolves.toEqual(successor);
        expect(fake.calls).toHaveLength(1);
      } finally {
        release.resolve(undefined);
        await sending.catch(() => undefined);
      }
    },
  );

  it("drains an aggregate refund by distinct refund IDs and records the full pre-post observation", () =>
    inTx(db, async () => {
      const f = await fixture([10_000], false);

      const refunds = [4000, 6000].map((amount) => ({
        id: `re_${randomUUID().replaceAll("-", "")}`,
        object: "refund",
        payment_intent: f.pi,
        currency: "usd",
        amount,
        status: "succeeded",
      }));

      const incoming = await storeEvent(db, f.A, {
        type: "charge.refunded",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: "charge",
              id: "ch_aggregate",
              currency: "usd",
              payment_intent: f.pi,
              amount_refunded: 10_000,
              refunds: { data: refunds },
            },
          },
        }),
      });

      const c = await claimEvent(db, incoming.id);
      await rpc("select public.defer_payment_event($1,$2) r", [
        incoming.id,
        c.attempt,
      ]);
      await drain(incoming.id);
      expect(
        (
          await db.query(
            "select amount::int from public.payment_observations where event_id=$1 and effect_kind='refund_confirmed'",
            [incoming.id],
          )
        ).rows,
      ).toEqual([{ amount: 10_000 }]);
      expect((await giftOf(db, f.donation))?.status).toBe("refunded");
      const [firstRefund] = refunds;
      assert.isDefined(firstRefund);
      await drain(
        (await event(f.A, f.pi, 4000, firstRefund.id, "failed")).event,
      );
      expect((await giftOf(db, f.donation))?.status).toBe("needs_review");
      await drain(
        (await event(f.A, f.pi, 4000, firstRefund.id, "failed")).event,
      );
      await expect(
        rpc("select public.auto_post_staged_gift($1) r", [f.stage]),
      ).resolves.not.toMatchObject({ outcome: "posted" });
    }));

  it.each([true, false])(
    "preserves a legacy refund when its old account is known: %s",
    (known) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const donor = await existingDonor(db, A, { name: "Legacy Giver" });

        const pi = `pi_${randomUUID().replaceAll("-", "")}`;
        const id = `re_${randomUUID().replaceAll("-", "")}`;

        const legacy = readRow(
          (
            await db.query(
              "insert into public.donations(tenant_id,donor_id,amount,refund_amount,status,currency,stripe_payment_intent_id,stripe_refund_ids) values($1,$2,10000,4000,'completed','usd',$3,array[$4]) returning id",
              [A.tenant, donor, pi, id],
            )
          ).rows[0],
        );

        await db.query(
          "insert into public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state,provider_reference_id,provider_outcome,finalized_at) values($1,$2,$3,4000,'finalized',$4,$5,now())",
          [A.tenant, legacy.id, randomUUID(), id, { status: "succeeded" }],
        );

        if (known) {
          const evidence = {
            id,
            object: "refund",
            status: "succeeded",
            amount: 4000,
            currency: "usd",
            payment_intent: pi,
          };

          await replica(
            db,
            `insert into public.stripe_raw_events(tenant_id,donation_id,stripe_event_id,event_type,livemode,stripe_account,payment_intent_id,payload_sha256,signature_header_present,processing_status,raw_payload) values($1,$2,$3,'refund.updated',false,$4,$5,repeat('a',64),true,'processed',$6)`,
            [
              A.tenant,
              legacy.id,
              `evt_${randomUUID()}`,
              A.account,
              pi,
              {
                type: "refund.updated",
                account: A.account,
                livemode: false,
                data: { object: evidence },
              },
            ],
          );
        }

        await db.query("select private.import_legacy_refund_effects()");
        expect(
          (
            await db.query(
              "select amount::int from private.legacy_refund_effects where tenant_id=$1 and donation_id=$2 and refund_id=$3",
              [A.tenant, legacy.id, id],
            )
          ).rows,
        ).toEqual([{ amount: 4000 }]);
        const e = await event(A, pi, 4000, id);
        await expect(drain(e.event)).resolves.toMatchObject({
          outcome: known ? "applied" : "needs_review",
        });
        await expect(totals(A.tenant, donor)).resolves.toEqual({
          given_cents: 6000,
          gift_count: 1,
        });
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.posted_gift_entries where tenant_id=$1",
                  [A.tenant],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
      }),
  );

  it.each(["pending", "fresh partial", "fresh void"])(
    "withholds an initial receipt (%s) without submitting it (D-18, AL-2681 RC1-9: a later money target is released, and a fresh send of a head whose file is not ready waits)",
    async (variant) => {
      const f = await commit(() => fixture([10_000], true));

      if (variant === "pending") {
        await files.readyFile(f.A.tenant, f.stage);
      }

      const client = mailClient();
      const fake = provider([accepted()]);

      const gate = Promise.withResolvers<undefined>();
      const opened = Promise.withResolvers<undefined>();

      const refund = () =>
        commit(
          async () =>
            await drain(
              (await event(f.A, f.pi, variant === "fresh void" ? 10_000 : 4000))
                .event,
            ),
        );

      const pending = variant === "pending";
      let readyCount: number | null | undefined;

      if (!pending) {
        await refund();

        const ready = await db.query(
          "SELECT 1 FROM public.gift_receipt_files WHERE tenant_id=$1 AND status='ready'",
          [f.A.tenant],
        );

        readyCount = ready.rowCount;
      }

      expect(readyCount).toBe(pending ? undefined : 0);

      const delivery = sendStagedGiftReceipt({
        supabaseAdmin: receiptClient({
          ...client,
          rpc: async (name: string, args: Parameters<typeof client.rpc>[1]) => {
            if (
              name === "mail_delivery_claim_anchored" &&
              variant === "pending"
            ) {
              opened.resolve(undefined);
              await gate.promise;
            }

            return await client.rpc(name, args);
          },
        }),
        tenantId: f.A.tenant,
        stagedGiftId: readText(f.stage),
        mail: mailDeps(ADMIN_URL, fake.send),
      });

      const sending = (async () => {
        try {
          await delivery;

          return null;
        } catch (error) {
          if (!(error instanceof Error)) {
            throw error;
          }

          return error.message;
        }
      })();

      try {
        if (variant === "pending") {
          await Promise.race([
            opened.promise,
            sending.then(() => {
              throw new Error("Initial receipt did not reach claim");
            }),
          ]);
        }

        const beforeRefund = pending
          ? (await recordsOf(db, f.A.tenant))[0]
          : undefined;

        expect(beforeRefund?.status).toBe(pending ? "pending" : undefined);

        if (pending) {
          await refund();
        }

        const held = pending ? [(await recordsOf(db, f.A.tenant))[0]] : [];
        expect.soft(held).toMatchObject(
          pending
            ? [
                {
                  status: "not_sent",
                  error_code: "receipt_superseded",
                },
              ]
            : [],
        );
      } finally {
        gate.resolve(undefined);
      }

      expect.soft(fake.calls).toHaveLength(0);
      const freshPartial = variant === "fresh partial";
      expect
        .soft(await sending)
        .toMatch(
          freshPartial ? /receipt PDF is not ready/i : /corrected receipt/i,
        );
      expect.soft(fake.calls).toHaveLength(0);
      const recorded = await recordsOf(db, f.A.tenant);

      const first = freshPartial ? undefined : readRow(recorded[0]);

      expect(
        first
          ? { status: first.status, error_code: first.error_code }
          : recorded,
      ).toEqual(
        freshPartial
          ? []
          : { status: "not_sent", error_code: "receipt_superseded" },
      );
    },
  );

  it("parks more than one page of review cases without starving new evidence or admitting a direct retry", () =>
    inTx(db, async () => {
      const f = await fixture([10_000], true);
      const parked: string[] = [];

      for (let i = 0; i < 26; i++) {
        const bad = await event(f.A, f.pi, 15_000);
        await expect(drain(bad.event)).resolves.toMatchObject({
          outcome: "needs_review",
        });
        parked.push(bad.event);
      }

      const fresh = await event(f.A, f.pi, 10);
      await db.query(
        "update public.stripe_connect_events set next_attempt_at=timestamptz '1900-01-01' where id=any($1)",
        [parked],
      );
      await db.query(
        "update public.stripe_connect_events set next_attempt_at=timestamptz '1900-01-02' where id=$1",
        [fresh.event],
      );

      const due = await db.query(
        "select id from public.money_due_work(25) where kind='refund_event' and tenant_id=$1",
        [f.A.tenant],
      );

      expect.soft(due.rows.map((r) => readRow(r).id)).toEqual([fresh.event]);
      await expect(
        rpc("select public.claim_deferred_refund($1) r", [parked[0]]),
      ).resolves.toMatchObject({ claimed: false });
    }));

  it.each(["whole gift", "named line"])(
    "parks a refund larger than its current corrected allocation (%s)",
    (mode) =>
      inTx(db, async () => {
        const f = await fixture([8000, 2000], true);

        const gift = readRowId(
          (
            await db.query(
              "select id from public.posted_gifts where donation_id=$1",
              [f.donation],
            )
          ).rows[0],
        );

        const finance = await staff(db, f.A, "finance");
        await db.query(`create function pg_temp.correct_current_amount(uuid) returns uuid language sql security definer set search_path='' as $$
      select private.append_posted_gift_successor($1,0,gen_random_uuid(),'amount_correction','{"amountCents":4000}','Reviewed correction',true) $$;
      grant execute on function pg_temp.correct_current_amount(uuid) to authenticated`);
        expect(
          (
            await asCaller(
              db,
              finance,
              "select pg_temp.correct_current_amount($1)",
              [gift],
            )
          ).ok,
        ).toBe(true);
        const amount = mode === "whole gift" ? 5000 : 1000;
        const e = await event(f.A, f.pi, amount);

        if (mode === "named line") {
          await db.query(
            `insert into private.gift_refunds(tenant_id,donation_id,account,livemode,refund_id,amount,currency,state,named_lines)
      select $1,$2,$3,false,$4,$5,'usd','pending',jsonb_build_object(l.id::text,$5::bigint) from public.posted_gift_lines l where l.posted_gift_id=$6 and l.line_number=2`,
            [f.A.tenant, f.donation, f.A.account, e.refund, amount, gift],
          );
        }

        await expect(drain(e.event)).resolves.toMatchObject({
          outcome: "needs_review",
        });
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.posted_gift_entries where posted_gift_id=$1 and entry_kind='refund_reversal'",
                  [gift],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
      }),
  );

  it.each([false, true])(
    "keeps the confirmed partial amount visible for manual posting with a matching finalized attempt=%s",
    (finalized) =>
      inTx(db, async () => {
        const f = await fixture([10_000], false);
        const admin = await staff(db, f.A, "admin");
        const finance = await staff(db, f.A, "finance");

        outcomeOf(
          await asCaller(
            db,
            admin,
            "select public.set_auto_posting_enabled($1,false,$2) r",
            [f.A.tenant, "Staff posting"],
          ),
        );
        const e = await event(f.A, f.pi, 4000);

        if (finalized) {
          await db.query(
            `insert into public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state,provider_outcome,provider_reference_id,finalized_at)
      values($1,$2,$3,4000,'finalized','{"status":"succeeded"}',$3,now())`,
            [f.A.tenant, f.donation, e.refund],
          );
        }

        expect
          .soft(await drain(e.event))
          .toMatchObject({ outcome: "awaiting_staff_posting" });

        const balance = async () =>
          Number(
            readRow(
              (
                await db.query(
                  "select refund_amount from public.donations where id=$1",
                  [f.donation],
                )
              ).rows[0],
            ).refund_amount,
          );

        expect.soft(await balance()).toBe(4000);

        const stage = readRow(
          (
            await db.query(
              "select status,updated_at::text revision from public.staged_gifts where id=$1",
              [f.stage],
            )
          ).rows[0],
        );

        expect(stage.status).not.toBe("posted");
        expect(
          (
            await db.query(
              "select t.issue_type,t.status from public.stripe_connect_events e join public.mission_control_tasks t on t.id=(e.processing_outcome->>'task_id')::uuid where e.id=$1",
              [e.event],
            )
          ).rows[0],
        ).toMatchObject({
          issue_type: "payment_refund_review",
          status: "open",
        });

        const posted = await asCaller(
          db,
          finance,
          "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
          [
            f.A.tenant,
            f.stage,
            stage.revision,
            randomUUID(),
            "Post reviewed partial refund",
          ],
        );

        expect(posted.ok, posted.message).toBe(true);
        await expect(balance()).resolves.toBe(4000);
        await expect(totals(f.A.tenant, f.donor)).resolves.toMatchObject({
          given_cents: 6000,
        });
      }),
  );

  it("posts the net amount only after the last deferred sibling settles", () =>
    inTx(db, async () => {
      const f = await fixture([10_000], false);

      const a = await event(f.A, f.pi, 2000);
      const b = await event(f.A, f.pi, 2500);

      await drain(a.event);
      expect(readStagedGift(await giftOf(db, f.donation)).status).not.toBe(
        "posted",
      );
      await drain(b.event);
      expect(readStagedGift(await giftOf(db, f.donation)).status).toBe(
        "posted",
      );
      await expect(totals(f.A.tenant, f.donor)).resolves.toMatchObject({
        given_cents: 5500,
      });
    }));

  it("subtracts a later 1001-cent named refund once from the historical corrected allocations", () =>
    inTx(db, async () => {
      const f = await fixture([3000, 3000], true);

      const g = readRowId(
        (
          await db.query(
            "select id from public.posted_gifts where donation_id=$1",
            [f.donation],
          )
        ).rows[0],
      );

      await allowOlderEntriesWithoutLine(db);
      await db.query(
        "insert into public.posted_gift_entries(tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,source_key,amount_delta_cents,effective_at,created_at) values($1,$2,$3,'usd','correction_delta','opening-correction',1000,now()-interval '1 day',now()-interval '1 day')",
        [f.A.tenant, g, f.A.entity],
      );
      await db.query(
        "insert into public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,source_key,amount_delta_cents) select tenant_id,posted_gift_id,id,legal_entity_id,currency,'refund_reversal','named-debit',-1001 from public.posted_gift_lines where posted_gift_id=$1 and line_number=1",
        [g],
      );

      const balances = await db.query(
        "select effective_amount_cents::int cents from private.posted_gift_current_lines where posted_gift_id=$1 order by line_number",
        [g],
      );

      expect(balances.rows).toEqual([{ cents: 2499 }, { cents: 3500 }]);
    }));

  it("uses the remaining fee when correcting the gift and zeroes the fee after a full refund", () =>
    inTx(db, async () => {
      const f = await fixture([9900, 100], true, true);

      const gift = readRowId(
        (
          await db.query(
            "select id from public.posted_gifts where donation_id=$1",
            [f.donation],
          )
        ).rows[0],
      );

      const lines = async () =>
        readRows(
          (
            await db.query(
              "select amount::int cents from public.line_based_gift_lines($1,array[$2::uuid]) order by line_number",
              [f.A.tenant, f.donation],
            )
          ).rows,
        );

      await db.query("savepoint before_refund");
      await drain((await event(f.A, f.pi, 10_000)).event);
      await expect(lines()).resolves.toEqual([{ cents: 0 }, { cents: 0 }]);
      await db.query("rollback to savepoint before_refund");
      await drain((await event(f.A, f.pi, 1000)).event);
      await expect(lines()).resolves.toEqual([{ cents: 8910 }, { cents: 90 }]);

      const policy = await asCaller(
        db,
        f.admin,
        "select public.set_contribution_approval_policy('one_approver','{}','{}','Reviewed policy',true) r",
        [],
      );

      expect(policy.ok, policy.message).toBe(true);

      const corrected = await asCaller(
        db,
        f.admin,
        "select public.correct_posted_gift($1,1,$2,'amount_correction',$3,'Reviewed net gift',true) r",
        [gift, randomUUID(), { amountCents: 95 }],
      );

      expect(corrected.ok, corrected.message).toBe(true);
      await expect(lines()).resolves.toEqual([{ cents: 5 }, { cents: 90 }]);
    }));

  it("an earlier failed refund cannot authorize a new receipt after another refund voids the gift", () =>
    inTx(db, async () => {
      const f = await fixture([10_000], true);
      const first = await event(f.A, f.pi, 10_000);
      await drain(first.event);
      await drain(
        (await event(f.A, f.pi, 10_000, first.refund, "failed")).event,
      );
      await drain((await event(f.A, f.pi, 10_000)).event);

      const result = await attempt(
        db,
        `insert into public.gift_receipt_facts select (jsonb_populate_record(NULL::public.gift_receipt_facts,
       to_jsonb(f) || jsonb_build_object('id',gen_random_uuid(),'facts_version',5,'fact_reason','refund'))).* from public.gift_receipt_facts f where f.tenant_id=$1 and f.facts_version=3`,
        [f.A.tenant],
      );

      expect(result).toMatchObject({ ok: false, code: "23514" });
    }));
});
