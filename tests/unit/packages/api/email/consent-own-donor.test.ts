import { describe, expect, it } from "vitest";

import { evaluateEmailConsentRecord } from "../../../../../packages/api/src/email/consent";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

const ADDRESS = "giver@example.org";

const link = (tenant_id: string, user_id: string, party_id: string) => ({
  tenant_id,
  user_id,
  party_id,
});

const donor = (
  id: string,
  tenant_id: string,
  party_id: string,
  refused = false,
) => ({
  id,
  tenant_id,
  party_id,
  email_normalized: null,
  do_not_email: refused,
  do_not_contact: refused,
});

const ELSEWHERE = {
  links: [link("tenant-2", "user-1", "party-elsewhere")],
  donors: [donor("donor-elsewhere", "tenant-2", "party-elsewhere", true)],
};

function database(
  links: ReturnType<typeof link>[],
  donors: ReturnType<typeof donor>[],
) {
  const tables = strictTableClient<
    ReturnType<typeof link> | ReturnType<typeof donor>
  >({
    account_links: [...ELSEWHERE.links, ...links],
    donors: [...ELSEWHERE.donors, ...donors],
    email_suppressions: [],
  });

  return {
    rpc: async (name: string, args: { raw?: string; p_email?: string }) => {
      if (name === "normalize_email" || name === "mail_suppression_key") {
        return { data: String(args.raw).trim().toLowerCase(), error: null };
      }

      if (name === "login_ids_at_address") {
        return {
          data: args.p_email === ADDRESS ? ["user-1"] : [],
          error: null,
        };
      }

      return { data: null, error: { message: `unexpected ${name}` } };
    },
    from: (table: string) => tables.from(table),
  };
}

const consent = (
  links: ReturnType<typeof link>[],
  donors: ReturnType<typeof donor>[],
) =>
  evaluateEmailConsentRecord({
    supabaseAdmin: database(links, donors) as never,
    tenantId: "tenant-1",
    email: ADDRESS,
    everyDonorAtAddress: true,
    messageType: "transactional",
  });

describe("the consent gate reads only the address's own login's donor (AL-2671 T-A5)", () => {
  it("finds no donor, and so allows the receipt, when the address's login has no link in the organization, although another login's lone link there names a donor who refused all contact, and the login's own link in another organization names one", async () => {
    const record = await consent(
      [link("tenant-1", "user-2", "party-2")],
      [donor("donor-2", "tenant-1", "party-2", true)],
    );

    expect(record.allowed).toBe(true);
    expect(record.reason).toBeNull();
    expect(record.flags).toEqual({
      donor_found: false,
      do_not_contact: false,
      do_not_email: false,
    });
  });

  it("reads the address's login's own donor, and not another login's donor in the same organization who refused all contact", async () => {
    const record = await consent(
      [
        link("tenant-1", "user-1", "party-1"),
        link("tenant-1", "user-2", "party-2"),
      ],
      [
        donor("donor-1", "tenant-1", "party-1"),
        donor("donor-2", "tenant-1", "party-2", true),
      ],
    );

    expect(record.allowed).toBe(true);
    expect(record.flags).toEqual({
      donor_found: true,
      do_not_contact: false,
      do_not_email: false,
    });
  });

  it("still refuses on the address's login's own donor who refused all contact, with another login linked in the organization (guard)", async () => {
    const record = await consent(
      [
        link("tenant-1", "user-1", "party-1"),
        link("tenant-1", "user-2", "party-2"),
      ],
      [
        donor("donor-1", "tenant-1", "party-1", true),
        donor("donor-2", "tenant-1", "party-2"),
      ],
    );

    expect(record.allowed).toBe(false);
    expect(record.reason).toBe("do_not_contact");
  });
});
