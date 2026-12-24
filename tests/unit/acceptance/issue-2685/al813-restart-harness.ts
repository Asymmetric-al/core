import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { z } from "zod";

import { RecurringRestartTerms } from "../../../../packages/api/src/donate/recurring-contract";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  asCaller,
  outcomeOf,
  requiredFixture,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side } from "../issue-2681/wp8a-rest1-harness";
import { admitHosts } from "../issue-2681/wp8a-rest2a-harness";
import { asService, claim, report } from "./al813-skip-harness";
import { monthlyKit } from "./al695-signup-terms-harness";
import type {
  Monthly,
  MonthlyGiver,
  SignUpLine,
  SignUpOptions,
} from "./al695-signup-terms-harness";

export type OldGift = Monthly & { giver: MonthlyGiver };

type Again = Pick<SignUpOptions, "key" | "anonymous" | "coverFees"> & {
  giver?: MonthlyGiver;
  known?: string[];
  lines?: SignUpLine[];
};

export function restartKit(db: Client) {
  const kit = monthlyKit(db);

  async function started(
    side: Side,
    lines: SignUpLine[],
    options: SignUpOptions = {},
  ): Promise<OldGift> {
    const giver = options.giver ?? (await kit.newGiver(side));
    const gift = await kit.signUp(side, lines, { ...options, giver });
    await kit.paid(gift);

    return { ...gift, giver };
  }

  async function revision(group: string) {
    const [row] = await kit.rows(
      "select commitment_revision as rev from public.recurring_groups where id=$1",
      [group],
    );

    return readInteger(readRow(row).rev);
  }

  async function askStop(gift: Monthly) {
    const asked = outcomeOf(
      await asCaller(
        db,
        gift.donor,
        "select public.cancel_recurring($1,$2,$3,$4) as r",
        [
          gift.side.tenant,
          gift.group,
          await revision(gift.group),
          randomUUID(),
        ],
      ),
    );

    return readText(asked.op_id);
  }

  async function stop(gift: Monthly) {
    await kit.send(await askStop(gift), {
      result: "succeeded",
      providerObjectId: gift.sub,
      status: "canceled",
    });
  }

  async function stopped(
    side: Side,
    lines: SignUpLine[],
    options: SignUpOptions = {},
  ) {
    const gift = await started(side, lines, options);
    await stop(gift);

    return gift;
  }

  const sameLines = (gift: Monthly) =>
    kit
      .rows(
        `select l.fund_id, l.missionary_id, t.amount_cents::int as cents
           from public.recurring_lines l join public.recurring_line_terms t on t.line_id=l.id and t.version_num=1
          where l.group_id=$1 and not l.is_fee_cover order by l.line_num`,
        [gift.group],
      )
      .then((rows) =>
        rows.map((row) => {
          const {
            fund_id: fund,
            missionary_id: missionary,
            cents,
          } = readRow(row);

          return fund === null
            ? { missionary: readText(missionary), cents: readInteger(cents) }
            : { fund: readText(fund), cents: readInteger(cents) };
        }),
      );

  async function again(old: OldGift, options: Again = {}) {
    const { giver, known, lines, ...rest } = options;

    const { result } = await kit.enter(
      old.side,
      lines ?? (await sameLines(old)),
      {
        ...rest,
        giver: giver ?? old.giver,
        restart: { groupId: old.group, known: known ?? [] },
      },
    );

    return result;
  }

  async function follow(old: OldGift, options: Again = {}): Promise<OldGift> {
    const { giver, known, lines, ...rest } = options;

    return await started(old.side, lines ?? (await sameLines(old)), {
      ...rest,
      giver: giver ?? old.giver,
      restart: { groupId: old.group, known: known ?? [] },
    });
  }

  const ask = (group: string, giver: MonthlyGiver) =>
    asService(
      db,
      "select public.recurring_restart_terms(p_group => $1, p_actor => $2::jsonb) as r",
      [
        group,
        JSON.stringify({
          user_id: giver.user,
          email: giver.email,
          email_confirmed: true,
        }),
      ],
    );

  const suggested = async (gift: OldGift) =>
    RecurringRestartTerms.parse(outcomeOf(await ask(gift.group, gift.giver)));

  async function ready(gift: OldGift) {
    const terms = await suggested(gift);

    if (terms.state !== "ready") {
      throw new Error(`The gift is ${terms.state}.`);
    }

    return terms;
  }

  const group = async (id: string) => {
    const [row] = await kit.rows(
      `select commitment_status as status, pred_group_id as pred, commitment_revision as revision,
              (select count(*)::int from public.recurring_provider_ops o where o.group_id=g.id) as ops
         from public.recurring_groups g where g.id=$1`,
      [id],
    );

    return readRow(row);
  };

  const followers = async (id: string) =>
    await kit.rows(
      "select id from public.recurring_groups where pred_group_id=$1 order by created_at, id",
      [id],
    );

  async function failedAmountChange(gift: Monthly, cents: number) {
    const changed = outcomeOf(
      await asCaller(
        db,
        gift.donor,
        "select public.change_recurring_amount($1,$2,$3,$4,0,$5,$6) as r",
        [
          gift.side.tenant,
          gift.group,
          requiredFixture(gift.lines[0]).id,
          cents,
          await revision(gift.group),
          randomUUID(),
        ],
      ),
    );

    const op = readText(changed.op_id);
    const claimed = await claim(db, op);
    await report(db, op, readInteger(claimed.attempt), {
      result: "refused",
      errorCode: "stripe_refused",
    });
  }

  async function donorList(gift: OldGift) {
    const answer = await asCaller(
      db,
      gift.donor,
      "select public.donor_recurring_commitments($1,50) as r",
      [gift.side.tenant],
    );

    return z.array(z.json()).parse(readRow(answer.rows[0]).r);
  }

  return {
    ...kit,
    admit: (side: Side) => admitHosts(db, side),
    again,
    ask,
    askStop,
    donorList,
    failedAmountChange,
    follow,
    followers,
    group,
    ready,
    started,
    stop,
    stopped,
    suggested,
  };
}
