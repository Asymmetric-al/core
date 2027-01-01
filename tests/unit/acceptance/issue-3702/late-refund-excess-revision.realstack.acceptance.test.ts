import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addFund } from "../issue-1055/fund-mapping-harness";
import { liveBalanceKit } from "../issue-1144/live-balance-harness";
import { readRow, readRowId, readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
  outcomeOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const REVISED = "Gift revision changed.";

const REASON = "Reviewed correction";

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a gift that a lost dispute took more from while a form was open",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const { at, figures, flush, kit, setup, start } = liveBalanceKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const rows = async (sql: string, args: unknown[]) => {
      await role(db, null);

      return readRows((await db.query(sql, args)).rows);
    };

    async function opened() {
      const { A, admin, y } = await setup();
      await start();
      const second = await staff(db, A, "admin");

      const day = (date: string) => at(`${date}T12:00:00Z`);

      const staged = await day("2025-10-01").stage(A, admin, {
        lines: [{ amount: 10_000, fund: A.fund }],
      });

      const gift = (await kit.approve(staged)).posted_gift_id;
      await flush();
      await kit.correct(admin, gift, "amount_correction", {
        amountCents: 7000,
      });
      await flush();

      const tell = async (
        date: string,
        status: string,
        cents: number,
        known?: string,
      ) => {
        const { id } = await day(date).event(
          staged,
          "dispute",
          status,
          cents,
          known,
        );

        await flush();

        return id;
      };

      const other = await tell("2025-10-05", "needs_response", 3000);
      const lost = await tell("2025-10-06", "lost", 6000);

      const state = async () => {
        const [found] = await rows(
          `SELECT r.revision,
                  (SELECT sum(c.effective_amount_cents)::int FROM private.posted_gift_current_lines AS c
                    WHERE c.posted_gift_id = r.posted_gift_id) AS cents,
                  r.revision - (SELECT count(*)::int FROM public.posted_gift_successors AS s
                    WHERE s.posted_gift_id = r.posted_gift_id) AS financial,
                  (SELECT count(DISTINCT (e.entry_kind, private.gift_change_source(e.entry_kind, e.source_key)))::int
                     FROM public.posted_gift_entries AS e
                    WHERE e.posted_gift_id = r.posted_gift_id
                      AND e.entry_kind ~ '^(refund|dispute)_') AS changes
             FROM private.posted_gift_revision_state AS r WHERE r.posted_gift_id = $1`,
          [gift],
        );

        return readRow(found);
      };

      const balance = async () =>
        (await figures(A.tenant)).find((row) => row.support_assignment_id === y)
          ?.cents;

      return { A, admin, balance, gift, lost, other, second, state, tell };
    }

    type Opened = Awaited<ReturnType<typeof opened>>;

    const save = (
      who: Staff,
      gift: string,
      revision: number,
      action: string,
      proposal: JsonObject,
    ) =>
      asCaller(
        db,
        who,
        "SELECT public.correct_posted_gift($1,$2,$3,$4,$5,$6,true) AS r",
        [gift, revision, randomUUID(), action, proposal, REASON],
      );

    const callOff = async ({ other, state, tell }: Opened) => {
      await expect(state()).resolves.toMatchObject({
        cents: 3000,
        revision: 2,
      });
      await tell("2025-10-20", "prevented", 3000, other);
      await expect(state()).resolves.toEqual({
        cents: 1000,
        revision: 3,
        financial: 2,
        changes: 2,
      });
    };

    it.each([
      ["a new amount", "amount_correction"],
      ["a move to another Fund", "fund_correction"],
    ])("refuses %s from a form that was open before", (_, action) =>
      inTx(db, async () => {
        const f = await opened();

        const proposal =
          action === "fund_correction"
            ? { fundId: await addFund(db, f.A, "Other fund") }
            : { amountCents: 3500 };

        await callOff(f);
        await db.query("SAVEPOINT asked");
        await expect(
          save(f.admin, f.gift, 2, action, proposal),
        ).resolves.toMatchObject({ ok: false, message: REVISED });
        await db.query("ROLLBACK TO SAVEPOINT asked");
        await expect(f.state()).resolves.toMatchObject({ cents: 1000 });
        await expect(f.balance()).resolves.toBe("1000");
      }),
    );

    it("refuses an approval that waited while the dispute took more", () =>
      inTx(db, async () => {
        const f = await opened();

        outcomeOf(
          await asCaller(
            db,
            f.admin,
            "SELECT public.request_contribution_change($1,'amount_correction',$2,$3,true,$4,false) AS r",
            [
              f.gift,
              { amountCents: 3500, reviewedRevision: 2 },
              REASON,
              randomUUID(),
            ],
          ),
        );

        const [request] = await rows(
          "SELECT id FROM public.contribution_correction_requests WHERE posted_gift_id = $1",
          [f.gift],
        );

        await callOff(f);
        await db.query("SAVEPOINT asked");
        await expect(
          asCaller(
            db,
            f.second,
            "SELECT public.decide_contribution_change_request($1,'approve','Bank statement',true) AS r",
            [readRowId(request)],
          ),
        ).resolves.toMatchObject({ ok: false, message: REVISED });
        await db.query("ROLLBACK TO SAVEPOINT asked");
        await expect(f.state()).resolves.toMatchObject({ cents: 1000 });
        await expect(f.balance()).resolves.toBe("1000");
      }));

    it("takes the change once the form is read again, and counts a win as one more change", () =>
      inTx(db, async () => {
        const f = await opened();
        const fundId = await addFund(db, f.A, "Other fund");
        await callOff(f);
        outcomeOf(
          await save(f.admin, f.gift, 3, "fund_correction", { fundId }),
        );
        await flush();
        await expect(f.state()).resolves.toMatchObject({
          cents: 1000,
          revision: 4,
        });

        await f.tell("2025-11-20", "won", 6000, f.lost);
        await expect(f.state()).resolves.toEqual({
          cents: 7000,
          revision: 5,
          financial: 3,
          changes: 3,
        });
      }));
  },
);
