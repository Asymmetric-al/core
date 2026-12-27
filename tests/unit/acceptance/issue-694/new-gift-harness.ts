import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { CORE_DONOR_NAME } from "../issue-2671/n5-2-signed-in-checkout-harness";
import { readRow, readRowId } from "../issue-2681/postgres-result";
import {
  admitHosts,
  attempt,
  begin,
  configRead,
  guestContact,
  role,
  signedInStep,
} from "../issue-2681/wp8a-rest2a-harness";
import type {
  Attempt,
  Hosts,
  Side,
  Staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import type { MonthlyGiver } from "../issue-2685/al695-signup-terms-harness";

export type Target = { fund: string } | { missionary: string };

export type World = {
  A: Side;
  B: Side;
  admin: Staff;
  hosts: Hosts;
  giver: MonthlyGiver;
};

type FundValues = {
  kind?: string;
  visibility?: string;
  active?: boolean | null;
  missionary?: string;
  entity?: string;
  name?: string;
};

type WorkerValues = {
  level?: "standard" | "sensitive" | "restricted" | "high_risk";
  source?: "manual" | "unreviewed_default";
  hidden?: boolean;
  entity?: string;
};

const CENTS = 2500;

export const WORKER_NAME = "Ruth Protected";

const UNKNOWN_TARGET = "22023 target_not_found";

const said = (answer: Attempt) => {
  if (answer.ok) {
    return "yes";
  }

  const refusal = `${answer.code} ${answer.message}`;

  return refusal === UNKNOWN_TARGET ? "unknown" : refusal;
};

export function newGiftKit(db: Client) {
  const kit = monthlyKit(db);

  const world = async (): Promise<World> => {
    const { A, B, admin } = await kit.world();

    return {
      A,
      B,
      admin,
      hosts: await admitHosts(db, A),
      giver: await kit.newGiver(A),
    };
  };

  const fundOf = async (
    side: Side,
    values: FundValues = {},
  ): Promise<Target> => {
    const [row] = await kit.rows(
      `insert into public.funds
         (tenant_id,legal_entity_id,name,fund_kind,public_visibility,is_active,missionary_id,public_note)
       values ($1,$2,$3,$4,$5,$6,$7,'Wells in the north') returning id`,
      [
        side.tenant,
        values.entity ?? side.entity,
        values.name ?? "Clean water",
        values.kind ?? "organization",
        values.visibility ?? "direct_link_only",
        values.active === undefined ? true : values.active,
        values.missionary ?? null,
      ],
    );

    return { fund: readRowId(row) };
  };

  const workerOf = async (
    side: Side,
    values: WorkerValues = {},
  ): Promise<{ missionary: string }> => {
    const party = randomUUID();
    await kit.rows(
      `insert into public.parties
         (id,tenant_id,display_name,public_alias,security_level,security_level_source,do_not_publish)
       values ($1,$2,$3,'Field partner',$4,$5,$6)`,
      [
        party,
        side.tenant,
        WORKER_NAME,
        values.level ?? "standard",
        values.source ?? "manual",
        values.hidden ?? false,
      ],
    );

    const [row] = await kit.rows(
      "insert into public.missionaries(tenant_id,legal_entity_id,party_id) values($1,$2,$3) returning id",
      [side.tenant, values.entity ?? side.entity, party],
    );

    return { missionary: readRowId(row) };
  };

  const fundOfWorker = async (side: Side, values: WorkerValues = {}) =>
    await fundOf(side, {
      kind: "missionary",
      missionary: (await workerOf(side, values)).missionary,
    });

  const undone = async <T>(work: () => Promise<T>) => {
    await role(db, null);
    await db.query("savepoint one_door");

    try {
      return await work();
    } finally {
      await role(db, null);
      await db.query("rollback to savepoint one_door");
    }
  };

  const service = async (sql: string, params: unknown[]) => {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const answer = await attempt(db, sql, params);
    await role(db, null);

    return answer;
  };

  const config = async (w: World, targets: Target[]) =>
    (await configRead(db, w.hosts.site, targets)).length > 0
      ? "yes"
      : "unknown";

  const purpose = async (w: World, target: Target) => {
    const answer = await service(
      "select public.checkout_shown_terms($1,$2::jsonb,null) as terms",
      [w.hosts.site, JSON.stringify([idOf(target)])],
    );

    return answer.ok && readRow(answer.rows[0]).terms === null
      ? "unknown"
      : said(answer);
  };

  const list = async (w: World, target: Target) => {
    await role(db, "anon");

    const { rows } = await db.query<{ id: string }>(
      "select id from public.list_public_organization_funds($1)",
      [w.hosts.site],
    );

    await role(db, null);

    return "fund" in target && rows.some(({ id }) => id === target.fund)
      ? "yes"
      : "no";
  };

  const lines = (targets: Target[]) =>
    targets.map((target) => ({ ...target, amount: CENTS }));

  const actorOf = (w: World) => ({
    user_id: w.giver.user,
    email: w.giver.email,
    email_confirmed: true,
  });

  const guestGift = (
    w: World,
    targets: Target[],
    key?: string,
    email?: string,
  ) =>
    begin(db, {
      host: w.hosts.site,
      key,
      lines: lines(targets),
      contact: email
        ? { email, first_name: "Gail", last_name: "Guest" }
        : guestContact(),
    });

  const step = async (
    w: World,
    targets: Target[],
    name: string,
    key?: string,
  ) => {
    const answer = await signedInStep(
      db,
      {
        host: CORE_DONOR_NAME,
        key,
        lines: lines(targets),
        actor: actorOf(w),
        contact: { email: w.giver.email },
      },
      name,
      {
        targets: targets.map(idOf),
        repeat_check: "clear",
      },
    );

    return answer;
  };

  const monthlyGift = async (
    w: World,
    targets: Target[],
    way: "guest" | "signed in",
    key: string = randomUUID(),
  ) => {
    if (way === "signed in") {
      const limit = await step(w, targets, "limit", key);

      if (!limit.ok) {
        return limit;
      }
    }

    const { result } = await kit.enter(
      w.A,
      targets.map((target) => ({ ...target, cents: CENTS })),
      {
        giver: w.giver,
        key,
        guestHost: way === "guest" ? w.hosts.site : undefined,
      },
    );

    return result;
  };

  const configStep = async (w: World, targets: Target[], key?: string) => {
    const answer = await step(w, targets, "config", key);

    return answer.ok && readRow(answer.rows[0]).r === null
      ? "unknown"
      : said(answer);
  };

  const doors = async (w: World, target: Target) => {
    const second = [{ fund: w.A.fund }, target];

    return {
      "guest page": await undone(() => config(w, [target])),
      "guest page, second line": await undone(() => config(w, second)),
      "words on the guest page": await undone(() => purpose(w, target)),
      "public list": await undone(() => list(w, target)),
      "guest gift": said(await undone(() => guestGift(w, [target]))),
      "guest gift, second line": said(await undone(() => guestGift(w, second))),
      "guest way": said(await undone(() => step(w, [target], "guest_way"))),
      "signed-in page": await undone(() => configStep(w, [target])),
      "signed-in page, second line": await undone(() => configStep(w, second)),
      "signed-in limit": said(await undone(() => step(w, [target], "limit"))),
      "repeat check": said(await undone(() => step(w, [target], "check"))),
      "repeat check, second line": said(
        await undone(() => step(w, second, "check")),
      ),
      "signed-in gift": said(
        await undone(() => step(w, [target], "checked_begin")),
      ),
      "signed-in gift, second line": said(
        await undone(() => step(w, second, "checked_begin")),
      ),
      "resumed signed-in gift": said(
        await undone(() => step(w, [target], "begin")),
      ),
      "guest monthly": said(
        await undone(() => monthlyGift(w, [target], "guest")),
      ),
      "guest monthly, second line": said(
        await undone(() => monthlyGift(w, second, "guest")),
      ),
      "signed-in monthly": said(
        await undone(() => monthlyGift(w, [target], "signed in")),
      ),
      "signed-in monthly, second line": said(
        await undone(() => monthlyGift(w, second, "signed in")),
      ),
    };
  };

  return {
    ...kit,
    db,
    actorOf,
    config,
    configStep,
    doors,
    fundOf,
    fundOfWorker,
    guestGift,
    monthlyGift,
    service,
    step,
    undone,
    workerOf,
    world,
  };
}

export const idOf = (target: Target) =>
  "fund" in target
    ? { fund_id: target.fund }
    : { missionary_id: target.missionary };

export type Doors = Awaited<ReturnType<ReturnType<typeof newGiftKit>["doors"]>>;
