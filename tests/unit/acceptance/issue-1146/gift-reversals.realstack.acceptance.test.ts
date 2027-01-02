import { randomUUID } from "node:crypto";

import { Client } from "pg";
import type { QueryResult } from "pg";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  test,
} from "vitest";

import { addFund } from "../issue-1055/fund-mapping-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { adding, missionary } from "../issue-1133/people-harness";
import {
  balanceOf,
  firstLine,
  forgetStarts,
  ground,
  importGifts,
  instant,
  kitOf,
  linesOf,
  organization,
  postGift,
  runWorker,
  startsByScope,
  stateOf,
  withSessions,
  writeStart,
} from "../issue-1144/cutover-gifts-harness";
import type { Organization } from "../issue-1144/cutover-gifts-harness";
import {
  assignmentFor,
  committed,
  setting,
  source,
} from "../issue-1144/support-sources-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import type { Giver, Stage } from "../issue-2681/donor-giving-posting-harness";
import {
  readBoolean,
  readRow,
  readRowId,
  readRows,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  blockedBy,
  claim,
  inTx,
  outcomeOf,
  pidOf,
  role,
  staff,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Line } from "../issue-2681/wp8a-rest2a-harness";
import { givingKit } from "../issue-3702/openings-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

const line = (occurredOn: string, kind: string, amountMinor: string) => ({
  occurredOn,
  kind,
  amountMinor,
  supporter: null,
});

const shown = (amountMinor: string, activity: ReturnType<typeof line>[]) => ({
  answer: {
    accounts: [{ balance: { amountMinor, pendingCount: "0" }, activity }],
  },
});

describe.skipIf(!ADMIN_URL)("AL-1146 gift reversals in a live balance", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  let today = "2026-03-02";
  const kit = postingKit(db, () => Date.parse(`${today}T12:00:00Z`) / 1000);

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  async function flush() {
    await role(db, null);
    await db.query(
      "SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED",
    );
  }

  async function setup() {
    today = "2026-03-02";
    const { A, admin } = await kit.world();
    const finance = await staff(db, A, "finance");
    await role(db, null);
    await db.query(
      `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
       VALUES ($1,$2,'legal_entity',$3)`,
      [A.tenant, finance.assignment, A.entity],
    );
    const org = { ...A, finance };
    const { service } = fieldAccountsFor(db, finance);

    const workerOn = async (assignment: string) => {
      const person = await missionary(db, org);
      await expect(
        service.saveSupportPerson(adding(assignment, person.worker)),
      ).resolves.toMatchObject({ access: "given" });

      return person;
    };

    const x = await assignmentFor(db, org, "Field work");
    const y = await assignmentFor(db, org, "Clean water", false);
    const viewer = await workerOn(x);
    const fund = await addFund(db, A, "Field projects");

    for (const [assignment, targets] of [
      [x, [source("missionary", viewer.worker), source("fund", fund)]],
      [y, [source("fund", A.fund)]],
    ] as const) {
      await expect(
        service.setSupportSources(setting(A.entity, assignment, [...targets])),
      ).resolves.toMatchObject({ outcome: "applied" });
    }

    await expect(
      service.savePublication({
        legalEntityId: A.entity,
        commandId: randomUUID(),
        profile: "balance_and_activity",
        expectedVersion: 0,
      }),
    ).resolves.toMatchObject({ outcome: "applied" });
    await kit.directCorrections(admin);
    await flush();
    await db.query(`CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
      p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
      OUT started_at timestamptz, OUT cutover_zone text)
      RETURNS record LANGUAGE sql STABLE SET search_path='' AS $$
      SELECT '2026-03-01'::timestamptz, 'UTC'::text $$`);

    const give = async (lines: Line[]) => {
      const staged = await kit.stage(A, admin, { lines });
      const gift = (await kit.approve(staged)).posted_gift_id;
      await flush();

      return { staged, gift };
    };

    const tell = async (
      staged: Stage,
      about: "refund" | "dispute",
      says: string,
      cents: number,
      id?: string,
      currency?: string,
    ) => {
      const told = await kit.event(staged, about, says, cents, id, currency);
      await flush();

      return told.id;
    };

    const correct = async (
      gift: string,
      action: string,
      proposal: Parameters<typeof kit.correct>[3],
    ) => {
      await kit.correct(admin, gift, action, proposal);
      await flush();
    };

    const own = async (who = viewer) => {
      const read = await fieldAccountsFor(
        db,
        who,
      ).service.listOwnSupportAccounts();

      await role(db, null);

      return read;
    };

    return { A, admin, x, y, viewer, workerOn, fund, give, tell, correct, own };
  }

  async function booked(gift: string) {
    const { rows } = await db.query(
      `SELECT o.kind, s.label AS account, sum(e.amount_minor)::int AS cents
         FROM private.field_account_occurrences AS o
         JOIN private.field_account_entries AS e ON e.occurrence_id=o.id AND e.side='account'
         JOIN private.field_accounts AS a ON a.id=e.field_account_id
         JOIN private.field_support_assignments AS s ON s.id=a.support_assignment_id
        WHERE o.posted_gift_id=$1
        GROUP BY o.id, s.label ORDER BY o.recorded_at, s.label`,
      [gift],
    );

    return readRows(rows).map(({ kind, account, cents }) => [
      kind,
      account,
      cents,
    ]);
  }

  async function asPosted(gift: string) {
    const { rows } = await db.query(
      `SELECT to_jsonb(g) AS gift,
              (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_number)
                 FROM public.posted_gift_lines AS l WHERE l.posted_gift_id=g.id) AS lines
         FROM public.posted_gifts AS g WHERE g.id=$1`,
      [gift],
    );

    return readRow(rows[0]);
  }

  async function retry(gift: string) {
    await db.query("SELECT set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");

    const { rows } = await db.query(
      "SELECT public.settle_due_field_account_gift($1) AS result",
      [gift],
    );

    await flush();

    return readRow(rows[0]).result;
  }

  it("shows each refund and dispute once, on the day it happened, beside the gift it leaves as it was", () =>
    inTx(db, async () => {
      const { y, viewer, workerOn, give, tell, own } = await setup();
      const colleague = await workerOn(y);

      const { staged, gift } = await give([
        { amount: 10_050, missionary: viewer.worker },
      ]);

      const original = await asPosted(gift);

      const refund = {
        about: "refund",
        id: `re_${randomUUID().replaceAll("-", "")}`,
        cents: 3015,
      } as const;

      const dispute = {
        about: "dispute",
        id: `dp_${randomUUID().replaceAll("-", "")}`,
        cents: 5020,
      } as const;

      const activity = [line("2026-03-02", "gift", "10050")];

      for (const [
        day,
        { about, id, cents },
        says,
        amountMinor,
        kind,
        change,
      ] of [
        ["2026-03-03", refund, "pending", "10050"],
        ["2026-03-04", refund, "succeeded", "7035", "gift_reversal", "-3015"],
        ["2026-03-05", refund, "succeeded", "7035"],
        ["2026-03-06", dispute, "needs_response", "7035"],
        ["2026-03-07", dispute, "lost", "2015", "gift_reversal", "-5020"],
        ["2026-03-08", dispute, "lost", "2015"],
        ["2026-03-09", refund, "failed", "5030", "gift_reinstated", "3015"],
        ["2026-03-10", refund, "failed", "5030"],
        ["2026-03-11", refund, "succeeded", "5030"],
        ["2026-03-12", dispute, "won", "10050", "gift_reinstated", "5020"],
        ["2026-03-13", dispute, "won", "10050"],
      ] as const) {
        today = day;
        await tell(staged, about, says, cents, id);

        if (kind) {
          activity.unshift(line(day, kind, change));
        }

        await expect(own(), `${day}: ${about} ${says}`).resolves.toMatchObject(
          shown(amountMinor, activity),
        );
      }

      await expect(asPosted(gift)).resolves.toEqual(original);
      await expect(own(colleague)).resolves.toMatchObject(shown("0", []));
    }));

  it("counts what was taken back before a gift was posted, each on its own day, as soon as it is posted", () =>
    inTx(db, async () => {
      const { A, admin, viewer, tell, own } = await setup();

      const staged = await kit.stage(A, admin, {
        lines: [{ amount: 10_050, missionary: viewer.worker }],
      });

      today = "2026-03-03";
      const refund = await tell(staged, "refund", "succeeded", 3015);
      today = "2026-03-04";
      await tell(staged, "dispute", "lost", 2020);
      await expect(own()).resolves.toMatchObject(shown("0", []));

      const { rows } = await db.query(
        "SELECT id FROM public.staged_gift_holds WHERE staged_gift_id=$1 AND resolved_at IS NULL",
        [staged.stageId],
      );

      outcomeOf(
        await asCaller(
          db,
          admin,
          "SELECT public.resolve_gift_hold($1,$2,$3) r",
          [A.tenant, readRowId(rows[0]), "Reviewed the lost dispute"],
        ),
      );
      today = "2026-03-05";
      await kit.approve(staged);
      await flush();

      const activity = [
        line("2026-03-03", "gift_reversal", "-3015"),
        line("2026-03-04", "gift_reversal", "-2020"),
        line("2026-03-02", "gift", "10050"),
      ];

      await expect(own()).resolves.toMatchObject(shown("5015", activity));
      today = "2026-03-06";
      await tell(staged, "refund", "failed", 3015, refund);
      await expect(own()).resolves.toMatchObject(
        shown("8030", [
          line("2026-03-06", "gift_reinstated", "3015"),
          ...activity,
        ]),
      );
    }));

  it("takes back only what a gift still has when its dispute is larger", () =>
    inTx(db, async () => {
      const { A, y, give, tell } = await setup();
      const other = await give([{ amount: 5005, fund: A.fund }]);
      const { staged, gift } = await give([{ amount: 1003, fund: A.fund }]);
      await tell(staged, "refund", "succeeded", 601);
      const dispute = await tell(staged, "dispute", "lost", 1003);

      const taken = [
        ["gift", "Clean water", 1003],
        ["gift_reversal", "Clean water", -601],
        ["gift_reversal", "Clean water", -402],
      ];

      await expect(booked(gift)).resolves.toEqual(taken);
      await expect(balanceOf(db, y)).resolves.toEqual({
        cents: 5005,
        pending: 0,
      });
      await tell(staged, "dispute", "won", 1003, dispute);
      await expect(booked(gift)).resolves.toEqual([
        ...taken,
        ["gift_reinstated", "Clean water", 402],
      ]);

      await tell(other.staged, "refund", "succeeded", 5005);
      await tell(other.staged, "dispute", "lost", 5005);
      await expect(booked(other.gift)).resolves.toEqual([
        ["gift", "Clean water", 5005],
        ["gift_reversal", "Clean water", -5005],
      ]);
      await expect(balanceOf(db, y)).resolves.toEqual({
        cents: 402,
        pending: 0,
      });
    }));

  it("gives a failed refund back to the account that has the gift by then", () =>
    inTx(db, async () => {
      const { A, x, y, viewer, give, tell, correct } = await setup();

      const { staged, gift } = await give([
        { amount: 10_050, missionary: viewer.worker },
      ]);

      const refund = await tell(staged, "refund", "succeeded", 3015);
      await correct(gift, "fund_correction", {
        lineId: await firstLine(db, gift),
        fundId: A.fund,
      });
      await tell(staged, "refund", "failed", 3015, refund);
      await expect(booked(gift)).resolves.toEqual([
        ["gift", "Field work", 10_050],
        ["gift_reversal", "Field work", -3015],
        ["gift_moved", "Clean water", 7035],
        ["gift_moved", "Field work", -7035],
        ["gift_reinstated", "Clean water", 3015],
      ]);
      await expect(balanceOf(db, x)).resolves.toEqual({ cents: 0, pending: 0 });
      await expect(balanceOf(db, y)).resolves.toEqual({
        cents: 10_050,
        pending: 0,
      });
    }));

  it("voids an imported gift for what a correction left, in the account that it moved to", () =>
    inTx(db, async () => {
      const { A, admin, x, y, viewer, fund, correct } = await setup();

      const [gift = ""] = await importGifts(
        db,
        A,
        admin,
        { fund: A.fund, worker: viewer.worker },
        ["2026-03-02"],
      );

      await flush();
      const original = await asPosted(gift);
      await correct(gift, "amount_correction", { amountCents: 1990 });
      await correct(gift, "fund_correction", {
        lineId: await firstLine(db, gift),
        fundId: fund,
      });
      await correct(gift, "imported_void", {});
      await expect(booked(gift)).resolves.toEqual([
        ["gift", "Clean water", 2500],
        ["gift_correction", "Clean water", -510],
        ["gift_moved", "Clean water", -1990],
        ["gift_moved", "Field work", 1990],
        ["gift_reversal", "Field work", -1990],
      ]);
      await expect(asPosted(gift)).resolves.toEqual(original);

      for (const account of [x, y]) {
        await expect(balanceOf(db, account)).resolves.toEqual({
          cents: 0,
          pending: 0,
        });
      }
    }));

  it("takes a refund that staff ask for on one line from that line's account alone", () =>
    inTx(db, async () => {
      const { A, admin, x, y, viewer, give } = await setup();

      const { staged, gift } = await give([
        { amount: 6010, missionary: viewer.worker },
        { amount: 4005, fund: A.fund },
      ]);

      const [, second = ""] = await linesOf(db, gift);
      await db.query(
        "INSERT INTO private.staff_refund_activation(tenant_id) VALUES($1)",
        [A.tenant],
      );

      const operation = readRowId(
        outcomeOf(
          await asCaller(
            db,
            admin,
            "SELECT public.request_gift_refund($1,1515,$2,$3,$4,true) r",
            [
              gift,
              JSON.stringify({ [second]: 1515 }),
              randomUUID(),
              "Asked by the donor",
            ],
          ),
        ),
      );

      await claim(db, operation, 900);
      await flush();
      await expect(balanceOf(db, y)).resolves.toEqual({
        cents: 4005,
        pending: 0,
      });

      const event = await storeEvent(db, A, {
        type: "refund.updated",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: "refund",
              id: `re_${randomUUID().replaceAll("-", "")}`,
              status: "succeeded",
              amount: 1515,
              currency: "usd",
              livemode: false,
              payment_intent: staged.pi,
              metadata: {
                asym_operation: operation,
                asym_intake: staged.donation,
              },
            },
          },
        }),
      });

      await givingKit(db).workedOff("refund", event.id);
      await flush();
      await expect(booked(gift)).resolves.toEqual([
        ["gift", "Clean water", 4005],
        ["gift", "Field work", 6010],
        ["gift_reversal", "Clean water", -1515],
      ]);
      await expect(balanceOf(db, x)).resolves.toEqual({
        cents: 6010,
        pending: 0,
      });
      await expect(balanceOf(db, y)).resolves.toEqual({
        cents: 2490,
        pending: 0,
      });
    }));

  it.each([
    ["a refund that has not left yet", "refund", "pending", "usd"],
    ["a refund that failed first", "refund", "failed", "usd"],
    ["a refund that was called off", "refund", "canceled", "usd"],
    ["a refund in another currency", "refund", "succeeded", "eur"],
    ["an inquiry", "dispute", "warning_needs_response", "usd"],
    ["an inquiry that was closed", "dispute", "warning_closed", "usd"],
    ["an open dispute", "dispute", "needs_response", "usd"],
    ["a dispute that was won at once", "dispute", "won", "usd"],
  ] as const)("books nothing for %s", (_case, about, says, currency) =>
    inTx(db, async () => {
      const { A, y, give, tell } = await setup();
      const { staged, gift } = await give([{ amount: 10_050, fund: A.fund }]);
      await tell(staged, about, says, 4015, undefined, currency);
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: [],
        counted: [{ kind: "gift", cents: 10_050 }],
      });
      await expect(balanceOf(db, y)).resolves.toEqual({
        cents: 10_050,
        pending: 0,
      });
    }),
  );

  it("books nothing more when a known refund or dispute comes back with another amount", () =>
    inTx(db, async () => {
      const { A, y, give, tell } = await setup();
      const { staged, gift } = await give([{ amount: 10_050, fund: A.fund }]);
      const refund = await tell(staged, "refund", "succeeded", 3015);
      await tell(staged, "refund", "succeeded", 4015, refund);
      const dispute = await tell(staged, "dispute", "lost", 5020);
      await tell(staged, "dispute", "lost", 6020, dispute);
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: [],
        counted: [
          { kind: "gift", cents: 10_050 },
          { kind: "gift_reversal", cents: -3015 },
          { kind: "gift_reversal", cents: -5020 },
        ],
      });
      await expect(balanceOf(db, y)).resolves.toEqual({
        cents: 2015,
        pending: 0,
      });
    }));

  const WAITING: {
    other: string;
    paid: string;
    hold?: (fund: string) => Promise<() => Promise<QueryResult>>;
    later: { cents: number; pending: number };
  }[] = [
    {
      other: "waits while a link of one of its funds changes",
      paid: "2026-03-02",
      hold: async (fund: string) => {
        const linking = new Client({ connectionString: ADMIN_URL });
        await linking.connect();
        onTestFinished(() => linking.end());
        await linking.query("BEGIN");
        await linking.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('field_support_source:' || $1,0))",
          [fund],
        );

        return () => linking.query("COMMIT");
      },
      later: { cents: 11_040, pending: 0 },
    },
    {
      other: "could not be booked",
      paid: "2026-03-02",
      hold: async () => {
        await db.query(
          "ALTER TABLE private.field_account_entries ADD CONSTRAINT refuse_other CHECK(abs(amount_minor)<>5005) NOT VALID",
        );

        return () =>
          db.query(
            "ALTER TABLE private.field_account_entries DROP CONSTRAINT refuse_other",
          );
      },
      later: { cents: 11_040, pending: 0 },
    },
    {
      other: "was paid before the start and needs an opening",
      paid: "2026-02-28",
      later: { cents: 6035, pending: 1 },
    },
  ];

  it.each(WAITING)(
    "reverses a gift at once although another gift on the account $other",
    ({ paid, hold, later }) =>
      inTx(db, async () => {
        const { A, x, viewer, give, tell } = await setup();
        const unlinked = await addFund(db, A, "Not linked yet");

        const { staged, gift } = await give([
          { amount: 10_050, missionary: viewer.worker },
        ]);

        const release = await hold?.(unlinked);
        today = paid;

        const other = await give([
          { amount: 5005, missionary: viewer.worker },
          { amount: 705, fund: unlinked },
        ]);

        await expect(balanceOf(db, x)).resolves.toEqual({
          cents: 10_050,
          pending: 1,
        });
        today = "2026-03-03";
        await tell(staged, "refund", "succeeded", 4015);
        await expect(stateOf(db, gift)).resolves.toEqual({
          waiting: [],
          counted: [
            { kind: "gift", cents: 10_050 },
            { kind: "gift_reversal", cents: -4015 },
          ],
        });
        await expect(balanceOf(db, x)).resolves.toEqual({
          cents: 6035,
          pending: 1,
        });
        await release?.();
        await db.query(
          "UPDATE private.field_account_gift_work SET next_attempt=clock_timestamp() WHERE posted_gift_id=$1",
          [other.gift],
        );
        await retry(other.gift);
        await expect(balanceOf(db, x)).resolves.toEqual(later);
      }),
  );
});

describe.skipIf(!ADMIN_URL)("AL-1146 gift reversals in two sessions", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  let org: Organization;
  let restoreStarts: () => Promise<void>;

  beforeAll(async () => {
    await db.connect();
    restoreStarts = await startsByScope(db);
    org = await organization(db);
    await writeStart(db, org.A, await instant(db));
  });

  afterAll(async () => {
    await forgetStarts(db);
    await restoreStarts();
    await org.remove();
    await db.end();
  });

  async function giverWithOtherMonthTotals(first: Giver): Promise<Giver> {
    const other = await kitOf(db).giver(org.A);

    const { rows } = await db.query(
      "SELECT private.giving_month_shard($1)=private.giving_month_shard($2) AS shared",
      [first.id, other.id],
    );

    return readBoolean(readRow(rows[0]).shared)
      ? await giverWithOtherMonthTotals(first)
      : other;
  }

  it("never waits for another donor's gift that is still being posted to the account", async () => {
    const { fromFund, y } = await ground(db, org);

    const { staged } = await postGift(db, org.A, org.admin, [
      { amount: 10_050, fund: fromFund },
    ]);

    const giver = await giverWithOtherMonthTotals(staged.giver);

    const next = await committed(db, () =>
      kitOf(db).stage(org.A, org.admin, {
        lines: [{ amount: 5005, fund: fromFund }],
        giver,
      }),
    );

    await withSessions(async (posting, returning) => {
      await posting.query("BEGIN");
      await kitOf(posting).approve(next);
      await posting.query("SET CONSTRAINTS ALL IMMEDIATE");
      await committed(returning, async () => {
        await returning.query("SET LOCAL lock_timeout='5s'");
        await kitOf(returning).event(staged, "refund", "succeeded", 4015);
      });
      await expect(balanceOf(db, y)).resolves.toEqual({
        cents: 6035,
        pending: 0,
      });
      await posting.query("COMMIT");
    });
    await expect(balanceOf(db, y)).resolves.toEqual({
      cents: 11_040,
      pending: 0,
    });
  });

  it("books a refund once when two sessions hear of it together", async () => {
    const { fromFund, y } = await ground(db, org);

    const { staged, gift } = await postGift(db, org.A, org.admin, [
      { amount: 10_050, fund: fromFund },
    ]);

    const refund = `re_${randomUUID().replaceAll("-", "")}`;

    const hear = (session: Client) =>
      kitOf(session).event(staged, "refund", "succeeded", 4015, refund);

    await withSessions(async (first, second) => {
      await first.query("BEGIN");
      await hear(first);
      const pid = await pidOf(second);
      const again = committed(second, () => hear(second));
      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await first.query("COMMIT");
      await again;
    });
    await expect(stateOf(db, gift)).resolves.toEqual({
      waiting: [],
      counted: [
        { kind: "gift", cents: 10_050 },
        { kind: "gift_reversal", cents: -4015 },
      ],
    });
    await expect(balanceOf(db, y)).resolves.toEqual({
      cents: 6035,
      pending: 0,
    });
  });

  it("shows a refund as pending while its fund's link changes, then books it once", async () => {
    const { fromFund, y } = await ground(db, org);

    const { staged, gift } = await postGift(db, org.A, org.admin, [
      { amount: 10_050, fund: fromFund },
    ]);

    await withSessions(async (linking, giving) => {
      await linking.query("BEGIN");
      await linking.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('field_support_source:' || $1,0))",
        [fromFund],
      );
      await committed(giving, () =>
        kitOf(giving).event(staged, "refund", "succeeded", 4015),
      );
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: ["link_busy"],
        counted: [{ kind: "gift", cents: 10_050 }],
      });
      await expect(balanceOf(db, y)).resolves.toEqual({
        cents: 10_050,
        pending: 1,
      });
      await linking.query("COMMIT");
    });
    await expect(runWorker(db, gift)).resolves.toEqual({ outcome: "settled" });
    await expect(runWorker(db, gift)).resolves.toBeNull();
    await expect(stateOf(db, gift)).resolves.toEqual({
      waiting: [],
      counted: [
        { kind: "gift", cents: 10_050 },
        { kind: "gift_reversal", cents: -4015 },
      ],
    });
    await expect(balanceOf(db, y)).resolves.toEqual({
      cents: 6035,
      pending: 0,
    });
  });
});
