import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { createProviderSession } from "../shared/provider-session";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  endClean,
  inTx,
  outcomeOf,
  pidOf,
  role,
  staff,
  twoSessions,
} from "./wp8a-rest2a-harness";
import type { Staff } from "./wp8a-rest2a-harness";
import {
  DEFAULT,
  SAVE_SQL,
  READ_SQL,
  REASON,
  feeChoiceKit,
} from "./al705-fee-choice-harness";
import type { Choice } from "./al705-fee-choice-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "each organization decides whether donors pay the card processing fee (AL-705)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { kit, world, read, save } = feeChoiceKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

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
  },
);
