import { isText } from "../../../../../packages/auth/guards";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createGivingConfigHandler } from "../../../../../packages/api/src/donate/guest/config-handler";
import type { GivingConfigDeps } from "../../../../../packages/api/src/donate/guest/config-handler";
import { createGuestIntakeHandler } from "../../../../../packages/api/src/donate/guest/intake-handler";
import type { GuestIntakeDeps } from "../../../../../packages/api/src/donate/guest/intake-handler";
import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

const FUND = "11111111-1111-4111-8111-111111111111";
const WORKER = "22222222-2222-4222-8222-222222222222";
const INTAKE = "33333333-3333-4333-8333-333333333333";
const OPERATION = "44444444-4444-4444-8444-444444444444";
const SITE = "66666666-6666-4666-8666-666666666666";
const CORE = "give.asymmetric.al";
const ORGANIZATION = "give.example.org";

const ACTOR = {
  user_id: "77777777-7777-4777-8777-777777777777",
  email: "dana@example.test",
  email_confirmed: true,
};

const NAME_SETTING_CALL = {
  fn: "signed_in_giver_starts_unnamed",
  step: undefined,
  args: {
    p_fund_id: FUND,
    p_missionary_id: null,
    p_user_id: ACTOR.user_id,
  },
};

type Answer = {
  data: unknown;
  error: { code?: string; message: string; details?: string } | null;
};

type RpcArgs = JsonObject;

type Call = { fn: string; step?: string; args: RpcArgs };

const ok = (data: unknown): Answer => ({ data, error: null });

const refused = (code: string, message: string) => ({
  data: null,
  error: { code, message },
});

const configRequest = z.object({ p_request: z.looseObject({}) });

const CREATED = {
  outcome: "created",
  donation_id: INTAKE,
  operation_id: OPERATION,
  amount: 2500,
  provider_account: "acct_alpha1",
  payment_intent: null,
  gift_state: "open",
};

function rpcFor(answers: Record<string, Answer | undefined>) {
  const calls: Call[] = [];

  const rpc = vi.fn(
    async (fn: string, args: RpcArgs, _signal?: AbortSignal) => {
      const step = isText(args.p_step) ? args.p_step : undefined;
      calls.push({ fn, step, args });

      return (
        answers[step ? `${fn}:${step}` : fn] ??
        answers[step ?? fn] ??
        refused("XX000", "unexpected_call")
      );
    },
  );

  return { rpc, calls };
}

const SIGNED_IN_FLOW = {
  limit: ok({ admitted: true, retry_after_seconds: null }),
  check: ok({ state: "clear" }),
  checked_begin: ok(CREATED),
  begin: ok(CREATED),
  guest_way: ok({ way_back_host: ORGANIZATION }),
};

function intakeBody(overrides: Record<string, Json | undefined> = {}) {
  return {
    key: "browser-key-0001",
    mode: "signed_in",
    surface: "donor_account",
    lines: [{ fundId: FUND, amountCents: 2500 }],
    coverFees: false,
    paymentMethod: "card",
    isAnonymous: false,
    sourceCode: null,
    contact: { email: "body-says@example.test" },
    challengeToken: "token-1",
    sourceSiteId: SITE,
    ...overrides,
  };
}

function post(
  host: string,
  path: string,
  payload: unknown,
  facts: Record<string, string> = {},
) {
  return new Request(`https://${host}${path}`, {
    method: "POST",
    headers: {
      host,
      "content-type": "application/json",
      "x-forwarded-for": "198.51.100.4",
      ...facts,
    },
    body: JSON.stringify(payload),
  });
}

function intake(
  answers: Record<string, Answer | undefined>,
  actor: typeof ACTOR | null,
) {
  const { rpc, calls } = rpcFor(answers);
  const resolveActor = vi.fn(async () => actor);
  const sendFirst = vi.fn(async () => ({ paymentIntentId: "pi_first1" }));
  const clientSecret = vi.fn(async () => "pi_first1_secret_abc");

  const deps = {
    enabled: () => true,
    challengeSecret: () => "1x0000000000000000000000000000000AA",
    verifyChallenge: vi.fn(async () => ({ ok: true as const })),
    rpc: () => rpc,
    resolveActor,
    sendFirst,
    clientSecret,
  } satisfies GuestIntakeDeps;

  return {
    handler: createGuestIntakeHandler(deps),
    rpc,
    calls,
    resolveActor,
    sendFirst,
    clientSecret,
  };
}

function config(
  answers: Record<string, Answer | undefined>,
  actor: typeof ACTOR | null,
) {
  const { rpc, calls } = rpcFor(answers);
  const resolveActor = vi.fn(async () => actor);

  const deps = {
    enabled: () => true,
    publishableKey: () => "pk_test_abc123",
    rpc: () => rpc,
    resolveActor,
  } satisfies GivingConfigDeps;

  return { handler: createGivingConfigHandler(deps), rpc, calls, resolveActor };
}

describe("AL-2671 N5 part 2 PR 2: a signed-in gift on Core enters by its designation", () => {
  it("giving disabled answers before resolving the session actor", async () => {
    const resolveActor = vi.fn(async () => ACTOR);

    const handler = createGivingConfigHandler({
      enabled: () => false,
      publishableKey: () => "pk_test_abc123",
      rpc: () => vi.fn(async () => ({ data: null, error: null })),
      resolveActor,
    });

    const response = await handler(
      post(CORE, "/api/checkout/config", {
        surface: "donor_account",
        targets: [{ fundId: FUND }],
      }),
    );

    expect(response.status).toBe(503);
    expect(resolveActor).not.toHaveBeenCalled();
  });

  describe("intake", () => {
    it("on Core's name, nobody signed in answers 401 before any call, for a known or an absent designation", async () => {
      for (const fund of [FUND, "99999999-9999-4999-8999-999999999999"]) {
        const t = intake(SIGNED_IN_FLOW, null);

        const response = await t.handler(
          post(
            CORE,
            "/api/donate",
            intakeBody({ lines: [{ fundId: fund, amountCents: 2500 }] }),
          ),
        );

        expect(response.status, fund).toBe(401);
        await expect(response.json()).resolves.toEqual({
          error: "sign_in_required",
        });
        expect(t.rpc).not.toHaveBeenCalled();
      }

      const guest = intake(SIGNED_IN_FLOW, null);

      const asGuest = await guest.handler(
        post(
          CORE,
          "/api/donate",
          intakeBody({ mode: "guest", surface: "website" }),
        ),
      );

      expect(asGuest.status).toBe(400);
      await expect(asGuest.json()).resolves.toEqual({
        error: "invalid_request",
      });
      expect(guest.resolveActor).not.toHaveBeenCalled();
      expect(guest.rpc).not.toHaveBeenCalled();
    });

    it("on Core's name the challenge is checked before the session is read: a failed challenge answers challenge_failed and reads no session", async () => {
      const t = intake(SIGNED_IN_FLOW, ACTOR);

      const failing = createGuestIntakeHandler({
        enabled: () => true,
        challengeSecret: () => "1x0000000000000000000000000000000AA",
        verifyChallenge: vi.fn(async () => ({
          ok: false as const,
          reason: "invalid" as const,
        })),
        rpc: () => t.rpc,
        resolveActor: t.resolveActor,
        sendFirst: t.sendFirst,
        clientSecret: t.clientSecret,
      });

      const response = await failing(post(CORE, "/api/donate", intakeBody()));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        error: "challenge_failed",
      });
      expect(t.resolveActor).not.toHaveBeenCalled();
      expect(t.rpc).not.toHaveBeenCalled();
    });

    it("on Core's name, a signed-in gift takes the limit, the repeat check and the gift through the first line's wrapper, with the session's actor, never the body's", async () => {
      const t = intake(SIGNED_IN_FLOW, ACTOR);
      const response = await t.handler(post(CORE, "/api/donate", intakeBody()));
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        intakeId: INTAKE,
        clientSecret: "pi_first1_secret_abc",
        connectedAccountId: "acct_alpha1",
      });
      expect(t.calls.map((c) => `${c.fn}:${c.step}`)).toEqual([
        "signed_in_gift_for_fund:limit",
        "signed_in_gift_for_fund:check",
        "signed_in_gift_for_fund:checked_begin",
      ]);

      for (const c of t.calls) {
        expect(c.args.p_fund_id).toBe(FUND);
        expect(c.args.p_request).toMatchObject({
          host: CORE,
          key: "browser-key-0001",
          actor: ACTOR,
          source_site: SITE,
          address: "198.51.100.4",
          lines: [{ fund_id: FUND, amount: 2500 }],
          fee_cover: 0,
        });
      }

      const call = t.calls[2];
      assert.isDefined(call);
      expect(call.args.p_request).toMatchObject({
        repeat_check: "clear",
      });
      expect(t.sendFirst).toHaveBeenCalledWith(OPERATION);
    });

    it("a gift whose first line is a worker goes through the worker wrapper", async () => {
      const t = intake(SIGNED_IN_FLOW, ACTOR);

      const response = await t.handler(
        post(
          CORE,
          "/api/donate",
          intakeBody({ lines: [{ missionaryId: WORKER, amountCents: 2500 }] }),
        ),
      );

      expect(response.status).toBe(200);
      expect(new Set(t.calls.map((c) => c.fn))).toEqual(
        new Set(["signed_in_gift_for_worker"]),
      );
      const call1 = t.calls[0];
      assert.isDefined(call1);
      expect(call1.args.p_missionary_id).toBe(WORKER);
    });

    it("AL-2681: signed-in intake passes trimmed legal first and last name to the designation wrapper, maps blank names to null, and refuses control characters with 400", async () => {
      const t = intake(SIGNED_IN_FLOW, ACTOR);

      const response = await t.handler(
        post(
          CORE,
          "/api/donate",
          intakeBody({
            contact: {
              email: "dana@example.test",
              firstName: "  Ada  ",
              lastName: "  Lovelace ",
            },
          }),
        ),
      );

      expect(response.status).toBe(200);

      for (const c of t.calls) {
        expect(c.args.p_request).toMatchObject({
          contact: {
            email: "dana@example.test",
            first_name: "Ada",
            last_name: "Lovelace",
            address: null,
          },
        });
      }

      const blank = intake(SIGNED_IN_FLOW, ACTOR);

      const blankRes = await blank.handler(
        post(
          CORE,
          "/api/donate",
          intakeBody({
            contact: {
              email: "dana@example.test",
              firstName: "   ",
              lastName: "",
            },
          }),
        ),
      );

      expect(blankRes.status).toBe(200);
      const call2 = blank.calls[2];
      assert.isDefined(call2);
      expect(call2.args.p_request).toMatchObject({
        contact: {
          email: "dana@example.test",
          first_name: null,
          last_name: null,
          address: null,
        },
      });

      for (const badName of ["Ada\u0000", "Ada\u202ELovelace", "Ada\nLine"]) {
        const bad = intake(SIGNED_IN_FLOW, ACTOR);

        const badRes = await bad.handler(
          post(
            CORE,
            "/api/donate",
            intakeBody({
              contact: {
                email: "dana@example.test",
                firstName: badName,
                lastName: "Lovelace",
              },
            }),
          ),
        );

        expect(badRes.status, JSON.stringify(badName)).toBe(400);
        await expect(badRes.json()).resolves.toEqual({
          error: "invalid_request",
        });
        expect(bad.rpc).not.toHaveBeenCalled();
      }
    });

    it("no donor account in the designation's organization answers 403 no_donor_account with that organization's website, and nothing is begun or paid", async () => {
      for (const at of ["limit", "check", "checked_begin"]) {
        const t = intake(
          {
            ...SIGNED_IN_FLOW,
            [at]: refused("42501", "donor_assignment_required"),
          },
          ACTOR,
        );

        const response = await t.handler(
          post(CORE, "/api/donate", intakeBody()),
        );

        expect(response.status, at).toBe(403);
        await expect(response.json(), at).resolves.toEqual({
          error: "no_donor_account",
          guestGivingHost: ORGANIZATION,
        });
        expect(t.calls.at(-1)?.step, at).toBe("guest_way");
        expect(t.calls.at(-1)?.args.p_request, at).toMatchObject({
          source_site: SITE,
        });
        expect(t.sendFirst, at).not.toHaveBeenCalled();
        expect(t.clientSecret, at).not.toHaveBeenCalled();
      }
    });

    it("an organization that is not active, or any other refusal of the guard, answers 503 and nothing is paid", async () => {
      for (const error of [
        refused("55000", "organization_inactive"),
        refused("42501", "permission denied for function signed_in_gift"),
      ]) {
        const t = intake({ ...SIGNED_IN_FLOW, limit: error }, ACTOR);

        const response = await t.handler(
          post(CORE, "/api/donate", intakeBody()),
        );

        expect(response.status, error.error.message).toBe(503);
        expect(t.sendFirst).not.toHaveBeenCalled();
      }
    });

    it("on an organization's name, signed_in or donor_account is refused 400 without reading a session or calling anything", async () => {
      for (const over of [
        { mode: "signed_in", surface: "website" },
        { mode: "guest", surface: "donor_account" },
        { mode: "signed_in", surface: "donor_account" },
      ]) {
        const t = intake(SIGNED_IN_FLOW, ACTOR);

        const response = await t.handler(
          post(ORGANIZATION, "/api/donate", intakeBody(over)),
        );

        expect(response.status, JSON.stringify(over)).toBe(400);
        expect(t.resolveActor).not.toHaveBeenCalled();
        expect(t.rpc).not.toHaveBeenCalled();
      }
    });

    it("test 6: a guest gift on an organization's website takes the host's paths with the website surface and no actor or Site of its own, reads no session and sets no cookie", async () => {
      const t = intake(
        {
          take_intake_attempt: ok({
            admitted: true,
            retry_after_seconds: null,
          }),
          begin_line_gift: ok(CREATED),
        },
        ACTOR,
      );

      const response = await t.handler(
        post(
          ORGANIZATION,
          "/api/donate",
          intakeBody({
            mode: "guest",
            surface: "website",
            contact: {
              email: "guest@example.test",
              firstName: "Gale",
              lastName: "Guest",
            },
            sourceSiteId: undefined,
          }),
        ),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(t.resolveActor).not.toHaveBeenCalled();
      expect(t.calls.map((c) => c.fn)).toEqual([
        "take_intake_attempt",
        "begin_line_gift",
      ]);
      const call3 = t.calls[0];
      assert.isDefined(call3);
      expect(call3.args).toMatchObject({
        p_host: ORGANIZATION,
        p_surface: "website",
        p_user_id: null,
      });
      const call4 = t.calls[1];
      assert.isDefined(call4);
      expect(call4.args).toMatchObject({
        p_host: ORGANIZATION,
        p_entry_surface: "website",
        p_actor: null,
        p_site_id: null,
      });
    });
  });

  describe("config", () => {
    const targets = [{ fundId: FUND }];

    it("on Core's name, nobody signed in answers 401 before any call", async () => {
      const t = config({}, null);

      const response = await t.handler(
        post(CORE, "/api/donate/config", { targets, surface: "donor_account" }),
      );

      expect(response.status).toBe(401);
      expect(t.rpc).not.toHaveBeenCalled();
    });

    it("on Core's name, a config body for the website surface, or with no surface, answers 503 without reading a session or calling anything (note N7)", async () => {
      for (const body of [{ targets, surface: "website" }, { targets }]) {
        const t = config(
          {
            config: ok({
              connected_account_id: "acct_alpha1",
              way_back_host: ORGANIZATION,
              recipient_name: "Hope Missions",
            }),
          },
          ACTOR,
        );

        const response = await t.handler(
          post(CORE, "/api/donate/config", body),
        );

        expect(response.status, JSON.stringify(body)).toBe(503);
        await expect(response.json()).resolves.toEqual({
          error: "giving_unavailable",
        });
        expect(t.resolveActor).not.toHaveBeenCalled();
        expect(t.rpc).not.toHaveBeenCalled();
      }
    });

    it("on Core's name, config answers the designation's organization through the first target's wrapper, with the session's actor", async () => {
      const t = config(
        {
          config: ok({
            connected_account_id: "acct_alpha1",
            way_back_host: ORGANIZATION,
            recipient_name: "Hope Missions",
          }),
        },
        ACTOR,
      );

      const response = await t.handler(
        post(CORE, "/api/donate/config", {
          targets,
          surface: "donor_account",
          sourceSiteId: SITE,
        }),
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        publishableKey: "pk_test_abc123",
        connectedAccountId: "acct_alpha1",
        wayBackHost: ORGANIZATION,
        recipientName: "Hope Missions",
        nameStart: "unread",
      });
      expect(t.calls).toHaveLength(2);
      expect(t.calls[1]).toEqual(NAME_SETTING_CALL);
      expect(t.calls[0]).toMatchObject({
        fn: "signed_in_gift_for_fund",
        step: "config",
        args: {
          p_fund_id: FUND,
          p_request: {
            host: CORE,
            actor: ACTOR,
            targets: [{ fund_id: FUND }],
            source_site: SITE,
          },
        },
      });
    });

    it.each([
      ["show", ok(false)],
      ["hide", ok(true)],
      ["unread", ok(null)],
      ["unread", ok("false")],
      ["unread", refused("57014", "canceling statement due to timeout")],
      ["unread", undefined],
    ] as const)(
      "AL-2671: a signed-in giver's config says %s for the name when their setting answers %j, and the config itself stands",
      async (nameStart, setting) => {
        for (const target of [{ fundId: FUND }, { missionaryId: WORKER }]) {
          const t = config(
            {
              config: ok({
                connected_account_id: "acct_alpha1",
                way_back_host: null,
              }),
              signed_in_giver_starts_unnamed: setting,
            },
            ACTOR,
          );

          const response = await t.handler(
            post(CORE, "/api/checkout/config", {
              targets: [target],
              surface: "donor_account",
            }),
          );

          expect(response.status).toBe(200);
          await expect(response.json()).resolves.toMatchObject({ nameStart });
        }
      },
    );

    it("AL-2671: a name setting that fails to answer or never answers holds up no gift", async () => {
      vi.useFakeTimers();

      try {
        for (const setting of [
          async () => {
            throw new Error("rpc_failed");
          },
          () => new Promise<never>(() => {}),
        ]) {
          const handler = createGivingConfigHandler({
            enabled: () => true,
            publishableKey: () => "pk_test_abc123",
            rpc:
              () =>
              async (...[fn]) =>
                fn === "signed_in_giver_starts_unnamed"
                  ? await setting()
                  : ok({
                      connected_account_id: "acct_alpha1",
                      way_back_host: null,
                    }),
            resolveActor: async () => ACTOR,
          });

          const answer = handler(
            post(CORE, "/api/checkout/config", {
              targets,
              surface: "donor_account",
            }),
          );

          await vi.advanceTimersByTimeAsync(10_000);
          const response = await answer;
          expect(response.status).toBe(200);
          await expect(response.json()).resolves.toMatchObject({
            nameStart: "unread",
          });
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it("on Core's name, a held payment's key in the config body goes into the config step's request; a key that is not 1 to 200 characters goes nowhere, and an organization's name never passes one", async () => {
      const KEY = "4b1f3c1e-8a5e-4a5b-9d1e-0c1d2e3f4a5b";

      for (const [key, sent] of [
        [KEY, KEY],
        ["", undefined],
        ["x".repeat(201), undefined],
        [42, undefined],
      ] as const) {
        const t = config(
          {
            config: ok({
              connected_account_id: "acct_alpha1",
              way_back_host: ORGANIZATION,
              recipient_name: "Hope Missions",
            }),
          },
          ACTOR,
        );

        const response = await t.handler(
          post(CORE, "/api/donate/config", {
            targets,
            surface: "donor_account",
            key,
          }),
        );

        expect(response.status, String(key)).toBe(200);
        const call5 = t.calls[0];
        assert.isDefined(call5);
        const { p_request: request } = configRequest.parse(call5.args);

        expect(
          Object.entries(request).filter(([name]) => name === "key"),
          String(key),
        ).toEqual(sent === undefined ? [] : [["key", sent]]);
      }

      const guest = config(
        {
          checkout_giving_config: ok([
            {
              connected_account_id: "acct_alpha1",
              way_back_host: null,
              recipient_name: null,
            },
          ]),
        },
        ACTOR,
      );

      const asGuest = await guest.handler(
        post(ORGANIZATION, "/api/donate/config", { targets, key: KEY }),
      );

      expect(asGuest.status).toBe(200);
      expect(JSON.stringify(guest.calls)).not.toContain(KEY);
    });

    it("on Core's name, the host of the giver's public return goes into the config step's request; anything that is not a host name goes nowhere, and an organization's name never passes one", async () => {
      const ALIAS = "events.example.test";

      for (const [returnHost, sent] of [
        [ALIAS, ALIAS],
        ["Events.Example.Test", undefined],
        [`${ALIAS}:8443`, undefined],
        [`https://${ALIAS}`, undefined],
        ["", undefined],
        [`${`${"a".repeat(60)}.`.repeat(5)}test`, undefined],
        [42, undefined],
      ] as const) {
        const t = config(
          {
            config: ok({
              connected_account_id: "acct_alpha1",
              way_back_host: ALIAS,
              recipient_name: "Hope Missions",
            }),
          },
          ACTOR,
        );

        const response = await t.handler(
          post(CORE, "/api/donate/config", {
            targets,
            surface: "donor_account",
            returnHost,
          }),
        );

        expect(response.status, String(returnHost)).toBe(200);
        const call6 = t.calls[0];
        assert.isDefined(call6);
        const { p_request: request } = configRequest.parse(call6.args);

        expect(
          Object.entries(request).filter(([name]) => name === "return_host"),
          String(returnHost),
        ).toEqual(sent === undefined ? [] : [["return_host", sent]]);
      }

      const guest = config(
        {
          checkout_giving_config: ok([
            {
              connected_account_id: "acct_alpha1",
              way_back_host: null,
              recipient_name: null,
            },
          ]),
        },
        ACTOR,
      );

      const asGuest = await guest.handler(
        post(ORGANIZATION, "/api/donate/config", {
          targets,
          returnHost: ALIAS,
        }),
      );

      expect(asGuest.status).toBe(200);
      expect(JSON.stringify(guest.calls)).not.toContain(ALIAS);
    });

    it("on Core's name, no donor account answers 403 no_donor_account with the organization's website", async () => {
      const t = config(
        {
          config: refused("42501", "donor_assignment_required"),
          guest_way: ok({ way_back_host: ORGANIZATION }),
        },
        ACTOR,
      );

      const response = await t.handler(
        post(CORE, "/api/donate/config", { targets, surface: "donor_account" }),
      );

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error: "no_donor_account",
        guestGivingHost: ORGANIZATION,
      });
    });

    it("on an organization's name the account area is refused without reading a session, and a guest's config stays the website's", async () => {
      const refusedArea = config({}, ACTOR);

      const response = await refusedArea.handler(
        post(ORGANIZATION, "/api/donate/config", {
          targets,
          surface: "donor_account",
        }),
      );

      expect(response.status).toBe(503);
      expect(refusedArea.resolveActor).not.toHaveBeenCalled();
      expect(refusedArea.rpc).not.toHaveBeenCalled();

      const guest = config(
        {
          checkout_giving_config: ok([
            {
              connected_account_id: "acct_alpha1",
              way_back_host: null,
              recipient_name: null,
            },
          ]),
        },
        ACTOR,
      );

      const asGuest = await guest.handler(
        post(ORGANIZATION, "/api/donate/config", { targets }),
      );

      expect(asGuest.status).toBe(200);
      expect(guest.resolveActor).not.toHaveBeenCalled();

      const expectedArgs: unknown = expect.objectContaining({
        p_host: ORGANIZATION,
        p_surface: "website",
      });

      const expectedTermsArgs: unknown = expect.objectContaining({
        p_host: ORGANIZATION,
      });

      expect(guest.calls).toEqual([
        {
          fn: "checkout_giving_config",
          step: undefined,
          args: expectedArgs,
        },
        {
          fn: "checkout_shown_terms",
          step: undefined,
          args: expectedTermsArgs,
        },
        {
          fn: "checkout_card_fee",
          step: undefined,
          args: { p_host: ORGANIZATION },
        },
      ]);
    });

    it("AL-2681: signed-in config exposes needsLegalName when returned by the database and omits it when absent", async () => {
      for (const flag of [true, false]) {
        const t = config(
          {
            config: ok({
              connected_account_id: "acct_alpha1",
              way_back_host: ORGANIZATION,
              recipient_name: "Hope Missions",
              needs_legal_name: flag,
            }),
          },
          ACTOR,
        );

        const response = await t.handler(
          post(CORE, "/api/donate/config", {
            targets,
            surface: "donor_account",
          }),
        );

        expect(response.status, String(flag)).toBe(200);
        await expect(response.json(), String(flag)).resolves.toEqual({
          publishableKey: "pk_test_abc123",
          connectedAccountId: "acct_alpha1",
          wayBackHost: ORGANIZATION,
          recipientName: "Hope Missions",
          nameStart: "unread",
          needsLegalName: flag,
        });
      }

      const legacy = config(
        {
          config: ok({
            connected_account_id: "acct_alpha1",
            way_back_host: ORGANIZATION,
            recipient_name: "Hope Missions",
          }),
        },
        ACTOR,
      );

      const legacyRes = await legacy.handler(
        post(CORE, "/api/donate/config", {
          targets,
          surface: "donor_account",
        }),
      );

      expect(legacyRes.status).toBe(200);
      await expect(legacyRes.json()).resolves.not.toHaveProperty(
        "needsLegalName",
      );
    });
  });
});

describe("a giver with donor accounts at several organizations, on Core's name (AL-2676)", () => {
  const WORKER_OF_B = WORKER;
  const FUND_OF_C = "99999999-9999-4999-8999-999999999999";
  const SITE_OF_B = SITE;

  it.each([
    ["fund", { fundId: FUND }, "signed_in_gift_for_fund", { p_fund_id: FUND }],
    [
      "worker",
      { missionaryId: WORKER_OF_B },
      "signed_in_gift_for_worker",
      { p_missionary_id: WORKER_OF_B },
    ],
  ])(
    "asks for the %s alone: another organization's Site and the referrer stay out of the choice",
    async (_kind, target, fn, anchor) => {
      const facts = { referer: `https://${ORGANIZATION}/` };

      const c = config(
        {
          config: ok({
            connected_account_id: "acct_alpha1",
            way_back_host: null,
          }),
        },
        ACTOR,
      );

      const shown = await c.handler(
        post(
          CORE,
          "/api/checkout/config",
          {
            surface: "donor_account",
            targets: [target],
            sourceSiteId: SITE_OF_B,
          },
          facts,
        ),
      );

      const t = intake(SIGNED_IN_FLOW, ACTOR);

      const gift = await t.handler(
        post(
          CORE,
          "/api/donate",
          intakeBody({
            lines: [{ ...target, amountCents: 2500 }],
            sourceSiteId: SITE_OF_B,
          }),
          facts,
        ),
      );

      expect([shown.status, gift.status]).toEqual([200, 200]);

      const steps = [...c.calls, ...t.calls].filter(({ step }) => step);
      expect(steps.map(({ step }) => step)).toEqual([
        "config",
        "limit",
        "check",
        "checked_begin",
      ]);

      for (const call of steps) {
        expect(call).toMatchObject({
          fn,
          args: {
            ...anchor,
            p_request: { actor: ACTOR, source_site: SITE_OF_B },
          },
        });
        expect(JSON.stringify(call)).not.toContain("account_organization");
        expect(JSON.stringify(call)).not.toContain(ORGANIZATION);
      }
    },
  );

  it("refuses a designation of an organization where the giver has no donor account, in the settings and in the gift", async () => {
    const noAccount = refused("42501", "donor_assignment_required");
    const guestWay = ok({ way_back_host: ORGANIZATION });
    const c = config({ config: noAccount, guest_way: guestWay }, ACTOR);
    const t = intake({ limit: noAccount, guest_way: guestWay }, ACTOR);

    const answers = await Promise.all([
      c.handler(
        post(CORE, "/api/checkout/config", {
          surface: "donor_account",
          targets: [{ fundId: FUND_OF_C }],
          sourceSiteId: SITE_OF_B,
        }),
      ),
      t.handler(
        post(
          CORE,
          "/api/donate",
          intakeBody({ lines: [{ fundId: FUND_OF_C, amountCents: 2500 }] }),
        ),
      ),
    ]);

    for (const answer of answers) {
      expect(answer.status).toBe(403);
      await expect(answer.json()).resolves.toEqual({
        error: "no_donor_account",
        guestGivingHost: ORGANIZATION,
      });
    }

    expect(t.sendFirst).not.toHaveBeenCalled();
  });
});

describe("a signed-in gift on an organization's own donor address", () => {
  const OWN = "hope.donor.asymmetric.al";
  const HERE = "88888888-8888-4888-8888-888888888888";
  const facts = { "x-asym-account-tenant": HERE };

  const asked = (surface: "donate" | "config", held = facts) =>
    surface === "donate"
      ? post(OWN, "/api/donate", intakeBody(), held)
      : post(
          OWN,
          "/api/checkout/config",
          { surface: "donor_account", targets: [{ fundId: FUND }] },
          held,
        );

  const organizationsOf = (calls: Call[]) =>
    calls.map(
      ({ step, args }) =>
        `${step}:${JSON.stringify(configRequest.parse(args).p_request.account_organization)}`,
    );

  beforeEach(() => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gets the fee from the addressed Fund and keeps the donor's name preference", async () => {
    const t = config(
      {
        config: ok({
          connected_account_id: "acct_alpha1",
          way_back_host: null,
          card_fee: { choice: "optional_opt_in", rate_bps: 220 },
        }),
        signed_in_giver_starts_unnamed: ok(true),
      },
      ACTOR,
    );

    const answer = await t.handler(asked("config"));
    expect(answer.status).toBe(200);
    await expect(answer.json()).resolves.toMatchObject({
      cardFee: { choice: "optional_opt_in", rateBps: 220 },
      nameStart: "hide",
    });
    expect(t.calls).toMatchObject([
      {
        fn: "signed_in_gift_for_fund",
        step: "config",
        args: {
          p_fund_id: FUND,
          p_request: { account_organization: HERE, actor: ACTOR },
        },
      },
      NAME_SETTING_CALL,
    ]);
  });

  it("keeps the worker's statement with the addressed fee and hides private references", async () => {
    const statement = {
      missionary: true,
      text: "Your gift supports the ministry of the missionary you chose.",
      digest: "b".repeat(64),
      lines: [1],
    };

    const t = config(
      {
        config: ok({
          connected_account_id: "acct_alpha1",
          way_back_host: null,
          recipient_name: "Sam Doe",
          card_fee: { choice: "optional_opt_in", rate_bps: 220 },
          fund_terms: [
            {
              ...statement,
              reference: { legal_entity_id: HERE },
              giver_name: "Private giver",
            },
          ],
        }),
        signed_in_giver_starts_unnamed: ok(true),
      },
      ACTOR,
    );

    const answer = await t.handler(
      post(
        OWN,
        "/api/checkout/config",
        { surface: "donor_account", targets: [{ missionaryId: WORKER }] },
        facts,
      ),
    );

    expect(answer.status).toBe(200);
    await expect(answer.json()).resolves.toEqual({
      publishableKey: "pk_test_abc123",
      connectedAccountId: "acct_alpha1",
      wayBackHost: null,
      cardFee: { choice: "optional_opt_in", rateBps: 220 },
      recipientName: "Sam Doe",
      fundTerms: [statement],
      nameStart: "hide",
    });
    expect(t.calls).toMatchObject([
      {
        fn: "signed_in_gift_for_worker",
        step: "config",
        args: {
          p_missionary_id: WORKER,
          p_request: { account_organization: HERE, actor: ACTOR },
        },
      },
      {
        ...NAME_SETTING_CALL,
        args: {
          p_fund_id: null,
          p_missionary_id: WORKER,
          p_user_id: ACTOR.user_id,
        },
      },
    ]);
  });

  it("names the address's organization in every step", async () => {
    const t = intake(SIGNED_IN_FLOW, ACTOR);
    expect((await t.handler(asked("donate"))).status).toBe(200);
    expect(organizationsOf(t.calls)).toEqual([
      `limit:"${HERE}"`,
      `check:"${HERE}"`,
      `checked_begin:"${HERE}"`,
    ]);

    const c = config(
      {
        config: refused("42501", "donor_assignment_required"),
        guest_way: ok({ way_back_host: ORGANIZATION }),
      },
      ACTOR,
    );

    expect((await c.handler(asked("config"))).status).toBe(403);

    const fundStep = (step: "config" | "guest_way") => ({
      fn: "signed_in_gift_for_fund",
      step,
      args: { p_fund_id: FUND, p_request: { account_organization: HERE } },
    });

    expect(c.calls).toMatchObject([
      fundStep("config"),
      NAME_SETTING_CALL,
      fundStep("guest_way"),
    ]);
  });

  it("passes on the refusal of another organization's gift as that of an unknown one", async () => {
    const unknown = refused("22023", "target_not_found");
    const t = intake({ limit: unknown }, ACTOR);
    const gift = await t.handler(asked("donate"));
    expect(gift.status).toBe(400);
    await expect(gift.json()).resolves.toEqual({ error: "target_not_found" });

    const c = config({ config: unknown }, ACTOR);
    const shown = await c.handler(asked("config"));
    expect(shown.status).toBe(503);
    await expect(shown.json()).resolves.toEqual({
      error: "giving_unavailable",
    });
  });

  it("names no organization when the fact is damaged, so that nothing matches", async () => {
    const t = intake(SIGNED_IN_FLOW, ACTOR);
    await t.handler(asked("donate", { "x-asym-account-tenant": "x" }));
    expect(organizationsOf(t.calls)[0]).toBe("limit:null");
  });

  it("sends exactly what it sent before while no zone is set", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);
    const forged = intake(SIGNED_IN_FLOW, ACTOR);
    const plain = intake(SIGNED_IN_FLOW, ACTOR);
    await forged.handler(post(CORE, "/api/donate", intakeBody(), facts));
    await plain.handler(post(CORE, "/api/donate", intakeBody()));
    expect(forged.calls).toEqual(plain.calls);
    expect(JSON.stringify(plain.calls)).not.toContain("account_organization");
  });
});
