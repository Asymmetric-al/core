import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { expect } from "vitest";

import type { UnvalidatedFields } from "../../../../packages/api/src/shared/json-coerce";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  addFund,
  addMissionary,
  closeFund,
  mappingOf,
} from "../issue-1055/fund-mapping-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { feeFund, role } from "../issue-2681/wp8a-rest2a-harness";
import { assigned } from "./missionary-gifts-harness";
import { GIVEN, disputesKit } from "./openings-disputes-harness";
import { rowsIn, simple } from "./openings-harness";

export const WAYS = ["directly", "by the missionary's own Fund"] as const;

export type Way = (typeof WAYS)[number];

export type Named = "General" | "Relief" | "Field" | "Outreach" | "Operating";

type Worker = "Ada" | "Ben";

type Cents = Partial<Record<Named, number>>;

const NAMES = [
  "Ada of the hills",
  "Ben of the lakes",
  "Support for Ada",
  "Support for Ben",
];

type GiftName = {
  gift_id?: string;
  gift_reference?: string;
};

export interface Example {
  name: string;
  lines: readonly (readonly [Named | Worker, number])[];
  mapped: Partial<Record<Worker, Named>>;
  disputed: number;
  refunded?: number;
  waits?: true;
  right: Cents;
  wrong: Cents;
  found: Cents;
}

export function programFundKit(db: Client) {
  const kit = disputesKit(db);
  const { giving, ready, holding, missing } = kit;

  async function world(way: Way) {
    const org = await ready();

    const funds: Record<Named, string> = {
      General: org.fund,
      Relief: await addFund(db, org, "Relief"),
      Field: await addFund(db, org, "Field"),
      Outreach: await addFund(db, org, "Outreach"),
      Operating: await feeFund(db, org),
    };

    const people: Record<Worker, string> = {
      Ada: await addMissionary(db, org, "Ada of the hills"),
      Ben: await addMissionary(db, org, "Ben of the lakes"),
    };

    const own: Record<Worker, string> = {
      Ada: await addFund(db, org, "Support for Ada", people.Ada),
      Ben: await addFund(db, org, "Support for Ben", people.Ben),
    };

    const lineTo = (to: Named | Worker, amount: number) => {
      if (to === "Ada" || to === "Ben") {
        return way === "directly"
          ? { amount, missionary: people[to] }
          : { amount, fund: own[to] };
      }

      return to === "Operating"
        ? { amount, fund: funds[to], fee: true as const }
        : { amount, fund: funds[to] };
    };

    const map = async (mapped: Partial<Record<Worker, Named | null>>) =>
      await assigned(
        db,
        org,
        Object.fromEntries(
          Object.entries(mapped).map(([who, fund]) => [
            people[who === "Ada" ? "Ada" : "Ben"],
            fund === null ? null : funds[fund],
          ]),
        ),
      );

    const secrets = [...Object.values(people), ...NAMES];

    const givesNobodyAway = (told: unknown, ofDisputes?: unknown) => {
      const text = JSON.stringify(told);
      const strict = JSON.stringify(ofDisputes ?? null);
      expect(secrets.filter((secret) => text.includes(secret))).toEqual([]);
      expect(
        Object.values(own).filter((fund) => strict.includes(fund)),
      ).toEqual([]);
    };

    return { org, funds, people, own, lineTo, map, givesNobodyAway };
  }

  type Made = Awaited<ReturnType<typeof world>>;

  const inFunds = ({ funds }: Made, cents: Cents) =>
    Object.entries(funds).flatMap(([name, fund]) => {
      const amount = new Map(Object.entries(cents)).get(name);

      return amount === undefined ? [] : [[fund, amount] as const];
    });

  const asked = (at: Made, reference: string, cents: Cents) =>
    inFunds(at, cents).map(([fund, amount]) =>
      missing(reference, amount, fund),
    );

  const balancesOf = (at: Made, cents: Cents, name: JsonObject) => [
    ...simple(at.org.fund),
    ...inFunds(at, cents).flatMap(([fund, amount]) =>
      holding(fund, amount, name),
    ),
  ];

  const inOrder = (findings: UnvalidatedFields[]) =>
    findings
      .map((finding) =>
        JSON.stringify(
          Object.entries(finding).toSorted(([a], [b]) => a.localeCompare(b)),
        ),
      )
      .toSorted((a, b) => a.localeCompare(b));

  async function givenBy(
    at: Made,
    { lines, refunded, waits }: Pick<Example, "lines" | "refunded" | "waits">,
  ) {
    const planned = lines.map(([to, amount]) => at.lineTo(to, amount));

    const { stage, name } = waits
      ? await giving.given(at.org, GIVEN, planned).then((staged) => ({
          stage: staged,
          name: { gift_reference: staged.donation },
        }))
      : await giving.posted(at.org, GIVEN, planned).then((made) => ({
          stage: made.stage,
          name: { gift_id: made.gift },
        }));

    if (refunded !== undefined) {
      await giving.refund(at.org, stage, {
        status: "succeeded",
        cents: refunded,
        at: "2025-12-10T12:00:00Z",
      });
    }

    const gift: GiftName = name;

    return { stage, name: gift };
  }

  const receivables = async (org: Books) => {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT l.fund_id AS fund, l.debit_amount::int AS cents
           FROM private.accounting_entry_lines l
           JOIN private.accounting_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
          WHERE l.tenant_id = $1 AND e.origin = 'opening'
            AND l.account_role = 'processor_dispute_receivable'`,
      [org.tenant],
    );

    return new Map(rows.map(({ fund, cents }) => [fund, cents]));
  };

  const audited = async (org: Books) => {
    await role(db, null);

    const { rows } = await db.query(
      "SELECT to_jsonb(a) AS row FROM public.audit_logs a WHERE tenant_id = $1 AND action LIKE '%native%'",
      [org.tenant],
    );

    expect(rows.length).toBeGreaterThan(0);

    return rowsIn(rows);
  };

  async function byHand(sql: string, args: unknown[]) {
    await role(db, null);
    await db.query("SET LOCAL session_replication_role = replica");
    await db.query(sql, args);
    await db.query("SET LOCAL session_replication_role = origin");
  }

  async function correctedOn(gift: string, at: string) {
    await role(db, null);
    await db.query("SET CONSTRAINTS ALL IMMEDIATE");
    await db.query(
      "ALTER TABLE public.posted_gift_entries DISABLE TRIGGER posted_gift_entries_no_mutate",
    );
    await db.query("SET CONSTRAINTS ALL DEFERRED");
    await byHand(
      "UPDATE public.posted_gift_entries SET effective_at = $2 WHERE posted_gift_id = $1",
      [gift, at],
    );
  }

  async function removeWorkers(ids: string[]) {
    await role(db, null);
    await db.query(
      `UPDATE public.parties AS p SET import_archived_at = now()
           FROM public.missionaries AS m
          WHERE m.party_id = p.id AND m.id = ANY ($1)`,
      [ids],
    );
  }

  const namesIn = async (org: Pick<Books, "tenant" | "entity" | "finance">) =>
    rowsIn((await mappingOf(db, org)).missionaries).map(({ id }) => id);

  async function secondLineTo(at: Made, gift: string, fundId: string) {
    await giving.directCorrections(at.org.admin);
    await role(db, null);
    await db.query(
      "UPDATE public.funds SET public_visibility = 'listed' WHERE id = $1",
      [fundId],
    );

    const [, second] = await giving.rows(
      "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1 ORDER BY line_number",
      [gift],
    );

    await giving.correct(at.org.admin, gift, "fund_correction", {
      fundId,
      lineId: readText(readRow(second).id),
    });
  }

  const closing = async (client: Client, at: Made) => {
    await expect(
      closeFund(client, at.org.admin, at.funds.Field),
    ).resolves.toMatchObject({ ok: true });
  };

  return {
    ...kit,
    world,
    inFunds,
    asked,
    balancesOf,
    inOrder,
    givenBy,
    receivables,
    audited,
    byHand,
    correctedOn,
    removeWorkers,
    namesIn,
    secondLineTo,
    closing,
  };
}

export type World = Awaited<
  ReturnType<ReturnType<typeof programFundKit>["world"]>
>;
