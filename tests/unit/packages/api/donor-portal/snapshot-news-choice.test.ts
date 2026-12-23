import { expect, test } from "vitest";

import { getDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/service";

import { portalClient } from "./portal-admin-fake";

const snapshotWith = (input: { optedOut: unknown; doNotEmail: boolean }) => {
  const client = portalClient(
    (fn) => {
      if (fn === "donor_own_news_opt_out") {
        return Promise.resolve({ data: input.optedOut, error: null });
      }

      if (fn === "donor_own_lifetime") {
        return Promise.resolve({
          data: [{ given_cents: 0, gift_count: 0 }],
          error: null,
        });
      }

      if (fn === "donor_own_record") {
        return Promise.resolve({
          data: [
            { id: "d-1", tenant_id: "t-1", do_not_email: input.doNotEmail },
          ],
          error: null,
        });
      }

      return Promise.resolve({
        data: fn === "donor_own_refund_entry_count" ? 0 : [],
        error: null,
      });
    },
    (table) => {
      switch (table) {
        case "profiles": {
          return Response.json({ id: "p-1", user_id: "u-1" });
        }

        case "account_links": {
          return Response.json([{ party_id: "party-1" }]);
        }

        default: {
          return Response.json(null);
        }
      }
    },
  );

  return getDonorPortalSnapshot({
    sessionClient: client,
    profileId: "p-1",
    tenantId: "t-1",
    loginEmail: null,
  });
};

test.each([
  { optedOut: false, doNotEmail: false },
  { optedOut: true, doNotEmail: false },
  { optedOut: false, doNotEmail: true },
])("gives the page both answers as booleans: %o", async (input) => {
  const { donor } = await snapshotWith(input);

  expect(donor).toMatchObject({
    newsOptOut: input.optedOut,
    doNotEmail: input.doNotEmail,
  });
});

test("fails the read instead of guessing when the opt-out has no readable answer", async () => {
  await expect(
    snapshotWith({ optedOut: null, doNotEmail: false }),
  ).rejects.toThrow("Unable to load donor email choices");
});
