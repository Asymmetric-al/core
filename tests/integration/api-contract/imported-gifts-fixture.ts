import { randomUUID } from "node:crypto";

import { adminDatabase, userClient } from "./live-stack";
import type { LiveStack } from "./live-stack";
import { postingKit } from "../../unit/acceptance/issue-2681/donor-giving-posting-harness";
import { readRowId } from "../../unit/acceptance/issue-2681/postgres-result";
import {
  asCaller,
  outcomeOf,
  role,
  staff,
} from "../../unit/acceptance/issue-2681/wp8a-rest2a-harness";
import type {
  Side,
  Staff,
} from "../../unit/acceptance/issue-2681/wp8a-rest2a-harness";

import type { RequestSessionClient } from "../../../packages/api/src/shared/request-session-client";
import type pg from "pg";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

export type ImportLine = {
  fund?: string;
  missionary?: string;
  amount: number;
};

export async function importGift(
  db: pg.Client,
  side: Side,
  input: {
    donor: string;
    amount: number;
    on: string;
    anonymous?: boolean;
    lines?: ImportLine[];
  },
): Promise<string> {
  const id = randomUUID();
  await role(db, null);
  await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);
  await db.query(
    `INSERT INTO public.posted_gifts
       (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
        is_anonymous, amount, fee_cover_amount_cents, currency, gift_date, entry_surface,
        recorded_outside_asym, import_batch_id, receipt_eligibility,
        receipt_ineligibility_reason, posted_by_mode)
     VALUES ($1::uuid, $2, 'r66-file:' || $1::uuid::text, 'import', $3, $4, $5, $6, 0, 'usd', $7::date,
             'import', true, $8, 'recorded_outside_asym', 'recorded_outside_asym', 'import')`,
    [
      id,
      side.tenant,
      input.donor,
      side.entity,
      input.anonymous ?? false,
      input.amount,
      input.on,
      randomUUID(),
    ],
  );

  const lines = input.lines ?? [{ fund: side.fund, amount: input.amount }];

  for (const [index, line] of lines.entries()) {
    await db.query(
      `INSERT INTO public.posted_gift_lines
         (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id,
          missionary_id, is_fee_cover, amount)
       VALUES ($1, $2, $3, 'usd', $4, $5, $6, false, $7)`,
      [
        side.tenant,
        id,
        side.entity,
        index + 1,
        line.fund ?? null,
        line.missionary ?? null,
        line.amount,
      ],
    );
  }

  await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
  await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

  return id;
}

export async function createImportedGiftsFixture(stack: LiveStack) {
  const db = await adminDatabase(stack);
  const kit = postingKit(db);
  const sessions = new Map<string, RequestSessionClient>();

  await db.query("BEGIN");

  try {
    const world = await kit.world();
    const { A, B } = world;
    const finance = await staff(db, A, "finance");
    const development = await staff(db, A, "development");
    await kit.directCorrections(world.admin);

    const insertId = async (sql: string, values: string[]) =>
      readRowId((await db.query(sql, values)).rows[0]);

    await role(db, null);

    await db.query(
      "UPDATE public.funds SET fund_kind = 'organization' WHERE id = $1",
      [A.fund],
    );

    const party = await insertId(
      "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Grace Ndlovu') RETURNING id",
      [A.tenant],
    );

    const worker = await insertId(
      "INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id) VALUES ($1, $2, $3) RETURNING id",
      [A.tenant, party, A.entity],
    );

    const workerFund = await insertId(
      `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
       VALUES ($1, $2, 'Ndlovu Support', $3, 'direct_link_only') RETURNING id`,
      [A.tenant, A.entity, worker],
    );

    const donor = await kit.giver(A);
    const hidden = await kit.giver(A);
    const otherDonor = await kit.giver(B);

    const online = await kit.stage(A, world.admin, {
      giver: donor,
      lines: [{ amount: 12_345 }],
    });

    await kit.approve(online);

    const add = async (
      amount: number,
      on: string,
      more: { donor?: string; anonymous?: boolean; lines?: ImportLine[] } = {},
    ) => await importGift(db, A, { donor: donor.id, amount, on, ...more });

    const gift = {
      online: online.donation,
      plain: await add(250_000, "2024-03-15"),
      anonymous: await add(70_000, "2024-05-01", {
        donor: hidden.id,
        anonymous: true,
      }),
      voided: await add(4400, "2024-02-01"),
      lowered: await add(10_000, "2024-06-01"),
      moved: await add(5000, "2024-06-02"),
      renamed: await add(6000, "2024-06-03"),
      waiting: await add(7000, "2024-06-04"),
      split: await add(3000, "2024-08-04", {
        lines: [
          { fund: A.fund, amount: 1000 },
          { missionary: worker, amount: 2000 },
        ],
      }),
      workerFund: await add(2000, "2024-08-05", {
        lines: [{ fund: workerFund, amount: 2000 }],
      }),
      otherOrganization: await importGift(db, B, {
        donor: otherDonor.id,
        amount: 31_000,
        on: "2024-03-15",
      }),
    };

    await kit.correct(world.admin, gift.voided, "imported_void", {});
    await kit.correct(world.admin, gift.lowered, "amount_correction", {
      amountCents: 8000,
    });
    await kit.correct(world.admin, gift.moved, "fund_correction", {
      fundId: workerFund,
    });
    await kit.correct(world.admin, gift.renamed, "designation_correction", {
      designation: "Well project",
    });
    outcomeOf(
      await asCaller(
        db,
        finance,
        "select public.request_contribution_change($1,'amount_correction',$2,'Check the file',true,$3,false) r",
        [
          gift.waiting,
          { amountCents: 6500, reviewedRevision: 0 },
          randomUUID(),
        ],
      ),
    );

    await role(db, null);
    await db.query("COMMIT");

    const session = async (who: Staff): Promise<RequestSessionClient> => {
      const existing = sessions.get(who.assignment);

      if (existing) {
        return existing;
      }

      const client = await userClient(stack, db, who.user, {
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      });

      sessions.set(who.assignment, client);

      return client;
    };

    return {
      db,
      kit,
      A,
      B,
      admin: world.admin,
      adminB: world.adminB,
      finance,
      development,
      donor,
      hidden,
      worker,
      workerFund,
      gift,
      session,
    };
  } catch (error) {
    await db.query("ROLLBACK");
    await db.end();
    throw error;
  }
}

export type ImportedGiftsFixture = Awaited<
  ReturnType<typeof createImportedGiftsFixture>
>;
