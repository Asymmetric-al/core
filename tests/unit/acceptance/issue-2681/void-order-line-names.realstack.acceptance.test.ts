import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { callAsActor } from "../issue-2686/wp13-0-harness";
import { giftRow, setupPostingSuite } from "../issue-2686/wp13-3-harness";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";
import { readRow, readRowId, readRows } from "./postgres-result";
import { ledgerKit } from "./void-order-line-names-harness";
import { removeTwoTenants } from "./wp8a-p2r1a-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  feeFund,
  inTx,
  pidOf,
  role,
  staff,
  worker,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";

const MIGRATION = "20270268052000_al695_void_order_line_names.sql";

const PURPOSE_MIGRATION = "20270313060000_al695_gift_line_purpose.sql";

const OLDER_LINE_COLUMNS =
  "id,tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,missionary_id,is_fee_cover,amount,created_at";

const transactionBody = (file: string) => {
  const sql = readFileSync(`supabase/migrations/${file}`, "utf-8");

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "posted ledger: voids and write-offs, entry order and line names (AL-695)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = ledgerKit(db);
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const fresh = async () => {
      const world = await kit.world();
      await kit.directCorrections(world.admin);

      return world;
    };

    const postedWithFee = async () => {
      const world = await fresh();

      const stage = await kit.stage(world.A, world.admin, {
        lines: [
          { amount: 10_000 },
          { amount: 1000, fund: await feeFund(db, world.A), fee: true },
        ],
      });

      const { posted_gift_id: gift } = await kit.approve(stage);

      return { ...world, stage, gift };
    };

    const addEntry = async (
      side: Side,
      gift: string,
      line: number | null,
      kind: string,
      cents: number,
      key: string,
    ) =>
      await attempt(
        db,
        `insert into public.posted_gift_entries
           (tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
         values ($1,$2,$3,$4,'usd',$5,$6,$7)`,
        [
          side.tenant,
          gift,
          line === null ? null : await kit.lineId(gift, line),
          side.entity,
          kind,
          cents,
          key,
        ],
      );

    const backToOlderSchema = async () => {
      await db.query(transactionBody(`rollback_${PURPOSE_MIGRATION}`));
      await db.query(transactionBody(`rollback_${MIGRATION}`));
      await db.query(`
        alter table public.posted_gift_lines drop column posted_name;
        alter table public.posted_gift_entries drop column entry_number,
          drop constraint posted_gift_entries_kind_check,
          add constraint posted_gift_entries_kind_check check (entry_kind in
            ('correction_delta','refund_reversal','refund_reinstatement','dispute_reversal','dispute_reinstatement')) not valid;
        delete from public.field_policies where field_key in ('posted_name','entry_number');
        grant select on public.posted_gift_lines to authenticated, service_role, tenant_guard;
      `);
    };

    const yearOf = async (donor: Staff, gift: string) => {
      const [given] = await kit.rows(
        "select extract(year from gift_date)::int as year from public.posted_gifts where id=$1",
        [gift],
      );

      const answer = await asCaller(
        db,
        donor,
        `select (x->>'gross')::int gross, (x->>'refunded')::int refunded
           from public.donor_annual_activity($1) a
           cross join jsonb_array_elements(a.gifts) x`,
        [readRow(given).year],
      );

      expect(answer.ok, answer.message).toBe(true);

      return readRows(answer.rows);
    };

    const postedToWorker = async (
      side: Side,
      who: Staff,
      missionary: string,
    ) => {
      const stage = await kit.stage(side, who, {
        lines: [{ amount: 3000, missionary }],
      });

      await kit.clearHolds(who, stage.stageId);
      const { posted_gift_id: gift } = await kit.approve(stage);

      return { gift, giver: stage.giver.id };
    };

    const postedThenRestricted = async () => {
      const { A, admin } = await fresh();
      const missionary = await worker(db, A, "standard");

      const party = (change: string) =>
        kit.rows(
          `update public.parties set ${change}
            where id=(select party_id from public.missionaries where id=$1)`,
          [missionary],
        );

      await party("public_alias=null");
      const { gift, giver } = await postedToWorker(A, admin, missionary);
      await expect(kit.names(gift)).resolves.toEqual(["Rest1 worker"]);
      await party(
        "public_alias='Second alias', security_level='restricted', security_level_source='manual'",
      );

      return { A, admin, missionary, gift, giver };
    };

    const expectNameRefused = async (
      ask: (sql: string) => ReturnType<typeof attempt>,
    ) => {
      for (const sql of [
        "select posted_name from public.posted_gift_lines where posted_gift_id=$1",
        "select id from public.posted_gift_lines where posted_gift_id=$1 and posted_name is not null",
        "select * from public.posted_gift_lines where posted_gift_id=$1",
        "select to_jsonb(l) from public.posted_gift_lines l where posted_gift_id=$1",
      ]) {
        await expect(ask(sql), sql).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
      }
    };

    it("voids every line at its own balance, fee cover included, under the void kind, and leaves the first posting unchanged", () =>
      inTx(db, async () => {
        const { A, admin } = await fresh();

        const plain = await kit.importedGift(A, [6000, 4000]);
        const covered = await kit.importedGift(A, [6000, 4000], { fee: 1000 });

        for (const [gift, corrected, voided] of [
          [plain.id, 8000, [-4800, -3200]],
          [covered.id, 9000, [-4800, -3200, -1000]],
        ] as const) {
          const posted = await kit.firstPosting(gift);
          await kit.correct(admin, gift, "amount_correction", {
            amountCents: corrected,
          });
          const before = await kit.entries(gift);
          await kit.correct(admin, gift, "imported_void", {});

          await expect(kit.entries(gift)).resolves.toEqual([
            ...before,
            ...voided.map((cents, index) => ({
              line: index + 1,
              kind: "void",
              cents,
            })),
          ]);
          await expect(kit.firstPosting(gift)).resolves.toEqual(posted);
          expect(
            (await kit.refundable(A, gift)).filter((cents) => cents !== 0),
          ).toEqual([]);
          await expect(
            kit.rows(
              `select (g.amount+(select sum(e.amount_delta_cents) from public.posted_gift_entries e
                                  where e.posted_gift_id=g.id))::int left_over,
                      (select count(*)::int from public.gift_receipt_facts f where f.posted_gift_id=g.id) facts
                 from public.posted_gifts g where g.id=$1`,
              [gift],
            ),
          ).resolves.toEqual([{ left_over: 0, facts: 0 }]);
        }
      }));

    it("voids only what is left when a line is already at zero", () =>
      inTx(db, async () => {
        const { A, admin } = await fresh();
        const gift = await kit.importedGift(A, [9999, 1]);
        await kit.correct(admin, gift.id, "amount_correction", {
          amountCents: 1,
        });
        await kit.correct(admin, gift.id, "imported_void", {});

        const entries = await kit.entries(gift.id);
        expect(entries).toHaveLength(3);
        expect(entries).toEqual(
          expect.arrayContaining([
            { line: 1, kind: "correction_delta", cents: -9998 },
            { line: 2, kind: "correction_delta", cents: -1 },
            { line: 1, kind: "void", cents: -1 },
          ]),
        );
      }));

    it("refuses a new void, write-off or correction entry that names no line", () =>
      inTx(db, async () => {
        const { A } = await fresh();
        const gift = await kit.importedGift(A, [1000]);

        for (const kind of ["void", "write_off", "correction_delta"]) {
          const refused = await addEntry(A, gift.id, null, kind, -100, kind);

          expect(refused).toMatchObject({ ok: false, code: "23514" });
          expect(refused.message).toContain(
            "posted_gift_entries_line_required",
          );
        }
      }));

    it("reads 50 and 5 after a refund of 55, and 75, 5 and 80 after a correction to 80, in every place", () =>
      inTx(db, async () => {
        const { A, admin, stage, gift } = await postedWithFee();
        const { user } = await kit.login(A, stage.giver.id);

        const read = () =>
          kit.everywhere(A, gift, stage.donation, stage.giver.id, user);

        const same = (designated: number, fee: number) => ({
          refundable: [designated, fee],
          staff: [designated, fee],
          worker: [designated],
          portal: [designated, fee],
          portalLedger: [designated],
          portalFee: fee,
          receipt: [designated, fee],
          receiptTotal: designated + fee,
        });

        await expect(read()).resolves.toEqual(same(10_000, 1000));
        await kit.event(stage, "refund", "succeeded", 5500);
        await expect(read()).resolves.toEqual(same(5000, 500));
        await kit.correct(admin, gift, "amount_correction", {
          amountCents: 8000,
        });
        await expect(read()).resolves.toEqual(same(7500, 500));
        await expect(kit.decision(A, gift)).resolves.toBe("current");
      }));

    it("creates no receipt file when a full refund turns the receipt into a void", () =>
      inTx(db, async () => {
        const { stage, gift } = await postedWithFee();
        await kit.event(stage, "refund", "succeeded", 11_000);
        expect((await kit.receipts(gift)).at(-1)).toEqual({
          version: 2,
          reason: "void",
          total: 0,
          deductible: 0,
          lines: [0, 0],
        });
        await expect(
          kit.rows(
            `select f.facts_version::int version from public.gift_receipt_files r
               join public.gift_receipt_facts f on f.id=r.facts_id where f.posted_gift_id=$1`,
            [gift],
          ),
        ).resolves.toEqual([{ version: 1 }]);
        expect(
          (await kit.entries(gift)).filter((entry) => entry.kind === "void"),
        ).toEqual([]);
      }));

    it("keeps a write-off apart from refunds: it lowers the line and the donor's year, and the first posting stays", () =>
      inTx(db, async () => {
        const { A, stage, gift } = await postedWithFee();
        const donor = await kit.login(A, stage.giver.id);
        const posted = await kit.firstPosting(gift);
        const year = () => yearOf(donor, gift);
        await expect(year()).resolves.toEqual([{ gross: 11_000, refunded: 0 }]);
        await kit.event(stage, "refund", "succeeded", 5500);
        await expect(
          addEntry(A, gift, 1, "write_off", -2000, "uncollected"),
        ).resolves.toMatchObject({ ok: true });

        const {
          refundable,
          worker: workerCents,
          portal,
          portalLedger,
        } = await kit.everywhere(
          A,
          gift,
          stage.donation,
          stage.giver.id,
          donor.user,
        );

        expect({ refundable, workerCents, portal, portalLedger }).toEqual({
          refundable: [3000, 500],
          workerCents: [3000],
          portal: [3000, 500],
          portalLedger: [3000],
        });
        await expect(year()).resolves.toEqual([
          { gross: 9000, refunded: 5500 },
        ]);
        await expect(kit.firstPosting(gift)).resolves.toEqual(posted);
      }));

    it("a void alone lowers the donor's year, and is not counted as a refund", () =>
      inTx(db, async () => {
        const { A, stage, gift } = await postedWithFee();
        const donor = await kit.login(A, stage.giver.id);
        await expect(
          addEntry(A, gift, 1, "void", -2000, "voided"),
        ).resolves.toMatchObject({ ok: true });
        await expect(yearOf(donor, gift)).resolves.toEqual([
          { gross: 9000, refunded: 0 },
        ]);
      }));

    it("refuses a void or a write-off that takes a line below zero, on a fee line, after a refund, and after an older refund that named no line", () =>
      inTx(db, async () => {
        const { A, admin, stage, gift } = await postedWithFee();
        await kit.event(stage, "refund", "succeeded", 5500);

        const older = await kit.importedGift(A, [6000, 4000]);
        await allowOlderEntriesWithoutLine(db);
        await expect(
          addEntry(A, older.id, null, "refund_reversal", -1000, "older"),
        ).resolves.toMatchObject({ ok: true });

        const voided = await kit.importedGift(A, [700]);
        await kit.correct(admin, voided.id, "imported_void", {});

        for (const kind of ["void", "write_off"]) {
          for (const [id, line, left] of [
            [gift, 1, 5000],
            [gift, 2, 500],
            [older.id, 1, 5400],
            [older.id, 2, 3600],
            [voided.id, 1, 0],
          ] as const) {
            const refused = await addEntry(A, id, line, kind, -left - 1, kind);
            expect(refused).toMatchObject({
              ok: false,
              code: "23514",
              message: "posted_gift_line_below_zero",
            });
          }
        }

        await expect(
          addEntry(A, gift, 1, "write_off", -5000, "all of it"),
        ).resolves.toMatchObject({ ok: true });
        await expect(kit.refundable(A, gift)).resolves.toEqual([0, 500]);
        await expect(
          addEntry(A, gift, 1, "void", -1, "one more"),
        ).resolves.toMatchObject({
          ok: false,
          message: "posted_gift_line_below_zero",
        });
      }));

    it("refuses a void or a write-off on every line of a gift that an older void brought to zero, fee cover included, and still voids a new gift", () =>
      inTx(db, async () => {
        await backToOlderSchema();
        const { A, admin } = await fresh();
        const older = await kit.importedGift(A, [6000, 4000], { fee: 1000 });
        await kit.correct(admin, older.id, "imported_void", {});
        await expect(kit.entries(older.id)).resolves.toEqual([
          { line: null, kind: "correction_delta", cents: -11_000 },
        ]);
        await db.query("set constraints all immediate");
        await db.query(transactionBody(MIGRATION));

        for (const kind of ["void", "write_off"]) {
          for (const line of [1, 2, 3]) {
            await expect(
              addEntry(A, older.id, line, kind, -1, kind),
              `${kind} on line ${line}`,
            ).resolves.toMatchObject({
              ok: false,
              code: "23514",
              message: "posted_gift_line_below_zero",
            });
          }
        }

        const next = await kit.importedGift(A, [6000, 4000], { fee: 1000 });
        await kit.correct(admin, next.id, "imported_void", {});
        await expect(kit.entries(next.id)).resolves.toEqual([
          { line: 1, kind: "void", cents: -6000 },
          { line: 2, kind: "void", cents: -4000 },
          { line: 3, kind: "void", cents: -1000 },
        ]);
      }));

    it.each(["void", "write_off"])(
      "refuses a %s that would add money to its line",
      (kind) =>
        inTx(db, async () => {
          const { A } = await fresh();
          const gift = await kit.importedGift(A, [10_000]);
          const refused = await addEntry(A, gift.id, 1, kind, 50_000, kind);

          expect(refused).toMatchObject({ ok: false, code: "23514" });
          expect(refused.message).toContain(
            "posted_gift_entries_void_write_off_negative",
          );
          await expect(kit.refundable(A, gift.id)).resolves.toEqual([10_000]);
        }),
    );

    it("numbers the entries of each gift 1, 2, 3, whatever the caller asks for, and a repeated request adds none", () =>
      inTx(db, async () => {
        const { A, admin, stage, gift } = await postedWithFee();
        const other = await kit.importedGift(A, [6000, 4000]);
        await kit.correct(admin, other.id, "imported_void", {});
        await kit.event(stage, "refund", "succeeded", 5500, "re_first");

        const key = randomUUID();
        const revision = await kit.revision(A.tenant, gift);

        const correct = () =>
          asCaller(
            db,
            admin,
            "select public.correct_posted_gift($1,$2,$3,'amount_correction',$4,'Reviewed correction',true) r",
            [gift, revision, key, { amountCents: 8000 }],
          );

        await expect(correct()).resolves.toMatchObject({ ok: true });

        const once = await kit.numbered(gift);
        expect(once.map(({ number, kind }) => ({ number, kind }))).toEqual([
          { number: 1, kind: "refund_reversal" },
          { number: 2, kind: "refund_reversal" },
          { number: 3, kind: "correction_delta" },
        ]);

        await expect(correct()).resolves.toMatchObject({ ok: true });
        await kit.event(stage, "refund", "succeeded", 5500, "re_first");
        await expect(kit.numbered(gift)).resolves.toEqual(once);

        await expect(kit.numbered(other.id)).resolves.toEqual([
          { number: 1, kind: "void", line: 1, cents: -6000 },
          { number: 2, kind: "void", line: 2, cents: -4000 },
        ]);

        await kit.rows(
          `insert into public.posted_gift_entries
             (tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key,entry_number)
           values ($1,$2,$3,$4,'usd','correction_delta',-1,'asks for 99',99)`,
          [A.tenant, gift, await kit.lineId(gift, 1), A.entity],
        );
        expect((await kit.numbered(gift)).at(-1)).toMatchObject({
          number: 4,
          cents: -1,
        });
      }));

    it("saves the public name on every line at posting, the same as the receipt, and keeps it after a rename", () =>
      inTx(db, async () => {
        const { A, admin } = await fresh();
        const restricted = await worker(db, A, "restricted");

        const [unnamed] = await kit.rows(
          `with party as (
             insert into public.parties (tenant_id,display_name,public_alias,security_level,security_level_source,do_not_publish)
             values ($1,'Unpublished legal name',null,'standard','manual',true) returning id)
           insert into public.missionaries (tenant_id,legal_entity_id,party_id)
           select $1,$2,id from party returning id`,
          [A.tenant, A.entity],
        );

        const [own] = await kit.rows(
          `insert into public.funds (tenant_id,legal_entity_id,name,missionary_id,public_visibility)
           values ($1,$2,'Rest1 worker family fund',$3,'direct_link_only') returning id`,
          [A.tenant, A.entity, restricted],
        );

        const [fund] = await kit.rows(
          "update public.funds set name='Clean water' where id=$1 returning id",
          [A.fund],
        );

        const post = async () => {
          const stage = await kit.stage(A, admin, {
            lines: [
              { amount: 4000, fund: readRowId(fund) },
              { amount: 3000, missionary: restricted },
              { amount: 2000, fund: readRowId(own) },
              { amount: 500, missionary: readRowId(unnamed) },
              { amount: 100, fund: await feeFund(db, A), fee: true },
            ],
          });

          await kit.clearHolds(admin, stage.stageId);
          const { posted_gift_id: gift } = await kit.approve(stage);

          return { gift, stage };
        };

        const { gift, stage } = await post();

        const saved = [
          "Clean water",
          "Field partner",
          "Field partner",
          null,
          "Fee cover",
        ];

        await expect(kit.names(gift)).resolves.toEqual(saved);
        await expect(kit.receiptLabels(gift)).resolves.toEqual(saved);

        await kit.rows("update public.funds set name='Wells' where id=$1", [
          A.fund,
        ]);
        await kit.rows(
          `update public.parties set public_alias='Second alias', display_name='Rest1 worker renamed'
            where id=(select party_id from public.missionaries where id=$1)`,
          [restricted],
        );

        await expect(kit.names(gift)).resolves.toEqual(saved);
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          A.tenant,
        ]);
        expect(
          (
            await kit.rows(
              `select x->>'label' as label
                 from jsonb_array_elements(private.receipt_fact_lines($1,$2)) with ordinality a(x,n) order by n`,
              [A.tenant, stage.stageId],
            )
          ).map((row) => row.label),
        ).toEqual(saved);
        await db.query("select set_config('app.current_tenant_id','',true)");

        const { gift: next } = await post();

        const renamed = [
          "Wells",
          "Second alias",
          "Second alias",
          null,
          "Fee cover",
        ];

        await expect(kit.names(next)).resolves.toEqual(renamed);
        await expect(kit.receiptLabels(next)).resolves.toEqual(renamed);
      }));

    it("never saves the legal name of a worker whose name may not be published, even when the writer hands it over", () =>
      inTx(db, async () => {
        const { A } = await fresh();
        const restricted = await worker(db, A, "high_risk");
        const gift = await kit.importedGift(A, [1000]);
        await kit.rows("set constraints all deferred");
        await kit.rows(
          `insert into public.posted_gift_lines
             (tenant_id,posted_gift_id,legal_entity_id,currency,line_number,missionary_id,amount,posted_name)
           values ($1,$2,$3,'usd',2,$4,100,'Rest1 worker')`,
          [A.tenant, gift.id, A.entity, restricted],
        );
        expect((await kit.names(gift.id)).at(-1)).toBe("Field partner");
      }));

    it("refuses the saved name to every staff role, to a donor and to both server roles after its worker is restricted, and answers the older columns as before", () =>
      inTx(db, async () => {
        const { A, gift, giver } = await postedThenRestricted();
        const older = `select ${OLDER_LINE_COLUMNS} from public.posted_gift_lines where posted_gift_id=$1`;
        const lines = await kit.rows(older, [gift]);
        expect(lines).toHaveLength(1);

        for (const [who, seen] of [
          [await staff(db, A, "finance"), lines],
          [await staff(db, A, "development"), lines],
          [await staff(db, A, "member_care"), lines],
          [await staff(db, A, "admin"), lines],
          [await kit.login(A, giver), []],
        ] as const) {
          await expect(
            asCaller(
              db,
              who,
              "select count(*)::int lines from public.posted_gift_lines",
            ),
          ).resolves.toMatchObject({
            ok: true,
            rows: [{ lines: seen.length }],
          });
          await expectNameRefused((sql) => asCaller(db, who, sql, [gift]));
          await expect(asCaller(db, who, older, [gift])).resolves.toMatchObject(
            {
              ok: true,
              rows: seen,
            },
          );
        }

        await role(db, null);
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          A.tenant,
        ]);

        for (const server of ["service_role", "tenant_guard"]) {
          await role(db, server);
          await expectNameRefused((sql) => attempt(db, sql, [gift]));
          await expect(attempt(db, older, [gift])).resolves.toMatchObject({
            ok: true,
            rows: lines,
          });
        }
      }));

    it("still labels the receipt from the saved name when a worker is restricted between two gifts", () =>
      inTx(db, async () => {
        const { A, admin, missionary, gift } = await postedThenRestricted();
        const { gift: next } = await postedToWorker(A, admin, missionary);

        for (const [id, name] of [
          [gift, "Rest1 worker"],
          [next, "Second alias"],
        ] as const) {
          await expect(kit.names(id)).resolves.toEqual([name]);
          await expect(kit.receiptLabels(id)).resolves.toEqual([name]);
        }
      }));

    it("keeps the saved name from staff and a write-off in the donor's year after the rollback", () =>
      inTx(db, async () => {
        const { A, gift, giver } = await postedThenRestricted();
        const donor = await kit.login(A, giver);
        await expect(
          addEntry(A, gift, 1, "write_off", -2000, "uncollected"),
        ).resolves.toMatchObject({ ok: true });
        await db.query("set constraints all immediate");
        await db.query(transactionBody(`rollback_${MIGRATION}`));

        await expect(yearOf(donor, gift)).resolves.toEqual([
          { gross: 1000, refunded: 0 },
        ]);

        const finance = await staff(db, A, "finance");
        await expectNameRefused((sql) => asCaller(db, finance, sql, [gift]));
      }));

    it("refuses to change or delete a saved name, a number or an entry, with the service role and as the owner", () =>
      inTx(db, async () => {
        const { A, admin } = await fresh();
        const gift = await kit.importedGift(A, [1000]);
        await kit.correct(admin, gift.id, "imported_void", {});

        for (const [as, code] of [
          ["service_role", "42501"],
          [null, "23514"],
        ] as const) {
          for (const change of [
            "update public.posted_gift_lines set posted_name='Another' where posted_gift_id=$1",
            "delete from public.posted_gift_lines where posted_gift_id=$1",
            "update public.posted_gift_entries set entry_number=7 where posted_gift_id=$1",
            "update public.posted_gift_entries set entry_kind='write_off' where posted_gift_id=$1",
            "delete from public.posted_gift_entries where posted_gift_id=$1",
          ]) {
            await role(db, as);
            await expect(attempt(db, change, [gift.id])).resolves.toMatchObject(
              { ok: false, code },
            );
          }
        }
      }));

    it("gives two entries added at the same time different, increasing numbers", async () => {
      const right = new Client({ connectionString: ADMIN_URL });
      await right.connect();
      const rightKit = ledgerKit(right);
      let committed: { A: Side; B: Side } | undefined;

      try {
        await db.query("begin");
        const { A, B, admin, stage, gift } = await postedWithFee();
        const imported = await kit.importedGift(A, [1000]);
        await db.query("commit");
        committed = { A, B };

        await db.query("begin");
        await right.query("begin");
        const pid = await pidOf(right);
        await kit.correct(admin, gift, "amount_correction", {
          amountCents: 9000,
        });
        const refund = rightKit.event(stage, "refund", "succeeded", 1800);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await db.query("commit");
        await refund;
        await right.query("commit");

        await db.query("begin");
        await right.query("begin");
        await addEntry(A, imported.id, 1, "correction_delta", -1, "left");

        const second = right.query(
          `insert into public.posted_gift_entries
             (tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
           values ($1,$2,$3,$4,'usd','correction_delta',-2,'right')`,
          [A.tenant, imported.id, await kit.lineId(imported.id, 1), A.entity],
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await db.query("commit");
        await second;
        await right.query("commit");

        expect(
          (await kit.numbered(gift)).map(({ number, kind }) => [number, kind]),
        ).toEqual([
          [1, "correction_delta"],
          [2, "refund_reversal"],
          [3, "refund_reversal"],
        ]);
        expect(
          (await kit.numbered(imported.id)).map(({ number, cents }) => [
            number,
            cents,
          ]),
        ).toEqual([
          [1, -1],
          [2, -2],
        ]);
      } finally {
        await db.query("rollback");
        await right.query("rollback").catch(() => undefined);
        await right.end();

        if (committed) {
          await removeTwoTenants(db, committed);
        }
      }
    });

    it("leaves rows from before the migration as they were, valid and readable, and counts them in the next number", () =>
      inTx(db, async () => {
        await backToOlderSchema();
        const { A, admin, stage, gift } = await postedWithFee();
        await kit.event(stage, "refund", "succeeded", 5500);
        const voided = await kit.importedGift(A, [6000, 4000]);
        await kit.correct(admin, voided.id, "imported_void", {});

        const older = () =>
          kit.rows(
            `select 'line' as source, l.xmin::text version, l.ctid::text place, to_jsonb(l)-'posted_name' as row
               from public.posted_gift_lines l where l.tenant_id=$1
             union all
             select 'entry', e.xmin::text, e.ctid::text, to_jsonb(e)-'entry_number'
               from public.posted_gift_entries e where e.tenant_id=$1
             order by 1, 3`,
            [A.tenant],
          );

        const before = await older();
        expect(before).toHaveLength(7);
        await db.query("set constraints all immediate");
        await db.query(transactionBody(MIGRATION));

        await expect(older()).resolves.toEqual(before);
        await expect(kit.names(gift)).resolves.toEqual([null, null]);
        expect((await kit.numbered(gift)).map((entry) => entry.number)).toEqual(
          [null, null],
        );
        await expect(kit.numbered(voided.id)).resolves.toEqual([
          {
            number: null,
            kind: "correction_delta",
            line: null,
            cents: -10_000,
          },
        ]);
        await expect(kit.refundable(A, voided.id)).resolves.toEqual([0, 0]);
        await expect(kit.refundable(A, gift)).resolves.toEqual([5000, 500]);

        await kit.correct(admin, gift, "amount_correction", {
          amountCents: 8000,
        });
        expect((await kit.numbered(gift)).at(-1)).toEqual({
          number: 3,
          kind: "correction_delta",
          line: 1,
          cents: 2500,
        });
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "posted ledger: an imported gift, by the real import and the real void (AL-695)",
  () => {
    const { db, fresh, importFile } = setupPostingSuite();

    const read = async (sql: string, args: unknown[]) =>
      readRows((await db.query(sql, args)).rows);

    it("saves the names, keeps them after a rename and voids each line under the void kind", async () => {
      const { w, targets } = await fresh();
      const { admin } = w.A;

      await importFile(admin, "al695", [
        giftRow("al695", "gift-1", targets, {
          lines: [
            { kind: "fund", amount: "2500" },
            { kind: "worker", amount: "1500" },
          ],
        }),
      ]);

      const gift = readRowId(
        (
          await read("select id from public.posted_gifts where tenant_id=$1", [
            w.A.tenant,
          ])
        )[0],
      );

      await db.query(
        "update public.funds set name='Renamed fund' where id=$1",
        [targets.fund],
      );

      for (const [sql, args] of [
        [
          "select public.set_contribution_approval_policy('one_approver','{}','{}','One approver for imports',true) as r",
          [],
        ],
        [
          "select public.correct_posted_gift($1,0,$2,'imported_void','{}'::jsonb,'Imported twice',true) as r",
          [gift, randomUUID()],
        ],
      ] as const) {
        const answer = await callAsActor(db, admin, sql, [...args]);
        expect(answer.ok, answer.ok ? "" : answer.message).toBe(true);
      }

      await expect(
        read(
          `select l.posted_name as name, e.entry_number number, e.entry_kind kind, e.amount_delta_cents::int cents
             from public.posted_gift_lines l
             join public.posted_gift_entries e on e.posted_gift_line_id=l.id
            where l.posted_gift_id=$1 order by l.line_number`,
          [gift],
        ),
      ).resolves.toEqual([
        { name: "WP13 general fund", number: 1, kind: "void", cents: -2500 },
        { name: "Field partner", number: 2, kind: "void", cents: -1500 },
      ]);
    });
  },
);
