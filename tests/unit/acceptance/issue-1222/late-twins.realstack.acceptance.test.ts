import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { expect, test } from "vitest";
import { copyOfDatabase } from "../shared/database-copy";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { source } from "../issue-1144/support-sources-harness";
import { openAccount } from "../issue-1140/occurrences-harness";
import {
  change,
  cyclesFor,
  flush,
  settleAgain,
} from "../issue-1148/support-cycle-harness";
import {
  link,
  posted,
  scope,
  serviceFor,
  shadowOrg,
} from "../issue-1219/opening-shadow-harness";
import type { ShadowOrg } from "../issue-1219/opening-shadow-harness";
import { reviewed, sampleSchedules } from "../issue-1221/start-harness";
import { readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, inTx, role } from "../issue-2681/wp8a-rest2a-harness";

async function transfer(
  db: Client,
  org: ShadowOrg,
  gift: string,
  line: string,
  from: string,
  to: string,
  amount: number,
  day: string,
  revision = 1,
) {
  await role(db, null);
  await db.query(
    `WITH move AS (
        INSERT INTO public.posted_gift_successors (tenant_id,posted_gift_id,revision,command_id,command_digest,action,posted_gift_line_id,previous_fund_id,fund_id,reason,actor_user_id,actor_assignment_id,created_at)
        VALUES ($1,$2,$8,gen_random_uuid(),decode(repeat('01',32),'hex'),'fund_correction',$3,$4,$5,'Changed designation',$6,$7,$9) RETURNING *)
        INSERT INTO public.posted_gift_entries (tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key,created_at,effective_at)
        SELECT m.tenant_id,m.posted_gift_id,m.posted_gift_line_id,$10,'usd','correction_delta',e.amount,m.id::text||e.suffix,m.created_at,m.created_at FROM move m CROSS JOIN (VALUES (-$11::int,':from'),($11::int,':to')) e(amount,suffix)`,
    [
      org.tenant,
      gift,
      line,
      from,
      to,
      org.finance.user,
      org.finance.assignment,
      revision,
      `${day}T15:00:00Z`,
      org.entity,
      amount,
    ],
  );
  await flush(db);
}

async function prepare(db: Client) {
  const org = await shadowOrg(db);
  const other = await addFund(db, org, "Other work");
  const own = await addFund(db, org, "Nia's work");
  const worker = await addMissionary(db, org, "Nia");
  await role(db, null);
  await db.query(
    "UPDATE public.funds SET missionary_id=$2, fund_kind='missionary' WHERE id=$1",
    [own, worker],
  );
  await link(db, org, org.x, source("fund", other));
  await sampleSchedules(db);
  const { command } = await reviewed(db, org);
  await expect(
    serviceFor(db, org.finance).startFieldAccounts(command),
  ).resolves.toMatchObject({ outcome: "applied" });
  await flush(db);

  return { ...org, other, own };
}

async function compare(
  db: Client,
  org: ShadowOrg,
  late: string,
  live: string,
  label: string,
) {
  const service = serviceFor(db, org.finance);
  const list = await service.readOpeningCorrections(scope(org));

  if (list.outcome !== "found") {
    throw new Error(label);
  }

  const item = list.items[0];

  if (item?.reviewedSha256) {
    await expect(
      service.correctOpening({
        ...scope(org),
        giftId: late,
        reviewedSha256: item.reviewedSha256,
        commandId: randomUUID(),
      }),
      label,
    ).resolves.toMatchObject({ outcome: "applied" });
  }

  await flush(db);

  const { rows } = await db.query(
    `WITH amounts AS (
 SELECT o.posted_gift_id AS gift,e.field_account_id AS account,l.line_number,
 CASE WHEN o.kind='gift' AND o.occurred_on=CASE WHEN o.posted_gift_id=$1 THEN DATE '2026-02-25' ELSE DATE '2026-03-09' END THEN 'original' ELSE o.occurred_on::text END AS day,e.amount_minor
 FROM private.field_account_occurrences o JOIN private.field_account_entries e ON e.occurrence_id=o.id
 JOIN public.posted_gift_lines l ON l.id=e.posted_gift_line_id WHERE o.posted_gift_id IN ($1,$2) AND e.side='account')
 SELECT account,line_number,day,sum(CASE WHEN gift=$1 THEN amount_minor ELSE -amount_minor END) AS difference FROM amounts GROUP BY 1,2,3 HAVING sum(CASE WHEN gift=$1 THEN amount_minor ELSE -amount_minor END)<>0`,
    [late, live],
  );

  expect(rows, label).toEqual([]);
  expect(item?.cause ?? null, label).not.toBe("coverage_gap");
  const { holds } = await cyclesFor(db, org).review();
  expect(holds, label).toEqual([]);
  await role(db, null);
}

async function history(
  db: Client,
  org: Awaited<ReturnType<typeof prepare>>,
  seed: number,
) {
  let state = seed * 7919 + 13;

  const draw = (size: number) => {
    state = (state * 48_271) % 2_147_483_647;

    return state % size;
  };

  const funds = [org.water, org.other, org.loose, org.own];

  const lines = Array.from({ length: 1 + (seed % 3) }, (_, index) => ({
    amount: 100 + draw(9000),
    fund: index === 0 ? org.water : readText(funds[draw(4)]),
    back: 0,
    dispute: false,
  }));

  const beforeCount = seed === 8 || seed === 19;
  const otherFund = seed % 2 === 0 ? org.own : org.loose;

  if (beforeCount && lines[1]) {
    lines[1].fund = otherFund;
  }

  const late = await posted(db, org, lines, { on: "2026-02-25" });
  const live = await posted(db, org, lines);
  await flush(db);

  if (beforeCount) {
    const account = await openAccount(db, org, "First worker", {
      first: false,
    });

    await link(db, org, account, source("fund", otherFund));
    await settleAgain(db, org.tenant, live.gift);
  }

  await compare(db, org, late.gift, live.gift, `seed ${seed} original`);
  let revision = 0;
  const steps = 2 + (seed % 10);
  const first = seed === 17 ? 3 : 1 + draw(steps - 1);
  const second = seed === 17 ? 4 : draw(steps);

  for (let step = 0; step < steps; step++) {
    const day = `2026-03-${10 + step}`;
    const target = seed % 2 === 0 ? org.loose : org.own;
    const index = step === 0 ? 0 : draw(lines.length);
    const line = lines[index];

    if (!line) {
      throw new Error("No share");
    }

    if (step === first || (!beforeCount && step === second && step > 0)) {
      const fund = step === first ? target : otherFund;

      const account =
        step === first
          ? await openAccount(db, org, "New worker", { first: false })
          : org.x;

      await link(db, org, account, source("fund", fund));

      await settleAgain(db, org.tenant, live.gift);
    } else if (step === 2 && seed % 17 === 0 && line.amount > 0) {
      await cyclesFor(db, org).closeNext();
    } else if (line.back > 0 || (step > 0 && draw(3) === 0)) {
      const restore = line.back > 0;
      const dispute = restore ? line.dispute : draw(2) === 0;

      const amount = restore
        ? line.back
        : -(draw(2) === 0
            ? line.amount
            : 1 + draw(Math.floor(line.amount / 2)));

      const kind = `${dispute ? "dispute" : "refund"}_${restore ? "reinstatement" : "reversal"}`;

      for (const gift of [late, live]) {
        await change(
          db,
          org,
          { gift: gift.gift, line: readText(gift.lines[index]) },
          amount,
          day,
          kind,
          `${day}T15:00:00Z`,
        );
      }

      line.amount += amount;
      line.back = restore ? 0 : -amount;
      line.dispute = dispute;
    } else {
      const choices = funds.filter((f) => f !== line.fund);
      const to = step === 0 ? target : readText(choices[draw(3)]);
      revision += 1;

      for (const gift of [late, live]) {
        await transfer(
          db,
          org,
          gift.gift,
          readText(gift.lines[index]),
          line.fund,
          to,
          line.amount,
          day,
          revision,
        );
      }

      line.fund = to;
    }

    await flush(db);
    await compare(db, org, late.gift, live.gift, `seed ${seed} step ${step}`);
  }

  const day = `2026-03-${10 + steps}`;
  const index = draw(lines.length);
  const line = lines[index];

  if (!line) {
    throw new Error("No share");
  }

  const choices = funds.filter((fund) => fund !== line.fund);

  for (let branch = 0; branch < 5; branch++) {
    await db.query("SAVEPOINT ending");
    const destination = choices[branch];

    for (const gift of [late, live]) {
      const id = readText(gift.lines[index]);

      if (destination && line.amount > 0) {
        await transfer(
          db,
          org,
          gift.gift,
          id,
          line.fund,
          destination,
          line.amount,
          day,
          revision + 1,
        );
      } else {
        const restore = line.amount === 0;
        const dispute = restore ? line.dispute : branch === 4;
        const kind = `${dispute ? "dispute" : "refund"}_${restore ? "reinstatement" : "reversal"}`;

        const amount = restore
          ? Math.floor((line.back * (branch + 1)) / 5)
          : -line.amount;

        await change(
          db,
          org,
          { gift: gift.gift, line: id },
          amount,
          day,
          kind,
          `${day}T15:00:00Z`,
        );
      }
    }

    await flush(db);
    await compare(
      db,
      org,
      late.gift,
      live.gift,
      `seed ${seed} ending ${branch}`,
    );
    await db.query("ROLLBACK TO ending; RELEASE ending");
  }
}

test.skipIf(!ADMIN_URL).concurrent.each([0, 1, 2, 3, 4])(
  "matches a live gift after each step of 200 histories, batch %i",
  async (batch) => {
    expect.hasAssertions();
    const copy = await copyOfDatabase();
    const db = new Client({ connectionString: copy.url });
    await db.connect();

    try {
      await inTx(db, async () => {
        await db.query(
          "SET LOCAL jit = off; SET LOCAL plan_cache_mode=force_generic_plan",
        );
        const org = await prepare(db);

        for (let offset = 0; offset < 8; offset++) {
          const seed = batch * 8 + offset;

          await db.query("SAVEPOINT twins");
          await history(db, org, seed);
          await db.query("ROLLBACK TO twins; RELEASE twins");
        }
      });
    } finally {
      await db.end();
      await copy.drop();
    }
  },
  120_000,
);
