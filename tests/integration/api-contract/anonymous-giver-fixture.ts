import { randomUUID } from "node:crypto";

import { z } from "zod";

import {
  GUARD_TEST_REVOKES,
  giftIntake,
  pay,
  role,
  seedTwoTenants,
} from "../../unit/acceptance/issue-2681/wp8a-rest1-harness";
import type {
  Fixture,
  Side,
} from "../../unit/acceptance/issue-2681/wp8a-rest1-harness";
import { createProviderSession } from "../../unit/acceptance/shared/provider-session";

import { claimsForAuthUser, mintToken } from "./tokens";
import { dataApiClient } from "./live-stack";
import type { LiveStack } from "./live-stack";

import type pg from "pg";

export type StaffKind = "mobilizer" | "finance" | "admin";

export type StaffRoleKind = StaffKind | "development" | "hr" | "member_care";

export type StaffReader = {
  kind: StaffRoleKind;
  user: string;
  email: string;
  tenant: string;
  assignment: string;
  token: string;
  headers: Record<string, string>;
};

export type Giver = {
  first: string;
  last: string;
  email: string;
  donorId: string | null;
  partyId: string | null;
  login: { id: string; email: string; name: string } | null;
  phone: string;
  organization: string;
  location: string;
  notes: string;
  address: string;
};

export type FixtureGift = {
  donationId: string;
  amount: number;
  giver: Giver;
  postedGiftId: string | null;
  pledgeId: string | null;
};

export type AnonymousGiverFixture = {
  fx: Fixture;
  readers: Record<StaffKind, StaffReader>;
  financeB: StaffReader;
  gifts: {
    anonPosted: FixtureGift;
    anonStaged: FixtureGift;
    named: FixtureGift;
    declined: FixtureGift;
    declinedAnon: FixtureGift;
    correctedToAnon: FixtureGift;
    correctedToNamed: FixtureGift;
    otherOrg: FixtureGift;
  };
};

const commandSchema = z.looseObject({ posted_gift_id: z.string() });

const textRow = z.object({ value: z.string() });

const giftRow = z.object({
  donor_id: z.string().nullable(),
  party_id: z.string().nullable(),
  staged_gift_id: z.string().nullable(),
  updated_at: z.string().nullable(),
});

async function commit<T>(db: pg.Client, step: () => Promise<T>) {
  await db.query("BEGIN");

  try {
    const value = await step();
    await role(db, null);

    for (const statement of GUARD_TEST_REVOKES) {
      await db.query(statement);
    }

    await db.query("COMMIT");

    return value;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

function newGiver(label: string, token: string): Giver {
  return {
    first: `Quillon${label}`,
    last: `Anonsworth${token}`,
    email: `fr101-${label.toLowerCase()}-${token}@example.test`,
    donorId: null,
    partyId: null,
    login: null,
    phone: `+1555${token.replaceAll(/\D/g, "").padEnd(7, "7").slice(0, 7)}`,
    organization: `Org${label}${token}`,
    location: `Town${label}${token}`,
    notes: `Record note ${label} ${token}`,
    address: `${token} Hidden Lane ${label}`,
  };
}

async function staffReader(
  db: pg.Client,
  side: Side,
  kind: StaffRoleKind,
): Promise<StaffReader> {
  const user = randomUUID();
  const email = `fr101-${kind}-${user.slice(0, 8)}@example.test`;

  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
    [user, email],
  );

  const staffRole = kind === "admin" ? "development" : kind;

  const { rows } = await db.query(
    `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
     VALUES ($1, $2, 'staff', $3, true, $4) RETURNING id::text AS value`,
    [user, side.tenant, staffRole, kind === "admin"],
  );

  const assignment = textRow.parse(rows[0]).value;

  return {
    kind,
    user,
    email,
    tenant: side.tenant,
    assignment,
    token: "",
    headers: {},
  };
}

async function signIn(stack: LiveStack, db: pg.Client, reader: StaffReader) {
  const session = await createProviderSession(db, reader.user, reader.tenant);

  const claims = {
    ...claimsForAuthUser({
      id: reader.user,
      email: reader.email,
      raw_app_meta_data: {},
      raw_user_meta_data: {},
    }),
    session_id: session,
  };

  const headers = {
    "x-asym-tenant": reader.tenant,
    "x-asym-assignment": reader.assignment,
  };

  const token = mintToken(claims, stack.jwtSecret);

  return { token, headers, client: dataApiClient(stack, token, headers) };
}

export async function addStaffReader(
  stack: LiveStack,
  db: pg.Client,
  side: Side,
  kind: StaffRoleKind,
): Promise<StaffReader> {
  const reader = await commit(db, () => staffReader(db, side, kind));
  const { token, headers } = await signIn(stack, db, reader);

  return { ...reader, token, headers };
}

async function intakeOf(
  db: pg.Client,
  side: Side,
  giver: Giver,
  options: { anonymous: boolean; amount: number; status?: string },
) {
  const intake = await giftIntake(db, side, {
    anonymous: options.anonymous,
    lines: [{ amount: options.amount }],
    contact: { email: giver.email, first: giver.first, last: giver.last },
    status: options.status,
  });

  return intake;
}

async function readGift(db: pg.Client, donationId: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT d.donor_id::text AS donor_id, dn.party_id::text AS party_id,
            sg.id::text AS staged_gift_id, sg.updated_at::text AS updated_at
       FROM public.donations AS d
       LEFT JOIN public.donors AS dn ON dn.id = d.donor_id
       LEFT JOIN public.staged_gifts AS sg ON sg.donation_id = d.id
      WHERE d.id = $1`,
    [donationId],
  );

  return giftRow.parse(rows[0]);
}

async function linkLogin(db: pg.Client, side: Side, giver: Giver) {
  if (!giver.partyId) {
    throw new Error(`no party for ${giver.email}`);
  }

  const id = randomUUID();
  const email = `fr101-login-${id.slice(0, 8)}@example.test`;
  const name = `LoginShown${id.slice(0, 6)}`;

  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
    [id, email],
  );
  await db.query(
    "UPDATE public.profiles SET display_name = $2, full_name = $2 WHERE id = $1",
    [id, name],
  );
  await db.query(
    `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
     VALUES ($1, $2, $3, 'account_claim')`,
    [side.tenant, id, giver.partyId],
  );
  await db.query(
    `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
     VALUES ($1, $2, 'donor', true)`,
    [id, side.tenant],
  );

  giver.login = { id, email, name };
}

async function fillDonorRecord(db: pg.Client, giver: Giver) {
  if (!giver.donorId) {
    throw new Error(`no donor record for ${giver.email}`);
  }

  await db.query(
    `UPDATE public.donors
        SET phone = $2, organization = $3, location = $4, notes = $5,
            address = jsonb_build_object('line1', $6::text)
      WHERE id = $1`,
    [
      giver.donorId,
      giver.phone,
      giver.organization,
      giver.location,
      giver.notes,
      giver.address,
    ],
  );
}

async function linkPledge(db: pg.Client, side: Side, gift: FixtureGift) {
  if (!gift.giver.donorId) {
    throw new Error(`no donor record for ${gift.giver.email}`);
  }

  const pledgeId = randomUUID();

  await db.query(
    `INSERT INTO public.donor_pledges (id, tenant_id, donor_id, fund_id, amount, frequency, status, currency)
     VALUES ($1, $2, $3, $4, $5, 'monthly', 'active', 'usd')`,
    [pledgeId, side.tenant, gift.giver.donorId, side.fund, gift.amount],
  );
  await db.query("UPDATE public.donations SET pledge_id = $2 WHERE id = $1", [
    gift.donationId,
    pledgeId,
  ]);

  gift.pledgeId = pledgeId;
}

async function paidGift(
  db: pg.Client,
  side: Side,
  giver: Giver,
  anonymous: boolean,
  amount: number,
): Promise<FixtureGift> {
  const intake = await intakeOf(db, side, giver, { anonymous, amount });
  await pay(db, intake);
  const row = await readGift(db, intake.donationId);
  giver.donorId = row.donor_id;
  giver.partyId = row.party_id;
  await fillDonorRecord(db, giver);

  return {
    donationId: intake.donationId,
    amount,
    giver,
    postedGiftId: null,
    pledgeId: null,
  };
}

export async function addPaidGift(
  db: pg.Client,
  side: Side,
  giver: Giver,
  options: { anonymous: boolean; amount: number },
): Promise<FixtureGift> {
  return await commit(db, () =>
    paidGift(db, side, giver, options.anonymous, options.amount),
  );
}

export async function createAnonymousGiverFixture(
  stack: LiveStack,
  db: pg.Client,
): Promise<AnonymousGiverFixture> {
  const token = randomUUID().slice(0, 8);

  const givers = {
    anonPosted: newGiver("Posted", token),
    anonStaged: newGiver("Staged", token),
    named: newGiver("Named", token),
    declined: newGiver("Declined", token),
    declinedAnon: newGiver("Hushed", token),
    correctedToAnon: newGiver("Turned", token),
    correctedToNamed: newGiver("Opened", token),
    otherOrg: newGiver("Bravo", token),
  };

  const setup = await commit(db, async () => {
    const fx = await seedTwoTenants(db);

    await role(db, null);

    for (const side of [fx.A, fx.B]) {
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [side.entity],
      );
    }

    await db.query(
      `INSERT INTO public.contribution_approval_policies (tenant_id, ownership_mode)
       VALUES ($1, 'no_approval_required')
       ON CONFLICT (tenant_id) DO UPDATE SET ownership_mode = 'no_approval_required'`,
      [fx.A.tenant],
    );

    const readers = {
      mobilizer: await staffReader(db, fx.A, "mobilizer"),
      finance: await staffReader(db, fx.A, "finance"),
      admin: await staffReader(db, fx.A, "admin"),
    };

    const financeB = await staffReader(db, fx.B, "finance");

    const paid = (
      side: Side,
      giver: Giver,
      anonymous: boolean,
      amount: number,
    ) => paidGift(db, side, giver, anonymous, amount);

    const declined = async (
      giver: Giver,
      anonymous: boolean,
      amount: number,
    ) => {
      const intake = await intakeOf(db, fx.A, giver, {
        anonymous,
        amount,
        status: "failed",
      });

      return {
        donationId: intake.donationId,
        amount,
        giver,
        postedGiftId: null,
        pledgeId: null,
      };
    };

    const gifts = {
      anonPosted: await paid(fx.A, givers.anonPosted, true, 12_345),
      anonStaged: await paid(fx.A, givers.anonStaged, true, 23_456),
      named: await paid(fx.A, givers.named, false, 34_567),
      declined: await declined(givers.declined, false, 4321),
      declinedAnon: await declined(givers.declinedAnon, true, 5432),
      correctedToAnon: await paid(fx.A, givers.correctedToAnon, false, 45_678),
      correctedToNamed: await paid(fx.A, givers.correctedToNamed, true, 56_789),
      otherOrg: await paid(fx.B, givers.otherOrg, true, 67_890),
    };

    await linkLogin(db, fx.A, givers.anonPosted);
    await linkLogin(db, fx.A, givers.named);
    await linkPledge(db, fx.A, gifts.anonPosted);

    return { fx, readers, financeB, gifts };
  });

  const signed = {
    mobilizer: await signIn(stack, db, setup.readers.mobilizer),
    finance: await signIn(stack, db, setup.readers.finance),
    admin: await signIn(stack, db, setup.readers.admin),
    financeB: await signIn(stack, db, setup.financeB),
  };

  for (const kind of ["mobilizer", "finance", "admin"] as const) {
    setup.readers[kind].headers = signed[kind].headers;
    setup.readers[kind].token = signed[kind].token;
  }

  setup.financeB.headers = signed.financeB.headers;
  setup.financeB.token = signed.financeB.token;

  const finance = signed.finance.client;

  const post = async (gift: FixtureGift) => {
    const row = await readGift(db, gift.donationId);

    if (!row.staged_gift_id || !row.updated_at) {
      throw new Error(`no staged gift for ${gift.donationId}`);
    }

    const approved = await finance.rpc("approve_and_post_staged_gift", {
      p_tenant_id: setup.fx.A.tenant,
      p_staged_gift_id: row.staged_gift_id,
      p_expected_updated_at: row.updated_at,
      p_idempotency_key: randomUUID(),
      p_reason: "FR-101 fixture",
    });

    if (approved.error) {
      throw new Error(
        `approve_and_post_staged_gift: ${approved.error.code} ${approved.error.message}`,
      );
    }

    gift.postedGiftId = commandSchema.parse(approved.data).posted_gift_id;
  };

  const correct = async (gift: FixtureGift, anonymous: boolean) => {
    if (!gift.postedGiftId) {
      throw new Error("correct an unposted gift");
    }

    const { rows } = await db.query(
      `SELECT revision::text AS value FROM private.posted_gift_revision_state
        WHERE posted_gift_id = $1`,
      [gift.postedGiftId],
    );

    const corrected = await finance.rpc("correct_posted_gift", {
      p_gift_id: gift.postedGiftId,
      p_revision: Number(textRow.parse(rows[0]).value),
      p_command: randomUUID(),
      p_action: "anonymity_correction",
      p_proposal: { anonymous },
      p_reason: "FR-101 fixture: the giver changed their choice",
      p_confirmed: true,
    });

    if (corrected.error) {
      throw new Error(
        `correct_posted_gift: ${corrected.error.code} ${corrected.error.message}`,
      );
    }

    z.object({ status: z.literal("applied") }).parse(corrected.data);
  };

  await post(setup.gifts.anonPosted);
  await post(setup.gifts.correctedToAnon);
  await post(setup.gifts.correctedToNamed);
  await correct(setup.gifts.correctedToAnon, true);
  await correct(setup.gifts.correctedToNamed, false);

  return setup;
}

export function giverStrings(giver: Giver): string[] {
  return [
    giver.first,
    giver.last,
    giver.email,
    giver.phone,
    giver.organization,
    giver.location,
    giver.notes,
    giver.address,
    ...(giver.donorId ? [giver.donorId] : []),
    ...(giver.partyId ? [giver.partyId] : []),
    ...(giver.login
      ? [giver.login.id, giver.login.email, giver.login.name]
      : []),
  ];
}
