import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import {
  activate,
  activateWith,
  activation,
  addFund,
  addMissionary,
  assign,
  madeInThisTransaction,
  mappingOf,
} from "../issue-1055/fund-mapping-harness";
import { neighbourOf } from "../issue-1086/bank-evidence-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";
import { assigned } from "./missionary-gifts-harness";
import { OPENING } from "./native-books-answers";
import {
  approval,
  callBooks,
  confirmNativePolicy,
  whileBooksCanStart,
} from "./native-books-harness";
import {
  APPLIED,
  CHANGED,
  GIVEN,
  INCOMPLETE,
  disputed,
  noonFromOpening,
} from "./openings-disputes-harness";
import {
  changeOfGift,
  findingsOf,
  open,
  rowsIn,
  save,
  saved,
  simple,
} from "./openings-harness";
import { programFundKit } from "./openings-program-fund-harness";
import type { World } from "./openings-program-fund-harness";

const committed: CommittedFixtures = { tenants: [], users: [] };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the share of a missionary in an open dispute stands in the program Fund",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      giving,
      disputesOf,
      opening,
      world,
      balancesOf,
      givenBy,
      receivables,
      byHand,
      correctedOn,
      removeWorkers,
      namesIn,
      secondLineTo,
      closing,
    } = programFundKit(db);

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
      } finally {
        await db.end();
      }
    });

    it("lists a removed missionary for a gift that isn't posted, and only until the books start", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await at.map({});

        await removeWorkers(Object.values(at.people));
        await expect(namesIn(at.org)).resolves.toEqual([]);
        await givenBy(at, { lines: [["Ben", 4000]], waits: true });
        await expect(namesIn(at.org)).resolves.toEqual([at.people.Ben]);
        await givenBy(at, { lines: [["Ada", 4000]] });
        await expect(namesIn(at.org)).resolves.toEqual([
          at.people.Ada,
          at.people.Ben,
        ]);
        await saved(db, at.org, simple(at.org.fund), { attested: true });
        await expect(opening(at.org)).resolves.toMatchObject(APPLIED);
        await expect(namesIn(at.org)).resolves.toEqual([]);
      });
    });

    it("shows a removed missionary to whose own Fund a posted gift was corrected, and the Fund then lets the books open", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await at.map({});

        const { stage, gift } = await giving.posted(at.org, GIVEN, [
          { amount: 6000, fund: at.funds.General },
          { amount: 4000, fund: at.funds.Relief },
        ]);

        await secondLineTo(at, gift, at.own.Ada);
        await correctedOn(gift, "2025-09-01T12:00:00Z");
        await giving.dispute(at.org, stage, disputed(5000));
        await removeWorkers(Object.values(at.people));
        await expect(namesIn(at.org)).resolves.toEqual([at.people.Ada]);
        await at.map({ Ada: "Field" });
        await saved(
          db,
          at.org,
          balancesOf(at, { General: 3000, Field: 2000 }, { gift_id: gift }),
          { attested: true },
        );
        await expect(opening(at.org)).resolves.toMatchObject(APPLIED);
      });
    });

    it("no longer lists a removed missionary once the posted gift was corrected to another Fund", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await at.map({});

        const { gift } = await giving.posted(at.org, GIVEN, [
          { amount: 6000, fund: at.funds.General },
          { amount: 4000, fund: at.own.Ada },
        ]);

        await removeWorkers(Object.values(at.people));
        await expect(namesIn(at.org)).resolves.toEqual([at.people.Ada]);
        await secondLineTo(at, gift, at.funds.Relief);
        await correctedOn(gift, "2025-09-01T12:00:00Z");
        await expect(namesIn(at.org)).resolves.toEqual([]);
      });
    });

    it("lists a removed missionary while something is left of a posted gift, whatever took the rest", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await at.map({});
        await removeWorkers(Object.values(at.people));

        const { name } = await givenBy(at, {
          lines: [
            ["Ada", 4000],
            ["Relief", 6000],
          ],
        });

        const { stage } = await givenBy(at, { lines: [["Ben", 4000]] });
        await expect(namesIn(at.org)).resolves.toEqual([
          at.people.Ada,
          at.people.Ben,
        ]);

        const takes = async (kind: string, cents: number) => {
          await changeOfGift(
            db,
            readText(name.gift_id),
            kind,
            -cents,
            "2025-09-01T12:00:00Z",
          );
        };

        await takes("write_off", 1000);
        await giving.refund(at.org, stage, {
          status: "succeeded",
          cents: 4000,
          at: "2025-12-10T12:00:00Z",
        });
        await expect(namesIn(at.org)).resolves.toEqual([at.people.Ada]);
        await takes("correction_delta", 3000);
        await expect(namesIn(at.org)).resolves.toEqual([]);
      });
    });

    it("lists a removed missionary by the balance that the books read when an older change names no line", async () => {
      await inTx(db, async () => {
        await allowOlderEntriesWithoutLine(db);
        const at = await world("directly");
        await at.map({});
        await removeWorkers(Object.values(at.people));

        const { stage, name } = await givenBy(at, { lines: [["Ada", 10_000]] });
        const gift = readText(name.gift_id);

        const changed = (cents: number, on: string, line: 1 | null) =>
          changeOfGift(db, gift, "correction_delta", cents, on, line);

        await changed(10_000, "2025-09-01T12:00:00Z", null);
        await changed(-10_000, "2025-09-02T12:00:00Z", 1);
        await expect(
          giving.rows(
            "SELECT cents::int FROM private.historic_designated_balances($1, $2)",
            [at.org.tenant, gift],
          ),
        ).resolves.toEqual([{ cents: 10_000 }]);
        await expect(namesIn(at.org)).resolves.toEqual([at.people.Ada]);
        await giving.dispute(at.org, stage, disputed(4000));
        await expect(namesIn(at.org)).resolves.toEqual([at.people.Ada]);
        await changed(-10_000, "2025-09-03T12:00:00Z", 1);
        await expect(namesIn(at.org)).resolves.toEqual([]);
      });
    });

    it("no longer lists a removed missionary after a loss since the opening day, which refuses that opening by itself", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await at.map({});
        await removeWorkers(Object.values(at.people));
        const { stage } = await givenBy(at, { lines: [["Ada", 4000]] });
        const { id } = await giving.dispute(at.org, stage, disputed(4000));
        await expect(namesIn(at.org)).resolves.toEqual([at.people.Ada]);
        await expect(
          giving.dispute(at.org, stage, {
            ...disputed(4000, "lost"),
            id,
            at: noonFromOpening(4),
          }),
        ).resolves.toMatchObject(APPLIED);
        await expect(namesIn(at.org)).resolves.toEqual([]);
        await giving.rows(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [at.org.tenant],
        );
        await expect(
          giving.rows(
            "SELECT private.accounting_gift_changes_since($1, $2, $3) AS changed",
            [at.org.tenant, at.org.entity, OPENING],
          ),
        ).resolves.toEqual([{ changed: true }]);
      });
    });

    it("lists a removed missionary for an unposted gift until nothing of it is left", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await at.map({});
        await removeWorkers(Object.values(at.people));

        const { stage } = await givenBy(at, {
          lines: [["Ada", 4000]],
          waits: true,
        });

        await byHand(
          "UPDATE public.staged_gifts SET status = 'failed' WHERE donation_id = $1",
          [stage.donation],
        );
        await expect(namesIn(at.org)).resolves.toEqual([at.people.Ada]);
        await byHand(
          "UPDATE public.staged_gifts SET status = 'needs_review' WHERE donation_id = $1",
          [stage.donation],
        );
        await giving.dispute(at.org, stage, disputed(4000, "lost"));

        const [gift] = await giving.rows(
          "SELECT status FROM public.staged_gifts WHERE donation_id = $1",
          [stage.donation],
        );

        expect(gift).toEqual({ status: "voided" });
        await expect(namesIn(at.org)).resolves.toEqual([]);
      });
    });

    it("keeps the mapping and the gifts of another legal entity of the same organization apart", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        const near = { ...at.org, ...(await neighbourOf(db, at.org)) };
        await byHand(
          `INSERT INTO public.accounting_roots
             (tenant_id, legal_entity_id, start_command_id, started_by, started_by_assignment_id)
           SELECT tenant_id, $2, gen_random_uuid(), started_by, started_by_assignment_id
             FROM public.accounting_roots WHERE tenant_id = $1 AND legal_entity_id = $3`,
          [near.tenant, near.entity, at.org.entity],
        );
        await saved(db, near, []);
        await confirmNativePolicy(db, near);

        const people = {
          Cy: await addMissionary(db, near, "Cy of the plains"),
          Dan: await addMissionary(db, near, "Dan of the coast"),
        };

        const own = {
          Cy: await addFund(db, at.org, "Support for Cy", people.Cy),
          Dan: await addFund(db, at.org, "Support for Dan", people.Dan),
        };

        await assigned(db, near, {
          [people.Cy]: await addFund(db, near, "Their work"),
        });

        const { stage } = await giving.posted(at.org, GIVEN, [
          { amount: 4000, fund: own.Cy },
        ]);

        await giving.given(at.org, GIVEN, [{ amount: 3000, fund: own.Dan }]);
        await giving.dispute(at.org, stage, disputed(4000));
        await expect(disputesOf(at.org, [])).resolves.toEqual([
          {
            reason: "dispute_without_program_fund",
            amount: 4000,
            reference: stage.donation,
          },
        ]);

        await assigned(db, near, { [people.Cy]: null });
        await removeWorkers(Object.values(people));
        await expect(namesIn(near)).resolves.toEqual([]);

        const holds = async (entity: string) => {
          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [near.tenant],
          );

          const { rows } = await db.query(
            "SELECT unnest(private.accounting_missionaries_with_gifts($1, $2, $3)) AS id",
            [near.tenant, entity, Object.values(people)],
          );

          return new Set(rowsIn(rows).map(({ id }) => id));
        };

        await expect(holds(at.org.entity)).resolves.toEqual(
          new Set(Object.values(people)),
        );
        await expect(holds(near.entity)).resolves.toEqual(new Set());
      });
    });

    it("never moves a missionary with a gift to another legal entity", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await givenBy(at, { lines: [["Ada", 4000]] });
        const near = await neighbourOf(db, at.org);
        await role(db, null);
        await expect(
          db.query(
            "UPDATE public.missionaries SET legal_entity_id = $2 WHERE id = $1",
            [at.people.Ada, near.entity],
          ),
        ).rejects.toMatchObject({ code: "23503" });
      });
    });

    it("refuses to open for a missionary of another legal entity and names the share, until a correction from before the opening moved it to a Fund", async () => {
      await inTx(db, async () => {
        const at = await world("by the missionary's own Fund");
        const near = { ...at.org, ...(await neighbourOf(db, at.org)) };
        const their = await addMissionary(db, near, "Cy of the plains");
        const fund = await addFund(db, at.org, "Support for Cy", their);

        const { stage, gift } = await giving.posted(at.org, GIVEN, [
          { amount: 6000, fund: at.funds.Relief },
          { amount: 4000, fund },
        ]);

        await giving.dispute(at.org, stage, disputed(5000));

        const lines = balancesOf(at, { Relief: 3000 }, { gift_id: gift });
        const found = await findingsOf(db, at.org, lines);
        expect(found).toEqual([
          {
            reason: "dispute_without_program_fund",
            amount: 2000,
            reference: stage.donation,
          },
        ]);
        await expect(
          save(db, at.org, lines, { attested: true }),
        ).resolves.toMatchObject({ data: INCOMPLETE });
        expect(JSON.stringify(await mappingOf(db, at.org))).not.toContain(
          their,
        );
        await expect(
          activate(db, at.org, [assign(their, at.funds.Field)]),
        ).resolves.toMatchObject({
          data: { outcome: "refused", reason: "missionary_unknown" },
        });

        await secondLineTo(at, gift, at.org.fund);

        const right = balancesOf(
          at,
          { Relief: 3000, General: 2000 },
          { gift_id: gift },
        );

        await expect(findingsOf(db, at.org, right)).resolves.toEqual([]);
        await saved(db, at.org, right, { attested: true });
        await expect(opening(at.org)).resolves.toMatchObject(CHANGED);
        await correctedOn(gift, "2025-09-01T12:00:00Z");
        await expect(opening(at.org)).resolves.toMatchObject(APPLIED);
      });
    });

    it("never takes a Fund from another entity's or organization's mapping", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        const { stage } = await givenBy(at, { lines: [["Ada", 4000]] });
        await giving.dispute(at.org, stage, disputed(4000));
        const elsewhere = await world("directly");
        await elsewhere.map({ Ada: "Field" });

        const stopped = {
          reason: "dispute_without_program_fund",
          amount: 4000,
          reference: stage.donation,
        };

        await expect(disputesOf(at.org, [])).resolves.toEqual([stopped]);
        await expect(
          activate(db, at.org, [assign(at.people.Ada, elsewhere.funds.Field)]),
        ).resolves.toMatchObject({
          data: { outcome: "refused", reason: "fund_not_allowed" },
        });
        await expect(
          activate(db, at.org, [assign(elsewhere.people.Ada, at.funds.Field)]),
        ).resolves.toMatchObject({
          data: { outcome: "refused", reason: "missionary_unknown" },
        });
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          elsewhere.org.tenant,
        ]);
        await expect(
          attempt(
            db,
            "SELECT private.accounting_missionaries_with_gifts($1, $2, ARRAY[$3]::uuid[])",
            [at.org.tenant, at.org.entity, at.people.Ada],
          ),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
      });
    });

    it("refuses the approval of a person who lost the right after the package was complete", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await at.map({ Ada: "Field" });
        const { stage, name } = await givenBy(at, { lines: [["Ada", 4000]] });
        await giving.dispute(at.org, stage, disputed(4000));
        await saved(db, at.org, balancesOf(at, { Field: 4000 }, name), {
          attested: true,
        });
        const seen = await approval(db, at.org);
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [at.org.finance.assignment],
        );

        const { data, error } = await whileBooksCanStart(db, () =>
          callBooks(db, at.org.finance, "approve_native_books", seen),
        );

        expect(data).toBeNull();
        expect(error).toMatchObject({ code: "42501" });
        at.givesNobodyAway(error);
      });
    });

    describe("two people at once", () => {
      async function besideEachOther(
        run: (sessions: {
          at: World;
          s1: Client;
          s2: Client;
          pid: number;
          posted: () => Promise<Map<unknown, unknown>>;
        }) => Promise<void>,
      ) {
        const s1 = new Client({ connectionString: ADMIN_URL });
        const s2 = new Client({ connectionString: ADMIN_URL });
        await Promise.all([s1.connect(), s2.connect()]);

        try {
          await db.query("BEGIN");
          const at = await world("directly");
          await at.map({ Ada: "Field" });

          const { stage, name } = await givenBy(at, {
            lines: [["Ada", 4000]],
          });

          await giving.dispute(at.org, stage, disputed(4000));
          await saved(db, at.org, balancesOf(at, { Field: 4000 }, name), {
            attested: true,
          });
          await role(db, null);
          const made = await madeInThisTransaction(db);
          await db.query("COMMIT");
          committed.tenants.push(...made.tenants);
          committed.users.push(...made.users);
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await run({
            at,
            s1,
            s2,
            pid: await pidOf(s2),
            posted: async () => await receivables(at.org),
          });
        } finally {
          await Promise.all([s1.end(), s2.end()]);
        }
      }

      const toOutreach = async (client: Client, at: World) => {
        const args = await activation(client, at.org, [
          assign(at.people.Ada, at.funds.Outreach),
        ]);

        return () => activateWith(client, at.org.finance, args);
      };

      it("refuses an approval that waited for a change of the mapping", async () => {
        await besideEachOther(async ({ at, s1, s2, pid, posted }) => {
          const seen = await approval(s2, at.org);
          const change = await toOutreach(s1, at);
          expect((await change()).data).toMatchObject(APPLIED);
          await whileBooksCanStart(s2, async () => {
            const waiting = callBooks(
              s2,
              at.org.finance,
              "approve_native_books",
              seen,
            );

            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await launch(s1, "COMMIT");
            expect((await waiting).data).toEqual(INCOMPLETE);
          });
          await s2.query("COMMIT");
          await expect(posted()).resolves.toEqual(new Map());
        });
      });

      it("lets a change of the mapping wait for the approval, whose line stays where it is", async () => {
        await besideEachOther(async ({ at, s1, s2, pid, posted }) => {
          const change = await toOutreach(s2, at);
          expect((await open(s1, at.org)).data).toMatchObject(APPLIED);
          const waiting = change();
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toMatchObject(APPLIED);
          await s2.query("COMMIT");
          await expect(posted()).resolves.toEqual(
            new Map([[at.funds.Field, 4000]]),
          );
        });
      });

      it("counts a Fund that Giving is closing at that moment as open", async () => {
        await besideEachOther(async ({ at, s1, s2, pid, posted }) => {
          await closing(s1, at);
          const waiting = open(s2, at.org);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toMatchObject(APPLIED);
          await s2.query("COMMIT");
          await expect(posted()).resolves.toEqual(
            new Map([[at.funds.Field, 4000]]),
          );
          await db.query("BEGIN");
          await expect(mappingOf(db, at.org)).resolves.toMatchObject({
            missionaries: [{ needs: "fund_closed" }, { needs: "not_assigned" }],
          });
          await db.query("ROLLBACK");
        });
      });

      it("lets Giving close the Fund right after the approval, and leaves the line", async () => {
        await besideEachOther(async ({ at, s1, s2, pid, posted }) => {
          expect((await open(s1, at.org)).data).toMatchObject(APPLIED);
          const waiting = closing(s2, at);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await waiting;
          await s2.query("COMMIT");
          await expect(posted()).resolves.toEqual(
            new Map([[at.funds.Field, 4000]]),
          );
        });
      });

      it("refuses the approval once the Fund is closed", async () => {
        await besideEachOther(async ({ at, s1, s2, posted }) => {
          const seen = await approval(s1, at.org);
          await closing(s2, at);
          await s2.query("COMMIT");
          expect(
            (
              await whileBooksCanStart(s1, () =>
                callBooks(s1, at.org.finance, "approve_native_books", seen),
              )
            ).data,
          ).toEqual(INCOMPLETE);
          await s1.query("COMMIT");
          await expect(posted()).resolves.toEqual(new Map());
        });
      });
    });
  },
);
