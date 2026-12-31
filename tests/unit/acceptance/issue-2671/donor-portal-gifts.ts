import type { Client } from "pg";
import { expect } from "vitest";
import { z } from "zod";

import { buildDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/model";
import type {
  DonorPortalDonationRow,
  DonorPostedGiftLine,
} from "../../../../packages/api/src/donor-portal/model";
import { readRows } from "../issue-2681/postgres-result";
import { asCaller } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";

const donationRow = z.custom<DonorPortalDonationRow>(
  (value) => z.looseObject({ id: z.string() }).safeParse(value).success,
);

const postedLine = z.custom<DonorPostedGiftLine>(
  (value) =>
    z.looseObject({ posted_gift_id: z.string() }).safeParse(value).success,
);

const giftPage = z.array(
  z.looseObject({
    donation: donationRow.nullable(),
    posted_lines: z.array(postedLine),
  }),
);

export async function giftPageOf(db: Client, who: Staff) {
  const page = await asCaller(
    db,
    who,
    "select donation, posted_lines from public.donor_own_gift_page('',100)",
  );

  expect(page.ok, page.message).toBe(true);

  return readRows(page.rows);
}

export async function portalDonations(db: Client, who: Staff) {
  const rows = giftPage.parse(await giftPageOf(db, who));

  const { donations } = buildDonorPortalSnapshot({
    profile: {
      id: who.user,
      email: null,
      first_name: null,
      last_name: null,
      display_name: null,
      full_name: null,
      phone: null,
      avatar_url: null,
    },
    donor: {
      id: "donor",
      tenant_id: who.tenant,
      name: null,
      email: null,
      phone: null,
      mobile: null,
      preferred_contact: null,
      avatar_url: null,
      location: null,
      status: null,
      giving_preferences: null,
      total_given: null,
      first_gift_date: null,
      last_gift_date: null,
      last_gift_amount: null,
      gift_count: null,
      frequency: null,
      joined_date: null,
      receipt_email_frequency: null,
      default_update_frequency: null,
      preferred_language: null,
      do_not_contact: null,
      do_not_email: null,
      has_active_pledge: null,
    },
    pledges: [],
    feedPreferences: null,
    donations: rows.flatMap((row) => row.donation ?? []),
    postedGiftLines: rows.flatMap((row) => row.posted_lines),
  });

  return donations;
}
