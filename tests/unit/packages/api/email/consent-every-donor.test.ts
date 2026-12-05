import { describe, expect, it } from "vitest";

import {
  evaluateEmailConsent,
  evaluateEmailConsentRecord,
} from "../../../../../packages/api/src/email/consent";

type Row = Record<string, unknown>;

const TYPED = "Shared@Example.org";
const KEY = "shared@example.org";

type Hooks = {
  failing?: string;
  afterRead?: (table: string) => void;
};

function unescapeLike(pattern: string): string {
  return pattern.replace(/\\(.)/g, "$1").toLowerCase();
}

function database(tables: Record<string, Row[]>, hooks: Hooks = {}) {
  return {
    rpc: async (name: string, args: Row) => {
      if (hooks.failing === name)
        return { data: null, error: { message: "unavailable" } };
      if (name !== "normalize_email")
        return { data: null, error: { message: `unexpected ${name}` } };
      return { data: String(args.raw).trim().toLowerCase(), error: null };
    },
    from(table: string) {
      const filters: Array<(row: Row) => boolean> = [];
      let limit = Number.POSITIVE_INFINITY;
      const read = () => {
        if (hooks.failing === table)
          return { data: null, error: { message: "unavailable" } };
        const rows = (tables[table] ?? [])
          .filter((row) => filters.every((f) => f(row)))
          .slice(0, limit)
          .map((row) => ({ ...row }));
        hooks.afterRead?.(table);
        return { data: rows, error: null };
      };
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
        maybeSingle: async () => {
          const result = read();
          return result.error
            ? result
            : { data: result.data?.[0] ?? null, error: null };
        },
        then: (
          resolve: (value: ReturnType<typeof read>) => unknown,
          reject?: (reason: unknown) => unknown,
        ) => Promise.resolve(read()).then(resolve, reject),
      };
      return chain;
    },
  };
}

function donor(fields: Row): Row {
  return {
    tenant_id: "tenant-1",
    email: null,
    email_normalized: null,
    profile_id: null,
    party_id: null,
    do_not_email: false,
    do_not_contact: false,
    ...fields,
  };
}

const LINKED_LOGIN = {
  profiles: [{ id: "login-1", email: KEY }],
  account_links: [
    { tenant_id: "tenant-1", user_id: "login-1", party_id: "party-1" },
  ],
};

function consentInput(
  tables: Record<string, Row[]>,
  messageType: "transactional" | "marketing" = "transactional",
  hooks: Hooks = {},
) {
  return {
    supabaseAdmin: database(
      { email_suppressions: [], profiles: [], account_links: [], ...tables },
      hooks,
    ) as never,
    tenantId: "tenant-1",
    email: TYPED,
    everyDonorAtAddress: true,
    messageType,
  };
}

const typedSend = (
  tables: Record<string, Row[]>,
  messageType: "transactional" | "marketing" = "transactional",
  hooks: Hooks = {},
) => evaluateEmailConsent(consentInput(tables, messageType, hooks));

describe("evaluateEmailConsent for a typed address: every donor of the organization reachable at it", () => {
  it("refuses when the donor whose stored address has the typed address's key asked for no contact", async () => {
    expect(
      await typedSend({
        donors: [
          donor({
            email: "  SHARED@example.org ",
            email_normalized: KEY,
            do_not_contact: true,
          }),
        ],
      }),
    ).toEqual({ allowed: false, reason: "do_not_contact" });
  });

  it("refuses when the address's login is linked, through its account link, to a donor with no address of its own who asked for no contact", async () => {
    expect(
      await typedSend({
        ...LINKED_LOGIN,
        donors: [donor({ party_id: "party-1", do_not_contact: true })],
      }),
    ).toEqual({ allowed: false, reason: "do_not_contact" });
  });

  it("refuses when the address's login is the linked profile of a donor who asked for no contact", async () => {
    expect(
      await typedSend({
        profiles: [{ id: "login-1", email: KEY }],
        donors: [donor({ profile_id: "login-1", do_not_contact: true })],
      }),
    ).toEqual({ allowed: false, reason: "do_not_contact" });
  });

  it("keeps a refusal one read saw, although the donor leaves the address before the next read", async () => {
    const tables = {
      donors: [
        donor({ email: KEY, email_normalized: KEY, do_not_contact: true }),
      ],
    };
    let donorReads = 0;
    const leave = (table: string) => {
      if (table !== "donors" || (donorReads += 1) > 1) return;
      tables.donors[0]!.email = "elsewhere@example.org";
      tables.donors[0]!.email_normalized = "elsewhere@example.org";
    };
    expect(
      await typedSend(tables, "transactional", { afterRead: leave }),
    ).toEqual({ allowed: false, reason: "do_not_contact" });
  });

  it.each([
    ["the address read sees the flag and the account-link read does not", true],
    [
      "the account-link read sees the flag and the address read does not",
      false,
    ],
  ])(
    "refuses when two reads return the same donor with different flags: %s",
    async (_order, flaggedFirst) => {
      const tables = {
        ...LINKED_LOGIN,
        donors: [
          donor({
            email: KEY,
            email_normalized: KEY,
            party_id: "party-1",
            do_not_contact: flaggedFirst,
          }),
        ],
      };
      let donorReads = 0;
      const optOutMidway = (table: string) => {
        if (table !== "donors" || (donorReads += 1) > 1) return;
        tables.donors[0]!.do_not_contact = !flaggedFirst;
      };
      expect(
        await typedSend(tables, "transactional", { afterRead: optOutMidway }),
      ).toEqual({ allowed: false, reason: "do_not_contact" });
    },
  );

  it("joins the flags of every donor found with OR: a donor at the address who allows mail does not hide a linked donor who refused", async () => {
    expect(
      await typedSend({
        ...LINKED_LOGIN,
        donors: [
          donor({ email: KEY, email_normalized: KEY }),
          donor({ party_id: "party-1", do_not_contact: true }),
        ],
      }),
    ).toEqual({ allowed: false, reason: "do_not_contact" });
  });

  it("reads an email opt-out the same way, for marketing", async () => {
    expect(
      await typedSend(
        {
          donors: [
            donor({
              email: " shared@EXAMPLE.org",
              email_normalized: KEY,
              do_not_email: true,
            }),
          ],
        },
        "marketing",
      ),
    ).toEqual({ allowed: false, reason: "do_not_email" });
  });

  it("records whether any donor of the organization was found, by any read", async () => {
    const found = async (tables: Record<string, Row[]>) =>
      (await evaluateEmailConsentRecord(consentInput(tables))).flags
        .donor_found;
    expect(
      await found({
        donors: [
          donor({ tenant_id: "tenant-2", email: KEY, email_normalized: KEY }),
        ],
      }),
    ).toBe(false);
    expect(
      await found({
        ...LINKED_LOGIN,
        donors: [donor({ party_id: "party-1" })],
      }),
    ).toBe(true);
  });

  it("does not read donors of another organization, by the address, the profile or the account link", async () => {
    expect(
      await typedSend({
        profiles: [{ id: "login-1", email: KEY }],
        account_links: [
          { tenant_id: "tenant-2", user_id: "login-1", party_id: "party-2" },
        ],
        donors: [
          donor({
            tenant_id: "tenant-2",
            email: KEY,
            email_normalized: KEY,
            do_not_email: true,
            do_not_contact: true,
          }),
          donor({
            tenant_id: "tenant-2",
            profile_id: "login-1",
            do_not_email: true,
            do_not_contact: true,
          }),
          donor({
            tenant_id: "tenant-2",
            party_id: "party-2",
            do_not_email: true,
            do_not_contact: true,
          }),
          donor({ email: KEY, email_normalized: KEY }),
        ],
      }),
    ).toEqual({ allowed: true });
  });

  it.each(["normalize_email", "profiles", "account_links", "donors"])(
    "throws, and so refuses, when the %s read fails",
    async (failing) => {
      await expect(
        typedSend(
          {
            ...LINKED_LOGIN,
            donors: [donor({ party_id: "party-1" })],
          },
          "transactional",
          { failing },
        ),
      ).rejects.toThrow();
    },
  );

  it("throws, and so refuses, when the address's login names more than one donor in the organization", async () => {
    await expect(
      typedSend({
        ...LINKED_LOGIN,
        donors: [
          donor({ party_id: "party-1" }),
          donor({ party_id: "party-1", do_not_contact: true }),
        ],
      }),
    ).rejects.toThrow();
  });
});
