import { assert, describe, expect, it } from "vitest";

import {
  evaluateEmailConsent,
  evaluateEmailConsentRecord,
} from "../../../../../packages/api/src/email/consent";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import type { StrictTableQuery } from "../../../../../packages/api/tests/fixtures/strict-table-client";

type Donor = {
  tenant_id: string;
  email: string | null;
  email_normalized: string | null;
  party_id: string | null;
  do_not_email: boolean;
  do_not_contact: boolean;
};

type AccountLink = { tenant_id: string; user_id: string; party_id: string };

type ConsentRow = Donor | AccountLink;

type ConsentQuery = StrictTableQuery<ConsentRow>;

type Settled = Awaited<ConsentQuery>;

const TYPED = "Shared@Example.org";
const KEY = "shared@example.org";
const UNAVAILABLE = { message: "unavailable" };

type Hooks = {
  failing?: string;
  afterRead?: (table: string) => void;
};

type World = {
  logins?: { id: string; email: string }[];
  donors?: Donor[];
  account_links?: AccountLink[];
};

const keyOf = (raw: unknown) => String(raw).trim().toLowerCase();

function donor(fields: Partial<Donor>): Donor {
  return {
    tenant_id: "tenant-1",
    email: null,
    email_normalized: null,
    party_id: null,
    do_not_email: false,
    do_not_contact: false,
    ...fields,
  };
}

const ELSEWHERE = {
  donors: [
    donor({
      tenant_id: "tenant-2",
      email: KEY,
      email_normalized: KEY,
      party_id: "party-2",
      do_not_email: true,
      do_not_contact: true,
    }),
  ],
  account_links: [
    { tenant_id: "tenant-2", user_id: "login-1", party_id: "party-2" },
  ],
};

function afterEachRead(query: ConsentQuery, after: () => void) {
  const settle = query.then.bind(query);
  query.then = <A = Settled, B = never>(
    resolve?: ((value: Settled) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> => {
    const settled = settle();
    after();

    return settled.then(resolve, reject);
  };

  return query;
}

const RETIRED_DONOR_COLUMNS = new Set(["profile_id"]);

function withoutRetiredColumns(query: ConsentQuery, filtered: string[]) {
  function check(column: string) {
    filtered.push(column);

    if (RETIRED_DONOR_COLUMNS.has(column)) {
      throw new Error(`column donors.${column} does not exist (42703)`);
    }
  }

  function checked<Args extends unknown[]>(
    filter: (column: string, ...args: Args) => ConsentQuery,
  ) {
    return (column: string, ...args: Args) => {
      check(column);

      return filter(column, ...args);
    };
  }

  query.eq = checked(query.eq.bind(query));
  query.neq = checked(query.neq.bind(query));
  query.is = checked(query.is.bind(query));
  query.in = checked(query.in.bind(query));
  query.not = checked(query.not.bind(query));

  return query;
}

function suppressionRead(failing: boolean) {
  const result = failing
    ? { data: null, error: UNAVAILABLE }
    : { data: [], error: null };

  const chain = {
    select: () => chain,
    eq: () => chain,
    ilike: () => chain,
    limit: () => Promise.resolve(result),
  };

  return chain;
}

const donorFilters: string[] = [];

function database(world: World, hooks: Hooks) {
  const tables = strictTableClient<ConsentRow>(
    {
      donors: [...ELSEWHERE.donors, ...(world.donors ?? [])],
      account_links: [
        ...ELSEWHERE.account_links,
        ...(world.account_links ?? []),
      ],
    },
    hooks.failing ? { failures: { [hooks.failing]: UNAVAILABLE } } : {},
  );

  return {
    rpc: async (name: string, args: { raw?: string; p_email?: string }) => {
      if (hooks.failing === name) {
        return { data: null, error: UNAVAILABLE };
      }

      if (name === "normalize_email" || name === "mail_suppression_key") {
        return { data: keyOf(args.raw), error: null };
      }

      if (name === "login_ids_at_address") {
        return {
          data: (world.logins ?? [])
            .filter((login) => keyOf(login.email) === keyOf(args.p_email))
            .map((login) => login.id),
          error: null,
        };
      }

      return { data: null, error: { message: `unexpected ${name}` } };
    },
    from(table: string) {
      if (table === "email_suppressions") {
        return suppressionRead(hooks.failing === table);
      }

      const query = afterEachRead(tables.from(table), () =>
        hooks.afterRead?.(table),
      );

      return table === "donors"
        ? withoutRetiredColumns(query, donorFilters)
        : query;
    },
  };
}

const LINKED_LOGIN = {
  logins: [{ id: "login-1", email: KEY }],
  account_links: [
    { tenant_id: "tenant-1", user_id: "login-1", party_id: "party-1" },
  ],
};

function consentInput(
  world: World,
  messageType: "transactional" | "marketing" = "transactional",
  hooks: Hooks = {},
) {
  return {
    supabaseAdmin: database(world, hooks) as never,
    tenantId: "tenant-1",
    email: TYPED,
    everyDonorAtAddress: true,
    messageType,
  };
}

const typedSend = (
  world: World,
  messageType: "transactional" | "marketing" = "transactional",
  hooks: Hooks = {},
) => evaluateEmailConsent(consentInput(world, messageType, hooks));

describe.each(["single donor", "shared address"])(
  "independent donor opt-outs for a %s",
  (recipient) => {
    it.each([
      {
        messageType: "transactional",
        reason: "do_not_contact",
        do_not_contact: true,
        do_not_email: "bad",
      },
      {
        messageType: "marketing",
        reason: "do_not_email",
        do_not_contact: "bad",
        do_not_email: true,
      },
    ] as const)(
      "honors $reason with an unreadable sibling flag",
      async ({ messageType, reason, do_not_contact, do_not_email }) => {
        const input = consentInput(
          {
            donors: [
              donor({ id: "other", email_normalized: KEY }),
              donor({
                id: "target",
                email_normalized: KEY,
                do_not_contact,
                do_not_email,
              }),
            ],
          },
          messageType,
        );

        const expected = {
          allowed: false,
          reason,
          flags: {
            donor_found: true,
            do_not_contact: do_not_contact === true,
            do_not_email: do_not_email === true,
          },
        };

        const request =
          recipient === "single donor"
            ? { ...input, donorId: "target", everyDonorAtAddress: false }
            : input;

        await expect(
          evaluateEmailConsentRecord(request),
        ).resolves.toMatchObject(expected);
      },
    );
  },
);

describe("evaluateEmailConsent for a typed address: every donor of the organization reachable at it", () => {
  it("refuses when the donor whose stored address has the typed address's key asked for no contact", async () => {
    await expect(
      typedSend({
        donors: [
          donor({
            email: "  SHARED@example.org ",
            email_normalized: KEY,
            do_not_contact: true,
          }),
        ],
      }),
    ).resolves.toEqual({ allowed: false, reason: "do_not_contact" });
  });

  it("refuses when the address's login is linked, through its account link, to a donor with no address of its own who asked for no contact", async () => {
    await expect(
      typedSend({
        ...LINKED_LOGIN,
        donors: [donor({ party_id: "party-1", do_not_contact: true })],
      }),
    ).resolves.toEqual({ allowed: false, reason: "do_not_contact" });
  });

  it("reaches every donor of the login's linked party by the party, never by the retired donors.profile_id", async () => {
    donorFilters.length = 0;
    await expect(
      typedSend({
        ...LINKED_LOGIN,
        donors: [donor({ party_id: "party-1", do_not_contact: true })],
      }),
    ).resolves.toEqual({ allowed: false, reason: "do_not_contact" });
    expect(donorFilters).toContain("party_id");
    expect(donorFilters).not.toContain("profile_id");
  });

  it("takes the address's logins from the identity provider's current record: a login whose record now holds another address reaches none of its donors", async () => {
    await expect(
      typedSend({
        logins: [{ id: "login-1", email: "moved@example.org" }],
        account_links: LINKED_LOGIN.account_links,
        donors: [donor({ party_id: "party-1", do_not_contact: true })],
      }),
    ).resolves.toEqual({ allowed: true });
  });

  it("keeps a refusal one read saw, although the donor leaves the address before the next read", async () => {
    const world = {
      ...LINKED_LOGIN,
      donors: [
        donor({ email: KEY, email_normalized: KEY, do_not_contact: true }),
      ],
    };

    let donorReads = 0;

    const leave = (table: string) => {
      if (table !== "donors" || (donorReads += 1) > 1) {
        return;
      }

      const donor1 = world.donors[0];
      assert.isDefined(donor1);
      donor1.email = "elsewhere@example.org";
      const donor2 = world.donors[0];
      assert.isDefined(donor2);
      donor2.email_normalized = "elsewhere@example.org";
    };

    await expect(
      typedSend(world, "transactional", { afterRead: leave }),
    ).resolves.toEqual({ allowed: false, reason: "do_not_contact" });
    expect(donorReads).toBeGreaterThan(1);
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
      const world = {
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
        if (table !== "donors" || (donorReads += 1) > 1) {
          return;
        }

        const donor3 = world.donors[0];
        assert.isDefined(donor3);
        donor3.do_not_contact = !flaggedFirst;
      };

      await expect(
        typedSend(world, "transactional", { afterRead: optOutMidway }),
      ).resolves.toEqual({ allowed: false, reason: "do_not_contact" });
    },
  );

  it("joins the flags of every donor found with OR: a donor at the address who allows mail does not hide a linked donor who refused", async () => {
    await expect(
      typedSend({
        ...LINKED_LOGIN,
        donors: [
          donor({ email: KEY, email_normalized: KEY }),
          donor({ party_id: "party-1", do_not_contact: true }),
        ],
      }),
    ).resolves.toEqual({ allowed: false, reason: "do_not_contact" });
  });

  it("reads an email opt-out the same way, for marketing", async () => {
    await expect(
      typedSend(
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
    ).resolves.toEqual({ allowed: false, reason: "do_not_email" });
  });

  it("records whether any donor of the organization was found, by any read", async () => {
    const found = async (world: World) =>
      (await evaluateEmailConsentRecord(consentInput(world))).flags.donor_found;

    await expect(found(LINKED_LOGIN)).resolves.toBe(false);
    await expect(
      found({
        ...LINKED_LOGIN,
        donors: [donor({ party_id: "party-1" })],
      }),
    ).resolves.toBe(true);
  });

  it("does not read donors of another organization, by the address, the profile or the account link", async () => {
    await expect(
      typedSend({
        logins: [{ id: "login-1", email: KEY }],
        donors: [donor({ email: KEY, email_normalized: KEY })],
      }),
    ).resolves.toEqual({ allowed: true });
  });

  it.each([
    "normalize_email",
    "login_ids_at_address",
    "account_links",
    "donors",
  ])("throws, and so refuses, when the %s read fails", async (failing) => {
    await expect(
      typedSend(
        {
          ...LINKED_LOGIN,
          donors: [donor({ party_id: "party-1" })],
        },
        "transactional",
        { failing },
      ),
    ).rejects.toThrow("unavailable");
  });

  it("throws, and so refuses, when the address's login names more than one donor in the organization", async () => {
    await expect(
      typedSend({
        ...LINKED_LOGIN,
        donors: [
          donor({ party_id: "party-1" }),
          donor({ party_id: "party-1", do_not_contact: true }),
        ],
      }),
    ).rejects.toThrow(
      "Failed to load donor consent flags: a login names more than one donor.",
    );
  });
});
