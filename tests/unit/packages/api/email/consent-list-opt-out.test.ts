import { describe, expect, it } from "vitest";

import { evaluateEmailConsent } from "../../../../../packages/api/src/email/consent";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

import type { EmailConsentDecision } from "../../../../../packages/api/src/email/consent";

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const ELSEWHERE = "2f1e2d3c-4b5a-4968-8776-655443322110";
const DONOR = "3f1e2d3c-4b5a-4968-8776-655443322110";
const PRAYER_LETTER = "4f1e2d3c-4b5a-4968-8776-655443322110";
const ADDRESS = "ada@example.test";

type Row = Record<string, string | boolean | null>;

type Stored = {
  suppressions?: { suppression_type: string; group_id?: string | null }[];
  flags?: { do_not_email?: boolean; do_not_contact?: boolean };
};

function database({ suppressions = [], flags = {} }: Stored) {
  const store = strictTableClient<Row>({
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
    ["nothing", {}, { marketing: SENT, transactional: SENT, hardOnly: SENT }],
    [
      "do not contact",
      { flags: { do_not_contact: true } },
      {
        marketing: stopped("do_not_contact"),
        transactional: stopped("do_not_contact"),
        hardOnly: SENT,
      },
    ],
    [
      "do not email",
      { flags: { do_not_email: true } },
      {
        marketing: stopped("do_not_email"),
        transactional: SENT,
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
        hardOnly: SENT,
      },
    ],
    [
      "an opt-out from one list",
      only("unsubscribe", PRAYER_LETTER),
      {
        marketing: suppressed("unsubscribe"),
        transactional: SENT,
        hardOnly: SENT,
      },
    ],
    [
      "a block of a kind the gate does not know",
      only("paused", PRAYER_LETTER),
      { marketing: suppressed("paused"), transactional: SENT, hardOnly: SENT },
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
        hardOnly: suppressed("bounce"),
      },
    ],
    [
      "do not email and an opt-out",
      { ...only("unsubscribe"), flags: { do_not_email: true } },
      {
        marketing: stopped("do_not_email"),
        transactional: SENT,
        hardOnly: SENT,
      },
    ],
    [
      "do not contact and a complaint",
      { ...only("spam"), flags: { do_not_contact: true } },
      {
        marketing: stopped("do_not_contact"),
        transactional: stopped("do_not_contact"),
        hardOnly: suppressed("spam"),
      },
    ],
  ])("%s", async (_state, stored, expected) => {
    const answer = async (
      messageType: "marketing" | "transactional",
      hardSuppressionsOnly = false,
    ) =>
      await evaluateEmailConsent({
        supabaseAdmin: database(stored).client,
        tenantId: TENANT,
        email: ADDRESS,
        donorId: DONOR,
        hardSuppressionsOnly,
        messageType,
      });

    await expect(answer("marketing")).resolves.toEqual(expected.marketing);
    await expect(answer("transactional")).resolves.toEqual(
      expected.transactional,
    );
    await expect(answer("transactional", true)).resolves.toEqual(
      expected.hardOnly,
    );
  });
});
