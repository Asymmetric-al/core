import type { Client } from "pg";
import { z } from "zod";

import { buildDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/model";
import type {
  DonorPortalDonationRow,
  DonorPortalDonorRow,
  DonorPostedGiftLine,
} from "../../../../packages/api/src/donor-portal/model";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";

const giftPage = z.array(
  z.object({
    donation: z.custom<DonorPortalDonationRow>(
      (value) => z.looseObject({ id: z.string() }).safeParse(value).success,
    ),
    posted_lines: z.array(
      z.custom<DonorPostedGiftLine>(
        (value) =>
          z.looseObject({ posted_gift_id: z.string() }).safeParse(value)
            .success,
      ),
    ),
  }),
);

export async function donorScreen(db: Client, login: Staff, donorId: string) {
  await role(db, null);

  const { rows: donors } = await db.query<DonorPortalDonorRow>(
    "select * from public.donors where tenant_id=$1 and id=$2",
    [login.tenant, donorId],
  );

  const [donor] = donors;

  if (!donor) {
    throw new Error("The sample donor does not exist");
  }

  const page = await asCaller(
    db,
    login,
    "select donation, posted_lines from public.donor_own_gift_page('',100)",
  );

  await role(db, null);

  if (!page.ok) {
    throw new Error(`The donor cannot read their own gifts: ${page.message}`);
  }

  const rows = giftPage.parse(page.rows);

  const { donations } = buildDonorPortalSnapshot({
    profile: {
      id: login.user,
      email: null,
      first_name: null,
      last_name: null,
      display_name: null,
      full_name: null,
      phone: null,
      avatar_url: null,
    },
    donor,
    pledges: [],
    feedPreferences: null,
    donations: rows.map((row) => row.donation),
    postedGiftLines: rows.flatMap((row) => row.posted_lines),
  });

  return donations.map((gift) => ({
    given: gift.amountCents,
    refunded: gift.refundedAmountCents,
    kept: gift.purposes?.map(({ name, amountCents, keptCents }) => [
      name,
      keptCents ?? amountCents,
    ]),
  }));
}
