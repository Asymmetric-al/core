import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { transactionBody } from "../shared/migration-sql";
import { recurringCommand } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import { firstMonthlyCheckout } from "../issue-2685/monthly-checkout-fixture";
import { readRowId, readText } from "./postgres-result";
import {
  ADMIN_URL,
  BEGIN_SQL,
  IN_MIGRATE_JOB,
  attempt,
  beginArgs,
  endClean,
  inTx,
  role,
} from "./wp8a-rest2a-harness";
import {
  MIGRATION,
  LINE_CONTROLS,
  NEXT_MIGRATION,
  DEFAULT,
  feeChoiceKit,
} from "./al705-fee-choice-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "each organization decides whether donors pay the card processing fee (AL-705)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      kit,
      world,
      save,
      oneTime,
      giftAmounts,
      WAYS,
      given,
      amountsOf,
      everythingSaved,
      refusesAndSavesNothing,
      onCheckout,
    } = feeChoiceKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    describe.each(WAYS)("$way", (way) => {
      it("takes the fee worked out by hand for each card rate", () =>
        inTx(db, async () => {
          const w = await world();

          const byHand = [
            { rate: 290, cents: 10_000, fee: 330 },
            { rate: 290, cents: 500, fee: 46 },
            { rate: 220, cents: 10_000, fee: 256 },
            { rate: 220, cents: 500, fee: 42 },
            { rate: 500, cents: 10_000, fee: 558 },
            { rate: 500, cents: 100_000, fee: 5295 },
          ];

          for (const request of byHand) {
            await save(w.admin, "optional_opt_out", request.rate);
            const gift = await given(way, w, request);
            expect(gift.amounts, JSON.stringify(request)).toEqual(
              amountsOf(request.cents, request.fee),
            );
          }
        }));

      it("offers the fee at 2.9 % in an organization that never chose, also to a page that sends no rate", () =>
        inTx(db, async () => {
          const w = await world();

          for (const rate of [290, undefined]) {
            await expect(
              given(way, w, { cents: 10_000, fee: 330, rate }),
            ).resolves.toMatchObject({
              outcome: "created",
              amounts: amountsOf(10_000, 330),
            });
          }

          await refusesAndSavesNothing(way, w, {
            cents: 10_000,
            fee: 256,
            rate: 220,
          });
        }));

      it("takes a gift with and without the fee where the donor decides, and only without it where the fee isn't offered", () =>
        inTx(db, async () => {
          const w = await world();
          const withFee = { cents: 10_000, fee: 330, rate: 290 };
          const without = { cents: 10_000, fee: 0 };

          for (const choice of [
            "optional_opt_in",
            "optional_opt_out",
          ] as const) {
            await save(w.admin, choice, 290);

            for (const request of [withFee, without]) {
              const gift = await given(way, w, request);
              expect(gift.amounts, choice).toEqual(
                amountsOf(request.cents, request.fee),
              );
            }
          }

          await save(w.admin, "off", 290);
          await refusesAndSavesNothing(way, w, withFee);
          await refusesAndSavesNothing(way, w, { ...withFee, rate: undefined });
          await expect(given(way, w, without)).resolves.toMatchObject({
            amounts: amountsOf(10_000, 0),
          });
        }));

      it("saves nothing when the rate changed after the donor saw it, and takes the same gift with the new fee", () =>
        inTx(db, async () => {
          const w = await world();
          const key = randomUUID();
          await save(w.admin, "optional_opt_out", 220);
          await refusesAndSavesNothing(way, w, {
            cents: 10_000,
            fee: 330,
            rate: 290,
            key,
          });
          await refusesAndSavesNothing(way, w, {
            cents: 10_000,
            fee: 330,
            key,
          });
          await expect(
            given(way, w, { cents: 10_000, fee: 256, rate: 220, key }),
          ).resolves.toMatchObject({
            outcome: "created",
            amounts: amountsOf(10_000, 256),
          });
        }));

      it("saves nothing when the fee was switched off after the donor saw it, and takes the same gift without it", () =>
        inTx(db, async () => {
          const w = await world();
          const key = randomUUID();
          await save(w.admin, "off", 290);
          await refusesAndSavesNothing(way, w, {
            cents: 10_000,
            fee: 330,
            rate: 290,
            key,
          });
          await expect(
            given(way, w, { cents: 10_000, fee: 0, key }),
          ).resolves.toMatchObject({
            outcome: "created",
            amounts: amountsOf(10_000, 0),
          });
        }));

      it("answers a repeated request with the same gift after the rate or the choice changed", () =>
        inTx(db, async () => {
          const w = await world();

          const request = {
            cents: 10_000,
            fee: 330,
            rate: 290,
            key: randomUUID(),
          };

          const first = await given(way, w, request);
          expect(first.outcome).toBe("created");
          const before = await everythingSaved(w.A.tenant);

          for (const choice of ["optional_opt_in", "off"] as const) {
            await save(w.admin, choice, 220);
            await expect(given(way, w, request), choice).resolves.toEqual({
              ...first,
              outcome: "replayed",
            });
            await expect(
              way.give(w, { ...request, fee: 256, rate: 220 }),
              choice,
            ).resolves.toMatchObject({
              ok: false,
              message: "idempotency_key_reused",
            });
          }

          await expect(everythingSaved(w.A.tenant)).resolves.toEqual(before);
        }));

      it("doesn't look at another organization's choice", () =>
        inTx(db, async () => {
          const w = await world();
          await save(w.adminB, "off", 220);
          await expect(
            given(way, w, { cents: 10_000, fee: 330, rate: 290 }),
          ).resolves.toMatchObject({ amounts: amountsOf(10_000, 330) });
        }));
    });

    it("tells the page the choice and the rate of now when it refuses the old ones", () =>
      inTx(db, async () => {
        const w = await world();
        await save(w.admin, "optional_opt_in", 220);

        const detailOf = async (sql: string, params: unknown[]) => {
          await role(db, "service_role");
          await db.query("savepoint refused");

          const detail = await db
            .query(sql, params)
            .then(() => null)
            .catch(
              (error: unknown) =>
                z.looseObject({ detail: z.string() }).parse(error).detail,
            );

          await db.query("rollback to savepoint refused");
          await role(db, null);

          return z.json().parse(JSON.parse(detail ?? "null"));
        };

        await expect(
          detailOf(
            BEGIN_SQL,
            beginArgs({
              host: w.hosts.site,
              ...oneTime(w, { cents: 10_000, fee: 330, rate: 290 }),
            }),
          ),
        ).resolves.toEqual({ choice: "optional_opt_in", rate_bps: 220 });

        let detail: unknown;
        await firstMonthlyCheckout(db, async (anchorDate) => {
          const { args } = recurringCommand(
            w.hosts.site,
            {
              key: randomUUID(),
              surface: "website",
              mode: "guest",
              cadence: "monthly",
              anchorDate,
              paymentMethod: "card",
              isAnonymous: false,
              coverFees: true,
              cardRateBps: 290,
              lines: [{ fundId: w.fund, amountCents: 10_000 }],
              contact: { email: w.giver.email, firstName: "Ada", lastName: "" },
              challengeToken: "test",
            },
            null,
          );

          const named = Object.entries(args);
          detail = await detailOf(
            `select public.begin_recurring_gift(${named.map(([name], index) => `${name} => $${index + 1}`).join(",")})`,
            named.map(([, value]: [string, unknown]) =>
              value instanceof Object ? JSON.stringify(value) : value,
            ),
          );

          return { ok: true, rows: [] };
        });
        expect(detail).toEqual({ choice: "optional_opt_in", rate_bps: 220 });
      }));

    it("tells each checkout its own organization's choice, and an unknown address nothing", () =>
      inTx(db, async () => {
        const w = await world();
        await expect(onCheckout(w.hosts.site)).resolves.toEqual({
          ...DEFAULT,
          tenant_id: w.A.tenant,
        });
        await save(w.admin, "optional_opt_in", 220);
        await save(w.adminB, "off", 310);
        await expect(onCheckout(w.hosts.site)).resolves.toEqual({
          choice: "optional_opt_in",
          rate_bps: 220,
          tenant_id: w.A.tenant,
        });
        await expect(
          onCheckout(`${w.hosts.site.toUpperCase()}:443`),
        ).resolves.toEqual({
          choice: "optional_opt_in",
          rate_bps: 220,
          tenant_id: w.A.tenant,
        });
        await expect(onCheckout(w.hostsB.site)).resolves.toEqual({
          choice: "off",
          rate_bps: 310,
          tenant_id: w.B.tenant,
        });
        await expect(onCheckout("unknown.example.test")).resolves.toBeNull();
      }));

    const fundNames = (tenant: string) =>
      kit.rows(
        "select name, is_reserved_fee_cover as reserved from public.funds where tenant_id=$1 order by is_reserved_fee_cover, name",
        [tenant],
      );

    it("calls the reserved Fund of a new legal entity Processing Fee Fund", () =>
      inTx(db, async () => {
        const w = await world();

        const [created] = await kit.rows(
          "select fee_cover_fund_id as id from private.create_legal_entity_with_starter_funds($1,'North office')",
          [w.A.tenant],
        );

        await expect(
          kit.rows(
            "select name, is_reserved_fee_cover as reserved from public.funds where id=$1",
            [readRowId(created)],
          ),
        ).resolves.toEqual([{ name: "Processing Fee Fund", reserved: true }]);
      }));

    const functions = () =>
      kit.rows(
        `select p.oid::regprocedure::text as name, md5(pg_get_functiondef(p.oid)) as body, p.proacl::text as acl
           from pg_proc p join pg_namespace n on n.oid=p.pronamespace
          where n.nspname in ('private','tenant_guard','public') and p.prokind='f' order by 1`,
      );

    const apply = async (file: string) => {
      await role(db, null);
      await db.query("set constraints all immediate");
      await db.query(transactionBody(file));
      await db.query("set local search_path to default");
      await role(db, null);
      await db.query("set constraints all deferred");
    };

    it("goes back to the fixed 2.9 % with the gifts of in between kept, and forward again", () =>
      inTx(db, async () => {
        const w = await world();
        const request = { cents: 10_000, fee: 330, rate: 290 };
        const kept = await given(WAYS[0], w, request);
        await apply(`rollback_${LINE_CONTROLS}`);
        await apply(`rollback_${NEXT_MIGRATION}`);
        const after = await functions();
        await kit.rows(
          "update public.funds set name='Our card costs' where tenant_id=$1 and is_reserved_fee_cover",
          [w.B.tenant],
        );
        await kit.orgFund(w.A, { name: "Fee cover" });
        await kit.rows(
          "update public.funds set name='Processing Fee Fund' where tenant_id=$1 and is_reserved_fee_cover",
          [w.A.tenant],
        );
        await apply(`rollback_${MIGRATION}`);

        const before = new Map(
          (await functions()).map((row) => [row.name, row.body]),
        );

        expect(
          after
            .filter((row) => !before.has(row.name))
            .map((row) => readText(row.name).split("(")[0]),
        ).toEqual([
          "checkout_card_fee",
          "private.checkout_card_fee",
          "private.shown_card_fee_changed",
          "read_card_fee_setting",
          "set_card_fee_setting",
          "tenant_guard.read_card_fee_setting",
          "tenant_guard.set_card_fee_setting",
        ]);
        expect(
          after
            .filter(
              (row) =>
                before.has(row.name) && before.get(row.name) !== row.body,
            )
            .map((row) => readText(row.name).split("(")[0]),
        ).toEqual([
          "donor_annual_activity",
          "private.create_legal_entity_with_starter_funds",
          "private.queue_recurring_change",
          "private.recurring_donor_page",
          "tenant_guard.begin_line_gift",
          "tenant_guard.begin_recurring_gift",
          "tenant_guard.check_signed_in_repeat_gift",
          "tenant_guard.signed_in_gift",
        ]);
        await expect(giftAmounts(kept.id)).resolves.toEqual(kept.amounts);
        await expect(fundNames(w.A.tenant)).resolves.toEqual(
          expect.arrayContaining([
            { name: "Fee cover", reserved: false },
            { name: "Fee cover", reserved: true },
          ]),
        );

        for (const way of WAYS) {
          await expect(given(way, w, request), way.way).resolves.toMatchObject({
            amounts: amountsOf(10_000, 330),
          });
        }

        await apply(MIGRATION);
        await expect(functions()).resolves.toEqual(after);
        await expect(fundNames(w.A.tenant)).resolves.toEqual(
          expect.arrayContaining([
            { name: "Fee cover", reserved: false },
            { name: "Processing Fee Fund", reserved: true },
          ]),
        );
        await expect(fundNames(w.B.tenant)).resolves.toContainEqual({
          name: "Our card costs",
          reserved: true,
        });
        await expect(given(WAYS[0], w, request)).resolves.toMatchObject({
          amounts: amountsOf(10_000, 330),
        });
      }));

    it("doesn't go back while an organization's choice is saved", () =>
      inTx(db, async () => {
        const w = await world();
        await save(w.admin, "off", 220);
        const before = await functions();
        await role(db, null);
        await db.query("set constraints all immediate");

        const advice: unknown = expect.stringContaining(
          "repair forward instead",
        );

        await expect(
          attempt(db, transactionBody(`rollback_${MIGRATION}`)),
        ).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: advice,
        });
        await expect(functions()).resolves.toEqual(before);
        await expect(onCheckout(w.hosts.site)).resolves.toEqual({
          choice: "off",
          rate_bps: 220,
          tenant_id: w.A.tenant,
        });
      }));

    it("keeps the table and the building blocks closed to every role that sends requests", () =>
      inTx(db, async () => {
        await expect(
          kit.rows(
            `select n.nspname||'.'||p.proname as name, r.rolname::text as role
               from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join pg_roles r
              where p.proname in ('checkout_card_fee','shown_card_fee_changed','read_card_fee_setting','set_card_fee_setting')
                and r.rolname in ('anon','authenticated','service_role','tenant_guard','cms_runtime')
                and has_function_privilege(r.oid,p.oid,'EXECUTE')
              order by n.nspname, p.proname, r.rolname`,
          ),
        ).resolves.toEqual([
          { name: "private.checkout_card_fee", role: "tenant_guard" },
          { name: "private.shown_card_fee_changed", role: "tenant_guard" },
          { name: "public.checkout_card_fee", role: "service_role" },
          { name: "public.read_card_fee_setting", role: "authenticated" },
          { name: "public.set_card_fee_setting", role: "authenticated" },
          { name: "tenant_guard.read_card_fee_setting", role: "authenticated" },
          { name: "tenant_guard.read_card_fee_setting", role: "tenant_guard" },
          { name: "tenant_guard.set_card_fee_setting", role: "authenticated" },
          { name: "tenant_guard.set_card_fee_setting", role: "tenant_guard" },
        ]);
        await expect(
          kit.rows(
            `select r.rolname as role, privilege
               from pg_roles r cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) as privilege
              where r.rolname in ('anon','authenticated','service_role','tenant_guard','cms_runtime')
                and has_table_privilege(r.oid,'public.tenant_fee_cover_config',privilege)
              order by 1, 2`,
          ),
        ).resolves.toEqual([
          { role: "tenant_guard", privilege: "INSERT" },
          { role: "tenant_guard", privilege: "SELECT" },
          { role: "tenant_guard", privilege: "UPDATE" },
        ]);
      }));
  },
);
