import type { Client } from "pg";
import { z } from "zod";

import { createGivingConfigHandler } from "../../../../packages/api/src/donate/guest/config-handler";
import {
  STATEMENT,
  donorTermsOf,
  missionaryWordsKit,
} from "./al695-missionary-words-harness";
import type {
  MissionaryWordsWorld,
  Target,
} from "./al695-missionary-words-harness";
import { termsContact } from "./page-sends";
import type { Shown } from "./page-sends";
import { readRow } from "./postgres-result";
import {
  BEGIN_SQL,
  beginArgs,
  configRead,
  pay,
  requiredFixture,
  role,
  worker,
} from "./wp8a-rest2a-harness";

export const NAMES = /Rest1 worker|Field partner/;

export const NOT_CAPTURED = { state: "not_captured" };

export const uuidText = z.templateLiteral([
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
]);

export type Mission = MissionaryWordsWorld & {
  ada: string;
  ben: string;
  fundOfBen: string;
  water: string;
};

export function missionGiftsKit(db: Client) {
  const kit = missionaryWordsKit(db);

  const mission = async () => {
    const w = await kit.world();
    const ada = await worker(db, w.A, "standard", "Ada in the field");
    const ben = await worker(db, w.A, "restricted");

    return {
      ...w,
      ada,
      ben,
      fundOfBen: await kit.fundOf(w.A, {
        name: "Rest1 worker family fund",
        note: "Support Rest1 worker",
        missionary: ben,
      }),
      water: await kit.fundOf(w.A),
    };
  };

  const withStatement = async () => {
    const w = await mission();
    await kit.saveStatement(w.admin, w.A.entity, STATEMENT);

    return w;
  };

  const digestOn = async (host: string, target: Target) => {
    const [terms] = await kit.shownOn(host, [target]);

    return requiredFixture(terms).digest;
  };

  const nowOrdinary = (fund: string, note: string | null) =>
    kit.inReplica(
      "update public.funds set missionary_id=null, fund_kind='organization', public_note=$2 where id=$1",
      [fund, note],
    );

  const nowMissionarys = (fund: string, missionary: string) =>
    kit.inReplica(
      "update public.funds set fund_kind='missionary', missionary_id=$2 where id=$1",
      [fund, missionary],
    );

  const giving = (targets: Target[]) =>
    targets.map((target) => ({ ...target, cents: 2500 }));

  const guestTerms = async (
    host: unknown,
    targets: unknown,
    source: unknown,
  ) => {
    await role(db, "service_role");

    const result = await db.query(
      "select public.checkout_shown_terms($1,$2::jsonb,$3) as answer",
      [host, JSON.stringify(targets), source],
    );

    await role(db, null);

    return readRow(result.rows[0]).answer;
  };

  const guestConfig = async (
    w: Mission,
    afterAdmission: () => Promise<void>,
  ) => {
    const host = w.hosts.site;

    const handler = createGivingConfigHandler({
      enabled: () => true,
      publishableKey: () => "pk_test_695",
      rpc:
        () =>
        async (...[name, args]) => {
          if (name === "checkout_giving_config") {
            const data = await configRead(db, host, [{ fund: w.water }]);
            await afterAdmission();

            return { data, error: null };
          }

          if (name !== "checkout_shown_terms") {
            return { data: null, error: null };
          }

          return {
            data: await guestTerms(
              args.p_host,
              args.p_targets,
              args.p_source_site,
            ),
            error: null,
          };
        },
    });

    return await handler(
      new Request(`https://${host}/api/checkout/config`, {
        method: "POST",
        headers: { host },
        body: JSON.stringify({ targets: [{ fundId: w.water }] }),
      }),
    );
  };

  const refusalOf = async (
    w: Mission,
    targets: Target[],
    shown: readonly Shown[],
  ) => {
    await role(db, "service_role");
    await db.query("savepoint refused");

    const refusal = await db
      .query(
        BEGIN_SQL,
        beginArgs({
          host: w.hosts.site,
          lines: targets.map((target) => ({ ...target, amount: 2500 })),
          contact: { ...w.contact, ...termsContact(shown) },
        }),
      )
      .then(() => null)
      .catch((error: unknown) =>
        z.looseObject({ message: z.string(), detail: z.string() }).parse(error),
      );

    await db.query("rollback to savepoint refused");

    return requiredFixture(refusal);
  };

  const paidAndPosted = async (
    w: Mission,
    target: Target,
    between?: (donation: string) => Promise<void>,
  ) => {
    const shown = await kit.shownOn(w.hosts.site, [target]);

    const { id } = await kit.given(kit.ways[0], w, {
      lines: [{ ...target, cents: 2500 }],
      shown,
    });

    await pay(db, {
      side: w.A,
      donationId: uuidText.parse(id),
      amount: 2500,
      lines: [{ ...target, amount: 2500 }],
      contact: null,
    });
    await between?.(id);
    const posted = await kit.post(w.A, w.admin, id);

    const [value] = await kit.saved(
      "select purpose_snapshot as v from public.posted_gift_lines where posted_gift_id=$1",
      posted,
    );

    return {
      donation: id,
      posted,
      digest: requiredFixture(shown[0]).digest,
      terms: donorTermsOf(value),
    };
  };

  return {
    kit,
    mission,
    withStatement,
    digestOn,
    nowOrdinary,
    nowMissionarys,
    giving,
    guestTerms,
    guestConfig,
    refusalOf,
    paidAndPosted,
  };
}
