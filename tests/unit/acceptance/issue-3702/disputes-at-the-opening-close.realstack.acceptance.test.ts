import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  UNNAMED,
  booked,
  dayIn,
  pageOf,
  refundBooks,
  refunded,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month, softClose } from "./accounting-periods-harness";
import { disputeTold } from "./dispute-books-harness";
import {
  AFTER,
  BEFORE,
  LATER,
  STILL_BEFORE,
  disputeHeld,
  releasedInTheFirstOpenMonth,
  stepHeardAfterTheApproval,
} from "./disputes-at-the-opening-harness";
import {
  closed,
  fillSlots,
  findingOf,
  tryToClose,
  unfinished,
} from "./hard-close-harness";

const THIRD = month(-3);

const SECOND = month(-2);

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a month doesn't close over a dispute that ended",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const ended = async (org: Books, start: string) => {
      const { code, ...finding } = await findingOf(
        db,
        org,
        start,
        "ended_disputes",
      );

      expect(code).toBe("ended_disputes");

      return finding;
    };

    const waits = async (
      gift: string,
      what: string,
      date: string,
      amount = 10_000,
    ) => ({
      state: "open",
      found: 1,
      amount,
      items: [
        { kind: "dispute", id: await pageOf(db, gift), date, amount, what },
      ],
    });

    it("waits until the end of one that the opening held is booked, from its own month on", () =>
      inTx(db, async () => {
        const { org, gift, id } = await disputeHeld(db);
        await expect(ended(org, THIRD)).resolves.toStrictEqual(CLEAR);
        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 10_000,
          on: LATER,
          id,
        });
        await expect(ended(org, THIRD)).resolves.toStrictEqual(CLEAR);
        await softClose(db, org, THIRD);
        await softClose(db, org, SECOND);
        await expect(ended(org, SECOND)).resolves.toStrictEqual(
          await waits(gift.gift, "step_not_booked", LATER),
        );
        const codes: unknown = expect.arrayContaining(["ended_disputes"]);
        await expect(tryToClose(db, org, SECOND)).resolves.toMatchObject({
          outcome: "refused",
          codes,
        });
        await releaseRefunds(db, org);
        await expect(ended(org, SECOND)).resolves.toStrictEqual(CLEAR);
        await expect(ended(org, THIRD)).resolves.toStrictEqual(CLEAR);
        await closed(db, org, THIRD);
        await closed(db, org, SECOND);
      }));

    it("waits for the opening of a dispute too, and lets an open one stand once it is booked", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, dayIn(-3, 5));
        await disputeTold(db, org, gift, {
          status: "needs_response",
          cents: 4000,
          on: AFTER,
        });
        await expect(ended(org, THIRD)).resolves.toStrictEqual(
          await waits(gift.gift, "step_not_booked", AFTER, 4000),
        );
        await releaseRefunds(db, org);
        await expect(ended(org, THIRD)).resolves.toStrictEqual(CLEAR);
        await softClose(db, org, THIRD);
        await closed(db, org, THIRD);
      }));

    it("finds money that still stands with the provider after the end is booked", () =>
      inTx(db, async () => {
        const { org, gift, id } = await disputeHeld(db);
        await disputeTold(db, org, gift, {
          status: "won",
          cents: 10_000,
          on: AFTER,
          id,
        });
        await releaseRefunds(db, org);
        await expect(ended(org, THIRD)).resolves.toStrictEqual(CLEAR);
        await role(db, null);

        const { rows } = await db.query(
          "SELECT pg_get_functiondef('private.accounting_opening_disputes(uuid,uuid,uuid)'::regprocedure) AS source",
        );

        await db.query(
          readText(readRow(rows[0]).source).replace(
            "FUNCTION private.accounting_opening_disputes(",
            "FUNCTION private.as_it_was(",
          ),
        );
        await db.query(
          `CREATE OR REPLACE FUNCTION private.accounting_opening_disputes(
             p_tenant_id uuid, p_legal_entity_id uuid, p_donation_id uuid)
           RETURNS TABLE(gift_dispute_id uuid, step integer, fund_id uuid, amount bigint,
                         restricted boolean)
           LANGUAGE sql STABLE SET search_path TO ''
           AS $$ SELECT o.gift_dispute_id, o.step, o.fund_id, o.amount + 1, o.restricted
                   FROM private.as_it_was(p_tenant_id, p_legal_entity_id, p_donation_id) AS o $$`,
        );
        await expect(ended(org, THIRD)).resolves.toStrictEqual(
          await waits(gift.gift, "still_owed", AFTER, 1),
        );
        await softClose(db, org, THIRD);
        await expect(tryToClose(db, org, THIRD)).resolves.toStrictEqual(
          unfinished("ended_disputes"),
        );
      }));

    it("says nothing of a dispute that was over before the opening", () =>
      inTx(db, async () => {
        const { org } = await disputeHeld(db, {
          before: [
            ["needs_response", 10_000, BEFORE],
            ["won", 10_000, STILL_BEFORE],
          ],
          carriedFor: UNNAMED,
        });

        await expect(ended(org, THIRD)).resolves.toStrictEqual(CLEAR);
      }));

    it("waits for one that was lost before the opening when Core heard it only after the approval", () =>
      inTx(db, async () => {
        const { org, gift, id } = await disputeHeld(db);
        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 10_000,
          on: STILL_BEFORE,
          id,
        });
        await stepHeardAfterTheApproval(db, org, id);
        await expect(ended(org, THIRD)).resolves.toStrictEqual(
          await waits(gift.gift, "step_not_booked", STILL_BEFORE),
        );
        await releasedInTheFirstOpenMonth(db, org);
        await expect(ended(org, THIRD)).resolves.toStrictEqual(CLEAR);
      }));

    it("answers only for the organization that is entered", () =>
      inTx(db, async () => {
        const { org } = await disputeHeld(db);
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', '', true)");
        await expect(
          attempt(
            db,
            "SELECT * FROM private.close_ended_disputes($1, $2, 1, $3)",
            [org.tenant, org.entity, THIRD],
          ),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_tenant_not_entered",
        });
      }));

    it("lists exactly the changed gifts that it counts, and none that are booked", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const paidBack = await booked(db, org, dayIn(-3, 5));
        const lost = await booked(db, org, dayIn(-3, 6));
        await refunded(db, org, paidBack, 4000, dayIn(-3, 10));
        await disputeTold(db, org, lost, {
          status: "lost",
          cents: 4000,
          on: dayIn(-3, 10),
        });
        await releaseRefunds(db, org);
        await expect(
          findingOf(db, org, THIRD, "gift_changes"),
        ).resolves.toMatchObject(CLEAR);
        const second = await booked(db, org, dayIn(-3, 7));
        await refunded(db, org, second, 4000, dayIn(-3, 11));
        const third = await booked(db, org, dayIn(-3, 8));
        await disputeTold(db, org, third, {
          status: "needs_response",
          cents: 4000,
          on: dayIn(-3, 11),
        });
        await expect(
          findingOf(db, org, THIRD, "gift_changes"),
        ).resolves.toMatchObject({
          state: "open",
          found: 2,
          items: [
            { id: second.gift, what: "refund", date: dayIn(-3, 7) },
            { id: third.gift, what: "dispute", date: dayIn(-3, 8) },
          ],
        });
      }));
  },
);
