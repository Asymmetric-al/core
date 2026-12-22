import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  GUARD_UPDATE_GRANTS,
  GUARD_WIDE_INSERT_GRANTS,
  HOSTED_SERVICE_GRANTS,
  IN_MIGRATE_JOB,
  attempt,
  enterAs,
  grant,
  guardIntake,
  inTx,
  legacySagaGift,
  paymentIntent,
  refusal,
  role,
  seedTwoTenants,
} from "./wp8a-p2r1a-harness";
import type { Fixture, Side } from "./wp8a-p2r1a-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

type SqlValue = string | number | boolean | null;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8a part 2 R1a: intake generations and the line-based intake (real stack; every test rolls back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function newDonor(side: Side) {
      await role(db, null);
      const user = randomUUID();
      await db.query("INSERT INTO auth.users (id) VALUES ($1)", [user]);

      return readRowId(
        (
          await db.query(
            "INSERT INTO public.donors (tenant_id, party_id, profile_id) VALUES ($1, public.donor_party_for_insert($1, $2, null, null), $2) RETURNING id",
            [side.tenant, user],
          )
        ).rows[0],
      );
    }

    async function legacyDonation(side: Side, as: string, extra = "") {
      await role(db, as === "postgres" ? null : as);

      const r = await attempt(
        db,
        `INSERT INTO public.donations (tenant_id, amount, currency${extra ? ", intake_format" : ""})
         VALUES ($1, 2500, 'usd'${extra ? ", $2" : ""}) RETURNING id, intake_format`,
        extra ? [side.tenant, extra] : [side.tenant],
      );

      await role(db, null);

      return r;
    }

    async function legacyOutbox(
      side: Side,
      as: string,
      donationId: string,
      donorId: string,
      kind?: string,
    ) {
      await role(db, as === "postgres" ? null : as);

      const r = await attempt(
        db,
        `INSERT INTO public.donation_saga_outbox
           (tenant_id, donation_id, donor_id, amount, currency, idempotency_key, status${kind ? ", kind" : ""})
         VALUES ($1, $2, $3, 2500, 'usd', $4, 'pending'${kind ? ", $5" : ""}) RETURNING id, kind`,
        kind
          ? [side.tenant, donationId, donorId, `key-${randomUUID()}`, kind]
          : [side.tenant, donationId, donorId, `key-${randomUUID()}`],
      );

      await role(db, null);

      return r;
    }

    async function guardInsertDonation(
      side: Side,
      columns: Record<string, SqlValue>,
    ) {
      const base = {
        tenant_id: side.tenant,
        legal_entity_id: side.entity,
        payment_account_binding_id: side.binding,
        provider_account_ref: side.account,
        livemode: false,
        amount: 10_300,
        currency: "usd",
      };

      const merged = Object.entries({ ...base, ...columns });
      await grant(db, [
        "GRANT INSERT (intake_format, fund_id, missionary_id, donor_id, stripe_payment_intent_id, stripe_charge_id) ON public.donations TO tenant_guard",
      ]);
      await enterAs(db, "tenant_guard", side.tenant);

      const r = await attempt(
        db,
        `INSERT INTO public.donations (${merged.map(([name]) => name).join(", ")}) VALUES (${merged.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
        merged.map(([, value]) => value),
      );

      await role(db, null);

      return r;
    }

    const formatOf = async (id: string) => {
      await role(db, null);

      return readText(
        readRow(
          (
            await db.query(
              "SELECT intake_format FROM public.donations WHERE id = $1",
              [id],
            )
          ).rows[0],
        ).intake_format,
      );
    };

    const kindOf = async (id: string) => {
      await role(db, null);

      return readText(
        readRow(
          (
            await db.query(
              "SELECT kind FROM public.donation_saga_outbox WHERE id = $1",
              [id],
            )
          ).rows[0],
        ).kind,
      );
    };

    it("A1: postgres inserts are stamped legacy and a service_role legacy insert is refused (D-18, AL-2681 WP8b: 23514 donation_legacy_intake_retired and donation_saga_outbox_legacy_retired), the guard's line-based and provider_request; a differing value is 42501; a changed marker is 23514 for every role (D-18, AL-2681 R2a: the guard's outbox INSERT is now its enqueue's thirteen columns, so this rolled-back test grants the table INSERT to reach the kind rule)", () =>
      inTx(db, async () => {
        const fx: Fixture = await seedTwoTenants(db);
        await grant(db, [
          ...HOSTED_SERVICE_GRANTS,
          ...GUARD_UPDATE_GRANTS,
          ...GUARD_WIDE_INSERT_GRANTS,
        ]);
        const donor = await newDonor(fx.A);

        const owned = await legacyDonation(fx.A, "postgres");
        expect(owned.ok, refusal(owned)).toBe(true);
        const ownedId = readRowId(owned.rows[0]);
        expect([
          refusal(await legacyDonation(fx.A, "service_role")),
          refusal(await legacyOutbox(fx.A, "service_role", ownedId, donor)),
        ]).toEqual([
          "23514 donation_legacy_intake_retired",
          "23514 donation_saga_outbox_legacy_retired",
        ]);
        const stamped: string[] = [`postgres:${await formatOf(ownedId)}`];
        const o = await legacyOutbox(fx.A, "postgres", ownedId, donor);
        expect(o.ok, refusal(o)).toBe(true);
        stamped.push(`postgres:${await kindOf(readRowId(o.rows[0]))}`);
        const intake = await guardIntake(db, fx.A);
        stamped.push(
          `tenant_guard:${await formatOf(intake.donationId)}`,
          `tenant_guard:${await kindOf(intake.operationId)}`,
        );
        expect(stamped).toEqual([
          "postgres:legacy_header",
          "postgres:legacy_saga",
          "tenant_guard:line_based",
          "tenant_guard:provider_request",
        ]);

        const differing: string[] = [];

        for (const as of ["service_role", "postgres"]) {
          differing.push(
            refusal(await legacyDonation(fx.A, as, "line_based")),
            refusal(
              await legacyOutbox(fx.A, as, ownedId, donor, "provider_request"),
            ),
          );
        }

        differing.push(
          refusal(
            await guardInsertDonation(fx.A, { intake_format: "legacy_header" }),
          ),
        );
        await enterAs(db, "tenant_guard", fx.A.tenant);
        differing.push(
          refusal(
            await attempt(
              db,
              `INSERT INTO public.donation_saga_outbox (tenant_id, donation_id, amount, currency, idempotency_key, status, kind)
               VALUES ($1, $2, 10300, 'usd', 'x', 'queued', 'legacy_saga')`,
              [fx.A.tenant, intake.donationId],
            ),
          ),
        );
        await role(db, null);
        expect(differing).toEqual([
          "42501 donation_intake_format_mismatch",
          "42501 donation_saga_outbox_kind_mismatch",
          "42501 donation_intake_format_mismatch",
          "42501 donation_saga_outbox_kind_mismatch",
          "42501 donation_intake_format_mismatch",
          "42501 donation_saga_outbox_kind_mismatch",
        ]);

        const legacy = await legacyDonation(fx.A, "postgres");
        const legacyId = readRowId(legacy.rows[0]);
        const legacyRow = await legacyOutbox(fx.A, "postgres", legacyId, donor);
        const legacyOutboxId = readRowId(legacyRow.rows[0]);
        const changed: string[] = [];

        for (const as of ["service_role", "postgres"]) {
          await role(db, as === "postgres" ? null : as);
          changed.push(
            refusal(
              await attempt(
                db,
                "UPDATE public.donations SET intake_format = 'line_based' WHERE id = $1",
                [legacyId],
              ),
            ),
            refusal(
              await attempt(
                db,
                "UPDATE public.donations SET intake_format = 'legacy_header' WHERE id = $1",
                [intake.donationId],
              ),
            ),
            refusal(
              await attempt(
                db,
                "UPDATE public.donation_saga_outbox SET kind = 'provider_request' WHERE id = $1",
                [legacyOutboxId],
              ),
            ),
            refusal(
              await attempt(
                db,
                "UPDATE public.donation_saga_outbox SET kind = 'legacy_saga' WHERE id = $1",
                [intake.operationId],
              ),
            ),
          );
          await role(db, null);
        }

        await enterAs(db, "tenant_guard", fx.A.tenant);
        changed.push(
          refusal(
            await attempt(
              db,
              "UPDATE public.donations SET intake_format = 'legacy_header' WHERE id = $1",
              [intake.donationId],
            ),
          ),
          refusal(
            await attempt(
              db,
              "UPDATE public.donation_saga_outbox SET kind = 'legacy_saga' WHERE id = $1",
              [intake.operationId],
            ),
          ),
        );
        await role(db, null);
        expect(changed).toEqual([
          ...Array.from({ length: 2 }, () => [
            "23514 donation_intake_format_frozen",
            "23514 donation_intake_format_frozen",
            "23514 donation_saga_outbox_kind_frozen",
            "23514 donation_saga_outbox_kind_frozen",
          ]).flat(),
          "23514 donation_intake_format_frozen",
          "23514 donation_saga_outbox_kind_frozen",
        ]);
      }));

    it("A2 (guard): only postgres, the migration owner, is a member of tenant_guard (INHERIT FALSE); no other login role reaches it, directly or through a role", async () => {
      const members = (
        await db.query(
          `WITH RECURSIVE reach(member, via) AS (
             SELECT m.member, m.roleid FROM pg_auth_members AS m WHERE m.roleid = 'tenant_guard'::regrole
             UNION
             SELECT m.member, r.via FROM pg_auth_members AS m JOIN reach AS r ON m.roleid = r.member
           )
           SELECT r.rolname, r.rolcanlogin, r.rolsuper
             FROM reach JOIN pg_roles AS r ON r.oid = reach.member
            ORDER BY r.rolname`,
        )
      ).rows;

      const superuserFlag: unknown = expect.any(Boolean);

      expect(members).toEqual([
        {
          rolname: "postgres",
          rolcanlogin: true,
          rolsuper: superuserFlag,
        },
      ]);

      const direct = readRow(
        (
          await db.query(
            `SELECT m.inherit_option, m.set_option FROM pg_auth_members AS m
            WHERE m.roleid = 'tenant_guard'::regrole AND m.member = 'postgres'::regrole`,
          )
        ).rows[0],
      );

      expect(direct).toEqual({ inherit_option: false, set_option: true });
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM pg_auth_members WHERE member = 'tenant_guard'::regrole",
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
    });

    it("A3 (guard): every live statement of index section 2.7 that reads or updates a stored legacy row, run unchanged, returns what it returns on the base; each statement that called a dropped legacy function is 42883 (D-18, AL-2681 WP8b: begin_donation_saga, atomic_create_donation_with_audit and the saga's claims, completion and failure are dropped, so the legacy rows are stored as their owner; addendum C3: a legacy outbox row is history, so the stored row's fee_extras update by service_role is now 23514 donation_saga_outbox_legacy_frozen, and the reads return what they returned)", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        await grant(db, HOSTED_SERVICE_GRANTS);
        const first = await legacySagaGift(db, fx.A.tenant, 5000);
        const again = await legacySagaGift(db, fx.A.tenant, 5000);
        const third = await legacySagaGift(db, fx.A.tenant, 5000);

        const stored = readRow(
          (
            await db.query(
              `SELECT d.intake_format, d.status, o.kind, o.status AS outbox_status, o.donor_id IS NOT NULL AS has_donor
               FROM public.donations AS d JOIN public.donation_saga_outbox AS o ON o.donation_id = d.id
              WHERE d.id = $1`,
              [first.donation_id],
            )
          ).rows[0],
        );

        expect(stored).toEqual({
          intake_format: "legacy_header",
          status: "processing",
          kind: "legacy_saga",
          outbox_status: "pending",
          has_donor: true,
        });

        await role(db, "service_role");

        const scanner = readRows(
          (
            await db.query(
              `SELECT id FROM public.donation_saga_outbox
              WHERE status IN ('pending', 'failed') AND next_attempt_at <= now() AND tenant_id = $1
              ORDER BY next_attempt_at`,
              [fx.A.tenant],
            )
          ).rows,
        ).map((r) => readText(r.id));

        expect(scanner.sort()).toEqual(
          [first.outbox_id, again.outbox_id, third.outbox_id].sort(),
        );
        expect(
          refusal(
            await attempt(
              db,
              "UPDATE public.donation_saga_outbox SET fee_extras = $2::jsonb WHERE id = $1",
              [
                first.outbox_id,
                JSON.stringify({
                  payment_method: "ach",
                  gift_amount_cents: "5000",
                }),
              ],
            ),
          ),
        ).toBe("23514 donation_saga_outbox_legacy_frozen");
        const dropped: string[] = [];

        for (const [sql, params] of [
          [
            "SELECT public.begin_donation_saga($1, NULL, NULL, 5000, 'usd', NULL, NULL, 'k', NULL, NULL, '{}'::jsonb)",
            [fx.A.tenant],
          ],
          [
            "SELECT public.atomic_create_donation_with_audit($1, NULL, NULL, NULL, 700, 'USD')",
            [fx.A.tenant],
          ],
          [
            "SELECT public.claim_donation_saga_event($1, gen_random_uuid())",
            [first.outbox_id],
          ],
          [
            "SELECT public.complete_donation_saga_event($1, gen_random_uuid(), 'pi_r1a_live', NULL, '{}'::jsonb)",
            [first.outbox_id],
          ],
          [
            "SELECT outbox_id FROM public.claim_due_donation_saga_events($1, 5, gen_random_uuid())",
            [fx.A.tenant],
          ],
          [
            "SELECT public.record_donation_saga_failure($1, gen_random_uuid(), 'card_declined', 'declined', 60, 1, NULL)",
            [again.outbox_id],
          ],
          [
            "SELECT public.claim_donation_saga_event_with_fee_quote($1, gen_random_uuid(), '{}'::jsonb)",
            [third.outbox_id],
          ],
        ] satisfies [string, unknown[]][]) {
          dropped.push((await attempt(db, sql, params)).code ?? "ok");
        }

        expect(dropped).toEqual(Array.from({ length: 7 }, () => "42883"));
        await role(db, null);
        await db.query(
          "UPDATE public.donation_saga_outbox SET status = 'completed' WHERE id = $1",
          [first.outbox_id],
        );
        await role(db, "service_role");
        await db.query(
          "UPDATE public.donations SET status = 'completed', stripe_charge_id = 'ch_r1a', completed_at = now() WHERE id = $1",
          [first.donation_id],
        );

        const reconciliation = readRows(
          (
            await db.query(
              "SELECT id FROM public.donation_saga_outbox WHERE tenant_id = $1 AND status = 'completed'",
              [fx.A.tenant],
            )
          ).rows,
        ).map((r) => readText(r.id));

        expect(reconciliation).toEqual([first.outbox_id]);

        const summaries = (
          await db.query(
            "SELECT id, status FROM public.donation_saga_outbox WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY id",
            [fx.A.tenant, [first.outbox_id, again.outbox_id]],
          )
        ).rows;

        expect(summaries).toEqual(
          [
            { id: first.outbox_id, status: "completed" },
            { id: again.outbox_id, status: "pending" },
          ].sort((x, y) => x.id.localeCompare(y.id)),
        );

        const replayRead = (
          await db.query(
            "SELECT id FROM public.donation_saga_outbox WHERE id = $1 AND tenant_id = $2",
            [third.outbox_id, fx.A.tenant],
          )
        ).rows;

        expect(replayRead).toEqual([{ id: third.outbox_id }]);
        await role(db, null);

        const seedId = readRowId(
          (
            await db.query(
              "INSERT INTO public.donations (tenant_id, amount, currency, status) VALUES ($1, 100, 'usd', 'completed') RETURNING id",
              [fx.A.tenant],
            )
          ).rows[0],
        );

        expect(
          (
            await db.query("DELETE FROM public.donations WHERE id = $1", [
              seedId,
            ])
          ).rowCount,
        ).toBe(1);
      }));

    it("A4: service_role and postgres update status and donor_id of a line-based intake", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        await grant(db, HOSTED_SERVICE_GRANTS);
        const intake = await guardIntake(db, fx.A);

        const donors = {
          service_role: await newDonor(fx.A),
          postgres: await newDonor(fx.A),
        };

        const results: string[] = [];

        for (const [as, status] of [
          ["service_role", "failed"],
          ["postgres", "completed"],
        ] as const) {
          await role(db, as === "postgres" ? null : as);

          const r = await attempt(
            db,
            "UPDATE public.donations SET status = $2, donor_id = $3 WHERE id = $1",
            [intake.donationId, status, donors[as]],
          );

          await role(db, null);

          const stored = readRow(
            (
              await db.query(
                "SELECT status, donor_id FROM public.donations WHERE id = $1",
                [intake.donationId],
              )
            ).rows[0],
          );

          results.push(
            r.ok
              ? `${as} ${readText(stored.status)} ${stored.donor_id === donors[as]}`
              : `${as} ${refusal(r)}`,
          );
        }

        expect(results).toEqual([
          "service_role failed true",
          "postgres completed true",
        ]);
      }));

    it("B5: a line-based insert that is incomplete, targets a header, names a donor, reference or charge, has an upper-case or padded currency or a malformed account is 23514; another tenant's binding, the other entity, account or mode, or a currency not the entity's is 23503", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const donor = await newDonor(fx.A);

        const cases: [string, Record<string, SqlValue>][] = [
          ["no entity", { legal_entity_id: null }],
          ["no binding", { payment_account_binding_id: null }],
          ["no account", { provider_account_ref: null }],
          ["no mode", { livemode: null }],
          ["zero amount", { amount: 0 }],
          ["a fund", { fund_id: randomUUID() }],
          ["a missionary", { missionary_id: randomUUID() }],
          ["a donor", { donor_id: donor }],
          ["a reference", { stripe_payment_intent_id: paymentIntent() }],
          ["a charge", { stripe_charge_id: "ch_r1a" }],
          ["upper-case currency", { currency: "USD" }],
          ["padded currency", { currency: " usd" }],
          ["no currency", { currency: null }],
          ["malformed account", { provider_account_ref: "acct_r1a!" }],
          [
            "account with a trailing space",
            { provider_account_ref: `${fx.A.account} ` },
          ],
          [
            "another tenant's binding",
            { payment_account_binding_id: fx.B.binding },
          ],
          ["the other entity", { legal_entity_id: fx.A.otherEntity }],
          ["another account", { provider_account_ref: fx.B.account }],
          ["the live mode", { livemode: true }],
          ["a currency not the entity's", { currency: "eur" }],
        ];

        const got: string[] = [];

        for (const [label, columns] of cases) {
          got.push(
            `${label}: ${(await guardInsertDonation(fx.A, columns)).code}`,
          );
        }

        expect(got).toEqual([
          "no entity: 23514",
          "no binding: 23514",
          "no account: 23514",
          "no mode: 23514",
          "zero amount: 23514",
          "a fund: 23514",
          "a missionary: 23514",
          "a donor: 23514",
          "a reference: 23514",
          "a charge: 23514",
          "upper-case currency: 23514",
          "padded currency: 23514",
          "no currency: 23514",
          "malformed account: 23514",
          "account with a trailing space: 23514",
          "another tenant's binding: 23503",
          "the other entity: 23503",
          "another account: 23503",
          "the live mode: 23503",
          "a currency not the entity's: 23503",
        ]);
        expect((await guardInsertDonation(fx.A, {})).ok).toBe(true);
      }));

    it("B6: a second line-based intake with one account, mode and payment reference is 23505; (guard) two legacy intakes with one reference are accepted", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const first = await guardIntake(db, fx.A);
        const second = await guardIntake(db, fx.A);
        const reference = paymentIntent();

        const set = async (donationId: string) => {
          await enterAs(db, "tenant_guard", fx.A.tenant);

          const r = await attempt(
            db,
            "UPDATE public.donations SET stripe_payment_intent_id = $2, updated_at = now() WHERE id = $1",
            [donationId, reference],
          );

          await role(db, null);

          return r;
        };

        expect((await set(first.donationId)).ok).toBe(true);
        const duplicate = await set(second.donationId);
        expect(`${duplicate.code} ${duplicate.constraint}`).toBe(
          "23505 donations_line_payment_reference_key",
        );
      }));

    it("B6 (guard): two legacy intakes may carry one payment reference", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const reference = paymentIntent();
        await role(db, null);

        const inserted = await db.query(
          `INSERT INTO public.donations (tenant_id, amount, currency, stripe_payment_intent_id)
           VALUES ($1, 100, 'usd', $2), ($1, 200, 'usd', $2) RETURNING id`,
          [fx.A.tenant, reference],
        );

        expect(inserted.rowCount).toBe(2);
      }));

    it("B7: the sealed columns of a line-based intake, its delete and a change of its recorded reference are 23514 for service_role, the guard and the owner (D-18, AL-2681 rest PR 1: a changed organization is now refused first by issue 2842's rule for every row, donation_tenant_frozen)", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        await grant(db, [
          ...HOSTED_SERVICE_GRANTS,
          ...GUARD_UPDATE_GRANTS,
          "GRANT DELETE ON TABLE public.donations TO tenant_guard",
        ]);
        const intake = await guardIntake(db, fx.A);

        const sealed: [string, unknown][] = [
          ["tenant_id", fx.B.tenant],
          ["amount", 10_301],
          ["currency", "eur"],
          ["fund_id", randomUUID()],
          ["missionary_id", randomUUID()],
          ["legal_entity_id", fx.A.otherEntity],
          ["payment_account_binding_id", randomUUID()],
          ["provider_account_ref", fx.B.account],
          ["livemode", true],
        ];

        const as = async (who: string) => {
          await (who === "tenant_guard"
            ? enterAs(db, "tenant_guard", fx.A.tenant)
            : role(db, who === "postgres" ? null : who));
        };

        const got: string[] = [];

        for (const who of ["service_role", "tenant_guard", "postgres"]) {
          for (const [column, value] of sealed) {
            await as(who);

            const r = await attempt(
              db,
              `UPDATE public.donations SET ${column} = $2 WHERE id = $1`,
              [intake.donationId, value],
            );

            await role(db, null);
            got.push(`${who} ${column}: ${refusal(r)}`);
          }

          await as(who);

          const deleted = await attempt(
            db,
            "DELETE FROM public.donations WHERE id = $1",
            [intake.donationId],
          );

          await role(db, null);
          got.push(`${who} delete: ${refusal(deleted)}`);
        }

        expect(got).toEqual(
          ["service_role", "tenant_guard", "postgres"].flatMap((who) => [
            ...sealed.map(
              ([column]) =>
                `${who} ${column}: 23514 ${column === "tenant_id" ? "donation_tenant_frozen" : "donation_line_intake_sealed"}`,
            ),
            `${who} delete: 23514 donation_line_intake_sealed`,
          ]),
        );

        await enterAs(db, "tenant_guard", fx.A.tenant);

        const recorded = await attempt(
          db,
          "UPDATE public.donations SET stripe_payment_intent_id = $2 WHERE id = $1",
          [intake.donationId, paymentIntent()],
        );

        expect(recorded.ok, refusal(recorded)).toBe(true);
        await role(db, null);
        const changed: string[] = [];

        for (const who of ["service_role", "tenant_guard", "postgres"]) {
          for (const value of [paymentIntent(), null]) {
            await as(who);
            changed.push(
              refusal(
                await attempt(
                  db,
                  "UPDATE public.donations SET stripe_payment_intent_id = $2 WHERE id = $1",
                  [intake.donationId, value],
                ),
              ),
            );
            await role(db, null);
          }
        }

        expect(changed).toEqual(
          Array.from(
            { length: 6 },
            () => "23514 donation_payment_reference_fixed",
          ),
        );
      }));
  },
);
