import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { createProviderSession } from "../shared/provider-session";
import { transactionBody } from "../shared/migration-sql";
import { recurringCommand } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import { firstMonthlyCheckout } from "../issue-2685/monthly-checkout-fixture";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import { readCommand, readRow, readRowId, readText } from "./postgres-result";
import {
  ADMIN_URL,
  BEGIN_SQL,
  IN_MIGRATE_JOB,
  admitHosts,
  asCaller,
  attempt,
  begin,
  beginArgs,
  blockedBy,
  endClean,
  feeFund,
  guestContact,
  inTx,
  outcomeOf,
  pidOf,
  role,
  signedInStep,
  staff,
  twoSessions,
  verifiedActor,
} from "./wp8a-rest2a-harness";
import type { Staff } from "./wp8a-rest2a-harness";

const MIGRATION = "20270357366770_al705_fee_choice.sql";

const NEXT_MIGRATION = "20270357366771_al695_missionary_words.sql";

const DEFAULT = { choice: "optional_opt_out", rate_bps: 290 };

const SAVE_SQL = "select public.set_card_fee_setting($1,$2,$3,$4,$5) as r";

const READ_SQL = "select public.read_card_fee_setting($1) as r";

const REASON = "The board decided on 12 March";

type Choice = "off" | "optional_opt_in" | "optional_opt_out";

type Request = { cents: number; fee: number; rate?: number; key?: string };

const savedSetting = z.object({
  choice: z.string(),
  rate_bps: z.number(),
  revision: z.number(),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "each organization decides whether donors pay the card processing fee (AL-705)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = monthlyKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    const world = async () => {
      const seeded = await kit.world();
      const actor = verifiedActor();
      await kit.rows(
        "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
        [actor.user_id, actor.email],
      );
      await feeFund(db, seeded.A);
      await feeFund(db, seeded.B);

      return {
        ...seeded,
        hosts: await admitHosts(db, seeded.A),
        hostsB: await admitHosts(db, seeded.B),
        fund: await kit.orgFund(seeded.A, { name: "Clean water" }),
        actor,
        contact: guestContact(),
        giver: await kit.newGiver(seeded.A),
      };
    };

    type World = Awaited<ReturnType<typeof world>>;

    const read = async (who: Staff) =>
      savedSetting.parse(
        outcomeOf(await asCaller(db, who, READ_SQL, [who.tenant])),
      );

    const save = async (who: Staff, choice: Choice, rate: number) => {
      const { revision } = await read(who);

      return outcomeOf(
        await asCaller(db, who, SAVE_SQL, [
          who.tenant,
          choice,
          rate,
          revision,
          REASON,
        ]),
      );
    };

    const oneTime = (w: World, { cents, fee, rate, key }: Request) => ({
      key,
      fee,
      lines: [{ fund: w.fund, amount: cents }],
      contact:
        rate === undefined
          ? w.contact
          : { ...w.contact, shown_card_rate_bps: rate },
    });

    const monthly = async (
      w: World,
      { cents, fee, rate, key }: Request,
      guestHost?: string,
    ) =>
      (
        await kit.enter(w.A, [{ fund: w.fund, cents }], {
          giver: w.giver,
          coverFees: fee > 0,
          cardRateBps: rate,
          key,
          guestHost,
        })
      ).result;

    const giftAmounts = (id: string) =>
      kit.saved(
        `select jsonb_build_object('cents',amount::int,'fee',is_fee_cover) as v
           from public.donation_intake_lines where donation_id=$1 order by line_number`,
        id,
      );

    const monthlyAmounts = (id: string) =>
      kit.saved(
        `select jsonb_build_object('cents',t.amount_cents::int,'fee',l.is_fee_cover) as v
           from public.recurring_lines l join public.recurring_line_terms t on t.line_id=l.id
          where l.group_id=$1 order by l.line_num,t.version_num`,
        id,
      );

    const WAYS = [
      {
        way: "a guest's one-time gift",
        give: (w: World, request: Request) =>
          begin(db, { host: w.hosts.site, ...oneTime(w, request) }),
        id: "donation_id",
        amounts: giftAmounts,
      },
      {
        way: "a signed-in one-time gift",
        give: (w: World, request: Request) =>
          signedInStep(
            db,
            { host: w.hosts.home, actor: w.actor, ...oneTime(w, request) },
            "checked_begin",
            { repeat_check: "clear" },
          ),
        id: "donation_id",
        amounts: giftAmounts,
      },
      {
        way: "a guest's monthly gift",
        give: (w: World, request: Request) => monthly(w, request, w.hosts.site),
        id: "group_id",
        amounts: monthlyAmounts,
      },
      {
        way: "a signed-in monthly gift",
        give: (w: World, request: Request) => monthly(w, request),
        id: "group_id",
        amounts: monthlyAmounts,
      },
    ] as const;

    type Way = (typeof WAYS)[number];

    const given = async (way: Way, w: World, request: Request) => {
      const answer = await way.give(w, request);
      expect(answer.ok, answer.message).toBe(true);
      const command = readCommand(answer.rows[0]);
      const id = readText(command[way.id]);

      return {
        id,
        outcome: command.outcome,
        amounts: await way.amounts(id),
      };
    };

    const amountsOf = (cents: number, fee: number) =>
      fee > 0
        ? [
            { cents, fee: false },
            { cents: fee, fee: true },
          ]
        : [{ cents, fee: false }];

    const everythingSaved = async (tenant: string) =>
      await kit.rows(
        `select (select count(*)::int from public.donations where tenant_id=$1) as gifts,
                (select count(*)::int from public.donation_intake_lines where tenant_id=$1) as lines,
                (select count(*)::int from public.donation_intake_contacts where tenant_id=$1) as contacts,
                (select count(*)::int from public.donation_intake_requests where tenant_id=$1) as keys,
                (select count(*)::int from public.donation_saga_outbox where tenant_id=$1) as payments,
                (select count(*)::int from public.recurring_groups where tenant_id=$1) as monthly,
                (select count(*)::int from public.recurring_lines where tenant_id=$1) as monthly_lines,
                (select count(*)::int from public.recurring_provider_ops where tenant_id=$1) as monthly_payments`,
        [tenant],
      );

    const refusesAndSavesNothing = async (
      way: Way,
      w: World,
      request: Request,
    ) => {
      const before = await everythingSaved(w.A.tenant);
      await expect(way.give(w, request)).resolves.toMatchObject({
        ok: false,
        code: "22023",
        message: "fee_changed",
      });
      await expect(everythingSaved(w.A.tenant)).resolves.toEqual(before);
    };

    const onCheckout = async (host: string) => {
      await role(db, "service_role");

      const { rows } = await db.query(
        "select public.checkout_card_fee($1) as fee",
        [host],
      );

      await role(db, null);

      return readRow(rows[0]).fee;
    };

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

    const amountsOfDonation = async (donation: string) =>
      (await giftAmounts(donation)).map(
        (line) => z.object({ cents: z.number() }).parse(line).cents,
      );

    it("keeps charging a running monthly gift the same after the rate or the choice changed", () =>
      inTx(db, async () => {
        const w = await world();

        const gift = await kit.signUp(w.A, [{ fund: w.fund, cents: 10_000 }], {
          coverFees: true,
          cardRateBps: 290,
        });

        await expect(amountsOfDonation(await kit.paid(gift))).resolves.toEqual([
          10_000, 330,
        ]);
        const signedUp = await monthlyAmounts(gift.group);

        for (const choice of ["optional_opt_in", "off"] as const) {
          await save(w.admin, choice, 220);
          await expect(
            amountsOfDonation(await kit.paid(gift)),
            choice,
          ).resolves.toEqual([10_000, 330]);
        }

        await expect(monthlyAmounts(gift.group)).resolves.toEqual(signedUp);
      }));

    it("works out the fee of an amount the donor changes with the rate of now, and says that rate on the donor's page", () =>
      inTx(db, async () => {
        const w = await world();

        const gift = await kit.signUp(w.A, [{ fund: w.fund, cents: 10_000 }], {
          coverFees: true,
          cardRateBps: 290,
        });

        await kit.paid(gift);

        const page = async () => {
          const { rows } = await asCaller(
            db,
            gift.donor,
            "select public.donor_recurring_commitments($1,50) as r",
            [w.A.tenant],
          );

          return readRow(rows[0]).r;
        };

        await save(w.admin, "off", 220);
        await expect(page()).resolves.toMatchObject([
          { card_fee_offered: false },
        ]);
        await save(w.admin, "optional_opt_out", 220);

        const feeInForce: unknown = expect.arrayContaining([
          expect.objectContaining({
            label: "Processing fee",
            amount_cents: 330,
          }),
        ]);

        await expect(page()).resolves.toMatchObject([
          { card_fee_offered: true, card_rate_bps: 220, lines: feeInForce },
        ]);

        for (const fee of [628, 0]) {
          await expect(
            kit.askAmount(gift, 0, 20_000, fee),
            String(fee),
          ).resolves.toMatchObject({
            ok: false,
            code: "22023",
            message: "Invalid monthly amount or line",
          });
        }

        const effective = await kit.changeAmount(gift, 0, 20_000, 481);
        await expect(
          amountsOfDonation(
            await kit.paid(gift, { start: effective + 86_400 }),
          ),
        ).resolves.toEqual([20_000, 481]);
      }));

    const REFUSED = {
      ok: false,
      code: "22023",
      message: "Invalid monthly amount or line",
    };

    const withTheFee = async (
      w: World,
      cents: number[],
      fee: number,
      rate = 290,
    ) => {
      const lines = await Promise.all(
        cents.map(async (amount, index) => ({
          fund:
            index === 0
              ? w.fund
              : await kit.orgFund(w.A, { name: `Purpose ${index + 1}` }),
          cents: amount,
        })),
      );

      const gift = await kit.signUp(w.A, lines, {
        coverFees: true,
        cardRateBps: rate,
      });

      await expect(amountsOfDonation(await kit.paid(gift))).resolves.toEqual([
        ...cents,
        fee,
      ]);

      return gift;
    };

    type Gift = Awaited<ReturnType<typeof withTheFee>>;

    const changeTo = async (gift: Gift, cents: number, fee: number) => {
      for (const other of [fee + 1, fee - 1, 0]) {
        await expect(
          kit.askAmount(gift, 0, cents, other),
          `${cents} with a fee of ${other}`,
        ).resolves.toMatchObject(REFUSED);
      }

      const effective = await kit.changeAmount(gift, 0, cents, fee);

      return await amountsOfDonation(
        await kit.paid(gift, { start: effective + 86_400 }),
      );
    };

    it.each([
      ["up, at a lower rate of now", 220, 20_000, 330],
      ["up, at a higher rate of now", 500, 20_000, 330],
      ["down", 220, 5000, 143],
      ["down, at a rate of now that would ask for more", 500, 9000, 330],
    ])(
      "never raises the fee of a running monthly gift while donors don't pay it: the amount goes %s",
      (_way, rate, cents, fee) =>
        inTx(db, async () => {
          const w = await world();
          const gift = await withTheFee(w, [10_000], 330);
          await save(w.admin, "off", rate);
          await expect(changeTo(gift, cents, fee)).resolves.toEqual([
            cents,
            fee,
          ]);
        }),
    );

    it("keeps the lowest fee when the amount of a running monthly gift goes down and then up again while donors don't pay it", () =>
      inTx(db, async () => {
        const w = await world();
        const gift = await withTheFee(w, [10_000], 330);
        await save(w.admin, "off", 290);
        await kit.changeAmount(gift, 0, 5000, 180);
        await expect(changeTo(gift, 20_000, 180)).resolves.toEqual([
          20_000, 180,
        ]);
      }));

    it("never raises the one fee of a running monthly gift with several purposes while donors don't pay it", () =>
      inTx(db, async () => {
        const w = await world();
        const gift = await withTheFee(w, [8000, 4345], 400);
        await save(w.admin, "off", 220);
        await expect(changeTo(gift, 14_600, 400)).resolves.toEqual([
          14_600, 4345, 400,
        ]);
      }));

    it("refuses a higher fee that was shown before the organization stopped asking for it, and changes nothing", () =>
      inTx(db, async () => {
        const w = await world();
        const gift = await withTheFee(w, [10_000], 330);
        await save(w.admin, "optional_opt_in", 220);
        const before = await monthlyAmounts(gift.group);
        await save(w.admin, "off", 220);
        await expect(
          kit.askAmount(gift, 0, 20_000, 481),
        ).resolves.toMatchObject(REFUSED);
        await expect(monthlyAmounts(gift.group)).resolves.toEqual(before);
        await expect(amountsOfDonation(await kit.paid(gift))).resolves.toEqual([
          10_000, 330,
        ]);
      }));

    it.each(["optional_opt_in", "optional_opt_out"] as const)(
      "raises the fee with the amount again at the rate of now once the answer is %s",
      (choice) =>
        inTx(db, async () => {
          const w = await world();
          const gift = await withTheFee(w, [10_000], 330);
          await save(w.admin, "off", 220);
          await save(w.admin, choice, 220);
          await expect(changeTo(gift, 20_000, 481)).resolves.toEqual([
            20_000, 481,
          ]);
        }),
    );

    it("reads the choice, saves another one and leaves a record without the words of the reason", () =>
      inTx(db, async () => {
        const w = await world();
        await expect(read(w.admin)).resolves.toEqual({
          ...DEFAULT,
          revision: 0,
        });

        const answer = await save(w.admin, "off", 220);
        expect(answer).toEqual({
          choice: "off",
          rate_bps: 220,
          revision: 1,
          changed: true,
          tenant_id: w.A.tenant,
        });
        await expect(read(w.other)).resolves.toEqual({
          choice: "off",
          rate_bps: 220,
          revision: 1,
        });
        await expect(save(w.other, "off", 220)).resolves.toMatchObject({
          revision: 2,
          changed: false,
        });
        await expect(
          save(w.other, "optional_opt_in", 500),
        ).resolves.toMatchObject({ revision: 3, changed: true });

        const audits = await kit.rows(
          "select user_id, details, details::text as text from public.audit_logs where tenant_id=$1 and action='card_fee_setting_set' order by (details->>'revision')::int",
          [w.A.tenant],
        );

        const digest: unknown = expect.stringMatching(/^[0-9a-f]{64}$/);

        expect(audits).toMatchObject([
          {
            user_id: w.admin.user,
            details: {
              previous: DEFAULT,
              saved: { choice: "off", rate_bps: 220 },
              revision: 1,
              changed: true,
              reason_sha256: digest,
            },
          },
          { user_id: w.other.user, details: { revision: 2, changed: false } },
          {
            user_id: w.other.user,
            details: {
              previous: { choice: "off", rate_bps: 220 },
              saved: { choice: "optional_opt_in", rate_bps: 500 },
            },
          },
        ]);

        const commands = await kit.rows(
          "select actor_user_id, status, command_payload::text as text from public.crm_command_logs where tenant_id=$1 and action='payments.card_fee.set'",
          [w.A.tenant],
        );

        expect(commands).toHaveLength(3);
        expect(JSON.stringify([audits, commands])).not.toContain("board");
        await expect(read(w.adminB)).resolves.toEqual({
          ...DEFAULT,
          revision: 0,
        });
      }));

    const unchanged = async (who: Staff, act: () => Promise<void>) => {
      const before = await read(who);
      await act();
      await expect(read(who)).resolves.toEqual(before);
    };

    it("refuses an answer that isn't one of the three, a rate outside the limits and a missing reason", () =>
      inTx(db, async () => {
        const w = await world();

        const ask = (...values: unknown[]) =>
          asCaller(db, w.admin, SAVE_SQL, [w.A.tenant, ...values]);

        await unchanged(w.admin, async () => {
          for (const values of [
            ["mandatory", 290, 0, REASON],
            [null, 290, 0, REASON],
            ["off", 0, 0, REASON],
            ["off", 501, 0, REASON],
            ["off", null, 0, REASON],
            ["off", 290, null, REASON],
            ["off", 290, -1, REASON],
          ]) {
            await expect(
              ask(...values),
              JSON.stringify(values),
            ).resolves.toMatchObject({
              ok: false,
              code: "22023",
              message: "card_fee_setting_invalid",
            });
          }

          for (const reason of [null, "", " \u00A0\t", "ab", "a".repeat(501)]) {
            await expect(
              ask("off", 290, 0, reason),
              JSON.stringify(reason),
            ).resolves.toMatchObject({
              ok: false,
              code: "22023",
              message: "card_fee_setting_reason_invalid",
            });
          }
        });

        for (const rate of [1, 500]) {
          await expect(
            save(w.admin, "optional_opt_out", rate),
          ).resolves.toMatchObject({ rate_bps: rate });
        }
      }));

    it("keeps the setting closed to staff without the right, to another organization and to a donor", () =>
      inTx(db, async () => {
        const w = await world();

        const others = [
          await staff(db, w.A, "development"),
          await staff(db, w.A, "member_care"),
          await staff(db, w.A, "mobilizer"),
          { ...w.adminB, tenant: w.A.tenant },
          { ...w.giver, tenant: w.A.tenant },
        ];

        await unchanged(w.admin, async () => {
          for (const who of others) {
            for (const [sql, values] of [
              [READ_SQL, [w.A.tenant]],
              [SAVE_SQL, [w.A.tenant, "off", 290, 0, REASON]],
            ] as const) {
              await expect(
                asCaller(db, who, sql, [...values]),
                sql,
              ).resolves.toMatchObject({ ok: false, code: "42501" });
            }
          }

          await expect(
            asCaller(db, w.adminB, SAVE_SQL, [
              w.A.tenant,
              "off",
              290,
              0,
              REASON,
            ]),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        });
      }));

    it("asks for the password again before it saves, and changes nothing until then", () =>
      inTx(db, async () => {
        const w = await world();

        await unchanged(w.admin, async () => {
          await role(db, null);

          const session = await createProviderSession(
            db,
            w.admin.user,
            w.A.tenant,
          );

          await kit.rows(
            "update private.staff_session_proofs set proved_at=clock_timestamp()-interval '10 minutes 1 second' where session_id=$1",
            [session],
          );
          await db.query(
            "select set_config('request.jwt.claims',$1,true), set_config('request.headers',$2,true)",
            [
              JSON.stringify({
                session_id: session,
                sub: w.admin.user,
                role: "authenticated",
              }),
              JSON.stringify({
                "x-asym-tenant": w.A.tenant,
                "x-asym-assignment": w.admin.assignment,
              }),
            ],
          );
          await role(db, "authenticated");
          await expect(
            attempt(db, READ_SQL, [w.A.tenant]),
          ).resolves.toMatchObject({ ok: true });
          await expect(
            attempt(db, SAVE_SQL, [w.A.tenant, "off", 290, 0, REASON]),
          ).resolves.toMatchObject({
            ok: false,
            code: "42501",
            hint: "FRESH_PROOF_REQUIRED",
          });
          await role(db, null);
        });
      }));

    it.each([
      ["nobody had chosen before", 0],
      ["there was a choice already", 1],
    ])(
      "lets the first of two people who save at once win when %s",
      async (_, revision) =>
        await twoSessions(db, ADMIN_URL ?? "", async (s1, s2, fx) => {
          const first = await staff(db, fx.A, "admin");
          const second = await staff(db, fx.A, "admin");

          const ask = (
            session: Client,
            who: Staff,
            choice: Choice,
            expected: number,
          ) =>
            asCaller(session, who, SAVE_SQL, [
              fx.A.tenant,
              choice,
              220,
              expected,
              REASON,
            ]);

          if (revision > 0) {
            await s1.query("begin");
            outcomeOf(await ask(s1, first, "optional_opt_out", 0));
            await s1.query("commit");
          }

          await s1.query("begin");
          await s2.query("begin");
          outcomeOf(await ask(s1, first, "off", revision));
          const pid = await pidOf(s2);
          const later = ask(s2, second, "optional_opt_in", revision);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await s1.query("commit");
          await expect(later).resolves.toMatchObject({
            ok: false,
            code: "40001",
            message: "card_fee_setting_changed",
          });
          await s2.query("rollback");

          await expect(
            db
              .query<{ enabled: boolean; rate_bps: number; revision: number }>(
                "select enabled, rate_bps, revision::int from public.tenant_fee_cover_config where tenant_id=$1",
                [fx.A.tenant],
              )
              .then(({ rows }) => rows),
          ).resolves.toEqual([
            { enabled: false, rate_bps: 220, revision: revision + 1 },
          ]);
        }),
    );

    it("holds one row per organization and method, only for cards, without a mandatory fee", () =>
      inTx(db, async () => {
        const w = await world();
        await save(w.admin, "optional_opt_in", 220);

        for (const [column, value, code] of [
          ["mode", "mandatory", "23514"],
          ["method", "ach", "23514"],
          ["rate_bps", 0, "23514"],
          ["rate_bps", 501, "23514"],
          ["revision", 0, "23514"],
          ["tenant_id", w.B.tenant, null],
        ] as const) {
          await role(db, null);

          const changed = await attempt(
            db,
            `update public.tenant_fee_cover_config set ${column}=$2 where tenant_id=$1`,
            [w.A.tenant, value],
          );

          expect(changed.code ?? null, column).toBe(code);
        }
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
      await role(db, null);
      await db.query("set constraints all deferred");
    };

    it("goes back to the fixed 2.9 % with the gifts of in between kept, and forward again", () =>
      inTx(db, async () => {
        const w = await world();
        const request = { cents: 10_000, fee: 330, rate: 290 };
        const kept = await given(WAYS[0], w, request);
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
