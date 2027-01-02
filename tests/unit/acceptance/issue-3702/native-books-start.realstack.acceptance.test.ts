import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { settle } from "../issue-1041/accounting-release-harness";
import {
  rowCounts,
  seedTodaysRecords,
} from "../issue-1041/accounting-source-readiness-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";
import {
  append,
  giftWithLines,
  openAccount,
  received,
} from "../issue-1140/occurrences-harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import { filesFrom, undoing } from "./books-files";
import {
  AFTER_NEXT_OPENING,
  ANSWERS,
  LAST_OPENING,
  NEXT_OPENING,
  OPENING,
  OPENING_MONTH,
  dayAfter,
  month,
  opensIn,
} from "./native-books-answers";
import {
  BOOKS_CALLS,
  DECISIONS,
  DESTINATIONS,
  NOTHING,
  PREPARATIONS,
  TABLES,
  abandon,
  abandonment,
  addDonor,
  approval,
  approve,
  bookEffects,
  booksOf,
  booksParams,
  booksServiceFor,
  booksSql,
  callBooks,
  callWithProof,
  confirmNativePolicy,
  insertOutsideBooks,
  payOnline,
  payingFund,
  postGift,
  postOnline,
  preparation,
  prepare,
  preparedOrg,
  readBooks,
  rowsOf,
  sha256,
  start,
  startSetup,
  setTaxTimeZone,
  startedSide,
  whileBooksCanStart,
  withGiftOnItsWay,
  withTwoBookSessions,
} from "./native-books-harness";
import type { BooksCall } from "./native-books-harness";
import { sqlOf } from "./posted-gifts-harness";
import {
  comparisonCase,
  eventCase,
  paidAfterAbandon,
  paidWhileParked,
  processedEvent,
  recurringCase,
  paidUnposted,
  stagedForUnpaid,
  stagedThenFailed,
  stagedWithoutEntity,
  processedWithoutGift,
  successHeldAsEvidence,
} from "./held-payments-harness";

const committed: CommittedFixtures = { tenants: [], users: [] };

const refused = (reason: string) => ({ outcome: "refused", reason });

const STALE = { outcome: "stale" };

const CONFLICT = { outcome: "semantic_conflict" };

const DENIED = { code: "42501" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: starting Native books on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
        assert.deepEqual((await foreignKeyOrphans(db)).orphans, []);
      } finally {
        await db.end();
      }
    });

    it("says Not managed for an entity that chose nothing, with nothing missing and nothing stored", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);

        await expect(booksOf(db, org)).resolves.toMatchObject({
          outcome: "found",
          legal_entity_id: org.entity,
          state: "not_managed",
          kind: null,
          effective_from: null,
          earlier_activity: [],
          refusal: null,
          can_start: false,
          preparations: [],
        });
        await expect(bookEffects(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it("keeps what was attested, in the words that were shown, and opens nothing", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const args = await preparation(db, org);
        const { attestation } = await booksOf(db, org);
        const { text, sha256: digest } = readRow(attestation);
        expect(sha256(readText(text))).toBe(digest);
        expect(
          (await callBooks(db, org.finance, "prepare_native_books", args)).data,
        ).toEqual({
          outcome: "applied",
          tenant_id: org.tenant,
          legal_entity_id: org.entity,
          preparation: 1,
        });

        const [stored, ...more] = await rowsOf(db, PREPARATIONS, [org.tenant]);
        expect(more).toEqual([]);
        expect(stored).toMatchObject({
          legal_entity_id: org.entity,
          preparation: 1,
          ...opensIn(OPENING),
          attested_by: org.finance.user,
          attested_by_assignment_id: org.finance.assignment,
          command_id: args.p_command_id,
        });
        const content = readText(readRow(stored).content);
        expect(sha256(content)).toBe(readRow(stored).content_sha256);
        expect(readRow(JSON.parse(content)).attestation).toBe(text);
        expect(JSON.parse(content)).toEqual({
          rules_version: 1,
          legal_entity_id: org.entity,
          path: "from_nothing",
          opening: "zero",
          answers: ANSWERS,
          earlier_activity: {
            gifts: "none",
            deposits: "none",
            field_accounts: "none",
            releases: "none",
            books: "none",
          },
          limits: [
            "no_move_from_native_books_yet",
            "no_year_close_with_offline_gifts_yet",
          ],
          attestation:
            "On its opening date, this legal entity has no books outside Asym, and it has no money, property, debts or other obligations to bring into its books. Its books can open at zero.",
          acceptance:
            "I have the authority to approve this for our organization. I confirm that the statement above is true, and I approve that these books open at zero on that date.",
        });
        await expect(booksOf(db, org)).resolves.toMatchObject({
          state: "not_managed",
          preparations: [
            {
              preparation: 1,
              waiting_for: ["policy_not_confirmed", "books_not_usable_yet"],
              decision: null,
            },
          ],
        });
        await expect(rowsOf(db, DESTINATIONS, [org.tenant])).resolves.toEqual(
          [],
        );
      });
    });

    it("refuses the start today, whoever approves, and changes nothing", async () => {
      await inTx(db, async () => {
        const org = await preparedOrg(db);
        const before = await bookEffects(db, [org.tenant]);
        expect((await approve(db, org)).data).toEqual(
          refused("books_not_usable_yet"),
        );
        const admin = await staff(db, org, "admin");
        expect((await approve(db, org, {}, admin)).data).toEqual(
          refused("books_not_usable_yet"),
        );
        await expect(bookEffects(db, [org.tenant])).resolves.toEqual(before);
        await expect(booksOf(db, org)).resolves.toMatchObject({
          state: "not_managed",
        });
      });
    });

    it("starts the books once they can be used, from the approved preparation", async () => {
      await inTx(db, async () => {
        const org = await preparedOrg(db);
        const other = await preparedOrg(db);
        expect((await start(db, org)).data).toEqual({
          outcome: "applied",
          tenant_id: org.tenant,
          legal_entity_id: org.entity,
          preparation: 1,
        });

        const [destination, ...more] = await rowsOf(db, DESTINATIONS, [
          org.tenant,
        ]);

        const [decision] = await rowsOf(db, DECISIONS, [org.tenant]);
        expect(more).toEqual([]);
        expect(destination).toMatchObject({
          sequence: 1,
          kind: "core_ledger",
          native_preparation: 1,
          native_outcome: "approved",
          replaces_sequence: null,
          effective_from: readRow(decision).decided_at,
        });
        expect(decision).toMatchObject({
          outcome: "approved",
          reason: "We start our books here.",
          decided_by: org.finance.user,
          decided_by_assignment_id: org.finance.assignment,
        });
        await expect(booksOf(db, org)).resolves.toMatchObject({
          state: "native",
          kind: "core_ledger",
          refusal: "native_books_started",
          preparations: [
            { waiting_for: [], decision: { outcome: "approved" } },
          ],
        });
        await expect(booksOf(db, other)).resolves.toMatchObject({
          state: "not_managed",
          preparations: [{ decision: null }],
        });
        expect((await prepare(db, org)).data).toEqual(
          refused("native_books_started"),
        );
        expect((await abandon(db, org)).data).toEqual(STALE);
      });
    });

    it.each<[string, JsonObject, string]>([
      ["existing books", { outside_books: "exist" }, "existing_books"],
      ["another basis", { basis: "other" }, "basis_not_accrual"],
      ["another currency", { currency: "other" }, "currency_not_usd"],
      ["foreign items", { foreign_items: "exist" }, "foreign_items"],
      [
        "an unconfirmed field office",
        { field_offices: "not_confirmed" },
        "field_office_not_confirmed",
      ],
      [
        "a day inside the month",
        { opening_date: dayAfter(OPENING, 1) },
        "opening_date_not_fiscal_year_start",
      ],
      [
        "a month inside the fiscal year",
        { fiscal_year_first_month: (OPENING_MONTH % 12) + 1 },
        "opening_date_not_fiscal_year_start",
      ],
      [
        "a date that does not exist",
        { opening_date: "2026-02-30" },
        "answers_malformed",
      ],
      ["a date in words", { opening_date: "today" }, "answers_malformed"],
      ["month 13", { fiscal_year_first_month: 13 }, "answers_malformed"],
      [
        "a month as text",
        { fiscal_year_first_month: "1" },
        "answers_malformed",
      ],
      ["an unknown answer", { basis: "cash" }, "answers_malformed"],
      ["an empty answer", { foreign_items: null }, "answers_malformed"],
      ["an extra answer", { currency_rate: 1 }, "answers_malformed"],
      [
        "a year too early",
        { opening_date: LAST_OPENING },
        "opening_date_not_offered",
      ],
      [
        "a year too late",
        { opening_date: AFTER_NEXT_OPENING },
        "opening_date_not_offered",
      ],
    ])("refuses %s and keeps nothing", async (_what, answers, reason) => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        expect((await prepare(db, org, answers)).data).toEqual(refused(reason));
        await expect(bookEffects(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it.each<[string, JsonObject | null]>([
      ["no answers", null],
      ["answers in a list", { p_answers: ["accrual"] }],
      ["one answer left out", { p_answers: { basis: "accrual" } }],
    ])("refuses %s", async (_what, extra) => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        expect(
          (await prepare(db, org, {}, extra ?? { p_answers: null })).data,
        ).toEqual(refused("answers_malformed"));
        await expect(bookEffects(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it("accepts a fiscal year that starts in another month and field offices in U.S. dollars", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const answers = opensIn(month(-5, "UTC"));
        expect(
          (
            await prepare(db, org, {
              ...answers,
              field_offices: "all_usd",
            })
          ).data,
        ).toMatchObject({ outcome: "applied" });
        await expect(
          rowsOf(db, PREPARATIONS, [org.tenant]),
        ).resolves.toMatchObject([answers]);
      });
    });

    it("counts the fiscal year in the entity's own time zone", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        await role(db, null);

        const { definition } = readRow(
          (
            await db.query(
              "SELECT pg_get_functiondef(oid) AS definition FROM pg_proc WHERE pronamespace = 'tenant_guard'::regnamespace AND proname = 'prepare_native_books'",
            )
          ).rows[0],
        );

        const clock = "pg_catalog.clock_timestamp() AT TIME ZONE";
        expect(String(definition).split(clock)).toHaveLength(2);
        await db.query(
          String(definition).replace(
            clock,
            "'2027-01-01T05:00:00Z'::timestamptz AT TIME ZONE",
          ),
        );
        await db.query(
          "UPDATE public.legal_entities SET tax_time_zone = 'America/Los_Angeles' WHERE id = $1",
          [org.entity],
        );

        const open = (opening_date: string) =>
          prepare(db, org, { fiscal_year_first_month: 1, opening_date });

        expect((await open("2028-01-01")).data).toEqual(
          refused("opening_date_not_offered"),
        );
        expect((await open("2026-01-01")).data).toMatchObject({
          outcome: "applied",
        });
      });
    });

    it("still approves a preparation after the fiscal year has turned", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        await role(db, null);
        await db.query(
          `INSERT INTO ${PREPARATIONS}
             (tenant_id, legal_entity_id, preparation, fiscal_year_first_month, opening_date, content,
              content_sha256, attested_at, attested_by, attested_by_assignment_id, command_id)
           SELECT $1, $2, 1, $6, o.opening_date, o.content,
                  encode(sha256(convert_to(o.content, 'UTF8')), 'hex'), now() - interval '1 year', $4, $5,
                  gen_random_uuid()
             FROM private.native_books_opening($2, $3::jsonb) AS o`,
          [
            org.tenant,
            org.entity,
            JSON.stringify({ ...ANSWERS, opening_date: LAST_OPENING }),
            org.finance.user,
            org.finance.assignment,
            OPENING_MONTH,
          ],
        );
        await confirmNativePolicy(db, org);
        expect((await start(db, org)).data).toMatchObject({
          outcome: "applied",
        });
      });
    });

    it("asks for the attestation, in the words that are current", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);

        for (const attested of [false, null]) {
          expect(
            (await prepare(db, org, {}, { p_attested: attested })).data,
          ).toEqual(refused("attestation_missing"));
        }

        expect(
          (await prepare(db, org, {}, { p_attestation_sha256: "0".repeat(64) }))
            .data,
        ).toEqual(STALE);
        await expect(bookEffects(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    const heldMoney: [string, (side: Side) => Promise<void>][] = [
      [
        "a posted gift",
        async (side) =>
          await postGift(db, side, await addDonor(db, side.tenant)),
      ],
      [
        "a completed payment without a posted gift",
        async (side) => await paidUnposted(db, side),
      ],
      [
        "a payment that names no entity",
        async (side) => {
          const donor = await addDonor(db, side.tenant);
          await db.query(
            "INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status) VALUES ($1, $2, 5000, 'usd', 'completed')",
            [side.tenant, donor],
          );
        },
      ],
      [
        "a payment on its way",
        async (side) => {
          const donor = await addDonor(db, side.tenant);
          await db.query(
            "INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status) VALUES ($1, $2, 5000, 'usd', 'processing')",
            [side.tenant, donor],
          );
        },
      ],
      [
        "a gift waiting for review whose payment is not marked paid",
        async (side) => await stagedForUnpaid(db, side),
      ],
      [
        "a gift waiting for review that names no entity",
        async (side) => await stagedWithoutEntity(db, side),
      ],
      [
        "a payment that came after staff abandoned the gift",
        async (side) => await paidAfterAbandon(db, side),
      ],
      [
        "a payment that came while its request was parked",
        async (side) => await paidWhileParked(db, side),
      ],
      [
        "a payment kept as evidence for an open repair case",
        async (side) => await successHeldAsEvidence(db, side),
      ],
      ...[
        "operation_contradiction",
        "payment_contradiction",
        "unmatched_payment",
      ].map((kind): [string, (side: Side) => Promise<void>] => [
        `a successful payment held as ${kind}`,
        async (side) => await eventCase(db, side, kind),
      ]),
      ...["unmatched_payment", "amount_mismatch", "effect_missing_in_core"].map(
        (kind): [string, (side: Side) => Promise<void>] => [
          `${kind} found by the comparison with the provider`,
          async (side) => await comparisonCase(db, side, kind),
        ],
      ),
      [
        "a recurring invoice case with money paid",
        async (side) => await recurringCase(db, side, 400),
      ],
    ];

    it.each(heldMoney)(
      "refuses to open from nothing over %s, before and after the preparation",
      async (_what, seed) => {
        await inTx(db, async () => {
          const [{ org: fresh, side: freshSide }, { org: prepared, side }] = [
            await startedSide(db),
            await startedSide(db),
          ];

          expect((await prepare(db, prepared)).data).toMatchObject({
            outcome: "applied",
          });
          await confirmNativePolicy(db, prepared);
          await role(db, null);
          await seed(freshSide);
          await seed(side);
          await expect(booksOf(db, fresh)).resolves.toMatchObject({
            earlier_activity: ["gifts"],
            refusal: "earlier_activity",
          });
          expect((await prepare(db, fresh)).data).toEqual(
            refused("earlier_activity"),
          );
          expect((await start(db, prepared)).data).toEqual(
            refused("earlier_activity"),
          );
          await expect(booksOf(db, prepared)).resolves.toMatchObject({
            state: "not_managed",
            preparations: [
              { waiting_for: ["earlier_activity", "books_not_usable_yet"] },
            ],
          });
          expect((await abandon(db, prepared)).data).toMatchObject({
            outcome: "applied",
          });
        });
      },
    );

    it("does not count a payment that was never made, or another organization's gift", async () => {
      await inTx(db, async () => {
        const [org, other] = [await startedOrg(db), await startedOrg(db)];
        const donor = await addDonor(db, org.tenant);

        for (const status of ["pending", "failed", "abandoned"]) {
          await db.query(
            "INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status) VALUES ($1, $2, 5000, 'usd', $3)",
            [org.tenant, donor, status],
          );
        }

        await postGift(db, other, await addDonor(db, other.tenant));
        await expect(booksOf(db, org)).resolves.toMatchObject({
          earlier_activity: [],
          refusal: null,
        });
      });
    });

    it.each<[string, (side: Side) => Promise<void>]>([
      [
        "a payment that failed or was cancelled",
        async (side) => {
          await eventCase(
            db,
            side,
            "unmatched_payment",
            "payment_intent.canceled",
          );
          await eventCase(
            db,
            side,
            "unmatched_payment",
            "payment_intent.payment_failed",
          );
          await processedEvent(db, side, "payment_intent.canceled", "canceled");
        },
      ],
      [
        "a gift in review whose payment failed",
        async (side) => await stagedThenFailed(db, side),
      ],
      [
        "a payment the provider does not have",
        async (side) =>
          await comparisonCase(db, side, "effect_missing_at_provider"),
      ],
      [
        "a recurring invoice case with nothing paid",
        async (side) => await recurringCase(db, side, 0),
      ],
    ])("does not count %s", async (_what, seed) => {
      await inTx(db, async () => {
        const { org, side } = await startedSide(db);
        await seed(side);
        await expect(booksOf(db, org)).resolves.toMatchObject({
          earlier_activity: [],
          refusal: null,
        });
      });
    });

    const neighbours = async () => {
      const { org, side } = await startedSide(db);
      const second = { ...org, entity: side.otherEntity };
      await startSetup(db, org.tenant, second.entity, org.finance);

      return { org, side, second };
    };

    const UNTOUCHED = {
      state: "not_managed",
      kind: null,
      effective_from: null,
      earlier_activity: [],
      refusal: null,
      preparations: [],
    };

    it("leaves the other legal entity of the same organization as it was, from the preparation to the gifts", async () => {
      await inTx(db, async () => {
        const { org, second } = await neighbours();
        expect((await prepare(db, org)).data).toMatchObject({
          outcome: "applied",
        });
        await expect(booksOf(db, second)).resolves.toMatchObject(UNTOUCHED);
        await confirmNativePolicy(db, org);
        expect((await start(db, org)).data).toMatchObject({
          outcome: "applied",
        });
        await postGift(db, org, await addDonor(db, org.tenant), LAST_OPENING);
        await expect(booksOf(db, org)).resolves.toMatchObject({
          state: "native",
          earlier_activity: ["gifts", "books"],
        });
        await expect(booksOf(db, second)).resolves.toMatchObject(UNTOUCHED);
        expect((await prepare(db, second)).data).toMatchObject({
          outcome: "applied",
          preparation: 1,
        });
        await expect(booksOf(db, org)).resolves.toMatchObject({
          preparations: [{ decision: { outcome: "approved" } }],
        });
        await confirmNativePolicy(db, second);
        expect((await start(db, second)).data).toMatchObject({
          outcome: "applied",
        });
      });
    });

    it.each(
      heldMoney.filter(
        ([what]) => !/names no entity|on its way|unmatched_payment/u.test(what),
      ),
    )(
      "does not count %s of the other legal entity of the same organization",
      async (_what, seed) => {
        await inTx(db, async () => {
          const { org, side, second } = await neighbours();
          await role(db, null);
          await seed(side);
          await expect(booksOf(db, org)).resolves.toMatchObject({
            earlier_activity: ["gifts"],
          });
          await expect(booksOf(db, second)).resolves.toMatchObject(UNTOUCHED);
        });
      },
    );

    it.each<[string, string, string[]]>([
      ["before", LAST_OPENING, ["gifts", "books"]],
      ["on", OPENING, ["books"]],
    ])(
      "after the start, tells of a gift dated %s the opening date only when it is earlier",
      async (_when, date, held) => {
        await inTx(db, async () => {
          const org = await preparedOrg(db);
          await start(db, org);
          await postGift(db, org, await addDonor(db, org.tenant), date);
          await expect(booksOf(db, org)).resolves.toMatchObject({
            state: "native",
            earlier_activity: held,
          });
        });
      },
    );

    it.each<[string, (side: Side) => Promise<void>]>(
      heldMoney.filter(([what]) => what !== "a posted gift"),
    )(
      "after the start, does not tell of %s when it came after the opening",
      async (_what, seed) => {
        await inTx(db, async () => {
          const { org, side } = await startedSide(db);
          await prepare(db, org);
          await confirmNativePolicy(db, org);
          await start(db, org);
          await role(db, null);
          await seed(side);
          await role(db, null);
          await db.query(
            "UPDATE public.stripe_connect_events SET event_created_at = now() WHERE tenant_id = $1",
            [org.tenant],
          );
          await expect(booksOf(db, org)).resolves.toMatchObject({
            earlier_activity: ["books"],
          });
        });
      },
    );

    const BEFORE = `${dayAfter(OPENING, -1)}T23:00:00Z`;
    const AFTER = `${OPENING}T09:00:00Z`;

    const startedInUtc = async () => {
      const { org, side } = await startedSide(db);
      await setTaxTimeZone(db, org.entity, "UTC");
      await prepare(db, org);
      await confirmNativePolicy(db, org);
      expect((await start(db, org)).data).toMatchObject({ outcome: "applied" });
      await role(db, null);

      return { org, side };
    };

    const heldAt =
      (seed: (side: Side) => Promise<void>) =>
      async (side: Side, at: string) => {
        await seed(side);
        await role(db, null);
        await db.query(
          "UPDATE public.stripe_connect_events SET event_created_at = $2 WHERE tenant_id = $1",
          [side.tenant, at],
        );
      };

    const datedMoney: [string, (side: Side, at: string) => Promise<void>][] = [
      [
        "an online gift waiting for review",
        async (side, at) => {
          await payOnline(db, side, at);
        },
      ],
      [
        "an online gift that was posted",
        async (side, at) => await postOnline(db, side, at),
      ],
      [
        "an online gift while the entity had no time zone",
        async (side, at) => {
          await role(db, null);
          await db.query(
            "UPDATE public.legal_entities SET tax_time_zone = NULL WHERE id = $1",
            [side.entity],
          );
          await payOnline(db, side, at);
        },
      ],
      [
        "a payment that came after staff abandoned the gift",
        heldAt(async (side) => await paidAfterAbandon(db, side)),
      ],
      [
        "a payment held as a contradiction",
        heldAt(
          async (side) => await eventCase(db, side, "payment_contradiction"),
        ),
      ],
      [
        "a payment kept as evidence",
        heldAt(async (side) => await successHeldAsEvidence(db, side)),
      ],
      [
        "a processed payment whose gift isn't there",
        heldAt(async (side) => await processedWithoutGift(db, side, null)),
      ],
      [
        "a payment found by the comparison",
        async (side, at) =>
          await comparisonCase(db, side, "effect_missing_in_core", at),
      ],
      [
        "a recurring invoice whose event came later",
        async (side, at) =>
          await recurringCase(db, side, 400, {
            paidAt: at,
            received: `${OPENING}T10:00:00Z`,
          }),
      ],
    ];

    it.each(datedMoney)(
      "after the start, dates %s by its payment",
      async (_what, seed) => {
        await inTx(db, async () => {
          const [early, late] = [await startedInUtc(), await startedInUtc()];
          await seed(early.side, BEFORE);
          await seed(late.side, AFTER);
          await expect(booksOf(db, early.org)).resolves.toMatchObject({
            earlier_activity: ["gifts", "books"],
          });
          await expect(booksOf(db, late.org)).resolves.toMatchObject({
            earlier_activity: ["books"],
          });
        });
      },
    );

    it("keeps the date a gift got at its payment when the time zone changes later", async () => {
      await inTx(db, async () => {
        const { org, side } = await startedInUtc();
        await payOnline(db, side, `${OPENING}T02:00:00Z`);
        await setTaxTimeZone(db, org.entity, "America/Chicago");
        await expect(booksOf(db, org)).resolves.toMatchObject({
          earlier_activity: ["books"],
        });
      });
    });

    it.each(["", "not-a-gift"])(
      "still answers when a processed payment names its gift as “%s”",
      async (donation) => {
        await inTx(db, async () => {
          const { org, side } = await startedSide(db);
          await processedWithoutGift(db, side, donation);
          await expect(booksOf(db, org)).resolves.toMatchObject({
            earlier_activity: ["gifts"],
            refusal: "earlier_activity",
          });
        });
      },
    );

    it("finds a payment without a gift through its own index, not by reading every event", async () => {
      await inTx(db, async () => {
        const { org, side } = await startedSide(db);
        await role(db, null);
        await db.query(
          `INSERT INTO public.stripe_connect_events
             (tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at,
              payload_sha256, raw_payload, processing_status, processing_outcome)
           SELECT $1::uuid, 'evt_' || md5($1::text || n), 'payment_intent.succeeded', false, $2, now(),
                  repeat('a', 64), '{}', 'processed', '{"effect": "succeeded", "outcome": "applied"}'
             FROM generate_series(1, 5000) AS n`,
          [side.tenant, side.account],
        );
        await db.query("ANALYZE public.stripe_connect_events");
        await db.query("DISCARD PLANS");
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const scans = async () => {
          const { rows } = await db.query(
            `SELECT pg_catalog.pg_stat_get_xact_numscans(indexrelid)::int AS scans
               FROM pg_catalog.pg_index
              WHERE indexrelid = 'public.stripe_connect_events_unapplied_payment_idx'::regclass
                AND indrelid = 'public.stripe_connect_events'::regclass
                AND indisvalid`,
          );

          return readInteger(readRow(rows[0]).scans);
        };

        const before = await scans();
        await db.query(
          "SELECT private.accounting_earlier_activity($1, $2, NULL)",
          [org.tenant, org.entity],
        );
        expect((await scans()) - before).toBe(1);
      });
    });

    it("has no table yet for the deposits it reports as none", async () => {
      await inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT c.relname FROM pg_class c
            WHERE c.relkind IN ('r', 'p')
              AND c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace)
              AND c.relname ~ 'deposit'`,
        );

        expect(rows).toEqual([]);
      });
    });

    it.each([
      ["the day before the opening", -1, true],
      ["on the day of the opening", 0, false],
      ["after the opening", 40, false],
    ])(
      "finds field account activity dated %s, and never opens at zero beside it",
      async (_when, days, earlier) => {
        await inTx(db, async () => {
          const org = await preparedOrg(db);
          const other = await startedOrg(db);
          const account = await openAccount(db, org, "Ana and Bo, Tirana");
          const gift = await giftWithLines(db, org, [100], { date: OPENING });

          const dated = readText(
            readRow(
              (
                await db.query("SELECT ($1::date + $2::int)::text AS day", [
                  OPENING,
                  days,
                ])
              ).rows[0],
            ).day,
          );

          const heldBefore = async (
            { tenant, entity }: typeof org,
            day: string | null,
          ) => {
            await role(db, null);
            await db.query(
              "SELECT set_config('app.current_tenant_id', $1, true)",
              [tenant],
            );

            return readRow(
              (
                await db.query(
                  "SELECT private.accounting_earlier_activity($1, $2, $3) AS kinds",
                  [tenant, entity, day],
                )
              ).rows[0],
            ).kinds;
          };

          await expect(heldBefore(org, OPENING)).resolves.toEqual([]);
          await expect(heldBefore(org, null)).resolves.toEqual(["gifts"]);
          await db.query(
            `CREATE OR REPLACE FUNCTION private.accounting_gifts_held(
               p_tenant_id uuid, p_legal_entity_id uuid, p_dated_from date, p_dated_before date)
             RETURNS boolean LANGUAGE sql AS 'SELECT false'`,
          );
          await expect(booksOf(db, org)).resolves.toMatchObject({
            refusal: null,
            preparations: [{ waiting_for: ["books_not_usable_yet"] }],
          });
          await append(db, org, {
            ...received(account, gift, 100),
            on: dated,
          });
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          await expect(heldBefore(org, OPENING)).resolves.toEqual(
            earlier ? ["field_accounts"] : [],
          );
          await expect(heldBefore(org, null)).resolves.toEqual([
            "field_accounts",
          ]);
          await expect(heldBefore(other, null)).resolves.toEqual([]);

          await expect(
            booksServiceFor(db, org.finance).getBooks({
              legalEntityId: org.entity,
            }),
          ).resolves.toMatchObject({
            outcome: "found",
            books: {
              refusal: "earlier_activity",
              earlierActivity: ["field_accounts"],
              preparations: [
                { waitingFor: ["earlier_activity", "books_not_usable_yet"] },
              ],
            },
          });
          expect((await start(db, org)).data).toEqual(
            refused("earlier_activity"),
          );
          const second = await addEntity(db, org.tenant);
          await expect(
            heldBefore({ ...org, entity: second }, null),
          ).resolves.toEqual([]);
        });
      },
    );

    it("finds field account activity through its index, not by reading every occurrence", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        await role(db, null);

        const { rows } = await db.query(
          `SELECT indexdef FROM pg_indexes
            WHERE schemaname = 'private' AND indexname = 'field_account_occurrences_entity_date_idx'`,
        );

        expect(readText(readRow(rows[0]).indexdef)).toContain(
          "(tenant_id, legal_entity_id, occurred_on)",
        );
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);
        await db.query("SET LOCAL enable_seqscan = off");
        await db.query(
          `WITH relations AS (
             SELECT 'private.field_account_occurrences'::regclass AS id
             UNION ALL
             SELECT indexrelid FROM pg_index
              WHERE indrelid = 'private.field_account_occurrences'::regclass
           ), gone AS (
             DELETE FROM pg_statistic WHERE starelid IN (SELECT id FROM relations)
           )
           UPDATE pg_class SET reltuples = -1, relpages = 0, relallvisible = 0
            WHERE oid IN (SELECT id FROM relations)`,
        );

        const plan = await db.query(
          `EXPLAIN SELECT 1 FROM private.field_account_occurrences AS o
            WHERE o.tenant_id = $1 AND o.legal_entity_id = $2 AND o.occurred_on < '2026-01-01'`,
          [org.tenant, org.entity],
        );

        expect(JSON.stringify(plan.rows)).toContain(
          "field_account_occurrences_entity_date_idx",
        );
      });
    });

    it.each(["quickbooks_online", "xero"])(
      "refuses while %s keeps the books, before and after the preparation",
      async (kind) => {
        await inTx(db, async () => {
          const [fresh, prepared] = [
            await startedOrg(db),
            await preparedOrg(db),
          ];

          expect((await insertOutsideBooks(db, fresh, kind)).ok).toBe(true);
          expect((await insertOutsideBooks(db, prepared, kind)).ok).toBe(true);
          await expect(booksOf(db, fresh)).resolves.toMatchObject({
            state: "external",
            kind,
            refusal: "external_books_current",
          });
          expect((await prepare(db, fresh)).data).toEqual(
            refused("external_books_current"),
          );
          expect((await start(db, prepared)).data).toEqual(
            refused("external_books_current"),
          );
        });
      },
    );

    it("waits for the opening date in the entity's own time zone", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        await prepare(db, org, { opening_date: NEXT_OPENING });
        expect((await start(db, org)).data).toEqual(
          refused("opening_date_not_reached"),
        );

        const today = readText((await booksOf(db, org)).today);
        await role(db, null);

        const { zone, local } = readRow(
          (
            await db.query(
              `SELECT z.name AS zone, (clock_timestamp() AT TIME ZONE z.name)::date::text AS local
                 FROM (VALUES ('Pacific/Kiritimati'), ('Pacific/Pago_Pago')) AS z(name)
                WHERE (clock_timestamp() AT TIME ZONE z.name)::date <> $1::date
                LIMIT 1`,
              [today],
            )
          ).rows[0],
        );

        await db.query(
          "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE id = $1",
          [org.entity, zone],
        );
        await expect(booksOf(db, org)).resolves.toMatchObject({ today: local });
      });
    });

    const underPolicy = async (mode: string) => {
      const org = await preparedOrg(db);
      await role(db, null);
      await db.query(
        "INSERT INTO public.contribution_approval_policies (tenant_id, ownership_mode) VALUES ($1, $2) ON CONFLICT (tenant_id) DO UPDATE SET ownership_mode = $2",
        [org.tenant, mode],
      );

      return org;
    };

    it.each(["one_approver", "no_approval_required"])(
      "lets the person who attested also approve under %s",
      async (mode) => {
        await inTx(db, async () => {
          const org = await underPolicy(mode);
          expect((await start(db, org)).data).toMatchObject({
            outcome: "applied",
          });
        });
      },
    );

    it("asks for a second person where the organization separates the two duties", async () => {
      await inTx(db, async () => {
        const org = await underPolicy("separation_of_duties");
        expect((await start(db, org)).data).toEqual(
          refused("second_person_needed"),
        );
        const second = await staff(db, org, "finance");
        await expect(booksOf(db, org, second)).resolves.toMatchObject({
          preparations: [{ waiting_for: ["books_not_usable_yet"] }],
        });
        expect((await start(db, org, {}, second)).data).toMatchObject({
          outcome: "applied",
        });
      });
    });

    it("refuses an attestation made under wording that has since changed", async () => {
      await inTx(db, async () => {
        const org = await preparedOrg(db);
        await role(db, null);
        await db.query(
          "CREATE OR REPLACE FUNCTION private.native_books_attestation() RETURNS TEXT LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$ SELECT 'Other words.' $$",
        );
        expect((await start(db, org)).data).toEqual(
          refused("preparation_out_of_date"),
        );
      });
    });

    it("requires a new preparation when the chart predates transfers between Funds", async () => {
      await inTx(db, async () => {
        const upgrade = filesFrom("20270357366841_al3702_fund_transfers.sql");

        const migrate = async (steps: readonly string[]) => {
          await settle(db);

          for (const file of steps) {
            await db.query(sqlOf(file));
            await db.query("RESET search_path");
          }
        };

        await migrate(undoing(upgrade));
        const org = await startedOrg(db);

        const chart = ANSWERS.chart.filter(
          (account) => account.account_role !== "fund_transfer",
        );

        expect((await prepare(db, org, { chart })).data).toMatchObject({
          outcome: "applied",
        });
        await confirmNativePolicy(db, org);
        await migrate(upgrade);

        expect((await start(db, org)).data).toEqual(
          refused("preparation_out_of_date"),
        );
        expect((await abandon(db, org)).data).toMatchObject({
          outcome: "applied",
        });
        expect((await prepare(db, org)).data).toMatchObject({
          outcome: "applied",
        });
        expect((await start(db, org)).data).toEqual(
          refused("cost_fund_missing"),
        );
        await confirmNativePolicy(db, org);
        expect((await start(db, org)).data).toMatchObject({
          outcome: "applied",
        });
      });
    });

    it("keeps an abandoned preparation as it was and lets another follow", async () => {
      await inTx(db, async () => {
        const org = await preparedOrg(db);
        const [first] = await rowsOf(db, PREPARATIONS, [org.tenant]);
        expect((await prepare(db, org)).data).toEqual(
          refused("preparation_open"),
        );
        expect((await abandon(db, org)).data).toMatchObject({
          outcome: "applied",
          preparation: 1,
        });
        expect((await start(db, org)).data).toEqual(STALE);
        expect((await abandon(db, org)).data).toEqual(STALE);
        await expect(booksOf(db, org)).resolves.toMatchObject({
          state: "not_managed",
          refusal: null,
          preparations: [
            {
              waiting_for: [],
              decision: {
                outcome: "abandoned",
                reason: "We chose the wrong year.",
              },
            },
          ],
        });
        expect((await prepare(db, org)).data).toMatchObject({
          outcome: "applied",
          preparation: 2,
        });
        await expect(
          rowsOf(db, PREPARATIONS, [org.tenant]),
        ).resolves.toContainEqual(first);
        expect((await start(db, org)).data).toMatchObject({
          outcome: "applied",
          preparation: 2,
        });
      });
    });

    it("asks for a reason and for the acceptance of exactly what was attested", async () => {
      await inTx(db, async () => {
        const org = await preparedOrg(db);
        const before = await bookEffects(db, [org.tenant]);

        for (const reason of [null, "", " \t\r\n ", "\f\v"]) {
          expect((await start(db, org, { p_reason: reason })).data).toEqual(
            refused("reason_missing"),
          );
          expect((await abandon(db, org, { p_reason: reason })).data).toEqual(
            refused("reason_missing"),
          );
        }

        const long = { p_reason: "é".repeat(501) };
        expect((await start(db, org, long)).data).toEqual(
          refused("reason_too_long"),
        );
        expect((await abandon(db, org, long)).data).toEqual(
          refused("reason_too_long"),
        );

        for (const accepted of [false, null]) {
          expect((await start(db, org, { p_accepted: accepted })).data).toEqual(
            refused("acceptance_missing"),
          );
        }

        expect(
          (await start(db, org, { p_content_sha256: "0".repeat(64) })).data,
        ).toEqual(STALE);
        expect((await start(db, org, { p_preparation: 2 })).data).toEqual(
          STALE,
        );
        await expect(bookEffects(db, [org.tenant])).resolves.toEqual(before);
      });
    });

    it.each<[BooksCall, string]>([
      ["prepare_native_books", "p_expected_preparation"],
      ["prepare_native_books", "p_attestation_sha256"],
      ["prepare_native_books", "p_command_id"],
      ["prepare_native_books", "p_correlation_id"],
      ["abandon_native_books", "p_preparation"],
      ["abandon_native_books", "p_command_id"],
      ["abandon_native_books", "p_correlation_id"],
      ["approve_native_books", "p_preparation"],
      ["approve_native_books", "p_content_sha256"],
      ["approve_native_books", "p_command_id"],
      ["approve_native_books", "p_correlation_id"],
    ])("refuses %s without %s", async (call, name) => {
      await inTx(db, async () => {
        const org = await preparedOrg(db);

        const args = {
          prepare_native_books: await preparation(db, org),
          abandon_native_books: abandonment(org),
          approve_native_books: await approval(db, org),
          read_accounting_books: {},
        }[call];

        expect(
          (await callBooks(db, org.finance, call, { ...args, [name]: null }))
            .error,
        ).toMatchObject({ code: "22023" });
      });
    });

    it("answers a repeated request once, and refuses its id for anything else", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const second = await staff(db, org, "finance");

        const repeat = async (
          call: BooksCall,
          args: JsonObject,
          others: JsonObject[],
        ) => {
          const send = async (extra: JsonObject = {}, who = org.finance) =>
            (await callBooks(db, who, call, { ...args, ...extra })).data;

          const first = readRow(await send());
          expect(first.outcome, call).toBe("applied");
          const after = await bookEffects(db, [org.tenant]);
          await expect(
            send({ p_correlation_id: randomUUID() }),
          ).resolves.toEqual({ ...first, outcome: "exact_replay" });

          for (const extra of others) {
            await expect(
              send(extra),
              `${call} ${JSON.stringify(extra)}`,
            ).resolves.toEqual(CONFLICT);
          }

          await expect(send({}, second), call).resolves.toEqual(CONFLICT);
          await expect(bookEffects(db, [org.tenant])).resolves.toEqual(after);
        };

        await repeat("prepare_native_books", await preparation(db, org), [
          { p_answers: { ...ANSWERS, field_offices: "all_usd" } },
          { p_attested: false },
          { p_attestation_sha256: "0".repeat(64) },
          { p_expected_preparation: 1 },
        ]);
        await repeat("abandon_native_books", abandonment(org), [
          { p_reason: "Another" },
          { p_preparation: 2 },
        ]);
        await prepare(db, org);
        await confirmNativePolicy(db, org);
        await whileBooksCanStart(db, async () => {
          await repeat("approve_native_books", await approval(db, org), [
            { p_reason: "Another" },
            { p_preparation: 1 },
            { p_accepted: false },
            { p_content_sha256: "0".repeat(64) },
          ]);
        });
      });
    });

    it("records who did what, with no gift, amount or donor", async () => {
      await inTx(db, async () => {
        const org = await preparedOrg(db);
        await abandon(db, org);
        await prepare(db, org);
        await start(db, org);
        await role(db, null);

        const audits = readRows(
          (
            await db.query(
              `SELECT action, user_id, resource_type, resource_id, details FROM public.audit_logs
                WHERE tenant_id = $1 AND action LIKE 'native_books_%' ORDER BY action, created_at, cmin::text::int`,
              [org.tenant],
            )
          ).rows,
        );

        expect(audits.map(({ action }) => action)).toEqual([
          "native_books_abandoned",
          "native_books_approved",
          "native_books_prepared",
          "native_books_prepared",
        ]);

        for (const audit of audits) {
          expect(audit).toMatchObject({
            user_id: org.finance.user,
            resource_type: "legal_entity",
            resource_id: org.entity,
          });
          expect(
            Object.keys(readRow(audit.details))
              .filter((name) => name !== "content_sha256")
              .toSorted(),
          ).toEqual([
            "assignment_id",
            "command_id",
            "correlation_id",
            "preparation",
          ]);
        }
      });
    });

    it("refuses everyone without the right, from another organization or without a fresh proof, with no effect", async () => {
      await inTx(db, async () => {
        const org = await preparedOrg(db);
        const { B } = await seedTwoTenants(db);
        const outsider = await staff(db, B, "finance");
        const before = await bookEffects(db, [org.tenant]);

        const commands = {
          read_accounting_books: {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
          },
          prepare_native_books: await preparation(db, org),
          abandon_native_books: abandonment(org),
          approve_native_books: await approval(db, org),
        };

        for (const call of BOOKS_CALLS) {
          for (const kind of ["development", "member_care"] as const) {
            const who = await staff(db, org, kind);
            expect(
              (await callBooks(db, who, call, commands[call])).error,
              `${kind}: ${call}`,
            ).toMatchObject(DENIED);
          }

          expect(
            (await callBooks(db, outsider, call, commands[call])).error,
            call,
          ).toMatchObject(DENIED);
        }

        for (const proof of ["missing", "old"] as const) {
          await expect(
            callWithProof(
              db,
              org.finance,
              proof,
              "approve_native_books",
              commands.approve_native_books,
            ),
            proof,
          ).resolves.toMatchObject({
            code: "42501",
            hint: "FRESH_PROOF_REQUIRED",
          });
        }

        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [org.finance.assignment],
        );

        for (const call of BOOKS_CALLS) {
          expect(
            (await callBooks(db, org.finance, call, commands[call])).error,
            call,
          ).toMatchObject(DENIED);
        }

        await expect(bookEffects(db, [org.tenant])).resolves.toEqual(before);
      });
    });

    it("answers books a person may not see exactly like books that do not exist", async () => {
      await inTx(db, async () => {
        const org = await preparedOrg(db);
        const other = await preparedOrg(db);
        const second = await addEntity(db, org.tenant);
        await start(db, other);

        for (const entity of [other.entity, second, randomUUID()]) {
          const scope = { p_legal_entity_id: entity };
          const missing = { outcome: "not_found" };
          expect((await readBooks(db, org, org.finance, scope)).data).toEqual(
            missing,
          );
          expect((await prepare(db, org, {}, scope)).data).toEqual(missing);
          expect((await abandon(db, org, scope)).data).toEqual(missing);
          expect((await approve(db, org, scope)).data).toEqual(missing);
        }
      });
    });

    it("waits for setup and for an organization with one Legal Entity", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        const calls: [BooksCall, JsonObject][] = [
          [
            "read_accounting_books",
            { p_tenant_id: org.tenant, p_legal_entity_id: null },
          ],
          [
            "prepare_native_books",
            {
              p_tenant_id: org.tenant,
              p_legal_entity_id: null,
              p_expected_preparation: 0,
              p_answers: ANSWERS,
              p_attested: true,
              p_attestation_sha256: "0".repeat(64),
              p_command_id: randomUUID(),
              p_correlation_id: randomUUID(),
            },
          ],
          [
            "abandon_native_books",
            abandonment(org, { p_legal_entity_id: null }),
          ],
          [
            "approve_native_books",
            await approval(db, await preparedOrg(db), {
              p_tenant_id: org.tenant,
              p_legal_entity_id: null,
            }),
          ],
        ];

        for (const [call, args] of calls) {
          expect((await callBooks(db, org.finance, call, args)).data).toEqual({
            outcome: "setup_not_started",
          });
        }

        await addEntity(db, org.tenant);
        await grantAllEntities(db, org.finance);

        for (const [call, args] of calls) {
          expect((await callBooks(db, org.finance, call, args)).data).toEqual({
            outcome: "multi_entity_not_ready",
          });
        }

        await expect(bookEffects(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it("changes no gift, receipt or other record from the preparation to the start", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        await seedTodaysRecords(db, await startedOrg(db));
        await payingFund(db, org);
        const before = await rowCounts(db);
        await prepare(db, org);
        await confirmNativePolicy(db, org);
        await start(db, org);
        const after = await rowCounts(db);

        expect(
          Object.keys(after)
            .filter((name) => after[name] !== before[name])
            .filter((name) => !name.includes("staff_session"))
            .toSorted(),
        ).toEqual(
          [
            ...TABLES,
            "private.accounting_accounts",
            "private.accounting_book_checks",
            "private.accounting_policy_versions",
            "public.audit_logs",
          ].toSorted(),
        );
      });
    });

    it("lets nobody change or remove a destination, preparation or decision, the owner included", async () => {
      await inTx(db, async () => {
        const org = await preparedOrg(db);
        await start(db, org);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");

        for (const table of TABLES) {
          const before = await rowsOf(db, table, [org.tenant]);
          expect(before).toHaveLength(1);

          for (const sql of [
            `UPDATE ${table} SET legal_entity_id = legal_entity_id`,
            `DELETE FROM ${table}`,
            `TRUNCATE ${table} CASCADE`,
          ]) {
            await role(db, null);
            expect((await attempt(db, sql)).code, sql).toBe("23514");
            await role(db, "tenant_guard");
            expect((await attempt(db, sql)).code, sql).toBe("42501");
          }

          await role(db, null);
          await db.query("SET LOCAL session_replication_role = replica");
          expect((await attempt(db, `DELETE FROM ${table}`)).code).toBe(
            "23514",
          );
          await db.query("SET LOCAL session_replication_role = origin");
          await expect(rowsOf(db, table, [org.tenant])).resolves.toEqual(
            before,
          );
        }
      });
    });

    it("closes the tables and helpers to every request role, the service role included", async () => {
      await inTx(db, async () => {
        const org = await preparedOrg(db);
        const ids = `'${org.tenant}', '${org.entity}'`;

        const closed = [
          ...TABLES.map((table) => `SELECT * FROM ${table}`),
          ...TABLES.map((table) => `DELETE FROM ${table}`),
          `SELECT private.accounting_books_state(${ids})`,
          `SELECT private.native_books_can_start(${ids})`,
          `SELECT private.accounting_earlier_activity(${ids}, NULL)`,
          `SELECT private.native_books_refusal(${ids})`,
          `SELECT private.native_books_waiting_for(${ids}, 1, '${org.finance.user}')`,
          "SELECT private.native_books_attestation()",
          `SELECT private.native_books_opening('${org.entity}', '{}')`,
        ];

        for (const sql of closed) {
          for (const name of ["anon", "service_role"]) {
            await role(db, name);
            expect((await attempt(db, sql)).code, `${name}: ${sql}`).toBe(
              "42501",
            );
          }

          expect((await asCaller(db, org.finance, sql)).code, sql).toBe(
            "42501",
          );
        }

        for (const name of ["anon", "service_role"]) {
          for (const call of BOOKS_CALLS) {
            await role(db, name);
            expect(
              (await attempt(db, booksSql(call), booksParams(call, {}))).code,
              `${name}: ${call}`,
            ).toBe("42501");
          }
        }
      });
    });

    it("answers nobody about what an entity holds on a connection that never entered an organization", async () => {
      const fresh = new Client({ connectionString: ADMIN_URL });
      await fresh.connect();

      try {
        await fresh.query("BEGIN");
        await role(fresh, "tenant_guard");
        expect(
          (
            await attempt(
              fresh,
              "SELECT private.accounting_earlier_activity(NULL, NULL, NULL)",
              [],
            )
          ).code,
        ).toBe("42501");
      } finally {
        await fresh.query("ROLLBACK");
        await fresh.end();
      }
    });

    it("answers what an entity holds only for the organization that is entered", async () => {
      await inTx(db, async () => {
        const [org, other] = [await startedOrg(db), await startedOrg(db)];
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);
        await role(db, "tenant_guard");
        expect(
          (
            await attempt(
              db,
              "SELECT private.accounting_earlier_activity($1, $2, NULL)",
              [other.tenant, other.entity],
            )
          ).code,
        ).toBe("42501");
      });
    });

    it("keeps one unforked line per entity, each destination dated after the last", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const { B } = await seedTwoTenants(db);

        const insert = async (over: JsonObject) => {
          const row = {
            tenant: org.tenant,
            sequence: 1,
            kind: "xero",
            from: "2026-01-02",
            replaces: null,
            replacesFrom: null,
            preparation: null,
            outcome: null,
            ...over,
          };

          await role(db, null);

          const answer = await attempt(
            db,
            `INSERT INTO ${DESTINATIONS} (tenant_id, legal_entity_id, sequence, kind, effective_from,
               replaces_sequence, replaces_effective_from, native_preparation, native_outcome,
               first_day, time_zone, change_reason)
             SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, b.first_day, b.time_zone, b.reason
               FROM (SELECT 1) AS one
               LEFT JOIN (VALUES (DATE '2026-02-01', 'UTC', 'Fixture'))
                 AS b (first_day, time_zone, reason) ON $3::bigint > 1`,
            [
              row.tenant,
              org.entity,
              row.sequence,
              row.kind,
              row.from,
              row.replaces,
              row.replacesFrom,
              row.preparation,
              row.outcome,
            ],
          );

          return answer.ok ? "stored" : answer.constraint;
        };

        const next = {
          sequence: 2,
          replaces: 1,
          replacesFrom: "2026-01-02",
          from: "2026-02-01",
        };

        await expect(insert({ kind: "sage" })).resolves.toBe(
          "accounting_destinations_kind_check",
        );
        await expect(insert({ sequence: 2 })).resolves.toBe(
          "accounting_destinations_line_check",
        );
        await expect(insert(next)).resolves.toBe(
          "accounting_destinations_line_fk",
        );
        await expect(insert({ kind: "core_ledger" })).resolves.toBe(
          "accounting_destinations_native_check",
        );
        await expect(insert({ preparation: 1 })).resolves.toBe(
          "accounting_destinations_native_check",
        );
        await expect(
          insert({ kind: "core_ledger", preparation: 1, outcome: "approved" }),
        ).resolves.toBe("accounting_destinations_approval_fk");
        await expect(insert({ tenant: B.tenant })).resolves.toBe(
          "accounting_destinations_root_fk",
        );
        await expect(insert({})).resolves.toBe("stored");
        await expect(insert({})).resolves.toBe("accounting_destinations_pkey");
        await expect(insert({ ...next, from: "2026-01-02" })).resolves.toBe(
          "accounting_destinations_line_check",
        );
        await expect(
          insert({ ...next, replacesFrom: "2026-01-01" }),
        ).resolves.toBe("accounting_destinations_line_fk");
        await expect(insert({ ...next, sequence: 3 })).resolves.toBe(
          "accounting_destinations_line_check",
        );
        await expect(insert(next)).resolves.toBe("stored");
      });
    });

    it("reads the newest destination that has begun, not one that starts later", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        await insertOutsideBooks(db, org, "xero");
        await insertOutsideBooks(db, org, "quickbooks_online", 2);
        await expect(booksOf(db, org)).resolves.toMatchObject({
          kind: "quickbooks_online",
        });
        await role(db, null);
        await db.query(
          `INSERT INTO ${DESTINATIONS} (tenant_id, legal_entity_id, sequence, kind, effective_from,
             replaces_sequence, replaces_effective_from, first_day, time_zone, change_reason)
           SELECT tenant_id, legal_entity_id, 3, 'xero', clock_timestamp() + interval '1 day', sequence,
                  effective_from, CURRENT_DATE + 1, 'UTC', 'Fixture'
             FROM ${DESTINATIONS} WHERE tenant_id = $1 AND sequence = 2`,
          [org.tenant],
        );
        await expect(booksOf(db, org)).resolves.toMatchObject({
          kind: "quickbooks_online",
        });
      });
    });

    it("never takes an abandoned preparation for an approved one, even from the owner", async () => {
      await inTx(db, async () => {
        const org = await preparedOrg(db);
        await abandon(db, org);
        await role(db, null);
        expect(
          (
            await attempt(
              db,
              `INSERT INTO ${DESTINATIONS} (tenant_id, legal_entity_id, sequence, kind, effective_from, native_preparation, native_outcome)
               VALUES ($1, $2, 1, 'core_ledger', now(), 1, 'approved')`,
              [org.tenant, org.entity],
            )
          ).constraint,
        ).toBe("accounting_destinations_approval_fk");
      });
    });

    it("asks for accounting.view to read and accounting.manage_setup for the rest, before and after the locks", async () => {
      await inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT p.proname AS name,
                  ARRAY(SELECT m[1] FROM regexp_matches(p.prosrc, '(accounting[.][a-z_]+)', 'g') AS m) AS asked
             FROM pg_proc p
            WHERE p.pronamespace = 'tenant_guard'::regnamespace AND p.proname = ANY($1)
            ORDER BY 1`,
          [BOOKS_CALLS],
        );

        const manage = ["accounting.manage_setup", "accounting.manage_setup"];
        expect(rows).toEqual([
          { name: "abandon_native_books", asked: manage },
          { name: "approve_native_books", asked: manage },
          { name: "prepare_native_books", asked: manage },
          { name: "read_accounting_books", asked: ["accounting.view"] },
        ]);
      });
    });

    it("lets no other function read or lock these tables", async () => {
      await inTx(db, async () => {
        const { rows } = await db.query<{ name: string }>(
          `SELECT n.nspname || '.' || p.proname AS name
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE p.prosrc ~ '(accounting_destinations|accounting_native_(preparations|decisions)|accounting_books_state|accounting_books:)'
            ORDER BY 1`,
        );

        expect(rows.map(({ name }) => name)).toEqual([
          "private.account_reconciled_through_month",
          "private.accounting_books_line",
          "private.accounting_books_position",
          "private.accounting_books_state",
          "private.accounting_close_chain",
          "private.accounting_close_findings",
          "private.accounting_close_view",
          "private.accounting_cost_candidate",
          "private.accounting_cost_complete",
          "private.accounting_dispute_complete",
          "private.accounting_dispute_steps_not_booked",
          "private.accounting_earlier_activity",
          "private.accounting_entry_complete",
          "private.accounting_entry_people",
          "private.accounting_entry_restrictions_complete",
          "private.accounting_gift_admission",
          "private.accounting_gift_changes_not_booked",
          "private.accounting_gift_kind",
          "private.accounting_gift_standing",
          "private.accounting_history_gifts",
          "private.accounting_mapping_books",
          "private.accounting_mapping_waiting",
          "private.accounting_money_by_hand",
          "private.accounting_money_complete",
          "private.accounting_money_returns",
          "private.accounting_movements_undone",
          "private.accounting_named_check",
          "private.accounting_named_shown",
          "private.accounting_opening_carries_gift",
          "private.accounting_opening_complete",
          "private.accounting_opening_disputes",
          "private.accounting_opening_standing",
          "private.accounting_opening_zone",
          "private.accounting_payout_by_hand",
          "private.accounting_payout_candidate",
          "private.accounting_payout_complete",
          "private.accounting_payout_in_books",
          "private.accounting_payout_window",
          "private.accounting_policy_books_problem",
          "private.accounting_posted_gifts_changed",
          "private.accounting_refund_candidate",
          "private.accounting_refund_complete",
          "private.accounting_report",
          "private.accounting_report_gaps",
          "private.accounting_subject_holds",
          "private.accounting_terms_sets",
          "private.accounting_year_record",
          "private.accounting_year_rows",
          "private.bank_opening_items_open",
          "private.bank_reconciliation_proposals",
          "private.bank_reconciliation_scope",
          "private.bank_reconciliation_start",
          "private.books_change_earliest_day",
          "private.close_bank_account_states",
          "private.close_bank_unexplained",
          "private.close_gift_changes",
          "private.close_gifts",
          "private.close_payouts",
          "private.correction_answer",
          "private.correction_policy_evaluation",
          "private.correction_preview",
          "private.fund_pays_processing_fees",
          "private.guard_accounting_account",
          "private.guard_accounting_period_change",
          "private.hold_native_books",
          "private.keep_reconciled_balance",
          "private.native_book_faults",
          "private.native_book_guards",
          "private.native_books_change_refusal",
          "private.native_books_path_refusal",
          "private.native_books_refusal",
          "private.native_books_waiting_for",
          "private.native_dispute_intent_holds",
          "private.native_entry_check",
          "private.native_entry_faults",
          "private.native_line_restrictions",
          "private.native_opening_entry_holds",
          "private.native_period_admission",
          "private.native_periods",
          "private.native_policy_asked",
          "private.native_posting_admission",
          "private.native_restriction_ends",
          "private.outside_books_current",
          "private.outside_books_refusal",
          "private.post_native_entry",
          "tenant_guard.abandon_native_books",
          "tenant_guard.accept_bank_evidence_change",
          "tenant_guard.activate_accounting_fund_mapping",
          "tenant_guard.approve_native_books",
          "tenant_guard.begin_accounting_connection",
          "tenant_guard.change_accounting_account",
          "tenant_guard.change_accounting_period",
          "tenant_guard.change_bank_matches",
          "tenant_guard.check_accounting_books",
          "tenant_guard.confirm_accounting_book_check",
          "tenant_guard.confirm_accounting_connection",
          "tenant_guard.consume_accounting_connection",
          "tenant_guard.create_accounting_release",
          "tenant_guard.hard_close_accounting_period",
          "tenant_guard.import_accounting_journals",
          "tenant_guard.keep_opening_file",
          "tenant_guard.link_bank_ledger",
          "tenant_guard.link_payout_destination",
          "tenant_guard.place_accounting_login",
          "tenant_guard.post_accounting_entry",
          "tenant_guard.post_fund_transfer",
          "tenant_guard.post_named_entry",
          "tenant_guard.post_restriction_release",
          "tenant_guard.prepare_native_books",
          "tenant_guard.read_accounting_book_changes",
          "tenant_guard.read_accounting_book_check",
          "tenant_guard.read_accounting_books",
          "tenant_guard.read_accounting_chart",
          "tenant_guard.read_accounting_close",
          "tenant_guard.read_accounting_entries",
          "tenant_guard.read_accounting_periods",
          "tenant_guard.read_accounting_release_review",
          "tenant_guard.read_accounting_report_lines",
          "tenant_guard.read_accounting_restrictions",
          "tenant_guard.read_accounting_year_export",
          "tenant_guard.read_fund_loans",
          "tenant_guard.read_money_to_settle",
          "tenant_guard.read_named_entry_choices",
          "tenant_guard.read_opening_package",
          "tenant_guard.read_restriction_evidence",
          "tenant_guard.record_board_designation",
          "tenant_guard.record_opening_fund_loan",
          "tenant_guard.review_restriction_evidence",
          "tenant_guard.save_bank_reconciliation",
          "tenant_guard.settle_bank_reconciliation",
          "tenant_guard.settle_payout",
          "tenant_guard.settle_processor_money",
          "tenant_guard.stage_accounting_connection",
        ]);
      });
    });

    it("lets one of two preparations at once through", async () => {
      await withTwoBookSessions(
        db,
        committed,
        { prepared: false },
        async ({ org, s1, s2, pid }) => {
          const two = await preparation(s2, org, { field_offices: "all_usd" });
          expect((await prepare(s1, org)).data).toMatchObject({
            outcome: "applied",
          });

          const waiting = callBooks(
            s2,
            org.finance,
            "prepare_native_books",
            two,
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toEqual(STALE);
          await s2.query("COMMIT");
          await expect(bookEffects(db, [org.tenant])).resolves.toEqual({
            ...NOTHING,
            preparations: 1,
            audits: 1,
          });
        },
      );
    });

    it("starts the books once when two people approve at once", async () => {
      await withTwoBookSessions(
        db,
        committed,
        { prepared: true },
        async ({ org, s1, s2, pid }) => {
          const two = await approval(s2, org);
          expect((await start(s1, org)).data).toMatchObject({
            outcome: "applied",
          });

          const waiting = callBooks(
            s2,
            org.finance,
            "approve_native_books",
            two,
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toEqual(STALE);
          await s2.query("COMMIT");
          await expect(bookEffects(db, [org.tenant])).resolves.toMatchObject({
            destinations: 1,
            decisions: 1,
          });
        },
      );
    });

    it.each(["approve", "abandon"] as const)(
      "lets only the first through when %s comes first",
      async (first) => {
        await withTwoBookSessions(
          db,
          committed,
          { prepared: true },
          async ({ org, s1, s2, pid }) => {
            const approving = await approval(s2, org);

            const winner =
              first === "approve"
                ? await start(s1, org)
                : await abandon(s1, org);

            expect(winner.data).toMatchObject({ outcome: "applied" });

            const waiting =
              first === "approve"
                ? abandon(s2, org)
                : callBooks(s2, org.finance, "approve_native_books", approving);

            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await launch(s1, "COMMIT");
            expect((await waiting).data).toEqual(STALE);
            await s2.query("COMMIT");
            await expect(booksOfCommitted(org)).resolves.toMatchObject({
              state: first === "approve" ? "native" : "not_managed",
            });
          },
        );
      },
    );

    const booksOfCommitted = async (org: Parameters<typeof booksOf>[1]) => {
      await db.query("BEGIN");

      try {
        return await booksOf(db, org);
      } finally {
        await db.query("ROLLBACK");
      }
    };

    const SEPARATE =
      "SELECT public.set_contribution_approval_policy('separation_of_duties', '{}', '{}', 'We want two people.', true)";

    it("follows a policy for two people that is being saved, for an organization that had none", async () => {
      await withTwoBookSessions(
        db,
        committed,
        { prepared: true },
        async ({ org, s1, s2, pid }) => {
          const approving = await approval(s2, org);
          await whileBooksCanStart(s2, async () => {
            const admin = await staff(s1, org, "admin");
            committed.users.push(admin.user);
            expect((await asCaller(s1, admin, SEPARATE)).ok).toBe(true);

            const waiting = callBooks(
              s2,
              org.finance,
              "approve_native_books",
              approving,
            );

            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await launch(s1, "COMMIT");
            expect((await waiting).data).toEqual(
              refused("second_person_needed"),
            );
          });
          await s2.query("COMMIT");
        },
      );
    });

    it("makes a policy for two people wait for an approval that has begun", async () => {
      await withTwoBookSessions(
        db,
        committed,
        { prepared: true },
        async ({ org, s1, s2, pid }) => {
          const admin = await staff(s2, org, "admin");
          committed.users.push(admin.user);
          expect((await start(s1, org)).data).toMatchObject({
            outcome: "applied",
          });
          const waiting = asCaller(s2, admin, SEPARATE);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).ok).toBe(true);
          await s2.query("COMMIT");
          await expect(booksOfCommitted(org)).resolves.toMatchObject({
            state: "native",
          });
        },
      );
    });

    it("refuses the approval when the gift commits first", async () => {
      await withGiftOnItsWay(
        db,
        committed,
        async ({ org, books, giving, postTheGift }) => {
          await postTheGift();
          await giving.query("COMMIT");
          expect((await start(books, org)).data).toEqual(
            refused("earlier_activity"),
          );
          await books.query("ROLLBACK");
        },
      );
    });

    it("lets a gift be paid and posted while an approval is open, and does not report a gift dated after the opening", async () => {
      await withGiftOnItsWay(
        db,
        committed,
        async ({ org, books, giving, postTheGift }) => {
          expect((await start(books, org)).data).toMatchObject({
            outcome: "applied",
          });
          await giving.query("SET LOCAL lock_timeout = '2s'");
          await postTheGift();
          await giving.query("COMMIT");
          await books.query("COMMIT");
          await expect(booksOfCommitted(org)).resolves.toMatchObject({
            state: "native",
            earlier_activity: ["books"],
          });
        },
      );
    });

    it("lets an approval through while a gift is posting, and does not report a gift dated after the opening", async () => {
      await withGiftOnItsWay(
        db,
        committed,
        async ({ org, books, giving, postTheGift }) => {
          await postTheGift();
          await books.query("SET LOCAL lock_timeout = '2s'");
          expect((await start(books, org)).data).toMatchObject({
            outcome: "applied",
          });
          await books.query("COMMIT");
          await giving.query("COMMIT");
          await expect(booksOfCommitted(org)).resolves.toMatchObject({
            state: "native",
            earlier_activity: ["books"],
          });
        },
      );
    });
  },
);
