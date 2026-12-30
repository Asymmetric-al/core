import type { Client } from "pg";

import { getDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/service";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { supabaseOver } from "./supabase-client";

export async function donorPortal(db: Client, login: Staff) {
  const snapshot = await getDonorPortalSnapshot({
    sessionClient: supabaseOver(
      async (sql, values) => await asCaller(db, login, sql, values),
    ),
    profileId: login.user,
    tenantId: login.tenant,
    loginEmail: null,
    assignment: {
      assignmentId: login.assignment,
      userId: login.user,
      tenantId: login.tenant,
      revision: "1",
      membershipRole: "donor",
      staffRole: null,
      isTenantAdmin: false,
    },
  });

  await role(db, null);

  return snapshot;
}

export async function donorScreen(db: Client, login: Staff) {
  const { donations } = await donorPortal(db, login);

  return donations.map((gift) => ({
    given: gift.amountCents,
    refunded: gift.refundedAmountCents,
    kept: gift.purposes?.map(({ name, amountCents, keptCents }) => [
      name,
      keptCents ?? amountCents,
    ]) ?? [
      [gift.designation.name, gift.amountCents - gift.refundedAmountCents],
    ],
  }));
}
