import { describe, expect, it } from "vitest";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";

import { resolveDonorPortalContext } from "../../../../../packages/api/src/donor-portal/service";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

const profile = (id: string, user_id: string) => ({ id, user_id });

const link = (tenant_id: string, user_id: string, party_id: string) => ({
  tenant_id,
  user_id,
  party_id,
});

const donor = (
  id: string,
  tenant_id: string,
  party_id: string,
  extra: { profile_id?: string; missionary_id?: string } = {},
) => ({
  id,
  tenant_id,
  party_id,
  ...extra,
});

function signedInClient(
  userId: string,
  links: ReturnType<typeof link>[],
  donors: ReturnType<typeof donor>[],
) {
  const allLinks = [link("tenant-2", "user-1", "party-elsewhere"), ...links];

  const allDonors = [
    donor("donor-elsewhere", "tenant-2", "party-elsewhere"),
    ...donors,
  ];

  const tables = strictTableClient<Record<string, string>>({
    profiles: [profile("profile-1", "user-1"), profile("profile-2", "user-2")],
    account_links: allLinks,
  });

  return createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);
    const table = defined(url.pathname.split("/").at(-1));

    if (url.pathname === "/rest/v1/rpc/donor_own_record") {
      const own = allLinks.find(
        (row) => row.tenant_id === "tenant-1" && row.user_id === userId,
      );

      return Response.json(
        allDonors.flatMap(({ id, tenant_id, party_id }) =>
          tenant_id === "tenant-1" && party_id === own?.party_id
            ? [{ id, tenant_id }]
            : [],
        ),
      );
    }

    const query = tables.from(table);

    for (const [column, value] of url.searchParams) {
      if (column === "select") {
        query.select(value);
      } else if (column === "limit") {
        query.limit(Number(value));
      } else if (value.startsWith("eq.")) {
        query.eq(column, value.slice(3));
      } else {
        throw new Error(`Unexpected filter ${column}=${value}`);
      }
    }

    if (
      new Headers(init?.headers).get("accept") ===
      "application/vnd.pgrst.object+json"
    ) {
      query.single();
    }

    const { data, error } = await query;

    return error ? Response.json(error, { status: 406 }) : Response.json(data);
  });
}

describe("resolveDonorPortalContext reads only the caller's own donor (AL-2671 T-A5)", () => {
  it("answers 404 for a caller with no link in the organization, although another login's lone link there names a donor, and the caller's own link in another organization names one", async () => {
    const client = signedInClient(
      "user-1",
      [link("tenant-1", "user-2", "party-2")],
      [donor("donor-2", "tenant-1", "party-2")],
    );

    await expect(
      resolveDonorPortalContext(client, "profile-1", "tenant-1"),
    ).rejects.toMatchObject({ status: 404 });
  });

  it.each([
    ["its profile id", "profile-1"],
    ["its login id", "user-1"],
  ])(
    "answers 404 for a relinked caller whose new Party has no donor, although the old Party's donor, now another login's, still names the caller by %s",
    async (_form, legacyReference) => {
      const clientOf = (userId: string) =>
        signedInClient(
          userId,
          [
            link("tenant-1", "user-1", "party-new"),
            link("tenant-1", "user-2", "party-old"),
          ],
          [
            donor("donor-old", "tenant-1", "party-old", {
              profile_id: legacyReference,
            }),
          ],
        );

      await expect(
        resolveDonorPortalContext(clientOf("user-1"), "profile-1", "tenant-1"),
      ).rejects.toMatchObject({ status: 404 });

      const owner = await resolveDonorPortalContext(
        clientOf("user-2"),
        "profile-2",
        "tenant-1",
      );

      expect(owner.donor).toMatchObject({ id: "donor-old" });
    },
  );

  it("returns the caller's own donor, not another login's donor in the same organization", async () => {
    const client = signedInClient(
      "user-1",
      [
        link("tenant-1", "user-1", "party-1"),
        link("tenant-1", "user-2", "party-2"),
      ],
      [
        donor("donor-1", "tenant-1", "party-1", {
          missionary_id: "old-owner-login",
        }),
        donor("donor-2", "tenant-1", "party-2"),
      ],
    );

    const context = await resolveDonorPortalContext(
      client,
      "profile-1",
      "tenant-1",
    );

    expect(context.loginId).toBe("user-1");
    expect(context.donor).toMatchObject({
      id: "donor-1",
      tenant_id: "tenant-1",
    });
    expect(context.donor).not.toHaveProperty("missionary_id");
  });
});
