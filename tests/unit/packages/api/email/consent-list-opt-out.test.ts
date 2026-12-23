import { describe, expect, it } from "vitest";

import {
  evaluateEmailConsent,
  evaluateEmailConsentRecord,
} from "../../../../../packages/api/src/email/consent";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

import type {
  EmailConsentDecision,
  EvaluateEmailConsentInput,
} from "../../../../../packages/api/src/email/consent";

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const ELSEWHERE = "2f1e2d3c-4b5a-4968-8776-655443322110";
const DONOR = "3f1e2d3c-4b5a-4968-8776-655443322110";
const PRAYER_LETTER = "4f1e2d3c-4b5a-4968-8776-655443322110";
const BUILDING_FUND = "5f1e2d3c-4b5a-4968-8776-655443322110";
const FOREIGN_LIST = "6f1e2d3c-4b5a-4968-8776-655443322110";
const DELETED_LIST = "7f1e2d3c-4b5a-4968-8776-655443322110";
const ADDRESS = "ada@example.test";

type Row = Record<string, string | boolean | null>;

type Stored = {
  suppressions?: { suppression_type: string; group_id?: string | null }[];
  flags?: { do_not_email?: boolean; do_not_contact?: boolean };
  listsUnreadable?: boolean;
};

function database({
  suppressions = [],
  flags = {},
  listsUnreadable = false,
}: Stored) {
  const tables = {
    donors: [
      {
        id: DONOR,
        tenant_id: TENANT,
        do_not_email: false,
        do_not_contact: false,
        ...flags,
      },
      {
        id: DONOR,
        tenant_id: ELSEWHERE,
        do_not_email: true,
        do_not_contact: true,
      },
    ],
    email_suppressions: [
      {
        id: "elsewhere",
        tenant_id: ELSEWHERE,
        email: ADDRESS,
        suppression_type: "manual",
        group_id: null,
      },
      ...suppressions.map((row, index) => ({
        id: `row-${index}`,
        tenant_id: TENANT,
        email: ADDRESS,
        group_id: null,
        ...row,
      })),
    ],
    email_suppression_groups: [
      { id: PRAYER_LETTER, tenant_id: TENANT },
      { id: BUILDING_FUND, tenant_id: TENANT },
      { id: FOREIGN_LIST, tenant_id: ELSEWHERE },
    ],
  };

  const store = strictTableClient<Row>(tables, {
    failures: listsUnreadable
      ? { email_suppression_groups: { message: "down" } }
      : {},
  });

  const client = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (pathname === "/rest/v1/rpc/mail_suppression_key") {
      return Response.json(ADDRESS);
    }

    const query = store.from(pathname.slice("/rest/v1/".length));

    for (const [column, filter] of searchParams) {
      if (column === "select") {
        query.select(filter);
      } else if (column === "limit") {
        query.limit(Number(filter));
      } else if (filter.startsWith("eq.")) {
        query.eq(column, filter.slice(3));
      } else if (filter.startsWith("in.(")) {
        query.in(column, filter.slice(4, -1).split(","));
      } else {
        throw new Error(`Unexpected filter ${column}=${filter}`);
      }
    }

    const { data, error } = await query;

    return error ? Response.json(error, { status: 400 }) : Response.json(data);
  });

  return { client, store };
}

type Answers = {
  marketing: EmailConsentDecision;
  transactional: EmailConsentDecision;
  receipt: EmailConsentDecision;
  hardOnly: EmailConsentDecision;
};

const SENT: EmailConsentDecision = { allowed: true };

const stopped = (
  reason: "do_not_contact" | "do_not_email",
): EmailConsentDecision => ({ allowed: false, reason });

const suppressed = (suppressionType: string): EmailConsentDecision => ({
  allowed: false,
  reason: "suppressed",
  suppressionType,
});

const only = (suppression_type: string, group_id: string | null = null) => ({
  suppressions: [{ suppression_type, group_id }],
});

describe("AL-2350: what each block of an address answers for a message that names no list", () => {
  it.each<[string, Stored, Answers]>([
    [
      "nothing",
      {},
      { marketing: SENT, transactional: SENT, receipt: SENT, hardOnly: SENT },
    ],
    [
      "do not contact",
      { flags: { do_not_contact: true } },
      {
        marketing: stopped("do_not_contact"),
        transactional: stopped("do_not_contact"),
        receipt: stopped("do_not_contact"),
        hardOnly: SENT,
      },
    ],
    [
      "do not email",
      { flags: { do_not_email: true } },
      {
        marketing: stopped("do_not_email"),
        transactional: SENT,
        receipt: stopped("do_not_email"),
        hardOnly: SENT,
      },
    ],
    ...["bounce", "spam", "manual"].flatMap(
      (type): [string, Stored, Answers][] =>
        [null, PRAYER_LETTER].map((group) => [
          group ? `a ${type} block that carries a list` : `a ${type} block`,
          only(type, group),
          {
            marketing: suppressed(type),
            transactional: suppressed(type),
            receipt: suppressed(type),
            hardOnly: suppressed(type),
          },
        ]),
    ),
    [
      "an opt-out with no list",
      only("unsubscribe"),
      {
        marketing: suppressed("unsubscribe"),
        transactional: SENT,
        receipt: SENT,
        hardOnly: SENT,
      },
    ],
    [
      "an opt-out from one list",
      only("unsubscribe", PRAYER_LETTER),
      {
        marketing: suppressed("unsubscribe"),
        transactional: SENT,
        receipt: SENT,
        hardOnly: SENT,
      },
    ],
    [
      "a block of a kind the gate does not know",
      only("paused", PRAYER_LETTER),
      {
        marketing: suppressed("paused"),
        transactional: SENT,
        receipt: SENT,
        hardOnly: SENT,
      },
    ],
    [
      "an opt-out followed by a bounce",
      {
        suppressions: [
          { suppression_type: "unsubscribe" },
          { suppression_type: "bounce" },
        ],
      },
      {
        marketing: suppressed("bounce"),
        transactional: suppressed("bounce"),
        receipt: suppressed("bounce"),
        hardOnly: suppressed("bounce"),
      },
    ],
    [
      "do not email and an opt-out",
      { ...only("unsubscribe"), flags: { do_not_email: true } },
      {
        marketing: stopped("do_not_email"),
        transactional: SENT,
        receipt: stopped("do_not_email"),
        hardOnly: SENT,
      },
    ],
    [
      "do not email and a bounce",
      { ...only("bounce"), flags: { do_not_email: true } },
      {
        marketing: suppressed("bounce"),
        transactional: suppressed("bounce"),
        receipt: suppressed("bounce"),
        hardOnly: suppressed("bounce"),
      },
    ],
    [
      "do not contact and do not email",
      { flags: { do_not_contact: true, do_not_email: true } },
      {
        marketing: stopped("do_not_contact"),
        transactional: stopped("do_not_contact"),
        receipt: stopped("do_not_contact"),
        hardOnly: SENT,
      },
    ],
    [
      "do not contact and a complaint",
      { ...only("spam"), flags: { do_not_contact: true } },
      {
        marketing: stopped("do_not_contact"),
        transactional: stopped("do_not_contact"),
        receipt: stopped("do_not_contact"),
        hardOnly: suppressed("spam"),
      },
    ],
  ])("%s", async (_state, stored, expected) => {
    const answer = async (
      messageType: "marketing" | "transactional",
      options: Pick<
        EvaluateEmailConsentInput,
        "hardSuppressionsOnly" | "receipt"
      > = {},
    ) =>
      await evaluateEmailConsent({
        supabaseAdmin: database(stored).client,
        tenantId: TENANT,
        email: ADDRESS,
        donorId: DONOR,
        messageType,
        ...options,
      });

    await expect(answer("marketing")).resolves.toEqual(expected.marketing);
    await expect(answer("transactional")).resolves.toEqual(
      expected.transactional,
    );
    await expect(answer("transactional", { receipt: true })).resolves.toEqual(
      expected.receipt,
    );
    await expect(
      answer("transactional", { hardSuppressionsOnly: true }),
    ).resolves.toEqual(expected.hardOnly);
  });
});

const askAbout = async (
  stored: Stored,
  suppressionGroupId: string | null | undefined,
  messageType: "marketing" | "transactional" = "marketing",
) => {
  const { client, store } = database(stored);

  const decision = await evaluateEmailConsent({
    supabaseAdmin: client,
    tenantId: TENANT,
    email: ADDRESS,
    donorId: DONOR,
    messageType,
    suppressionGroupId,
  });

  return { decision, calls: store.calls };
};

const optOuts = (...groups: (string | null)[]): Stored => ({
  suppressions: groups.map((group_id) => ({
    suppression_type: "unsubscribe",
    group_id,
  })),
});

describe("AL-2350: an opt-out from one list stops that list only", () => {
  it.each<[string, Stored, EmailConsentDecision]>([
    ["no opt-out", {}, SENT],
    ["an opt-out from another list", optOuts(BUILDING_FUND), SENT],
    [
      "an opt-out from this list",
      optOuts(PRAYER_LETTER),
      suppressed("unsubscribe"),
    ],
    [
      "opt-outs from another list and this one",
      optOuts(BUILDING_FUND, PRAYER_LETTER),
      suppressed("unsubscribe"),
    ],
    [
      "an opt-out from another list and one from all marketing",
      optOuts(BUILDING_FUND, null),
      suppressed("unsubscribe"),
    ],
    ["an older opt-out with no list", optOuts(null), suppressed("unsubscribe")],
    [
      "an opt-out from a list that no longer exists",
      optOuts(DELETED_LIST),
      suppressed("unsubscribe"),
    ],
    [
      "an opt-out from another organization's list",
      optOuts(FOREIGN_LIST),
      suppressed("unsubscribe"),
    ],
    ...["bounce", "spam", "manual", "paused"].map(
      (type): [string, Stored, EmailConsentDecision] => [
        `a ${type} block that carries another list`,
        only(type, BUILDING_FUND),
        suppressed(type),
      ],
    ),
    [
      "an opt-out from another list and a paused block that carries it",
      {
        suppressions: [
          { suppression_type: "unsubscribe", group_id: BUILDING_FUND },
          { suppression_type: "paused", group_id: BUILDING_FUND },
        ],
      },
      suppressed("paused"),
    ],
    [
      "do not email and an opt-out from another list",
      { ...optOuts(BUILDING_FUND), flags: { do_not_email: true } },
      stopped("do_not_email"),
    ],
    [
      "do not contact and an opt-out from another list",
      { ...optOuts(BUILDING_FUND), flags: { do_not_contact: true } },
      stopped("do_not_contact"),
    ],
  ])(
    "marketing sent to one list answers for %s",
    async (_state, stored, expected) => {
      const { decision } = await askAbout(stored, PRAYER_LETTER);

      expect(decision).toEqual(expected);
    },
  );

  it.each([
    ["no list", undefined],
    ["an empty list", null],
    ["a list that does not exist", DELETED_LIST],
    ["another organization's list", FOREIGN_LIST],
  ])(
    "marketing that names %s is stopped by an opt-out from any list",
    async (_named, list) => {
      const { decision } = await askAbout(optOuts(BUILDING_FUND), list);

      expect(decision).toEqual(suppressed("unsubscribe"));
    },
  );

  it("sends a receipt whatever list it names, without reading the lists", async () => {
    const { decision, calls } = await askAbout(
      optOuts(PRAYER_LETTER, null),
      PRAYER_LETTER,
      "transactional",
    );

    expect(decision).toEqual(SENT);
    expect(calls).not.toContain("from:email_suppression_groups");
  });

  it("refuses by throwing when the lists cannot be read", async () => {
    await expect(
      askAbout(
        { ...optOuts(BUILDING_FUND), listsUnreadable: true },
        PRAYER_LETTER,
      ),
    ).rejects.toThrow("Failed to load email suppression");
  });

  it("still sends a receipt, and still finds a bounce, for an address that left 149 lists", async () => {
    const left = Array.from({ length: 149 }, () => ({
      suppression_type: "unsubscribe",
      group_id: BUILDING_FUND,
    }));

    const receipt = await askAbout(
      { suppressions: left },
      null,
      "transactional",
    );

    const bounced = await askAbout(
      { suppressions: [...left, { suppression_type: "bounce" }] },
      null,
      "transactional",
    );

    expect(receipt.decision).toEqual(SENT);
    expect(bounced.decision).toEqual(suppressed("bounce"));
  });
});

const recordOf = async (
  stored: Stored,
  input: Pick<EvaluateEmailConsentInput, "messageType"> &
    Partial<EvaluateEmailConsentInput>,
) =>
  await evaluateEmailConsentRecord({
    supabaseAdmin: database(stored).client,
    tenantId: TENANT,
    email: ADDRESS,
    donorId: DONOR,
    ...input,
  });

const NO_FLAGS = {
  donor_found: true,
  do_not_contact: false,
  do_not_email: false,
};

const RULE = "2026-12-23.receipts";

describe("AL-2350: the consent record keeps the lists that decided a marketing message", () => {
  const sent = { allowed: true, reason: null, suppression_type: null };

  const refused = {
    allowed: false,
    reason: "suppressed",
    suppression_type: "unsubscribe",
  };

  it.each([
    ["the address left another list", BUILDING_FUND, PRAYER_LETTER, sent],
    ["the address left this list", PRAYER_LETTER, PRAYER_LETTER, refused],
    [
      "the message names a list not found",
      BUILDING_FUND,
      DELETED_LIST,
      refused,
    ],
    ["the message names no list", BUILDING_FUND, null, refused],
    ["the opt-out names no list", null, PRAYER_LETTER, refused],
  ])("%s", async (_case, left, named, outcome) => {
    await expect(
      recordOf(optOuts(left), {
        messageType: "marketing",
        suppressionGroupId: named,
      }),
    ).resolves.toStrictEqual({
      ...outcome,
      flags: NO_FLAGS,
      suppressions: [{ id: "row-0", type: "unsubscribe", group_id: left }],
      suppression_group_id: named,
      message_type: "marketing",
      rule_version: RULE,
    });
  });

  it("writes null when the caller leaves the list out", async () => {
    await expect(
      recordOf({}, { messageType: "marketing" }),
    ).resolves.toStrictEqual({
      ...sent,
      flags: NO_FLAGS,
      suppressions: [],
      suppression_group_id: null,
      message_type: "marketing",
      rule_version: RULE,
    });
  });

  it("names the list on a refusal that no list decided", async () => {
    await expect(
      recordOf(
        { ...optOuts(BUILDING_FUND), flags: { do_not_contact: true } },
        { messageType: "marketing", suppressionGroupId: PRAYER_LETTER },
      ),
    ).resolves.toMatchObject({
      allowed: false,
      reason: "do_not_contact",
      suppressions: [{ group_id: BUILDING_FUND }],
      suppression_group_id: PRAYER_LETTER,
    });
  });

  it.each([
    ["transactional", "transactional", false, RULE],
    ["hard-suppression", "transactional", true, "2026-12-05.hard-suppressions"],
    [
      "hard-suppression marketing",
      "marketing",
      true,
      "2026-12-05.hard-suppressions",
    ],
  ] as const)(
    "leaves a %s record as it was",
    async (_kind, messageType, hardSuppressionsOnly, rule_version) => {
      await expect(
        recordOf(optOuts(PRAYER_LETTER), {
          messageType,
          hardSuppressionsOnly,
          suppressionGroupId: PRAYER_LETTER,
        }),
      ).resolves.toStrictEqual({
        ...sent,
        flags: { ...NO_FLAGS, donor_found: !hardSuppressionsOnly },
        suppressions: [{ id: "row-0", type: "unsubscribe" }],
        message_type: messageType,
        rule_version,
      });
    },
  );
});
