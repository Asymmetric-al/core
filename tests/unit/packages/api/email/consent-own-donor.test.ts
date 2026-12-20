import { z } from "zod";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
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

  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const name = pathname.split("/").at(-1);

    if (name === "normalize_email" || name === "mail_suppression_key") {
      const { raw } = await parsePostgrestJsonBody(
        init,
        z.object({ raw: z.string() }),
      );

      return Response.json(raw.trim().toLowerCase());
    }

    if (name === "login_ids_at_address") {
      const { p_email } = await parsePostgrestJsonBody(
        init,
        z.object({ p_email: z.string() }),
      );

      return Response.json(p_email === ADDRESS ? ["user-1"] : []);
    }

    if (!name) {
      throw new Error(`Unexpected request ${pathname}`);
    }

    const query = tables.from(name);

    for (const [column, filter] of searchParams) {
      if (column === "select") {
        query.select(filter);
      } else if (column === "limit") {
        query.limit(Number(filter));
      } else if (filter.startsWith("eq.")) {
        query.eq(column, filter.slice(3));
      } else {
        throw new Error(`Unexpected donor filter ${filter}`);
      }
    }

    const { data, error } = await query;

    return error ? Response.json(error, { status: 400 }) : Response.json(data);
  });
}

const consent = (
  links: ReturnType<typeof link>[],
  donors: ReturnType<typeof donor>[],
) =>
  evaluateEmailConsentRecord({
    supabaseAdmin: database(links, donors),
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
