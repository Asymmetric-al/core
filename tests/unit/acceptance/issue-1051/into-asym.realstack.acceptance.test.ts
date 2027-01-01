import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { effectsKit, enter } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  UNNAMED,
  giftOn,
  postedAfterTheApproval,
  refunded,
} from "../issue-1091/refunds-harness";
import { chargeOn, readFees } from "../issue-1099/fees-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  confirmNativePolicy,
  prepare,
  startSetup,
} from "../issue-3702/native-books-harness";
import { month, opensIn } from "../issue-3702/accounting-periods-harness";
import { open, opened, save, saved } from "../issue-3702/openings-harness";
import {
  changeWorld,
  changed,
  changesOf,
  companyIn,
  connected,
  dayAfter,
  daysPass,
  held,
  keptBooks,
  recordedOnItsDay,
  signedInAt,
} from "./change-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Moving = Awaited<ReturnType<typeof changeWorld<Books>>>;

const OPENING = month(-1);

const on = (days: number) => dayAfter(OPENING, days);

const applied = { data: { outcome: "applied" }, error: null };

const refused = (reason: string) => ({
  data: { outcome: "refused", reason },
  error: null,
});

describe.skipIf(!ADMIN_URL)(
  "AL-1051: the books move from an outside company into Asym",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inWorld = async (run: (world: Moving) => Promise<void>) => {
      await inTx(db, async () => {
        const org = await effectsKit(db).books({ confirmed: false });
        await grantAllEntities(db, org.admin);
        await run(await changeWorld(db, org));
      });
    };

    const inConnected = async (run: (world: Moving) => Promise<void>) => {
      await inWorld(async (world) => {
        await connected(
          world,
          companyIn(world, "quickbooks_online", "Hope Mission"),
        );
        await run(world);
      });
    };

    const readyToOpen = async (world: Moving) => {
      await saved(db, world, []);
      await confirmNativePolicy(db, world, {
        opening_restriction_evidence: "accountant_schedule",
      });
      await saved(db, world, UNNAMED(world), {
        answers: opensIn(OPENING),
        attested: true,
      });
    };

    it("opens the new books on one day, and leaves the old connection as it was", async () => {
      await inConnected(async (world) => {
        const before = await keptBooks(db, world);
        const old = await giftOn(db, world, on(-2), [{ amount: 12_000 }]);
        await readFees(db, world, [
          chargeOn(on(-1), 12_000, 378),
          chargeOn(on(0), 6000, 204),
        ]);
        await recordedOnItsDay(db, world);
        await readyToOpen(world);
        await opened(db, world);
        await giftOn(db, world, on(1), [{ amount: 6000 }]);
        const late = await giftOn(db, world, on(-1), [{ amount: 4000 }]);
        await postedAfterTheApproval(db, world, late.gift);
        await refunded(db, world, old, 3000, on(2));

        const [books, connections, ...rest] = await keptBooks(db, world);
        expect(books).toHaveLength(2);
        expect(books).toEqual(expect.arrayContaining(before[0] ?? []));
        expect([connections, ...rest]).toEqual(before.slice(1));
        await expect(world.service.getConnection({})).resolves.toMatchObject({
          connection: { connection: null },
        });
        await expect(changesOf(world.service)).resolves.toMatchObject({
          currentSequence: 2,
          refusal: "native_books_current",
          books: [
            {
              kind: "quickbooks_online",
              state: "earlier",
              firstDay: null,
              untilDay: OPENING,
              company: { companyName: "Hope Mission" },
              holds: [held("gift", 1, 12_000), held("processing_fee", 1, 378)],
            },
            {
              kind: "core_ledger",
              state: "current",
              firstDay: OPENING,
              untilDay: null,
              company: null,
              holds: [
                held("gift", 2, 10_000),
                held("gift_change", 1, -3000),
                held("processing_fee", 1, 204),
              ],
            },
          ],
        });
      });
    });

    it("lets another legal entity connect without the organization these books left", async () => {
      await inWorld(async (world) => {
        const hope = companyIn(world, "xero", "Hope Mission");
        const relief = companyIn(world, "xero", "Hope Relief");
        await connected(world, hope);
        await readyToOpen(world);
        await opened(db, world);
        const second = await addEntity(db, world.tenant);
        await grantAllEntities(db, world.finance);
        await startSetup(db, world.tenant, second, world.finance);
        world.xero.takeAway(world.login, hope.id);
        await expect(
          connected(world, relief, { legalEntityId: second }),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });

    it("agrees with the opening about which gifts belong to the books in Asym", async () => {
      await inConnected(async (world) => {
        await giftOn(db, world, on(-1), [{ amount: 100 }]);
        await readyToOpen(world);
        await opened(db, world);
        const late = await giftOn(db, world, on(-1), [{ amount: 200 }]);
        await postedAfterTheApproval(db, world, late.gift);
        await giftOn(db, world, on(0), [{ amount: 400 }]);
        await enter(db, world.tenant);

        const { rows } = await db.query(
          `WITH opening AS (
             SELECT p.opening_date AS day, d.decided_at AS at
               FROM private.accounting_native_decisions AS d
               JOIN private.accounting_native_preparations AS p
                 USING (tenant_id, legal_entity_id, preparation)
              WHERE d.tenant_id = $1 AND d.outcome = 'approved'
           ), theirs AS (
             SELECT 'gift' AS family, g.id::text AS id,
                    NOT private.accounting_opening_covers_gift($1, g.id, o.day, o.at) AS in_asym
               FROM opening AS o CROSS JOIN public.posted_gifts AS g
              WHERE g.tenant_id = $1
           )
           SELECT t.family, count(*)::int AS asked,
                  count(*) FILTER (WHERE t.in_asym)::int AS in_asym,
                  bool_and(t.in_asym = (o.sequence = 2)) AS agrees
             FROM theirs AS t
             JOIN private.accounting_books_occurrences($1, $2) AS o
               ON (o.family, o.occurrence_id) = (t.family, t.id)
            GROUP BY t.family ORDER BY t.family`,
          [world.tenant, world.entity],
        );

        expect(rows).toEqual([
          { family: "gift", asked: 3, in_asym: 2, agrees: true },
        ]);
      });
    });

    it("needs an opening that says other books kept the time before", async () => {
      await inConnected(async (world) => {
        const before = await keptBooks(db, world);
        await expect(prepare(db, world)).resolves.toMatchObject(
          refused("external_books_current"),
        );
        await expect(
          save(db, world, [], { outside: "none" }),
        ).resolves.toMatchObject(refused("external_books_current"));
        await expect(keptBooks(db, world)).resolves.toEqual(before);
      });
    });

    it("opens no books in Asym while another change is planned", async () => {
      await inConnected(async (world) => {
        const next = companyIn(world, "xero", "Hope 2027");
        await saved(db, world, []);
        await expect(
          signedInAt(world, world.service, next, { replacesSequence: 1 }),
        ).resolves.toEqual({
          outcome: "refused",
          reason: "books_in_preparation",
        });
      });
      await inConnected(async (world) => {
        await changed(world, companyIn(world, "xero", "Hope 2027"));
        await expect(save(db, world, [])).resolves.toMatchObject(
          refused("books_change_scheduled"),
        );
      });
    });

    it("opens books in Asym only after the first day of the books they follow", async () => {
      await inConnected(async (world) => {
        await changed(world, companyIn(world, "xero", "Hope 2027"));
        const { books } = await changesOf(world.service);
        const firstDay = books[1]?.firstDay ?? "";

        const daysTo = (day: string) =>
          (Date.parse(firstDay) - Date.parse(day)) / 86_400_000;

        await daysPass(db, world, daysTo(OPENING));
        await expect(
          save(db, world, [], { answers: opensIn(OPENING) }),
        ).resolves.toMatchObject(refused("opening_before_current_books"));
        await daysPass(db, world, 1);
        await expect(
          save(db, world, [], { answers: opensIn(OPENING) }),
        ).resolves.toMatchObject(applied);
      });
    });

    it("leaves books in Asym for no outside company yet, and changes nothing", async () => {
      await inConnected(async (world) => {
        await readyToOpen(world);
        await opened(db, world);
        const before = await keptBooks(db, world);
        const next = companyIn(world, "xero", "Hope 2027");

        for (const extra of [{ replacesSequence: 2 }, {}]) {
          const answer = await signedInAt(world, world.service, next, extra);
          expect(answer).toEqual({
            outcome: "refused",
            reason:
              "replacesSequence" in extra
                ? "native_books_current"
                : "books_exist",
          });
        }

        await expect(keptBooks(db, world)).resolves.toEqual(before);
        const again = readRow((await open(db, world)).data);
        expect(again.outcome).not.toBe("applied");
      });
    });
  },
);
