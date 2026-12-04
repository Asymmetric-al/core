import { describe, expect, it } from "vitest";

import {
  evaluateEmailConsent,
  evaluateEmailConsentRecord,
} from "../../../../../packages/api/src/email/consent";

type Row = Record<string, unknown>;

const ADDRESS = "shared@example.org";

function unescapeLike(pattern: string): string {
  return pattern.replace(/\\(.)/g, "$1").toLowerCase();
}

function database(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      const filters: Array<(row: Row) => boolean> = [];
      let limit = Number.POSITIVE_INFINITY;
      const rows = () =>
        (tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
      const chain = {
        select: () => chain,
        eq: (column: string, value: unknown) => {
          filters.push((row) => row[column] === value);
          return chain;
        },
        ilike: (column: string, pattern: string) => {
          const wanted = unescapeLike(pattern);
          filters.push(
            (row) =>
              typeof row[column] === "string" &&
              (row[column] as string).toLowerCase() === wanted,
          );
          return chain;
        },
        in: (column: string, values: unknown[]) => {
          filters.push((row) => values.includes(row[column]));
          return chain;
        },
        limit: (count: number) => {
          limit = count;
          return chain;
        },
        maybeSingle: async () => ({
          data: rows().slice(0, 1)[0] ?? null,
          error: null,
        }),
        then: (
          resolve: (value: { data: Row[]; error: null }) => unknown,
          reject?: (reason: unknown) => unknown,
        ) =>
          Promise.resolve({ data: rows().slice(0, limit), error: null }).then(
            resolve,
            reject,
          ),
      };
      return chain;
    },
  };
}

function donors(
  count: number,
  fields: (index: number) => Row,
  last: Row,
): Row[] {
  return Array.from({ length: count }, (_, index) => ({
    tenant_id: "tenant-1",
    do_not_email: false,
    do_not_contact: false,
    ...fields(index),
    ...(index === count - 1 ? last : {}),
  }));
}

function typedSend(
  tables: Record<string, Row[]>,
  messageType: "transactional" | "marketing" = "transactional",
) {
  return evaluateEmailConsent({
    supabaseAdmin: database({ email_suppressions: [], ...tables }) as never,
    tenantId: "tenant-1",
    email: "Shared@Example.org",
    everyDonorAtAddress: true,
    messageType,
  });
}

describe("evaluateEmailConsent for a typed address: every donor of the organization at it", () => {
  it("refuses when the only donor who asked for no contact is the sixtieth at the address", async () => {
    expect(
      await typedSend({
        donors: donors(60, () => ({ email: ADDRESS }), {
          do_not_contact: true,
        }),
      }),
    ).toEqual({ allowed: false, reason: "do_not_contact" });
  });

  it("refuses when the only donor who asked for no contact is the sixtieth linked to the address's profile", async () => {
    expect(
      await typedSend({
        profiles: [{ id: "profile-1", email: ADDRESS }],
        donors: donors(60, () => ({ email: null, profile_id: "profile-1" }), {
          do_not_contact: true,
        }),
      }),
    ).toEqual({ allowed: false, reason: "do_not_contact" });
  });

  it("refuses when the donor who asked for no contact is linked to the eleventh profile at the address", async () => {
    expect(
      await typedSend({
        profiles: Array.from({ length: 11 }, (_, index) => ({
          id: `profile-${index + 1}`,
          email: ADDRESS,
        })),
        donors: [
          {
            tenant_id: "tenant-1",
            email: null,
            profile_id: "profile-11",
            do_not_email: false,
            do_not_contact: true,
          },
        ],
      }),
    ).toEqual({ allowed: false, reason: "do_not_contact" });
  });

  it("reads an email opt-out the same way, for marketing", async () => {
    expect(
      await typedSend(
        {
          donors: donors(60, () => ({ email: ADDRESS }), {
            do_not_email: true,
          }),
        },
        "marketing",
      ),
    ).toEqual({ allowed: false, reason: "do_not_email" });
  });

  it("records whether any donor of the organization holds the address, at it or through its profile", async () => {
    const found = async (tables: Record<string, Row[]>) =>
      (
        await evaluateEmailConsentRecord({
          supabaseAdmin: database({
            email_suppressions: [],
            ...tables,
          }) as never,
          tenantId: "tenant-1",
          email: "Shared@Example.org",
          everyDonorAtAddress: true,
          messageType: "transactional",
        })
      ).flags.donor_found;
    expect(
      await found({
        donors: [
          {
            tenant_id: "tenant-2",
            email: ADDRESS,
            do_not_email: false,
            do_not_contact: false,
          },
        ],
      }),
    ).toBe(false);
    expect(
      await found({
        profiles: [{ id: "profile-1", email: ADDRESS }],
        donors: [
          {
            tenant_id: "tenant-1",
            email: null,
            profile_id: "profile-1",
            do_not_email: false,
            do_not_contact: false,
          },
        ],
      }),
    ).toBe(true);
  });

  it("does not read donors of another organization, at the address or through its profile", async () => {
    expect(
      await typedSend({
        profiles: [{ id: "profile-1", email: ADDRESS }],
        donors: [
          {
            tenant_id: "tenant-2",
            email: ADDRESS,
            do_not_email: true,
            do_not_contact: true,
          },
          {
            tenant_id: "tenant-2",
            email: null,
            profile_id: "profile-1",
            do_not_email: true,
            do_not_contact: true,
          },
          {
            tenant_id: "tenant-1",
            email: ADDRESS,
            do_not_email: false,
            do_not_contact: false,
          },
        ],
      }),
    ).toEqual({ allowed: true });
  });
});
