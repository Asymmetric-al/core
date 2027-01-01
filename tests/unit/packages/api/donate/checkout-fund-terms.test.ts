import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createGivingConfigHandler } from "../../../../../packages/api/src/donate/guest/config-handler";
import { createGuestIntakeHandler } from "../../../../../packages/api/src/donate/guest/intake-handler";
import { createRecurringIntakeHandler } from "../../../../../packages/api/src/donate/guest/recurring-intake-handler";
import type { RecurringRpcArgs } from "../../../../../packages/api/src/donate/guest/recurring-intake-handler";
import {
  earlierBody,
  earlierShownTermsContact,
} from "./release-before-missionary-words";

const FUND = "11111111-1111-4111-8111-1111111111ab";
const OTHER_FUND = "22222222-2222-4222-8222-222222222222";
const DIGEST = "a".repeat(64);
const NEW_DIGEST = "b".repeat(64);
const GUEST_HOST = "give.example.org";
const CORE = "give.asymmetric.al";

const ACTOR = {
  user_id: "77777777-7777-4777-8777-777777777777",
  email: "dana@example.test",
  email_confirmed: true,
};

const WORDS = "Clean water\nWells in the north";

const saved = (values: JsonObject = {}): JsonObject => ({
  fund_id: FUND,
  name: "Clean water",
  text: WORDS,
  reference: { kind: "checkout_fund_terms", version: 1, fund_id: FUND },
  digest: DIGEST,
  ...values,
});

const shown = {
  fundId: FUND,
  name: "Clean water",
  text: WORDS,
  digest: DIGEST,
};

const TERMS_CHANGED = {
  code: "22023",
  message: "terms_changed",
  details: JSON.stringify([
    saved({
      name: "Clean water and schools",
      text: "Clean water and schools",
      digest: NEW_DIGEST,
    }),
  ]),
};

const NEW_TERMS = {
  fundId: FUND,
  name: "Clean water and schools",
  text: "Clean water and schools",
  digest: NEW_DIGEST,
};

const WORKER = "33333333-3333-4333-8333-333333333333";

const STATEMENT =
  "Your gift supports the ministry of the missionary you chose.\nHope Mission is responsible for how all gifts are used.";

const savedStatement = (values: JsonObject = {}): JsonObject => ({
  missionary: true,
  text: STATEMENT,
  reference: {
    kind: "checkout_missionary_terms",
    version: 1,
    legal_entity_id: OTHER_FUND,
    statement_version: 1,
  },
  digest: DIGEST,
  lines: [1],
  ...values,
});

const shownStatement = {
  missionary: true,
  text: STATEMENT,
  digest: DIGEST,
  lines: [1],
};

const missionaryTermsFor = (lines: number[]): JsonObject => ({
  missionaryTerms: { digest: DIGEST, lines },
});

const contact = z.looseObject({ email: z.string() });

const sentGift = z.union([
  z.object({ p_contact: contact }).transform((args) => args.p_contact),
  z
    .object({ p_request: z.object({ contact }) })
    .transform((args) => args.p_request.contact),
  z
    .object({ p_req: z.object({ contact }) })
    .transform((args) => args.p_req.contact),
]);

type Failure = { code?: string; message: string; details?: string };

const post = (host: string, path: string, payload: unknown) =>
  new Request(`https://${host}${path}`, {
    method: "POST",
    headers: { host, "x-forwarded-for": "198.51.100.4" },
    body: JSON.stringify(payload),
  });

const isLimit = (fn: string, args: RecurringRpcArgs) =>
  fn === "take_intake_attempt" || args.p_step === "limit";

function config(terms: unknown, signedIn = false, current: JsonObject = {}) {
  const row = {
    connected_account_id: "acct_alpha1",
    way_back_host: null,
    recipient_name: "Clean water",
  };

  const rpc = vi.fn(
    async (fn: string, _args: JsonObject, _signal?: AbortSignal) => {
      if (fn === "checkout_shown_terms") {
        if (terms instanceof Error) {
          throw terms;
        }

        return { data: { ...row, ...current, fund_terms: terms }, error: null };
      }

      return {
        data: signedIn ? { ...row, fund_terms: terms } : [row],
        error: null,
      };
    },
  );

  const handler = createGivingConfigHandler({
    enabled: () => true,
    publishableKey: () => "pk_test_51abc",
    rpc: () => rpc,
    resolveActor: async () => ACTOR,
  });

  const ask = async (targets: JsonObject[] = [{ fundId: FUND }]) => {
    const response = await handler(
      post(signedIn ? CORE : GUEST_HOST, "/api/checkout/config", {
        targets,
        surface: signedIn ? "donor_account" : "website",
      }),
    );

    expect(response.status).toBe(200);

    const body: unknown = await response.json();

    return body;
  };

  return { ask, handler, rpc };
}

function gift(monthly: boolean, signedIn: boolean, error: Failure) {
  const rpc = vi.fn(async (fn: string, args: RecurringRpcArgs) => {
    if (isLimit(fn, args)) {
      return { data: { admitted: true }, error: null };
    }

    return args.p_step === "check"
      ? { data: { state: "clear" }, error: null }
      : { data: null, error };
  });

  const stripe = vi.fn(async () => null);

  const common = {
    enabled: () => true,
    challengeSecret: () => "test",
    verifyChallenge: async () => ({ ok: true as const }),
    rpc: () => rpc,
    resolveActor: async () => ACTOR,
  };

  const handler = monthly
    ? createRecurringIntakeHandler({
        ...common,
        dispatch: { sendOperation: stripe },
        invoices: { retrieveInvoiceClientSecret: stripe },
      })
    : createGuestIntakeHandler({
        ...common,
        sendFirst: stripe,
        clientSecret: stripe,
      });

  const send = (values: JsonObject = {}) =>
    handler(
      post(
        signedIn ? CORE : GUEST_HOST,
        monthly ? "/api/donate/recurring" : "/api/donate",
        {
          key: randomUUID(),
          mode: signedIn ? "signed_in" : "guest",
          surface: signedIn ? "donor_account" : "website",
          lines: [{ fundId: FUND, amountCents: 2500 }],
          coverFees: false,
          paymentMethod: "card",
          isAnonymous: false,
          contact: { email: "gail@example.test" },
          challengeToken: "test",
          ...(monthly && { cadence: "monthly", anchorDate: "2027-01-31" }),
          ...values,
        },
      ),
    );

  const sentContact = () => {
    const call = rpc.mock.calls.find(
      ([fn, args]) => !isLimit(fn, args) && args.p_step !== "check",
    );

    return sentGift.parse(call?.[1]);
  };

  return { send, stripe, sentContact };
}

describe("AL-695: the words for each fund come with the checkout config", () => {
  it.each([
    ["a guest", false],
    ["a signed-in giver", true],
  ])("%s gets the saved words and their digest", async (_who, signedIn) => {
    const t = config([saved()], signedIn);
    await expect(t.ask()).resolves.toMatchObject({ fundTerms: [shown] });
    expect(t.rpc.mock.calls.map(([fn]) => fn)).toEqual(
      signedIn
        ? ["signed_in_gift_for_fund", "signed_in_giver_starts_unnamed"]
        : [
            "checkout_giving_config",
            "checkout_shown_terms",
            "checkout_card_fee",
          ],
    );
  });

  it("a signed-in giver gets the organization's statement for a missionary", async () => {
    const t = config([savedStatement()], true);
    await expect(t.ask([{ missionaryId: WORKER }])).resolves.toHaveProperty(
      "fundTerms",
      [shownStatement],
    );
    expect(t.rpc.mock.calls.map(([fn]) => fn)).toEqual([
      "signed_in_gift_for_worker",
      "signed_in_giver_starts_unnamed",
    ]);
  });

  it.each([
    ["none", []],
    ["a database from before them", undefined],
    ["a statement without words", [savedStatement({ text: null })]],
    ["a statement of another shape", [savedStatement({ missionary: "Ada" })]],
    ["a statement for no line", [savedStatement({ lines: [] })]],
    ["a read that fails", new Error("offline")],
    ["another shape", { fund: "words" }],
    ["no digest", [saved({ digest: "short" })]],
    ["a hidden direction mark", [saved({ text: "Clean\u202Ewater" })]],
    ["blank words", [saved({ text: " \n " })]],
    ["far too long", [saved({ text: "a".repeat(3000) })]],
  ])(
    "the checkout opens without words when there are: %s",
    async (_why, terms) => {
      const answer = await config(terms).ask();
      expect(answer).toMatchObject({ connectedAccountId: "acct_alpha1" });
      expect(answer).not.toHaveProperty("fundTerms");
    },
  );
});

describe("AL-695: the second read of a guest's checkout", () => {
  it("never restores the old recipient when the new snapshot contains an invalid name", async () => {
    const { handler } = config([savedStatement()], false, {
      recipient_name: 7,
    });

    const answer = await handler(
      post(GUEST_HOST, "/api/checkout/config", { targets: [{ fundId: FUND }] }),
    );

    expect(answer.status).toBe(503);
    await expect(answer.json()).resolves.toEqual({
      error: "giving_unavailable",
    });
  });

  it("uses the whole admitted answer, including a withdrawn name, even with no words", async () => {
    const t = config([], false, {
      connected_account_id: "acct_beta2",
      way_back_host: "new.example.org",
      recipient_name: null,
    });

    await expect(t.ask()).resolves.toEqual({
      publishableKey: "pk_test_51abc",
      connectedAccountId: "acct_beta2",
      wayBackHost: "new.example.org",
      recipientName: null,
    });
  });

  it("is made for a gift to a missionary too, and gives the organization's statement", async () => {
    const t = config([savedStatement()]);
    const answer = await t.ask([{ missionaryId: WORKER }]);
    expect(answer).toMatchObject({ connectedAccountId: "acct_alpha1" });
    expect(answer).toHaveProperty("fundTerms", [shownStatement]);
    expect(t.rpc.mock.calls.map(([fn]) => fn)).toEqual([
      "checkout_giving_config",
      "checkout_shown_terms",
      "checkout_card_fee",
    ]);
    expect(t.rpc.mock.calls[1]?.[1]).toMatchObject({
      p_targets: { with_config: [{ missionary_id: WORKER }] },
    });
  });

  it("is made once for several targets", async () => {
    const t = config([saved(), savedStatement({ lines: [2, 3] })]);
    await expect(
      t.ask([
        { fundId: FUND },
        { missionaryId: WORKER },
        { missionaryId: OTHER_FUND },
      ]),
    ).resolves.toHaveProperty("fundTerms", [
      shown,
      { ...shownStatement, lines: [2, 3] },
    ]);
    expect(t.rpc.mock.calls.map(([fn]) => fn)).toEqual([
      "checkout_giving_config",
      "checkout_shown_terms",
      "checkout_card_fee",
    ]);
  });

  it("opens the checkout without words when the read takes too long", async () => {
    const t = config([saved()]);
    vi.useFakeTimers();

    try {
      const real = t.rpc.getMockImplementation();
      t.rpc.mockImplementation((...args) =>
        args[0] === "checkout_shown_terms"
          ? Promise.withResolvers<never>().promise
          : (real?.(...args) ?? Promise.reject(new Error("no answer"))),
      );
      const asked = t.ask();
      await vi.advanceTimersByTimeAsync(60_000);
      await expect(asked).resolves.not.toHaveProperty("fundTerms");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe.each([
  ["one-time", false],
  ["monthly", true],
])("AL-695: a %s gift and the words the donor saw", (_kind, monthly) => {
  it.each([
    ["guest", false],
    ["signed-in", true],
  ])(
    "a %s gift sends the digest of each fund and no words",
    async (_who, signedIn) => {
      const t = gift(monthly, signedIn, TERMS_CHANGED);

      await t.send({
        fundTerms: [
          { fundId: FUND.toUpperCase(), digest: DIGEST, text: "My own words" },
          { fundId: OTHER_FUND, digest: NEW_DIGEST },
        ],
      });

      expect(t.sentContact()).toMatchObject({
        shown_terms: { [FUND]: DIGEST, [OTHER_FUND]: NEW_DIGEST },
      });
      expect(JSON.stringify(t.sentContact())).not.toContain("My own words");
    },
  );

  it.each([
    ["guest", false],
    ["signed-in", true],
  ])(
    "a %s gift sends the digest of the statement with the lines it was shown for, and not for whom",
    async (_who, signedIn) => {
      const t = gift(monthly, signedIn, TERMS_CHANGED);

      const missionaryTerms = {
        digest: NEW_DIGEST,
        lines: [1, 3],
        text: "My own words",
      };

      const lines = [WORKER, FUND, WORKER].map((id) => ({
        [id === FUND ? "fundId" : "missionaryId"]: id,
        amountCents: 2500,
      }));

      await t.send({
        lines,
        fundTerms: [{ fundId: FUND, digest: DIGEST }],
        missionaryTerms,
      });
      expect(t.sentContact().shown_terms).toStrictEqual({
        missionary: { digest: NEW_DIGEST, lines: [1, 3] },
        [FUND]: DIGEST,
      });

      const alone = gift(monthly, signedIn, TERMS_CHANGED);
      await alone.send({ lines, missionaryTerms });
      expect(alone.sentContact().shown_terms).toStrictEqual({
        missionary: { digest: NEW_DIGEST, lines: [1, 3] },
      });
    },
  );

  it("a server of the release before takes the same gift and keeps the words of its funds", async () => {
    const lines = [
      { missionaryId: WORKER, amountCents: 2500 },
      { fundId: FUND, amountCents: 2500 },
    ];

    const { fundTerms, ...body } = earlierBody(monthly).parse({
      key: randomUUID(),
      mode: "guest",
      surface: "website",
      lines,
      coverFees: false,
      paymentMethod: "card",
      isAnonymous: false,
      contact: { email: "gail@example.test" },
      challengeToken: "test",
      ...(monthly && { cadence: "monthly", anchorDate: "2027-01-31" }),
      fundTerms: [{ fundId: FUND, digest: DIGEST }],
      missionaryTerms: { digest: NEW_DIGEST, lines: [1] },
    });

    expect(body.lines).toStrictEqual(lines);
    expect(earlierShownTermsContact(fundTerms)).toStrictEqual({
      shown_terms: { [FUND]: DIGEST },
    });
  });

  it.each([
    ["guest", false],
    ["signed-in", true],
  ])(
    "answers a %s giver with the new statement before any call to Stripe",
    async (_who, signedIn) => {
      const t = gift(monthly, signedIn, {
        ...TERMS_CHANGED,
        details: JSON.stringify([
          savedStatement({ text: "New words", digest: NEW_DIGEST }),
        ]),
      });

      const response = await t.send({
        lines: [{ missionaryId: WORKER, amountCents: 2500 }],
        missionaryTerms: { digest: DIGEST, lines: [1] },
      });

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toStrictEqual({
        error: "terms_changed",
        fundTerms: [
          { ...shownStatement, text: "New words", digest: NEW_DIGEST },
        ],
      });
      expect(t.stripe).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["an older page sends none", {}],
    ["they are empty", { fundTerms: [] }],
    ["they have another shape", { fundTerms: "words" }],
    ["a digest is malformed", { fundTerms: [{ fundId: FUND, digest: "x" }] }],
    ["one names no fund", { fundTerms: [{ digest: DIGEST }] }],
    ["the statement has no digest", { missionaryTerms: { lines: [1] } }],
    ["the statement names no line", missionaryTermsFor([])],
    ["the statement names a line before the first", missionaryTermsFor([0])],
    ["the statement names part of a line", missionaryTermsFor([1.5])],
    ["the statement names a line past the last", missionaryTermsFor([100])],
  ])("the gift goes on without digests when %s", async (_why, values) => {
    const t = gift(monthly, false, TERMS_CHANGED);
    await t.send(values);
    expect(t.sentContact()).toMatchObject({ email: "gail@example.test" });
    expect(t.sentContact()).not.toHaveProperty("shown_terms");
  });

  it.each([
    ["guest", false],
    ["signed-in", true],
  ])(
    "answers a %s giver with the new words before any call to Stripe",
    async (_who, signedIn) => {
      const t = gift(monthly, signedIn, TERMS_CHANGED);

      const response = await t.send({
        fundTerms: [{ fundId: FUND, digest: DIGEST }],
      });

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toEqual({
        error: "terms_changed",
        fundTerms: [NEW_TERMS],
      });
      expect(t.stripe).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, "not json", "{}", "[]"])(
    "says the words are gone when the database names none it can show (%s)",
    async (details) => {
      const t = gift(monthly, false, { ...TERMS_CHANGED, details });

      const response = await t.send({
        fundTerms: [{ fundId: FUND, digest: DIGEST }],
      });

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toEqual({
        error: "terms_changed",
        fundTerms: [],
      });
    },
  );
});
