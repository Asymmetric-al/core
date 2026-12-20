import { sample } from "fast-check";
import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  SEED,
  REVIEW_RUNS,
  total,
  planAllocations,
  rawReview,
  REVIEW_EDGES,
  edgeReview,
  reviewGift,
  editOf,
  asArgument,
  refusalOf,
  sortedKeys,
  show,
} from "./money-rules-cases";
import type {
  World,
  GiftCase,
  Staged,
  ReviewCase,
  GiftState,
  ReviewSeen,
} from "./money-rules-cases";
import { moneyFixture } from "./money-rules-fixture";
import {
  createdGift,
  stagedGift,
  reviewState,
  reviewCounts,
} from "./money-rules-rows";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  paymentIntent,
  recordReference,
  role,
  storeEvent,
  work,
} from "../issue-2681/wp8a-rest2a-harness";

test("rejects incomplete intake and staging rows before creating a payment fixture or comparing a review", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const created = { outcome: "created", donation_id: id, amount: 50 };
  expect(createdGift.safeParse(created).success).toBe(false);
  expect(createdGift.safeParse({ ...created, operation_id: id }).success).toBe(
    true,
  );
  const stage = { id, legal_entity_id: id, amount: "50" };
  expect(stagedGift.safeParse(stage).success).toBe(false);
  expect(
    stagedGift.parse({ ...stage, revision: "2026-12-12 00:00:00+00" }).amount,
  ).toBe(50);

  const state = {
    amount: "50",
    revision: "2026-12-12 00:00:00+00",
    allocation_status: "single_allocation",
    reviewed_at: null,
  };

  expect(reviewState.safeParse(state).success).toBe(true);
  expect(reviewState.safeParse({ ...state, amount: null }).success).toBe(false);
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  `AL-2671 allocation review on PostgreSQL (seed ${SEED}, ${REVIEW_RUNS} generated and ${REVIEW_EDGES.length} constructed reviews)`,
  () => {
    let reviews: ReviewSeen[] = [];
    let world: World;

    const { db, setup, close, call, footprint, linesOf, commitChecks } =
      moneyFixture();

    beforeAll(async () => {
      world = await setup();
    }, 60_000);

    afterAll(close);

    async function paid(c: GiftCase): Promise<Staged> {
      const [firstLine] = c.lines;
      assert.isDefined(firstLine);
      const entity = firstLine.target.entity;
      const amount = total(c.lines.map((line) => line.amount)) + c.fee;
      const a = await call(c);

      if (!a.ok) {
        throw new Error(
          `a gift the plan accepts was refused while preparing a review: ${refusalOf(a)} ${show(c)}`,
        );
      }

      const r = createdGift.parse(a.rows[0]?.r);
      const pi = paymentIntent();
      await recordReference(db, r.donation_id, pi);

      const event = await storeEvent(
        db,
        { ...world.side, account: world.account[entity] },
        {
          pi,
          amount,
          metadata: {
            asym_operation: r.operation_id,
            asym_intake: r.donation_id,
          },
        },
      );

      const outcome = await work(db, event.id);
      await role(db, null);

      const stage = await db.query(
        `SELECT id, amount::bigint AS amount, legal_entity_id, updated_at::text AS revision
             FROM public.staged_gifts WHERE donation_id = $1`,
        [r.donation_id],
      );

      if (!stage.rows.length) {
        throw new Error(
          `paying ${r.donation_id} staged no gift for the review campaign: the payment answered ${show(outcome)}`,
        );
      }

      const gift = stagedGift.parse(stage.rows[0]);

      return {
        id: gift.id,
        amount,
        entity,
        fee: c.fee,
        observed: {
          charged: r.amount,
          staged: gift.amount,
          entityId: gift.legal_entity_id,
        },
        revision: gift.revision,
        intakeLines: await linesOf(
          "donation_intake_lines",
          "donation_id",
          r.donation_id,
        ),
        stagedLines: await linesOf(
          "staged_gift_allocations",
          "staged_gift_id",
          gift.id,
        ),
        stagedAtCommit: await commitChecks(),
      };
    }

    async function giftState(id: string): Promise<GiftState> {
      await role(db, null);

      const state = await db.query(
        "SELECT amount::bigint AS amount, updated_at::text AS revision, allocation_status, reviewed_at::text AS reviewed_at FROM public.staged_gifts WHERE id = $1",
        [id],
      );

      const gift = reviewState.parse(state.rows[0]);

      const lines = await linesOf(
        "staged_gift_allocations",
        "staged_gift_id",
        id,
      );

      const result = await db.query(
        `SELECT
           (SELECT count(*)::int FROM public.audit_logs
             WHERE tenant_id = $1 AND user_id = $2 AND resource_id = $3
               AND resource_type = 'staged_gift'
               AND action = 'staged_gift_allocations_reviewed') AS audit,
           (SELECT count(*)::int FROM public.crm_command_logs
             WHERE tenant_id = $1 AND actor_user_id = $2 AND resource_id = $3
               AND resource_type = 'staged_gift' AND status = 'succeeded'
               AND action = 'contributions.staged_gift.review_allocations') AS commands`,
        [world.side.tenant, world.reviewer.user, id],
      );

      const { audit, commands } = reviewCounts.parse(result.rows[0]);

      return {
        gift,
        lines,
        counts: await footprint(),
        reviewAudit: audit,
        reviewCommands: commands,
      };
    }

    function reviewStage(ok: boolean, atCommit: string | null) {
      if (!ok) {
        return "call";
      }

      return atCommit === null ? "accepted" : "commit";
    }

    async function reviewed(
      gift: Staged,
      edit: ReviewCase,
    ): Promise<ReviewSeen["command"]> {
      const writes: string[] = [];

      const observe = (notice: { code?: string; message?: string }) => {
        if (notice.code === "P2671") {
          writes.push(notice.message ?? "");
        }
      };

      await db.query(`SAVEPOINT money_review;
        SET LOCAL client_min_messages = notice;
        SET LOCAL test.observe_review_writes = 'on'`);

      try {
        const before = await giftState(gift.id);
        db.on("notice", observe);

        const a = await asCaller(
          db,
          world.reviewer,
          "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
          [
            world.side.tenant,
            gift.id,
            asArgument(edit.elements),
            gift.revision,
            "Generated re-designation of the donor's lines",
          ],
        ).finally(() => {
          db.off("notice", observe);
        });

        const atCommit = a.ok ? await commitChecks() : null;

        return {
          writes,
          stage: reviewStage(a.ok, atCommit),
          refusal: a.ok ? atCommit : refusalOf(a),
          before,
          after: await giftState(gift.id),
        };
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT money_review");
      }
    }

    async function writtenDirectly(
      gift: Staged,
      edit: ReviewCase,
    ): Promise<ReviewSeen["direct"]> {
      await db.query("SAVEPOINT money_direct");

      try {
        const before = await giftState(gift.id);
        await role(db, "service_role");

        const removed = await attempt(
          db,
          "DELETE FROM public.staged_gift_allocations WHERE tenant_id = $1 AND staged_gift_id = $2",
          [world.side.tenant, gift.id],
        );

        const written = removed.ok
          ? await attempt(
              db,
              `INSERT INTO public.staged_gift_allocations
                 (tenant_id, staged_gift_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount)
               SELECT $1, $2, $3, e.ordinality, (e.value ->> 'fund_id')::uuid, (e.value ->> 'missionary_id')::uuid,
                      (e.value ->> 'fee')::boolean, (e.value ->> 'amount')::bigint
                 FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY AS e(value, ordinality)`,
              [
                world.side.tenant,
                gift.id,
                world.entityId[gift.entity],
                show(
                  edit.elements.map((e) => ({
                    fund_id: e.fund_id ?? null,
                    missionary_id: e.missionary_id ?? null,
                    fee: e.fee,
                    amount: e.amount,
                  })),
                ),
              ],
            )
          : removed;

        await role(db, null);

        const deleteRefusal = written.ok
          ? await commitChecks("allocation-delete")
          : null;

        const atCommit = written.ok ? await commitChecks() : null;

        if (!written.ok || atCommit !== null) {
          await db.query("ROLLBACK TO SAVEPOINT money_direct");
        }

        return {
          deleteRefusal,
          stage: reviewStage(written.ok, atCommit),
          refusal: written.ok ? atCommit : refusalOf(written),
          before,
          after: await giftState(gift.id),
        };
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT money_direct");
      }
    }

    describe("a paid gift's allocations reviewed by staff and written directly, each rolled back", () => {
      beforeAll(async () => {
        await role(db, null);
        await db.query(`
          CREATE FUNCTION pg_temp.observe_review_write() RETURNS trigger
          LANGUAGE plpgsql AS $$
          BEGIN
            IF pg_catalog.current_setting('test.observe_review_writes', true) = 'on' THEN
              RAISE NOTICE USING ERRCODE = 'P2671', MESSAGE = TG_TABLE_NAME, DETAIL = TG_OP;
            END IF;
            RETURN NULL;
          END $$;
        `);

        for (const table of [
          "staged_gifts",
          "staged_gift_allocations",
          "audit_logs",
          "crm_command_logs",
        ]) {
          await db.query(`
            CREATE TRIGGER observe_review_write
            BEFORE INSERT OR UPDATE OR DELETE ON public.${table}
            FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.observe_review_write()
          `);
        }

        reviews = [];

        const raws = [
          ...sample(rawReview, { seed: SEED, numRuns: REVIEW_RUNS }),
          ...REVIEW_EDGES.map(edgeReview),
        ];

        for (const [i, raw] of raws.entries()) {
          await db.query("SAVEPOINT money_staged");

          try {
            const gift = await paid(reviewGift(world, raw));

            const review = editOf(
              world,
              gift,
              raw,
              i < REVIEW_RUNS
                ? `generated review ${i + 1}`
                : `constructed review on ${raw.cents} cents, ${raw.edit}, delta ${raw.delta}`,
            );

            reviews.push({
              gift,
              review,
              owed: planAllocations(gift, review.elements, world),
              command: await reviewed(gift, review),
              direct: await writtenDirectly(gift, review),
            });
          } finally {
            await db.query(
              "ROLLBACK TO money_staged; RELEASE SAVEPOINT money_staged",
            );
          }
        }
      }, 150_000);

      it("each generated review isolates the intended rule, even when a requested fee increase would consume the last donor cent", () => {
        expect(reviews).toHaveLength(REVIEW_RUNS + REVIEW_EDGES.length);

        for (const [i, edge] of REVIEW_EDGES.entries()) {
          const sampleReview = reviews[REVIEW_RUNS + i];
          assert.isDefined(sampleReview);
          const { gift, review } = sampleReview;
          expect(gift.fee, review.label).toBe(edge.covered ? 32 : 0);
          expect(review.edit, review.label).toBe(edge.edit);
          expect(
            review.elements.map((e) => [e.fee, e.amount]),
            review.label,
          ).toEqual([
            [false, edge.donor],
            ...edge.fees.map((amount) => [true, amount]),
          ]);
        }

        for (const { gift, review, owed } of reviews) {
          const why = `${review.label} (${review.edit}) ${show(review.elements)}`;
          const donors = review.elements.filter((e) => !e.fee);
          expect(donors.length, why).toBeGreaterThan(0);

          for (const line of review.elements) {
            expect(
              Number.isSafeInteger(line.amount) && line.amount > 0,
              why,
            ).toBe(true);
          }

          const sum = total(review.elements.map((e) => e.amount));

          if (review.edit === "sum_low" || review.edit === "sum_high") {
            continue;
          }

          expect(sum, why).toBe(gift.amount);

          if (review.edit === "redesignate" || review.edit === "other_entity") {
            continue;
          }

          expect(owed.broken, why).toEqual([
            "the fee-cover line is not the intake's",
          ]);

          for (const line of donors) {
            expect(world.targets[gift.entity], why).toContainEqual({
              entity: gift.entity,
              ...(line.fund_id
                ? { fund: line.fund_id }
                : { missionary: line.missionary_id }),
            });
          }

          const fees = review.elements.filter((e) => e.fee);

          for (const fee of fees) {
            expect(fee.fund_id, why).toBe(world.feeFund[gift.entity]);
          }
        }

        const byEdit = (edit: ReviewCase["edit"]) =>
          reviews.filter((r) => r.review.edit === edit);

        const reason = (review: ReviewCase) =>
          `${review.label} (${review.edit}) ${show(review.elements)}`;

        for (const { review, owed } of [
          ...byEdit("sum_low"),
          ...byEdit("sum_high"),
        ]) {
          expect(owed.broken, reason(review)).toEqual([
            "the lines do not sum to the amount charged",
          ]);
        }

        for (const { gift, review } of byEdit("sum_low")) {
          const sum = total(review.elements.map((e) => e.amount));
          expect(sum, reason(review)).toBeLessThan(gift.amount);
        }

        for (const { gift, review } of byEdit("sum_high")) {
          const sum = total(review.elements.map((e) => e.amount));
          expect(sum, reason(review)).toBeGreaterThan(gift.amount);
        }

        for (const { review, owed } of byEdit("redesignate")) {
          expect(owed.broken, reason(review)).toEqual([]);
        }

        for (const { review, owed } of byEdit("other_entity")) {
          expect(owed.broken, reason(review)).toEqual([
            "the lines name two legal entities",
          ]);
        }

        for (const { gift, review } of byEdit("fee_changed")) {
          const why = reason(review);
          const fees = review.elements.filter((e) => e.fee);
          expect(fees, why).toHaveLength(1);
          assert.isDefined(fees[0]);
          expect(fees[0].amount, why).not.toBe(gift.fee);
        }

        for (const { gift, review } of byEdit("fee_doubled")) {
          const fees = review.elements.filter((e) => e.fee);
          expect(
            fees.map((f) => f.amount),
            reason(review),
          ).toEqual([gift.fee, gift.fee]);
        }

        for (const { gift, review } of byEdit("fee_added")) {
          const fees = review.elements.filter((e) => e.fee);
          expect(gift.fee, reason(review)).toBe(0);
          expect(fees, reason(review)).toHaveLength(1);
        }

        for (const { review } of byEdit("fee_moved")) {
          const fees = review.elements.filter((e) => e.fee);
          expect(fees, reason(review)).toHaveLength(0);
        }
      });

      it("staging preserves intake lines and staff can re-designate donor lines within one legal entity while preserving the charge and fee line (plan 430, 464, 1165)", () => {
        expect(reviews).toHaveLength(REVIEW_RUNS + REVIEW_EDGES.length);

        for (const { gift, review } of reviews) {
          const why = `${review.label}: ${show(gift)}`;
          expect(gift.observed, why).toEqual({
            charged: gift.amount,
            staged: gift.amount,
            entityId: world.entityId[gift.entity],
          });
          expect(gift.stagedAtCommit, why).toBeNull();
          expect(sortedKeys(gift.stagedLines), why).toEqual(
            sortedKeys(gift.intakeLines),
          );
        }

        const accepted = reviews.filter((r) => r.owed.accept);
        expect(
          accepted.filter((r) => r.gift.fee > 0).length,
          "the campaign reaches re-designations of gifts with a fee cover",
        ).toBeGreaterThan(10);
        expect(
          accepted.filter((r) => r.gift.fee === 0).length,
          "the campaign reaches re-designations of gifts with no fee cover",
        ).toBeGreaterThan(10);

        for (const { gift, review, command } of accepted) {
          const why = `${review.label}: ${command.refusal} ${show({ gift, elements: review.elements })}`;
          expect(command.stage, why).toBe("accepted");
          expect(command.after.gift.amount, why).toBe(gift.amount);
          expect(total(command.after.lines.map((l) => l.amount)), why).toBe(
            gift.amount,
          );
          expect(sortedKeys(command.after.lines), why).toEqual(
            sortedKeys(review.elements),
          );
          expect(
            command.after.lines
              .filter((l) => l.is_fee_cover)
              .map((l) => ({ fund_id: l.fund_id, amount: l.amount })),
            why,
          ).toEqual(
            gift.intakeLines
              .filter((l) => l.is_fee_cover)
              .map((l) => ({ fund_id: l.fund_id, amount: l.amount })),
          );
        }
      });

      it("review refuses wrong totals, changed fee lines and targets of another legal entity before any write to the gift, lines, audit or command log (plan 430, 464, 1177)", () => {
        const refused = reviews.filter((r) => !r.owed.accept);

        for (const edit of [
          "sum_low",
          "sum_high",
          "fee_changed",
          "fee_moved",
          "fee_doubled",
          "fee_added",
          "other_entity",
        ] as const) {
          expect(
            reviews
              .slice(0, REVIEW_RUNS)
              .filter((r) => !r.owed.accept && r.review.edit === edit).length,
            `the campaign reaches a ${edit} review`,
          ).toBeGreaterThan(2);
        }

        for (const { gift, review, owed, command } of refused) {
          const why = `${review.label} (${review.edit}; the plan refuses: ${owed.broken.join("; ")}): ${command.stage} ${command.refusal} ${show({ gift, elements: review.elements })}`;
          expect(command.stage, why).toBe("call");

          const lineRefusal = review.edit.startsWith("fee_")
            ? "23514 staged_gift_fee_line_fixed"
            : "23514 staged_gift_allocations_unbalanced";

          expect(command.refusal, why).toBe(
            review.edit === "other_entity"
              ? "23514 staged_gift_allocation_target_invalid"
              : lineRefusal,
          );
          expect(command.after, why).toEqual(command.before);
          expect(command.writes, why).toEqual([]);
        }

        const controls = reviews.filter((r) => r.owed.accept);
        expect(
          controls.length,
          "valid reviews calibrate the write probe",
        ).toBeGreaterThan(0);

        for (const { command, review } of controls) {
          const why = `${review.label}: valid review control (${command.refusal ?? "accepted"})`;
          expect(command.stage, why).toBe("accepted");
          expect(new Set(command.writes), why).toEqual(
            new Set([
              "staged_gift_allocations",
              "staged_gifts",
              "crm_command_logs",
              "audit_logs",
            ]),
          );
        }
      });

      it("every accepted review adds one audit and one successful command for this reviewer and gift", () => {
        const approved = reviews.filter(({ owed }) => owed.accept);
        expect(approved.length).toBeGreaterThan(0);

        for (const { command, review } of approved) {
          expect(command.after.reviewAudit, review.label).toBe(
            command.before.reviewAudit + 1,
          );
          expect(command.after.reviewCommands, review.label).toBe(
            command.before.reviewCommands + 1,
          );
        }
      });

      it("inserting one extra donor cent without a delete fails the deferred allocation check", async () => {
        await db.query("SAVEPOINT money_extra_cent");

        try {
          const gift = await paid(
            reviewGift(world, edgeReview(REVIEW_EDGES[0])),
          );

          expect(gift.stagedAtCommit).toBeNull();
          await role(db, null);

          const constraint = await db.query(
            `SELECT condeferrable, condeferred FROM pg_catalog.pg_constraint
              WHERE conrelid = 'public.staged_gift_allocations'::regclass
                AND conname = 'staged_gift_allocations_balance'`,
          );

          expect(constraint.rows).toEqual([
            { condeferrable: true, condeferred: true },
          ]);
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          await db.query(
            "SET CONSTRAINTS public.staged_gift_allocations_balance DEFERRED",
          );
          await role(db, "service_role");

          const extra = await attempt(
            db,
            `INSERT INTO public.staged_gift_allocations
               (tenant_id, staged_gift_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount)
             SELECT tenant_id, staged_gift_id, legal_entity_id, 100, fund_id, missionary_id, false, 1
               FROM public.staged_gift_allocations
              WHERE tenant_id = $1 AND staged_gift_id = $2 AND NOT is_fee_cover
              ORDER BY line_number LIMIT 1 RETURNING amount::int AS cents`,
            [world.side.tenant, gift.id],
          );

          expect(extra.ok, show(extra)).toBe(true);
          expect(extra.rows).toEqual([{ cents: 1 }]);
          await expect(commitChecks()).resolves.toBe(
            "23514 staged_gift_allocations_unbalanced",
          );
        } finally {
          await db.query(
            "ROLLBACK TO money_extra_cent; RELEASE SAVEPOINT money_extra_cent",
          );
        }
      });

      it("deferred checks allow balanced two-statement rewrites under default timing and reject wrong totals or a changed fee line by commit (Phase 13 PRD 815, 2026, plan 430 and donation-lifecycle 70–71)", () => {
        const balanced = reviews.filter((r) => r.owed.accept);

        const unbalanced = reviews
          .slice(0, REVIEW_RUNS)
          .filter(
            (r) =>
              !r.owed.accept &&
              !r.owed.broken.includes("the lines name two legal entities"),
          );

        expect(
          balanced.length,
          "the campaign reaches balanced rewrites",
        ).toBeGreaterThan(20);
        expect(
          unbalanced.filter(
            (r) => r.review.edit === "sum_low" || r.review.edit === "sum_high",
          ).length,
          "the campaign reaches rewrites that do not sum",
        ).toBeGreaterThan(5);
        expect(
          unbalanced.filter((r) => r.review.edit.startsWith("fee_")).length,
          "the campaign reaches rewrites that change the fee-cover line",
        ).toBeGreaterThan(5);

        for (const { gift, review, direct } of balanced) {
          const why = `${review.label}: ${direct.refusal} ${show({ gift, elements: review.elements })}`;
          expect(direct.deleteRefusal, why).toBeNull();
          expect(direct.stage, why).toBe("accepted");
          expect(direct.after.gift.amount, why).toBe(gift.amount);
          expect(sortedKeys(direct.after.lines), why).toEqual(
            sortedKeys(review.elements),
          );
        }

        for (const { gift, review, owed, direct } of reviews) {
          if (owed.accept) {
            continue;
          }

          const why = `${review.label} (${review.edit}): ${direct.refusal} ${show({ gift, elements: review.elements })}`;
          expect(direct.stage, why).not.toBe("accepted");

          expect(direct.after, why).toEqual(direct.before);
        }

        const refused = reviews.filter(({ owed }) => !owed.accept);

        const immediate = ({ review }: ReviewSeen) =>
          review.edit === "other_entity" || review.edit === "fee_doubled";

        for (const { gift, review, direct } of refused.filter(immediate)) {
          const why = `${review.label} (${review.edit}): ${direct.refusal} ${show({ gift, elements: review.elements })}`;
          expect(direct.stage, why).toBe("call");
          expect(direct.refusal, why).toMatch(
            review.edit === "other_entity" ? /^23503 / : /^23505 /,
          );
        }

        for (const { gift, review, direct } of refused.filter(
          (r) => !immediate(r),
        )) {
          const why = `${review.label} (${review.edit}): ${direct.refusal} ${show({ gift, elements: review.elements })}`;
          expect(
            direct.deleteRefusal,
            `${why}: the rewrite must fail independently of pending staging checks`,
          ).toBe("23514 staged_gift_allocations_unbalanced");
          expect(direct.stage, why).toBe("commit");
          expect(direct.refusal, why).toBe(
            "23514 staged_gift_allocations_unbalanced",
          );
        }
      });
    });
  },
);
