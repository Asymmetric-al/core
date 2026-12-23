import { randomUUID } from "node:crypto";

import type pg from "pg";

import { insertRow } from "../issue-2675/no-super-admin-fixture";
import { fixtureIds, GIFT_CENTS } from "./private-reads-fixture";

export const gifts = {
  startedAnonymous: randomUUID(),
  paidAnonymous: randomUUID(),
  postedAnonymous: randomUUID(),
  madeAnonymous: randomUUID(),
  madePublic: randomUUID(),
  openUnderWithheldPledge: randomUUID(),
  openWithPledge: randomUUID(),
  anonymousWithoutDonor: randomUUID(),
};

export type GiftName = keyof typeof gifts;

export const WITHHELD_GIFTS: readonly GiftName[] = [
  "startedAnonymous",
  "paidAnonymous",
  "postedAnonymous",
  "madeAnonymous",
];

export const OPEN_GIFTS: readonly GiftName[] = [
  "madePublic",
  "openUnderWithheldPledge",
  "openWithPledge",
];

export const WITHOUT_FINANCE = [
  "development",
  "mobilizer",
  "hr",
  "member_care",
] as const;

export const pledges = {
  withheld: randomUUID(),
  open: randomUUID(),
};

export const otherPledge = randomUUID();

export const activities = {
  talk: randomUUID(),
  amount: randomUUID(),
  giftType: randomUUID(),
  startedPledge: randomUUID(),
};

const postedIds = {
  postedAnonymous: randomUUID(),
  madeAnonymous: randomUUID(),
  madePublic: randomUUID(),
};

const stagedIds = {
  postedAnonymous: randomUUID(),
  madeAnonymous: randomUUID(),
  madePublic: randomUUID(),
};

export const quote = (value: string) => `'${value}'`;

const tenant = { tenant_id: quote(fixtureIds.organization) };

const money = { amount: `${GIFT_CENTS}`, currency: "'usd'" };

const gift = {
  ...tenant,
  ...money,
  gift_date: "current_date",
  intake_format: "'line_based'",
  legal_entity_id: quote(fixtureIds.entity),
  payment_account_binding_id: quote(fixtureIds.binding),
  provider_account_ref: "'acct_al3552'",
  livemode: "false",
  entry_surface: "'donor_account'",
  payment_method: "'card'",
};

async function seedPledges(db: pg.Client) {
  for (const [id, donor, createdAt] of [
    [pledges.withheld, fixtureIds.donorRecord, "now() - interval '2 days'"],
    [pledges.open, fixtureIds.donorRecord, "now() - interval '1 day'"],
    [otherPledge, fixtureIds.otherDonorRecord, "now() - interval '3 days'"],
  ] as const) {
    await insertRow(db, "donor_pledges", {
      ...tenant,
      ...money,
      id: quote(id),
      donor_id: quote(donor),
      missionary_id: quote(fixtureIds.workerRecord),
      status: "'active'",
      frequency: "'monthly'",
      created_at: createdAt,
    });
  }
}

async function seedWaitingGifts(db: pg.Client) {
  for (const [name, status, anonymous, donor, pledge] of [
    ["startedAnonymous", "pending", true, fixtureIds.donorRecord, null],
    [
      "paidAnonymous",
      "completed",
      true,
      fixtureIds.donorRecord,
      pledges.withheld,
    ],
    [
      "openUnderWithheldPledge",
      "completed",
      false,
      fixtureIds.donorRecord,
      pledges.withheld,
    ],
    [
      "openWithPledge",
      "completed",
      false,
      fixtureIds.donorRecord,
      pledges.open,
    ],
    ["anonymousWithoutDonor", "completed", true, null, null],
  ] as const) {
    await insertRow(db, "donations", {
      ...gift,
      id: quote(gifts[name]),
      status: quote(status),
      is_anonymous: `${anonymous}`,
      donor_id: donor ? quote(donor) : "null",
      pledge_id: pledge ? quote(pledge) : "null",
    });
  }
}

async function seedPostedGifts(db: pg.Client) {
  const giver = quote(fixtureIds.donorRecord);

  for (const [name, anonymous, correctedTo] of [
    ["postedAnonymous", "true", null],
    ["madeAnonymous", "false", "true"],
    ["madePublic", "true", "false"],
  ] as const) {
    await insertRow(db, "donations", {
      ...gift,
      id: quote(gifts[name]),
      status: "'completed'",
      is_anonymous: anonymous,
      donor_id: giver,
    });
    await insertRow(db, "staged_gifts", {
      ...tenant,
      ...money,
      id: quote(stagedIds[name]),
      donation_id: quote(gifts[name]),
      donor_id: giver,
      intake_format: "'line_based'",
      legal_entity_id: quote(fixtureIds.entity),
      status: "'posted'",
    });
    await insertRow(db, "posted_gifts", {
      ...tenant,
      ...money,
      id: quote(postedIds[name]),
      donation_id: quote(gifts[name]),
      staged_gift_id: quote(stagedIds[name]),
      donor_id: giver,
      legal_entity_id: quote(fixtureIds.entity),
      payment_account_binding_id: quote(fixtureIds.binding),
      is_anonymous: anonymous,
      gift_date: "current_date",
      posting_kind: "'online_intake'",
      receipt_eligibility: "'eligible'",
      posted_by_mode: "'human'",
    });
    await insertRow(db, "posted_gift_lines", {
      ...tenant,
      ...money,
      posted_gift_id: quote(postedIds[name]),
      legal_entity_id: quote(fixtureIds.entity),
      line_number: "1",
      missionary_id: quote(fixtureIds.workerRecord),
    });

    if (correctedTo) {
      await insertRow(db, "posted_gift_successors", {
        ...tenant,
        posted_gift_id: quote(postedIds[name]),
        revision: "1",
        action: "'anonymity_correction'",
        is_anonymous: correctedTo,
        command_digest: "sha256('al3552'::bytea)",
      });
    }
  }
}

async function seedActivities(db: pg.Client) {
  await db.query("delete from public.donor_activities where id = $1", [
    fixtureIds.activity,
  ]);

  for (const [name, type, amount, giftType] of [
    ["talk", "call", "null", "null"],
    ["amount", "note", `${GIFT_CENTS}`, "null"],
    ["giftType", "note", "0", "'recurring'"],
    ["startedPledge", "pledge_started", "0", "null"],
  ] as const) {
    await insertRow(db, "donor_activities", {
      ...tenant,
      id: quote(activities[name]),
      donor_id: quote(fixtureIds.donorRecord),
      type: quote(type),
      title: quote(name),
      amount,
      gift_type: giftType,
      date: "now()",
    });
  }
}

async function seedHistory(db: pg.Client) {
  await insertRow(db, "audit_logs", {
    ...tenant,
    action: "'staged_gift_donor_relinked'",
    resource_type: "'staged_gift'",
    resource_id: quote(stagedIds.postedAnonymous),
    details: `jsonb_build_object('source_surface', 'web', 'donor_id', ${quote(fixtureIds.donorRecord)})`,
  });
}

export async function seedAnonymousGifts(db: pg.Client) {
  await db.query("set local session_replication_role = replica");
  await seedPledges(db);
  await seedWaitingGifts(db);
  await seedPostedGifts(db);
  await seedActivities(db);
  await seedHistory(db);
  await db.query("set local session_replication_role = origin");
}

async function correctAnonymity(
  db: pg.Client,
  postedGift: string,
  anonymous: boolean,
) {
  await insertRow(db, "posted_gift_successors", {
    ...tenant,
    posted_gift_id: quote(postedGift),
    revision: "2",
    action: "'anonymity_correction'",
    is_anonymous: `${anonymous}`,
    command_digest: "sha256('al3552'::bytea)",
  });
}

export async function makeEveryGiftPublic(db: pg.Client) {
  await db.query("set local session_replication_role = replica");
  await correctAnonymity(db, postedIds.postedAnonymous, false);
  await correctAnonymity(db, postedIds.madeAnonymous, false);
  await db.query(
    "update public.donations set is_anonymous = false where id = any($1)",
    [[gifts.startedAnonymous, gifts.paidAnonymous]],
  );
  await db.query("set local session_replication_role = origin");
}

export async function linkPostedGift(
  db: pg.Client,
  name: "madeAnonymous" | "madePublic",
  pledge: string,
) {
  await db.query("set local session_replication_role = replica");
  await db.query("update public.donations set pledge_id = $1 where id = $2", [
    pledge,
    gifts[name],
  ]);
  await db.query("set local session_replication_role = origin");
}
