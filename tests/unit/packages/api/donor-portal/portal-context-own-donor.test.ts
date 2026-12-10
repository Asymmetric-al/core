import { describe, expect, it } from "vitest";

import { resolveDonorPortalContext } from "../../../../../packages/api/src/donor-portal/service";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

type Row = Record<string, unknown>;

const profile = (id: string, user_id: string) => ({ id, user_id });
const link = (tenant_id: string, user_id: string, party_id: string) => ({
  tenant_id,
  user_id,
  party_id,
});
const donor = (id: string, tenant_id: string, party_id: string) => ({
  id,
  tenant_id,
  party_id,
});

function serviceKeyClient(links: Row[], donors: Row[]) {
  return strictTableClient({
    profiles: [profile("profile-1", "user-1"), profile("profile-2", "user-2")],
    account_links: [link("tenant-2", "user-1", "party-elsewhere"), ...links],
    donors: [
      donor("donor-elsewhere", "tenant-2", "party-elsewhere"),
      ...donors,
    ],
  });
}

describe("resolveDonorPortalContext on the service key reads only the caller's own donor (AL-2671 T-A5)", () => {
  it("answers 404 for a caller with no link in the organization, although another login's lone link there names a donor, and the caller's own link in another organization names one", async () => {
    const client = serviceKeyClient(
      [link("tenant-1", "user-2", "party-2")],
      [donor("donor-2", "tenant-1", "party-2")],
    );

    await expect(
      resolveDonorPortalContext(client as never, "profile-1", "tenant-1"),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("returns the caller's own donor, not another login's donor in the same organization", async () => {
    const client = serviceKeyClient(
      [
        link("tenant-1", "user-1", "party-1"),
        link("tenant-1", "user-2", "party-2"),
      ],
      [
        donor("donor-1", "tenant-1", "party-1"),
        donor("donor-2", "tenant-1", "party-2"),
      ],
    );

    const context = await resolveDonorPortalContext(
      client as never,
      "profile-1",
      "tenant-1",
    );

    expect(context.loginId).toBe("user-1");
    expect(context.donor).toMatchObject({
      id: "donor-1",
      tenant_id: "tenant-1",
    });
  });
});
