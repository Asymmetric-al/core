import { Client } from "pg";
import { afterAll, beforeAll, expect } from "vitest";
import { attempt } from "../issue-2681/wp8a-p2r1a-harness";
import {
  ADMIN_URL,
  asCaller,
  endClean,
  giftOf,
  outcomeOf,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRow, readStagedGift } from "../issue-2681/postgres-result";
import { filesFrom, undoing } from "./books-files";
import { sqlOf } from "./posted-gifts-harness";
import { reference, settleKit } from "./settle-message-harness";

export const AT = 1_700_000_000;

export function refundTotalKit() {
  const db = new Client({ connectionString: ADMIN_URL });
  const kit = settleKit(db);

  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  async function charged(options: Parameters<typeof kit.gift>[0] = {}) {
    const f = await kit.gift(options);

    return { ...f, charge: reference("ch") };
  }

  type Gift = Awaited<ReturnType<typeof charged>>;

  type Payment = Pick<Gift, "A" | "pi" | "charge">;

  const refund = async (
    f: Payment,
    id: string,
    status: string,
    second: number,
    {
      amount = 4000,
      charge = f.charge,
      made = second,
      type = "refund.updated",
    } = {},
  ) =>
    await kit.deliver(
      f,
      type,
      { object: "refund", id, status, amount, charge, created: AT + made },
      { created: AT + second },
    );

  const at = (second: number) => (AT + second) * 1000;

  const hideAmounts = () =>
    db.query(
      "update public.field_policies set visible=false where surface='mission_control' and record_type='donations' and field_key='amount'",
    );

  const total = async (
    f: Payment,
    cents: number,
    second: number,
    charge = f.charge,
    extra: Parameters<typeof kit.deliver>[2] = {},
  ) =>
    await kit.deliver(
      f,
      "charge.refunded",
      {
        object: "charge",
        id: charge,
        amount: 10_000,
        amount_refunded: cents,
        ...extra,
      },
      { created: AT + second },
    );

  async function stop(sent: { id: string; outcome: unknown }) {
    expect(sent.outcome).toBe("waiting_for_evidence");
    await kit.lastAttempt(sent.id);
    expect((await kit.run(sent.id)).outcome).toBe("needs_review");

    return sent.id;
  }

  const ended = (id: string, how: string) =>
    expect(kit.event(id)).resolves.toMatchObject({
      status: "processed",
      outcome: { outcome: "total_explained", total: how },
    });

  const allowPosting = async (f: Gift) =>
    outcomeOf(
      await asCaller(
        db,
        f.admin,
        "select public.set_auto_posting_enabled($1,true,'Post eligible gifts') r",
        [f.A.tenant],
      ),
    );

  const postGift = async (f: Gift) =>
    await kit.post(readStagedGift(await giftOf(db, f.id)).id);

  const open = async (f: Gift) =>
    readRow(
      (
        await db.query(
          "select count(*)::int n from public.stripe_connect_events where tenant_id=$1 and processing_status not in ('processed','ignored')",
          [f.A.tenant],
        )
      ).rows[0],
    ).n;

  const refundTotals = "20270357366674_al3702_refund_totals.sql";

  const migrations = [
    refundTotals,
    "20270357366700_al3702_provider_message_reads.sql",
    ...filesFrom("20270357366842_al1051_change_of_books.sql"),
  ];

  async function apply(files: readonly string[]) {
    for (const file of files) {
      await db.query(`${sqlOf(file)}\nRESET search_path;`);
    }
  }

  const downgrade = () => apply(undoing(migrations));

  async function upgrade() {
    await db.query("set constraints all immediate");
    await apply(migrations);
    await db.query("set constraints all deferred");
  }

  async function refuseDowngrade() {
    await db.query("set constraints all immediate");
    await expect(
      attempt(db, sqlOf(`rollback_${refundTotals}`)),
    ).resolves.toMatchObject({
      ok: false,
      code: "55000",
      message:
        "Refund evidence exists. Keep the refund rules and repair forward.",
    });
    await db.query("set constraints all deferred");
  }

  return {
    db,
    kit,
    charged,
    refund,
    at,
    hideAmounts,
    total,
    stop,
    ended,
    allowPosting,
    postGift,
    open,
    downgrade,
    upgrade,
    refuseDowngrade,
  };
}
