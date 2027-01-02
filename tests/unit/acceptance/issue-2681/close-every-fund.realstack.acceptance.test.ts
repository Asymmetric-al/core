import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { filesFrom, undoing } from "../issue-3702/books-files";
import { postingKit } from "./donor-giving-posting-harness";
import {
  readInteger,
  readRow,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  begin,
  begun,
  blockedBy,
  claim,
  configRead,
  giftOf,
  guestContact,
  inTx,
  outcomeOf,
  paymentIntent,
  pidOf,
  removeTwoTenants,
  report,
  rest2aWorld,
  role,
  signedInStep,
  staff,
  storeEvent,
  verifiedActor,
  work,
  worker,
} from "./wp8a-rest2a-harness";
import type { Hosts, Side, Staff } from "./wp8a-rest2a-harness";

const MIGRATION = "20270319030000_al696_close_every_fund.sql";
const KINDS = ["missionary", "project", "campaign", "other"] as const;
const EVERY_KIND = ["organization", ...KINDS] as const;

type Kind = (typeof EVERY_KIND)[number];

const CLOSE_SQL = "SELECT public.close_organization_fund($1,$2,$3) AS r";

const PUBLISH_SQL =
  "SELECT private.check_publish_worker_safety($1, '{}'::uuid[], $2::uuid[], 'link_only') AS r";

const TARGET_NOT_FOUND = {
  ok: false,
  code: "22023",
  message: "target_not_found",
};

const STORED_NAME = "Support of Miriam Hartwell";

const migrationSql = (file: string) =>
  readFileSync(path.resolve("supabase/migrations", file), "utf-8");

const insideTransaction = (file: string) =>
  migrationSql(file)
    .replace(/^BEGIN;$/m, "")
    .replace(/^COMMIT;$/m, "");

const REPLACED = [
  [
    "tenant_guard.close_organization_fund",
    "20261203010100_wp8d_1_org_funds_commands_and_checkout.sql",
  ],
  [
    "tenant_guard.adopt_recurring_invoice_case",
    "20270268160800_al3338_quarantined_recurring_cohorts.sql",
  ],
  [
    "private.check_publish_worker_safety",
    "20261203020000_wp8d_2_web_studio_fund_rules.sql",
  ],
  [
    "public.web_studio_fund_subject",
    "20261203020000_wp8d_2_web_studio_fund_rules.sql",
  ],
  [
    "private.unavailable_site_funds",
    "20270311070000_al3339_live_page_fund_availability.sql",
  ],
] as const;

function bodyInFile(file: string, name: string) {
  const sql = migrationSql(file);
  const from = sql.indexOf(`FUNCTION ${name}(`);
  const start = sql.indexOf("$$", from) + 2;

  expect(from, name).toBeGreaterThan(-1);

  return sql.slice(start, sql.indexOf("$$", start));
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("closing every kind of fund (AL-696)", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const kit = postingKit(db);

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const world = async () => {
    const seeded = await rest2aWorld(db);
    await db.query(
      "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
      [seeded.A.entity],
    );

    return {
      ...seeded,
      admin: await staff(db, seeded.A, "admin"),
      finance: await staff(db, seeded.A, "finance"),
      adminB: await staff(db, seeded.B, "admin"),
    };
  };

  const newFund = async (
    side: Side,
    kind: Kind,
    options: { visibility?: "hidden"; level?: "standard" } = {},
  ) => {
    const missionary =
      kind === "missionary"
        ? await worker(db, side, options.level ?? "restricted")
        : null;

    await role(db, null);
    const id = randomUUID();
    await db.query(
      `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, public_note, fund_kind, missionary_id, public_visibility)
       VALUES ($1, $2, $3, $4, $4, $5, $6, $7)`,
      [
        id,
        side.tenant,
        side.entity,
        STORED_NAME,
        kind,
        missionary,
        options.visibility ?? "listed",
      ],
    );

    return id;
  };

  const close = (
    who: Staff,
    fund: string,
    reason: string | null = "The program ended",
    client = db,
  ) => asCaller(client, who, CLOSE_SQL, [who.tenant, fund, reason]);

  const isOpen = async (fund: string) => {
    await role(db, null);

    return readRow(
      (await db.query("SELECT is_active FROM public.funds WHERE id=$1", [fund]))
        .rows[0],
    ).is_active;
  };

  const subject = async (who: Staff, fund: string) => {
    const read = await asCaller(
      db,
      who,
      "SELECT id FROM public.web_studio_fund_subject($1,$2)",
      [who.tenant, fund],
    );

    expect(read.ok, read.message).toBe(true);

    return readRows(read.rows);
  };

  const beginGift = async (
    hosts: Hosts,
    fund: string,
    contact = guestContact(),
  ) => {
    const request = {
      host: hosts.site,
      key: randomUUID(),
      lines: [{ fund, amount: 5000 }],
      contact,
    };

    const gift = begun(await begin(db, request));

    return { gift, request };
  };

  describe("the close command", () => {
    it.each(EVERY_KIND)(
      "closes a %s fund once, records who and why, and says nothing that nobody recorded or that may name a worker",
      (kind) =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const fund = await newFund(A, kind);
          const answer = await close(admin, fund);

          expect(outcomeOf(answer)).toMatchObject({
            id: fund,
            fund_kind: kind,
            is_active: false,
            name: kind === "missionary" ? null : STORED_NAME,
            public_note: kind === "missionary" ? null : STORED_NAME,
            restriction_class: kind === "organization" ? "unrestricted" : null,
          });
          await expect(isOpen(fund)).resolves.toBe(false);

          const { rows } = await db.query(
            `SELECT user_id, details->>'reason' AS reason, details::text AS details,
                    (SELECT count(*)::int FROM public.crm_command_logs AS c
                      WHERE c.tenant_id = a.tenant_id AND c.resource_id = a.resource_id
                        AND c.action = 'contributions.organization_fund.close') AS commands
               FROM public.audit_logs AS a
              WHERE tenant_id=$1 AND resource_id=$2 AND action='organization_fund_closed'`,
            [A.tenant, fund],
          );

          expect(rows).toHaveLength(1);

          const row = readRow(rows[0]);
          expect(row).toMatchObject({
            user_id: admin.user,
            reason: "The program ended",
            commands: 1,
          });
          expect(row.details).not.toContain(STORED_NAME);

          await expect(close(admin, fund)).resolves.toMatchObject({
            ok: false,
            code: "23514",
            hint: "fund_already_closed",
            message: "This fund is already closed.",
          });
        }),
    );

    it("refuses the fee fund with a sentence, and leaves it open", () =>
      inTx(db, async () => {
        const { feeA, admin } = await world();

        await expect(close(admin, feeA)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          hint: "fund_not_closable",
          message: "Core uses this fund itself, so it cannot be closed.",
        });
        await expect(isOpen(feeA)).resolves.toBe(true);
      }));

    it.each(KINDS)(
      "refuses a %s fund to another organization, to staff without the capability, and without a reason",
      (kind) =>
        inTx(db, async () => {
          const { A, admin, finance, adminB } = await world();
          const fund = await newFund(A, kind);

          await expect(close(adminB, fund)).resolves.toMatchObject({
            ok: false,
            code: "P0002",
          });
          await expect(
            asCaller(db, adminB, CLOSE_SQL, [A.tenant, fund, "Not mine"]),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await expect(close(finance, fund)).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });

          for (const reason of [null, "", "  ", "no"]) {
            await expect(close(admin, fund, reason)).resolves.toMatchObject({
              ok: false,
              code: "22023",
            });
          }

          await expect(isOpen(fund)).resolves.toBe(true);
        }),
    );

    it.each(KINDS)(
      "still refuses to edit, show, pin or code a %s fund",
      (kind) =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const fund = await newFund(A, kind);

          for (const sql of [
            "SELECT public.update_organization_fund($1,$2,'New name',NULL,NULL,false) AS r",
            "SELECT public.set_organization_fund_visibility($1,$2,'hidden','Hide it') AS r",
            "SELECT public.pin_organization_fund($1,$2) AS r",
            "SELECT public.set_organization_fund_code($1,$2,'new-code') AS r",
          ]) {
            await expect(
              asCaller(db, admin, sql, [A.tenant, fund]),
              sql,
            ).resolves.toMatchObject({ ok: false, code: "23514" });
          }
        }),
    );

    it("lets one of two closes at the same time win, and tells the other that the fund is closed", async () => {
      const second = new Client({ connectionString: ADMIN_URL });
      await second.connect();
      await db.query("BEGIN");
      const { fx, A, admin } = await world();

      try {
        const fund = await newFund(A, "missionary");
        await db.query("COMMIT");

        await db.query("BEGIN");
        await second.query("BEGIN");
        const pid = await pidOf(second);
        expect((await close(admin, fund)).ok).toBe(true);

        const waiting = close(admin, fund, "Closed twice", second);
        const waited = await blockedBy(db, pid);
        await db.query("COMMIT");

        await expect(waiting).resolves.toMatchObject({
          ok: false,
          code: "23514",
          hint: "fund_already_closed",
        });
        expect(waited).toBe(true);
      } finally {
        await db.query("ROLLBACK");
        await second.end();
        await removeTwoTenants(db, fx);
      }
    }, 30_000);
  });

  describe("a new gift", () => {
    it.each(KINDS)("cannot name a closed %s fund on any path", (kind) =>
      inTx(db, async () => {
        const { A, hostsA, admin } = await world();
        const fund = await newFund(A, kind);
        const before = await beginGift(hostsA, fund);

        await expect(
          configRead(db, hostsA.site, [{ fund }]),
        ).resolves.toHaveLength(1);
        expect((await close(admin, fund)).ok).toBe(true);

        await expect(configRead(db, hostsA.site, [{ fund }])).resolves.toEqual(
          [],
        );

        const gift = {
          host: hostsA.site,
          lines: [{ fund, amount: 5000 }],
          contact: null,
          actor: verifiedActor(),
        };

        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [gift.actor.user_id, gift.actor.email],
        );

        await expect(
          begin(db, { ...gift, contact: undefined, actor: null }),
        ).resolves.toMatchObject(TARGET_NOT_FOUND);

        for (const step of ["check", "begin"]) {
          await expect(
            signedInStep(db, gift, step, { provider: {} }),
            step,
          ).resolves.toMatchObject(TARGET_NOT_FOUND);
        }

        expect(begun(await begin(db, before.request))).toMatchObject({
          outcome: "replayed",
          donation_id: before.gift.donation_id,
        });
      }),
    );

    it("to the worker goes on when the worker's fund closes", () =>
      inTx(db, async () => {
        const { A, hostsA, admin } = await world();
        const fund = await newFund(A, "missionary");
        expect((await close(admin, fund)).ok).toBe(true);
        await role(db, null);

        const missionary = readText(
          readRow(
            (
              await db.query(
                "SELECT missionary_id FROM public.funds WHERE id=$1",
                [fund],
              )
            ).rows[0],
          ).missionary_id,
        );

        await expect(
          configRead(db, hostsA.site, [{ missionary }]),
        ).resolves.toHaveLength(1);
        begun(
          await begin(db, {
            host: hostsA.site,
            lines: [{ missionary, amount: 2500 }],
          }),
        );
      }));
  });

  it.each(KINDS)(
    "a gift begun before a %s fund closed still posts with its receipt facts, and can be refunded and corrected, but no gift moves to the fund",
    (kind) =>
      inTx(db, async () => {
        const { A, hostsA, admin } = await world();
        const fund = await newFund(A, kind, { level: "standard" });
        const giver = await kit.giver(A);

        const { gift } = await beginGift(hostsA, fund, {
          email: giver.email,
          first_name: "Ada",
          last_name: giver.last,
        });

        expect((await close(admin, fund)).ok).toBe(true);

        const pi = paymentIntent();
        const claimed = await claim(db, gift.operation_id);
        await report(db, gift.operation_id, readInteger(claimed.attempt), {
          result: "succeeded",
          provider_object_id: pi,
        });

        const paid = await storeEvent(db, A, {
          pi,
          amount: 5000,
          metadata: {
            asym_operation: gift.operation_id,
            asym_intake: gift.donation_id,
          },
        });

        expect((await work(db, paid.id)).outcome).toBe("applied");

        const stage = {
          side: A,
          who: admin,
          giver,
          pi,
          donation: gift.donation_id,
          stageId: readStagedGift(await giftOf(db, gift.donation_id)).id,
        };

        const posted = await kit.approve(stage);

        const facts = await db.query(
          `SELECT f.lines_snapshot, l.id AS line, l.fund_id
             FROM public.gift_receipt_facts AS f
             JOIN public.posted_gift_lines AS l
               ON l.tenant_id = f.tenant_id AND l.posted_gift_id = f.posted_gift_id
            WHERE f.tenant_id = $1 AND f.posted_gift_id = $2`,
          [A.tenant, posted.posted_gift_id],
        );

        expect(facts.rows).toHaveLength(1);

        const fact = readRow(facts.rows[0]);
        expect(fact.fund_id).toBe(fund);
        expect(JSON.stringify(fact.lines_snapshot)).not.toContain(
          "restriction_class",
        );

        expect(JSON.stringify(fact.lines_snapshot).includes(STORED_NAME)).toBe(
          kind !== "missionary",
        );

        const refunded = await kit.event(stage, "refund", "succeeded", 1000);
        expect(refunded.reduced).toMatchObject({ outcome: "applied" });

        await kit.directCorrections(admin);

        const closedOther = await newFund(A, "project");
        expect((await close(admin, closedOther)).ok).toBe(true);

        const intoClosed = await asCaller(
          db,
          admin,
          "SELECT public.correct_posted_gift($1,$2,$3,'fund_correction',$4,'Back to the closed fund',true) AS r",
          [
            posted.posted_gift_id,
            await kit.revision(A.tenant, posted.posted_gift_id),
            randomUUID(),
            { lineId: fact.line, fundId: closedOther },
          ],
        );

        expect(intoClosed.ok).toBe(false);

        await kit.correct(admin, posted.posted_gift_id, "fund_correction", {
          lineId: readText(fact.line),
          fundId: A.fund,
        });
      }),
  );

  describe("in Web Studio", () => {
    it.each(KINDS)(
      "a closed %s fund cannot be bound or published, while one that is only hidden can, as before",
      (kind) =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const fund = await newFund(A, kind, { visibility: "hidden" });

          const publish = async () => {
            await role(db, null);
            await db.query("SAVEPOINT publish");

            try {
              await db.query(PUBLISH_SQL, [A.tenant, [fund]]);

              return "published";
            } catch (error) {
              await db.query("ROLLBACK TO SAVEPOINT publish");

              return readRow(error);
            }
          };

          await expect(subject(admin, fund)).resolves.toEqual([{ id: fund }]);
          await expect(publish()).resolves.toBe("published");

          expect((await close(admin, fund)).ok).toBe(true);
          await expect(subject(admin, fund)).resolves.toEqual([]);
          await expect(publish()).resolves.toMatchObject({
            code: "42501",
            hint: "fund_closed_or_hidden",
            detail: `fund_id=${fund}`,
          });
        }),
    );

    it("a publish that names the fund first makes the close wait until it commits", async () => {
      const second = new Client({ connectionString: ADMIN_URL });
      await second.connect();
      await db.query("BEGIN");
      const { fx, A, admin } = await world();

      try {
        const fund = await newFund(A, "project");
        await db.query("COMMIT");

        await db.query("BEGIN");
        await db.query(PUBLISH_SQL, [A.tenant, [fund]]);
        await second.query("BEGIN");
        const pid = await pidOf(second);
        const waiting = close(admin, fund, "The project ended", second);
        const waited = await blockedBy(db, pid);
        await db.query("COMMIT");

        await expect(waiting).resolves.toMatchObject({ ok: true });
        expect(waited).toBe(true);
      } finally {
        await db.query("ROLLBACK");
        await second.end();
        await removeTwoTenants(db, fx);
      }
    }, 30_000);
  });

  describe("the migration", () => {
    const state = async () => {
      const functions = await db.query(
        `SELECT p.oid::regprocedure::text AS name, p.prosrc, p.proacl::text AS grants,
                p.proowner::regrole::text AS owner, p.prosecdef, p.provolatile, p.proconfig
           FROM pg_catalog.pg_proc AS p
           JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
          WHERE n.nspname || '.' || p.proname = ANY ($1)
          ORDER BY 1`,
        [REPLACED.map(([name]) => name)],
      );

      const trigger = await db.query(
        `SELECT pg_catalog.pg_get_triggerdef(oid) AS text, tgenabled FROM pg_catalog.pg_trigger
          WHERE tgrelid = 'public.funds'::regclass AND tgname = 'require_settled_fund_commitments'`,
      );

      return { functions: readRows(functions.rows), trigger: trigger.rows };
    };

    it("rolls back to the exact earlier texts with the same owners and grants, and runs again", () =>
      inTx(db, async () => {
        const current = await state();
        const later = filesFrom("20270358101000_al3702_fee_fund.sql");

        for (const file of undoing(later)) {
          await db.query(insideTransaction(file));
        }

        const forward = await state();
        expect(forward.functions).toHaveLength(REPLACED.length);

        await db.query(insideTransaction(`rollback_${MIGRATION}`));
        const back = await state();

        for (const [name, file] of REPLACED) {
          const restored = back.functions.find((row) =>
            readText(row.name).startsWith(`${name.replace("public.", "")}(`),
          );

          expect(restored?.prosrc, name).toBe(bodyInFile(file, name));
        }

        const withoutBody = (rows: typeof back.functions) =>
          rows.map((row) => ({ ...row, prosrc: "" }));

        expect(withoutBody(back.functions)).toEqual(
          withoutBody(forward.functions),
        );
        expect(JSON.stringify(back.trigger)).toContain(
          "old.fund_kind = 'organization'",
        );

        await db.query(insideTransaction(MIGRATION));
        await expect(state()).resolves.toEqual(forward);
        await db.query(insideTransaction(MIGRATION));
        await expect(state()).resolves.toEqual(forward);

        for (const file of later) {
          await db.query(insideTransaction(file));
        }

        await expect(state()).resolves.toEqual(current);
      }));

    it("stops while a fund is being changed, having changed nothing", async () => {
      const holder = new Client({ connectionString: ADMIN_URL });
      const runner = new Client({ connectionString: ADMIN_URL });
      await Promise.all([holder.connect(), runner.connect()]);

      try {
        await holder.query("BEGIN");
        await holder.query("LOCK TABLE public.funds IN ROW EXCLUSIVE MODE");

        await expect(
          runner.query(migrationSql(MIGRATION)),
        ).rejects.toMatchObject({
          code: "55P03",
          message: "al696_close_every_fund_busy",
        });
      } finally {
        await runner.query("ROLLBACK");
        await holder.query("ROLLBACK");
        await Promise.all([runner.end(), holder.end()]);
      }
    }, 60_000);
  });
});
