import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { insertRow } from "../issue-2675/no-super-admin-fixture";
import {
  graph,
  tenant,
  worker,
  id,
  giver,
  legacy,
  list,
  literal,
  today,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-608 supports_policy_v1 gifts", () => {
  const { db, read, run, setup } = graph();

  const shared = {
    tenant_id: literal(tenant),
    legal_entity_id: literal(id.entity),
    currency: "'usd'",
  };

  async function posted(
    anonymous = false,
    days = 0,
    target: string | null = worker,
    fund: string | null = null,
    fee = false,
    donationId: string | null = null,
  ) {
    const gift = randomUUID();
    const line = randomUUID();

    await db.query("set local session_replication_role=replica");
    await insertRow(db, "posted_gifts", {
      ...shared,
      id: literal(gift),
      amount: "1234",
      donor_id: literal(giver),
      donation_id: literal(donationId),
      is_anonymous: String(anonymous),
      posting_kind: "'manual'",
      gift_date: `${today}-(${days})`,
      receipt_eligibility: "'eligible'",
      posted_by_mode: "'human'",
    });
    await insertRow(db, "posted_gift_lines", {
      ...shared,
      id: literal(line),
      amount: "1234",
      line_number: "1",
      is_fee_cover: String(fee),
      posted_gift_id: literal(gift),
      missionary_id: literal(target),
      fund_id: literal(fund),
    });
    await db.query("set local session_replication_role=origin");

    return { gift, line };
  }

  async function revise(
    gift: string,
    action: string,
    changes: Record<string, string>,
  ) {
    await db.query("set local session_replication_role=replica");
    await insertRow(db, "posted_gift_successors", {
      tenant_id: literal(tenant),
      posted_gift_id: literal(gift),
      revision: "1",
      action: literal(action),
      command_digest: "sha256('608'::bytea)",
      ...changes,
    });
    await db.query("set local session_replication_role=origin");
  }

  async function adjust(
    donation: string,
    changes: {
      amountCents?: number;
      fundId?: string;
      missionaryId?: string;
      designationLines?: { amountCents: number; missionaryId: string }[];
    },
  ) {
    await db.query(
      `insert into contribution_adjustments(tenant_id,donation_id,adjustment_type,reason,source_surface,status,effective_values)
values($1,$2,'edit','Correct designation','api','applied',$3)`,
      [tenant, donation, changes],
    );
  }

  async function both(target: string, visible: boolean) {
    const pair = {
      from_party_id: giver,
      to_party_id: target,
      policy_id: "supports_policy_v1",
    };

    for (const endpoint of [giver, target]) {
      const rows = await read(list(endpoint));
      expect(
        rows.filter(
          (r) => r.from_party_id === giver && r.to_party_id === target,
        ),
      ).toMatchObject(visible ? [pair] : []);
    }
  }

  it("includes both UTC boundaries and excludes future and expired legacy gifts", () =>
    setup(async () => {
      expect.hasAssertions();
      await db.query("set local time zone 'Pacific/Kiritimati'");

      for (const day of [-1, 365, 366]) {
        await legacy(db, giver, worker, day);
      }

      await both(worker, false);
      await legacy(db, giver, worker, 364);
      await both(worker, true);
      await legacy(db);
      await both(worker, true);
    }));

  it("uses the same inclusive dates for posted gifts", () =>
    setup(async () => {
      expect.hasAssertions();

      for (const day of [-1, 365, 366]) {
        await posted(false, day);
      }

      await both(worker, false);
      await posted(false, 364);
      await both(worker, true);
    }));

  it("drops pending, failed, refunded and zeroed older gifts", () =>
    setup(async () => {
      expect.hasAssertions();

      for (const status of ["pending", "failed"]) {
        await db.query("update donations set status=$1 where id=$2", [
          status,
          await legacy(db),
        ]);
      }

      await db.query("update donations set refund_amount=amount where id=$1", [
        await legacy(db),
      ]);
      await adjust(await legacy(db), { amountCents: 0 });
      await both(worker, false);
    }));

  it("follows a legacy fund from either end with the explicit worker taking priority", () =>
    setup(async () => {
      expect.hasAssertions();
      await db.query(
        "update funds set missionary_id=$1,fund_kind='missionary' where id=$2",
        [worker, id.fund],
      );
      const gift = await legacy(db, giver, null);
      await db.query("update donations set fund_id=$1 where id=$2", [
        id.fund,
        gift,
      ]);
      await both(worker, true);
      await db.query("update donations set missionary_id=$1 where id=$2", [
        id.workerRecord,
        gift,
      ]);
      await both(worker, false);
      await both(id.workerRecord, true);
    }));

  it("excludes a posted fee line even from the worker page", () =>
    setup(async () => {
      expect.hasAssertions();
      await db.query(
        "update funds set missionary_id=$1,fund_kind='missionary' where id=$2",
        [worker, id.fund],
      );
      await posted(false, 0, null, id.fund, true);
      await both(worker, false);
    }));

  it.each(["legacy", "posted"])(
    "honors the giver's default anonymity for %s gifts",
    (ledger) =>
      setup(async () => {
        await (ledger === "legacy" ? legacy(db) : posted());

        await both(worker, true);
        await db.query(
          `update donors set giving_preferences='{"defaultAnonymousToRecipient":true}' where id=$1`,
          [giver],
        );
        await both(worker, false);

        for (const endpoint of [worker, giver]) {
          await expect(read(list(endpoint), "finance")).resolves.toMatchObject([
            { from_party_id: giver, to_party_id: worker },
          ]);
        }
      }),
  );

  it("reports unreadable corrections only on pages that read giving", () =>
    setup(async () => {
      await db.query(
        `insert into contribution_adjustments(tenant_id,donation_id,adjustment_type,reason,source_surface,status,effective_values)
    values($1,$2,'edit','Unreadable amount','api','applied','{"amountCents":"12"}')`,
        [tenant, await legacy(db)],
      );

      for (const endpoint of [giver, worker]) {
        await expect(run(list(endpoint))).resolves.toMatchObject({
          code: "55000",
        });
        await expect(
          read(list(endpoint, { types: ["family"] })),
        ).resolves.toEqual([]);
        await expect(read(list(endpoint, { state: "ended" }))).resolves.toEqual(
          [],
        );
      }
    }));

  it.each(["preference", "legacyAnonymous"] as const)(
    "skips unreadable corrections on an anonymous older gift (%s) for care and fundraisers while failing for finance",
    (mode) =>
      setup(async () => {
        await legacy(db, id.donorRecord, worker);

        if (mode === "preference") {
          await db.query(
            `update donors set giving_preferences='{"defaultAnonymousToRecipient":true}' where id=$1`,
            [giver],
          );
        }

        const otherRow = [
          { from_party_id: id.donorRecord, to_party_id: worker },
        ];

        for (const who of ["care", "fundraiser", "finance"] as const) {
          await expect(read(list(giver), who)).resolves.toEqual([]);
          await expect(read(list(worker), who)).resolves.toMatchObject(
            otherRow,
          );
        }

        const donation = await legacy(
          db,
          giver,
          worker,
          0,
          mode === "legacyAnonymous",
        );

        for (const who of ["care", "fundraiser"] as const) {
          await expect(read(list(giver), who)).resolves.toEqual([]);
          await expect(read(list(worker), who)).resolves.toMatchObject(
            otherRow,
          );
        }

        await expect(read(list(giver), "finance")).resolves.toMatchObject([
          { from_party_id: giver, to_party_id: worker },
        ]);
        await expect(read(list(worker), "finance")).resolves.toHaveLength(2);

        await db.query(
          `insert into contribution_adjustments(tenant_id,donation_id,adjustment_type,reason,source_surface,status,effective_values)
      values($1,$2,'edit','Unreadable amount','api','applied','{"amountCents":"12"}')`,
          [tenant, donation],
        );

        for (const who of ["care", "fundraiser"] as const) {
          await expect(read(list(giver), who)).resolves.toEqual([]);
          await expect(read(list(worker), who)).resolves.toMatchObject(
            otherRow,
          );
        }

        for (const endpoint of [giver, worker]) {
          await expect(run(list(endpoint), "finance")).resolves.toMatchObject({
            code: "55000",
          });
        }
      }),
  );

  it("ignores an older gift already linked to a posted gift when the posted gift is refunded to zero", () =>
    setup(async () => {
      expect.hasAssertions();
      const donation = await legacy(db);

      const { gift, line } = await posted(
        false,
        0,
        worker,
        null,
        false,
        donation,
      );

      await both(worker, true);
      await db.query("set local session_replication_role=replica");
      await insertRow(db, "posted_gift_entries", {
        ...shared,
        posted_gift_id: literal(gift),
        posted_gift_line_id: literal(line),
        entry_kind: "'refund_reversal'",
        amount_delta_cents: "-1234",
      });
      await db.query("set local session_replication_role=origin");
      await both(worker, false);
    }));

  it("matches uppercase worker and fund ids inside applied older-gift corrections", () =>
    setup(async () => {
      expect.hasAssertions();
      const byWorker = await legacy(db, giver, id.workerRecord);
      await adjust(byWorker, { missionaryId: worker.toUpperCase() });
      await both(worker, true);

      await db.query(
        "update funds set missionary_id=$1,fund_kind='missionary' where id=$2",
        [worker, id.fund],
      );
      const byFund = await legacy(db, id.donorRecord, null);
      await adjust(byFund, { fundId: id.fund.toUpperCase() });
      await expect(
        read(list(worker, { types: ["supports"] })),
      ).resolves.toContainEqual(
        expect.objectContaining({
          from_party_id: id.donorRecord,
          to_party_id: worker,
        }),
      );
    }));

  it("moves older gifts on correction and follows both sides of a subsequent split", () =>
    setup(async () => {
      expect.hasAssertions();
      const gift = await legacy(db);
      await both(worker, true);
      await adjust(gift, { missionaryId: id.workerRecord });
      await both(worker, false);
      await both(id.workerRecord, true);
      await adjust(gift, {
        designationLines: [
          { missionaryId: worker, amountCents: 234 },
          { missionaryId: id.workerRecord, amountCents: 1000 },
        ],
      });
      await both(worker, true);
      await both(id.workerRecord, true);
    }));

  it("follows worker funds on both ledgers, including posted transfers, and ignores general funds", () =>
    setup(async () => {
      await db.query("update donations set fund_id=$1 where id=$2", [
        id.awaitingFund,
        await legacy(db, giver, null),
      ]);
      await posted(false, 0, null, id.awaitingFund);
      await expect(read(list(giver))).resolves.toEqual([]);
      await db.query(
        "update funds set missionary_id=$1,fund_kind='missionary' where id=$2",
        [id.workerRecord, id.fund],
      );
      const { gift, line } = await posted();
      await both(worker, true);
      await revise(gift, "fund_correction", {
        posted_gift_line_id: literal(line),
        fund_id: literal(id.fund),
      });
      await both(worker, false);
      await both(id.workerRecord, true);
    }));

  it("follows a corrected older gift to a worker fund with a distinct party id", () =>
    setup(async () => {
      const record = randomUUID();
      const target = randomUUID();
      await db.query(
        "insert into parties(tenant_id,id,display_name,party_kind,party_kind_source) values($1,$2,'Fund recipient','person','staff')",
        [tenant, target],
      );
      await db.query(
        "insert into missionaries(tenant_id,id,party_id,legal_entity_id) values($1,$2,$3,$4)",
        [tenant, record, target, id.entity],
      );
      await db.query(
        "update funds set missionary_id=$1,fund_kind='missionary' where id=$2",
        [record, id.fund],
      );

      const donation = await legacy(db, giver, null);
      await expect(read(list(giver))).resolves.toEqual([]);
      await adjust(donation, { fundId: id.fund });
      await both(target, true);
      await expect(read(list(record))).resolves.toEqual([]);
    }));

  it("does not truncate a giver after 100 gifts, resolves distinct record ids and reads a worker who also gives", () =>
    setup(async () => {
      await legacy(db, giver, worker, 100);
      await db.query(
        `insert into donations(tenant_id,donor_id,amount,status,intake_format,gift_date)
select $1,$2,100,'completed','legacy_header',${today} from generate_series(1,120)`,
        [tenant, giver],
      );
      const donor = randomUUID();
      await db.query(
        "insert into donors(tenant_id,id,party_id,name) values ($1,$2,$3,'Another giver')",
        [tenant, donor, worker],
      );
      await legacy(db, donor, id.workerRecord);
      await both(worker, true);
      const rows = await read(list(worker));
      expect(rows).toHaveLength(2);
      expect(rows).toContainEqual(
        expect.objectContaining({
          from_party_id: worker,
          to_party_id: id.workerRecord,
        }),
      );
    }));

  it.each(["correction_delta", "refund_reversal", "dispute_reversal", "void"])(
    "drops a posted balance reduced to zero by %s",
    (kind) =>
      setup(async () => {
        expect.hasAssertions();
        const { gift, line } = await posted();
        await both(worker, true);
        await db.query("set local session_replication_role=replica");
        await insertRow(db, "posted_gift_entries", {
          ...shared,
          posted_gift_id: literal(gift),
          posted_gift_line_id: literal(line),
          entry_kind: literal(kind),
          amount_delta_cents: "-1234",
        });
        await db.query("set local session_replication_role=origin");
        await both(worker, false);
      }),
  );

  it.each([
    [true, null],
    [true, false],
    [false, true],
  ] as const)(
    "respects posted anonymity %s corrected to %s",
    (initial, corrected) =>
      setup(async () => {
        const { gift } = await posted(initial);

        if (corrected !== null) {
          await revise(gift, "anonymity_correction", {
            is_anonymous: String(corrected),
          });
        }

        await both(worker, !(corrected ?? initial));

        for (const who of ["finance", "administrator"] as const) {
          await expect(read(list(giver), who)).resolves.toMatchObject([
            { from_party_id: giver, to_party_id: worker },
          ]);
        }
      }),
  );
});
