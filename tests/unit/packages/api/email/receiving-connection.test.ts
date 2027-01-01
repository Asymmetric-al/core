import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { serverEnv } from "@asym/env";

import {
  encryptResendApiKey,
  fingerprintOf,
} from "../../../../../packages/api/src/email/crypto";
import { personOf } from "../../../../../packages/api/src/email/receiving/administrator";
import {
  RECEIVING_EVENTS,
  receivingChangeAnswerSchema,
  receivingCheckAnswerSchema,
  receivingKeyAnswerSchema,
  receivingStatusSchema,
} from "../../../../../packages/api/src/email/receiving/answers";
import {
  CHANGE,
  CHECK,
  GET,
  SAVE_KEY,
} from "../../../../../packages/api/src/email/receiving/connection";
import {
  openReceivingSecret,
  sealNewSecret,
  storedSecretSchema,
} from "../../../../../packages/api/src/email/receiving/sealing";
import type { NewSecret } from "../../../../../packages/api/src/email/receiving/sealing";
import { readColumn } from "../../../../fixtures/pg-results";
import {
  answerAsResend,
  resendDomain,
  resendRefusal,
  resendWebhook,
  SIGNING_SECRET,
} from "../../../../fixtures/resend-account";
import { callerHeaders } from "../admin/organization-funds-fixture";
import { mailCaller, sessionRequests } from "./mail-requests";
import {
  CALLER,
  KEY_ID,
  RECEIVING_KEY,
  receivingRequests,
  sealedKey,
} from "./receiving-requests";

import type { Json, JsonObject } from "@asym/database/types";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "connection-fixture");
  vi.stubEnv("RESEND_RECEIVING_ENABLED", "true");
});

const SENDING_KEY = "re_local_sending_fixture";
const NEW_KEY = "re_local_new_receiving_key";
const ROUTE_ID = "70000000-0000-4000-8000-000000000001";
const ORIGIN = "http://localhost:3030";
const SIGNED_PATH = `/api/email/webhooks/resend/connection?id=${ROUTE_ID}`;
const ADDRESS = `${ORIGIN}${SIGNED_PATH}`;
const ASKED_AT = "2026-12-30T11:59:58.000001+00:00";
const CHECKED_AT = "2026-12-30T12:00:00.000001+00:00";
const VERIFIED_AT = "2026-12-29T08:00:00.000001+00:00";

const someText: unknown = expect.any(String);

const person = { ...mailCaller };
const proof = vi.fn<() => string | null>();

const session = sessionRequests(async ({ pathname }) => {
  if (pathname !== "/rest/v1/rpc/check_staff_session") {
    throw new Error(`Unexpected request ${pathname}`);
  }

  return Response.json({
    state: "active",
    user_id: person.userId,
    session_id: "50000000-0000-4000-8000-000000000001",
    proof: proof(),
  });
}, person);

const { command, read } = receivingRequests(session);

const ask = async (
  handler: typeof GET,
  { body, method = "POST" }: { body?: Json; method?: string } = {},
) =>
  await handler(
    new NextRequest("https://admin.example.test/api/email/receiving", {
      method,
      headers: {
        ...callerHeaders(person),
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

const databaseSays = (answers: Record<string, Json>) => {
  command.mockImplementation((name) => {
    if (!(name in answers)) {
      throw new Error(`Unexpected command ${name}`);
    }

    return Response.json(answers[name]);
  });
};

const commands = () => command.mock.calls.map(([name]) => name);

const row = (changes: JsonObject = {}): JsonObject => ({
  connected: true,
  revision: 4,
  state: "unproved",
  reason: "events_missing",
  paused_reason: null,
  moved_domains: ["in.example.org"],
  other_environment: false,
  route_id: ROUTE_ID,
  key_hint: "ture",
  waiting_key_hint: null,
  account: "same",
  account_checked_at: CHECKED_AT,
  address: "events_missing",
  address_checked_at: CHECKED_AT,
  missing_events: ["email.failed"],
  domains_answer: "read",
  domains_checked_at: CHECKED_AT,
  domains: [
    {
      name: "in.example.org",
      state: "ready",
      checked_at: CHECKED_AT,
      on_shared_path: true,
      records: [
        {
          record_type: "MX",
          name: "in",
          value: "inbound.example.test",
          priority: 10,
          status: "verified",
        },
      ],
    },
  ],
  domains_complete: false,
  recent_message: true,
  lookup_since: ASKED_AT,
  held_messages: 2,
  waiting_messages: 1000,
  last_message_at: ASKED_AT,
  last_refused_at: null,
  ...changes,
});

const sender = (key: string | null = SENDING_KEY): JsonObject => ({
  id: "80000000-0000-4000-8000-000000000001",
  tenant_id: person.tenantId,
  is_connected: true,
  domain_authenticated: true,
  default_from_email: "news@example.org",
  default_from_name: "News",
  reply_to_email: null,
  resend_api_key_encrypted: key && encryptResendApiKey(key),
});

const context = (changes: JsonObject = {}): JsonObject => ({
  outcome: "ready",
  asked_at: ASKED_AT,
  connection_id: "80000000-0000-4000-8000-000000000001",
  route_id: ROUTE_ID,
  revision: 4,
  key: sealedKey(),
  signing: null,
  key_proved: false,
  sending_key: encryptResendApiKey(SENDING_KEY),
  sending_verified_at: VERIFIED_AT,
  proved_sending_fingerprint: null,
  known_webhook: null,
  known_message: null,
  sent: [{ id: "message_1", sent_at: VERIFIED_AT }],
  ...changes,
});

const argumentsOf = (name: string) =>
  command.mock.calls.find(([called]) => called === name)?.[1];

beforeEach(() => {
  person.isTenantAdmin = true;
  proof.mockReset().mockReturnValue("password");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.stubEnv("CORE_APP_BASE_PATH", "");
  vi.spyOn(console, "error").mockReturnValue();
});

describe("showing the receiving connection", () => {
  it("answers what the database knows, and nothing that opens anything", async () => {
    databaseSays({ mail_receiving_status: row() });

    const response = await ask(GET, { method: "GET" });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({
      isOn: true,
      isConnected: true,
      isOtherEnvironment: false,
      revision: 4,
      state: "unproved",
      reason: "events_missing",
      pausedReason: null,
      keyHint: "ture",
      waitingKeyHint: null,
      hasRecentMessage: true,
      account: { outcome: "same", checkedAt: CHECKED_AT },
      signedAddress: ADDRESS,
      address: {
        outcome: "events_missing",
        checkedAt: CHECKED_AT,
        missingEvents: ["email.failed"],
      },
      domains: {
        checkedAt: CHECKED_AT,
        isComplete: false,
        items: [
          {
            name: "in.example.org",
            state: "ready",
            checkedAt: CHECKED_AT,
            isOnSharedPath: true,
            records: [
              {
                type: "MX",
                name: "in",
                value: "inbound.example.test",
                priority: 10,
                status: "verified",
              },
            ],
          },
        ],
      },
      movedDomains: ["in.example.org"],
      lookupSince: ASKED_AT,
      heldMessages: 2,
      waitingMessages: 1000,
      lastMessageAt: ASKED_AT,
      lastRefusedAt: null,
    });
    expect(command.mock.calls).toEqual([["mail_receiving_status", CALLER]]);
    expect(proof).not.toHaveBeenCalled();
  });

  it("shows nothing for what no check has found yet", async () => {
    databaseSays({
      mail_receiving_status: row({
        route_id: null,
        account: null,
        account_checked_at: null,
        address: null,
        address_checked_at: null,
        domains: [],
        domains_checked_at: null,
      }),
    });

    const response = await ask(GET, { method: "GET" });

    expect(receivingStatusSchema.parse(await response.json())).toMatchObject({
      signedAddress: null,
      account: null,
      address: null,
      domains: null,
    });
  });

  it("shows the address under the path the app is served from", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    databaseSays({ mail_receiving_status: row() });

    const response = await ask(GET, { method: "GET" });

    expect(receivingStatusSchema.parse(await response.json())).toMatchObject({
      signedAddress: `${ORIGIN}/admin${SIGNED_PATH}`,
    });
  });

  it("shows no address while this installation has none of its own", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    databaseSays({ mail_receiving_status: row() });

    const response = await ask(GET, { method: "GET" });

    expect(receivingStatusSchema.parse(await response.json())).toMatchObject({
      signedAddress: null,
    });
  });

  it("answers also while receiving is switched off", async () => {
    vi.spyOn(serverEnv, "RESEND_RECEIVING_ENABLED", "get").mockReturnValue(
      false,
    );
    databaseSays({ mail_receiving_status: row() });

    const response = await ask(GET, { method: "GET" });

    expect(receivingStatusSchema.parse(await response.json())).toMatchObject({
      isOn: false,
      state: "unproved",
    });
  });

  it.each([
    ["a state nobody knows", { state: "nearly" }],
    ["a reason nobody knows", { reason: "sleeping" }],
    ["no revision", { revision: null }],
    ["no list of domains", { domains: null }],
    ["an address that is no id", { route_id: "../../other" }],
  ])("takes %s for a failure, not for a state", async (_name, changes) => {
    databaseSays({ mail_receiving_status: row(changes) });

    const response = await ask(GET, { method: "GET" });

    expect(response.status).toBe(500);
  });
});

describe("saving the receiving key", () => {
  const save = async (body: Json) => await ask(SAVE_KEY, { body });

  it("sends the key sealed, with its last four characters", async () => {
    databaseSays({
      mail_read_tenant_sender: sender(),
      mail_receiving_save_key: { outcome: "saved" },
    });

    const response = await save({ revision: 4, key: `  ${NEW_KEY}\n` });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({
      outcome: "saved",
      revision: 5,
    });
    expect(argumentsOf("mail_read_tenant_sender")).toEqual({
      p_tenant_id: person.tenantId,
    });

    const sent = argumentsOf("mail_receiving_save_key");

    expect(sent).toEqual({
      ...CALLER,
      p_revision: 4,
      p_key: {
        id: someText,
        sealed: someText,
        key_id: someText,
        fingerprint: expect.stringMatching(/^[\da-f]{64}$/) as unknown,
        hint: "_key",
        compared_with: someText,
      },
    });
    expect(JSON.stringify(command.mock.calls)).not.toContain(NEW_KEY);
    expect(read).not.toHaveBeenCalled();
  });

  it("binds the sealed key to its organization, purpose and id", async () => {
    databaseSays({
      mail_read_tenant_sender: sender(),
      mail_receiving_save_key: { outcome: "saved" },
    });
    await save({ revision: 4, key: NEW_KEY });

    const {
      id,
      sealed,
      key_id: keyId,
    } = storedSecretSchema.parse(argumentsOf("mail_receiving_save_key")?.p_key);

    const place = {
      tenantId: person.tenantId,
      environment: "local",
      purpose: "receiving_key",
      id,
    } as const;

    expect(openReceivingSecret({ sealed, keyId }, place)).toBe(NEW_KEY);

    for (const other of [
      { ...place, tenantId: "11111111-1111-4111-8111-111111111112" },
      { ...place, environment: "production" },
      { ...place, purpose: "signing_secret" as const },
      { ...place, id: KEY_ID },
    ]) {
      expect(openReceivingSecret({ sealed, keyId }, other)).toBeNull();
    }
  });

  it("refuses the key that sends before it is kept anywhere", async () => {
    databaseSays({ mail_read_tenant_sender: sender(NEW_KEY) });

    const response = await save({ revision: 4, key: NEW_KEY });

    await expect(response.json()).resolves.toEqual({ outcome: "same_key" });
    expect(commands()).toEqual(["mail_read_tenant_sender"]);
  });

  it.each([
    ["not_connected", "not_connected"],
    ["other_environment", "other_environment"],
    ["key_stopped", "key_stopped"],
    ["stale", "changed"],
  ])("answers %s of the database with %s", async (said, outcome) => {
    databaseSays({
      mail_read_tenant_sender: null,
      mail_receiving_save_key: { outcome: said },
    });

    const response = await save({ revision: 0, key: NEW_KEY });

    expect(receivingKeyAnswerSchema.parse(await response.json())).toEqual({
      outcome,
    });
  });

  it.each([
    ["no key", { revision: 4 }],
    ["an empty key", { revision: 4, key: " " }],
    ["a key of another kind", { revision: 4, key: "sk_live_fixture_key" }],
    ["a cut key", { revision: 4, key: "re_1234" }],
    ["a key with a gap", { revision: 4, key: "re_local new_key" }],
    ["two lines", { revision: 4, key: "re_local_one\nre_local_two" }],
    ["a page of text", { revision: 4, key: `re_${"a".repeat(300)}` }],
    ["no revision", { key: NEW_KEY }],
    ["a revision that is no number", { revision: "4", key: NEW_KEY }],
    ["a revision below zero", { revision: -1, key: NEW_KEY }],
  ])("refuses %s and asks nobody", async (_name, body) => {
    const response = await save(body);

    expect(response.status).toBe(400);
    await expect(response.text()).resolves.not.toContain(NEW_KEY);
    expect(command).not.toHaveBeenCalled();
  });

  it("does nothing while receiving is switched off", async () => {
    vi.spyOn(serverEnv, "RESEND_RECEIVING_ENABLED", "get").mockReturnValue(
      false,
    );

    const response = await save({ revision: 4, key: NEW_KEY });

    await expect(response.json()).resolves.toEqual({ outcome: "off" });
    expect(command).not.toHaveBeenCalled();
  });

  it("stops when it cannot tell the key from the one that sends", async () => {
    databaseSays({
      mail_read_tenant_sender: {
        ...sender(),
        resend_api_key_encrypted: "v2:nobody:a:b:c",
      },
    });

    const response = await save({ revision: 4, key: NEW_KEY });

    expect(response.status).toBe(500);
    expect(commands()).toEqual(["mail_read_tenant_sender"]);
  });
});

describe("checking the receiving connection", () => {
  const account = {
    emails: [{ id: "message_1" }],
    webhooks: [
      resendWebhook({ endpoint: ADDRESS, events: [...RECEIVING_EVENTS] }),
    ],
    domains: [],
  };

  it("does not read another key when a save was superseded before the check", async () => {
    databaseSays({ mail_receiving_check_context: context() });

    const response = await ask(CHECK, { body: { revision: 3 } });

    await expect(response.json()).resolves.toStrictEqual({
      outcome: "changed",
    });
    expect(commands()).toEqual(["mail_receiving_check_context"]);
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects a malformed revision instead of checking the newest key", async () => {
    const response = await ask(CHECK, { body: { revision: "3" } });

    expect(response.status).toBe(400);
    expect(commands()).toEqual([]);
  });

  it("reads the account and hands the database what it found", async () => {
    databaseSays({
      mail_receiving_check_context: context(),
      mail_receiving_record_check: { outcome: "recorded", state: "ready" },
    });

    const domains = ["in.example.org", "later.example.org"].map((name, index) =>
      resendDomain({ id: `domain_${index}`, name }),
    );

    read.mockImplementation((url) =>
      url.pathname === "/domains/domain_1"
        ? resendRefusal(500, "application_error")
        : answerAsResend({ ...account, domains }, url),
    );

    const response = await ask(CHECK);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({
      outcome: "checked",
    });
    expect(argumentsOf("mail_receiving_check_context")).toEqual(CALLER);
    expect(argumentsOf("mail_receiving_record_check")).toEqual({
      ...CALLER,
      p_revision: 4,
      p_check: {
        key_id: KEY_ID,
        asked_at: ASKED_AT,
        account: {
          outcome: "same",
          message_id: "message_1",
          webhook_id: null,
          known_account: false,
          sending_fingerprint: expect.stringMatching(
            /^[\da-f]{64}$/,
          ) as unknown,
          sending_verified_at: VERIFIED_AT,
        },
        other_webhooks: ["webhook_1"],
        domains_held: ["in.example.org", "later.example.org"],
        address: {
          outcome: "ready",
          webhook_id: "webhook_1",
          created_at: "2026-12-20T12:00:00.000Z",
          missing_events: [],
          secret: {
            id: someText,
            sealed: someText,
            key_id: someText,
            fingerprint: someText,
          },
        },
        domains: {
          outcome: "read",
          complete: false,
          items: [
            {
              name: "in.example.org",
              state: "ready",
              server: "inbound.example.test",
              records: [
                {
                  record_type: "MX",
                  name: "support",
                  value: "inbound.example.test",
                  priority: 10,
                  status: "verified",
                },
              ],
            },
          ],
        },
      },
    });

    const handed = JSON.stringify(command.mock.calls);

    for (const secret of [RECEIVING_KEY, SENDING_KEY, SIGNING_SECRET]) {
      expect(handed).not.toContain(secret);
    }
  });

  it.each([
    [
      "a message while the receiving key is new",
      {},
      "/emails/message_1",
      { message_id: "message_1", webhook_id: null },
    ],
    [
      "the address it found before",
      { known_webhook: "webhook_1" },
      "/webhooks/webhook_1",
      { message_id: null, webhook_id: "webhook_1" },
    ],
    [
      "no further proof while both keys are the proved ones",
      { key_proved: true },
      "/webhooks",
      { message_id: null, webhook_id: null },
    ],
  ])(
    "asks for %s when the sending key is the same as before",
    async (_name, known, first, named) => {
      databaseSays({
        mail_receiving_check_context: context({
          proved_sending_fingerprint: fingerprintOf(SENDING_KEY),
          ...known,
        }),
        mail_receiving_record_check: { outcome: "recorded", state: "ready" },
      });
      read.mockImplementation((url) => answerAsResend(account, url));

      await ask(CHECK);
      expect(read.mock.calls[0]?.[0].pathname).toBe(first);
      expect(argumentsOf("mail_receiving_record_check")).toMatchObject({
        p_check: {
          account: { outcome: "same", known_account: true, ...named },
        },
      });
    },
  );

  it("names the events that the address does not report", async () => {
    databaseSays({
      mail_receiving_check_context: context(),
      mail_receiving_record_check: { outcome: "recorded", state: "unproved" },
    });
    const [missing, ...events] = RECEIVING_EVENTS;
    const webhooks = [resendWebhook({ endpoint: ADDRESS, events })];
    read.mockImplementation((url) =>
      answerAsResend({ ...account, webhooks }, url),
    );

    await ask(CHECK);
    expect(argumentsOf("mail_receiving_record_check")).toMatchObject({
      p_check: {
        address: { outcome: "events_missing", missing_events: [missing] },
      },
    });
  });

  it.each(["/admin", ""])(
    "finds the address that was registered under the path '%s' of an app under /admin",
    async (basePath) => {
      vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
      databaseSays({
        mail_receiving_check_context: context(),
        mail_receiving_record_check: { outcome: "recorded", state: "ready" },
      });
      const endpoint = `${ORIGIN}${basePath}${SIGNED_PATH}`;
      const events = [...RECEIVING_EVENTS];
      const webhooks = [resendWebhook({ endpoint, events })];
      read.mockImplementation((url) =>
        answerAsResend({ ...account, webhooks }, url),
      );

      await ask(CHECK);
      expect(argumentsOf("mail_receiving_record_check")).toMatchObject({
        p_check: { address: { outcome: "ready" } },
      });
    },
  );

  it("asks Resend nothing when one key serves for both", async () => {
    databaseSays({
      mail_receiving_check_context: context({
        sending_key: encryptResendApiKey(RECEIVING_KEY),
      }),
      mail_receiving_record_check: { outcome: "recorded", state: "unproved" },
    });

    await ask(CHECK);
    expect(argumentsOf("mail_receiving_record_check")).toMatchObject({
      p_check: { account: { outcome: "same_key" }, address: null },
    });
    expect(read).not.toHaveBeenCalled();
  });

  describe("with a signing secret of an earlier check", () => {
    const place = {
      tenantId: person.tenantId,
      environment: "local",
      purpose: "signing_secret",
    } as const;

    const secretSent = async (signing: NewSecret) => {
      databaseSays({
        mail_receiving_check_context: context({ signing: { ...signing } }),
        mail_receiving_record_check: { outcome: "recorded", state: "ready" },
      });
      read.mockImplementation((url) => answerAsResend(account, url));
      await ask(CHECK);

      return readColumn(
        argumentsOf("mail_receiving_record_check"),
        "p_check",
        "address",
        "secret",
      );
    };

    it("sends none while it holds the same one", async () => {
      await expect(
        secretSent(sealNewSecret(SIGNING_SECRET, place)),
      ).resolves.toBeNull();
    });

    it.each([
      ["was sealed with a key nobody holds", { key_id: "a-lost-key" }],
      ["was cut", { sealed: "v2:cut" }],
    ])(
      "sends the same one again for its own row when the stored text %s",
      async (_name, damage) => {
        const held = { ...sealNewSecret(SIGNING_SECRET, place), ...damage };

        const {
          id,
          sealed,
          key_id: keyId,
        } = storedSecretSchema.parse(await secretSent(held));

        expect(id).toBe(held.id);
        expect(openReceivingSecret({ sealed, keyId }, { ...place, id })).toBe(
          SIGNING_SECRET,
        );
      },
    );

    it("sends another one as a new row", async () => {
      const held = sealNewSecret("whsec_of_yesterday", place);
      const { id } = storedSecretSchema.parse(await secretSent(held));

      expect(id).not.toBe(held.id);
    });
  });

  it("hands over nothing but the failure when the key belongs elsewhere", async () => {
    databaseSays({
      mail_receiving_check_context: context(),
      mail_receiving_record_check: { outcome: "recorded", state: "unproved" },
    });
    read.mockReturnValue(resendRefusal(404, "not_found"));

    const response = await ask(CHECK);

    expect(receivingCheckAnswerSchema.parse(await response.json())).toEqual({
      outcome: "checked",
    });
    expect(argumentsOf("mail_receiving_record_check")).toMatchObject({
      p_check: {
        account: {
          outcome: "other_account",
          message_id: null,
          webhook_id: null,
          known_account: null,
        },
        other_webhooks: [],
        domains_held: [],
        address: null,
        domains: null,
      },
    });
  });

  it.each(["no_key", "other_environment", "wait"])(
    "answers %s and never asks Resend",
    async (outcome) => {
      databaseSays({ mail_receiving_check_context: { outcome } });

      const response = await ask(CHECK);

      await expect(response.json()).resolves.toEqual({ outcome });
      expect(read).not.toHaveBeenCalled();
    },
  );

  it("says that the connection changed during the check", async () => {
    databaseSays({
      mail_receiving_check_context: context(),
      mail_receiving_record_check: { outcome: "stale" },
    });
    read.mockImplementation((url) => answerAsResend(account, url));

    const response = await ask(CHECK);

    await expect(response.json()).resolves.toEqual({ outcome: "changed" });
  });

  it("asks nobody while receiving is switched off", async () => {
    vi.spyOn(serverEnv, "RESEND_RECEIVING_ENABLED", "get").mockReturnValue(
      false,
    );

    const response = await ask(CHECK);

    await expect(response.json()).resolves.toEqual({ outcome: "off" });
    expect(command).not.toHaveBeenCalled();
  });

  it.each([
    [
      "the receiving key was sealed for another deployment",
      () => ({ key: sealedKey(RECEIVING_KEY, "production") }),
    ],
    [
      "the sending key was sealed with a key nobody holds",
      () => ({ sending_key: "v2:nobody:a:b:c" }),
    ],
    [
      "the database leaves something out",
      () => ({ sending_verified_at: null }),
    ],
  ])("stops before it asks Resend when %s", async (_name, changes) => {
    databaseSays({ mail_receiving_check_context: context(changes()) });

    const response = await ask(CHECK);

    expect(response.status).toBe(500);
    expect(read).not.toHaveBeenCalled();
  });

  it("asks for no password, because a check changes no setting", async () => {
    proof.mockReturnValue(null);
    databaseSays({ mail_receiving_check_context: { outcome: "wait" } });

    expect((await ask(CHECK)).status).toBe(200);
  });
});

describe("changing the receiving connection", () => {
  const change = async (body: Json) => await ask(CHANGE, { body });

  const impact = {
    revision: 4,
    movedDomains: ["help.example.org"],
    waitingMessages: 1000,
    lookupSince: ASKED_AT,
  };

  it.each(["stop_secrets", "remove"])(
    "submits %s with exactly the reviewed impact and reports a concurrent change",
    async (wanted) => {
      databaseSays({ mail_receiving_change: { outcome: "stale" } });

      const response = await change({ revision: 4, change: wanted, impact });

      await expect(response.json()).resolves.toEqual({ outcome: "changed" });
      expect(command.mock.calls).toEqual([
        [
          "mail_receiving_change",
          {
            ...CALLER,
            p_revision: 4,
            p_change: wanted,
            p_domain: null,
            p_impact: impact,
          },
        ],
      ]);
    },
  );

  it.each(["stop_secrets", "remove"])(
    "refuses %s without a review before asking the database",
    async (wanted) => {
      expect((await change({ revision: 4, change: wanted })).status).toBe(400);
      expect(command).not.toHaveBeenCalled();
    },
  );

  it.each(["pause", "resume", "cancel_key"])(
    "hands on %s without a domain",
    async (wanted) => {
      databaseSays({ mail_receiving_change: { outcome: "changed" } });

      const response = await change({
        revision: 4,
        change: wanted,
        domain: "in.example.org",
      });

      await expect(response.json()).resolves.toEqual({ outcome: "done" });
      expect(command.mock.calls).toEqual([
        [
          "mail_receiving_change",
          { ...CALLER, p_revision: 4, p_change: wanted, p_domain: null },
        ],
      ]);
    },
  );

  it("moves the domain that was named, however it was typed", async () => {
    databaseSays({ mail_receiving_change: { outcome: "changed" } });

    await change({
      revision: 4,
      change: "move_domain",
      domain: "In.Example.ORG",
    });

    expect(argumentsOf("mail_receiving_change")).toMatchObject({
      p_change: "move_domain",
      p_domain: "in.example.org",
    });
  });

  it.each([
    ["not_needed", "not_needed"],
    ["not_ready", "not_ready"],
    ["other_environment", "other_environment"],
    ["stale", "changed"],
  ])("answers %s of the database with %s", async (said, outcome) => {
    databaseSays({ mail_receiving_change: { outcome: said } });

    const response = await change({ revision: 4, change: "resume" });

    expect(receivingChangeAnswerSchema.parse(await response.json())).toEqual({
      outcome,
    });
  });

  it.each([
    ["nothing", {}],
    ["an unknown change", { revision: 4, change: "reveal_secrets" }],
    ["a move without a domain", { revision: 4, change: "move_domain" }],
    [
      "a move of something that is no domain",
      { revision: 4, change: "move_domain", domain: "help@in.example.org" },
    ],
    ["a change without a revision", { change: "pause" }],
  ])("refuses %s and asks nobody", async (_name, body) => {
    expect((await change(body)).status).toBe(400);
    expect(command).not.toHaveBeenCalled();
  });

  it.each([
    ["pause", "done"],
    ["stop_secrets", "done"],
    ["cancel_key", "done"],
    ["remove", "done"],
    ["resume", "off"],
    ["move_domain", "off"],
  ])(
    "answers %s with %s while receiving is switched off",
    async (wanted, outcome) => {
      vi.spyOn(serverEnv, "RESEND_RECEIVING_ENABLED", "get").mockReturnValue(
        false,
      );
      databaseSays({ mail_receiving_change: { outcome: "changed" } });

      const response = await change({
        revision: 4,
        change: wanted,
        impact,
        domain: "in.example.org",
      });

      await expect(response.json()).resolves.toEqual({ outcome });
    },
  );
});

describe("who may do any of this", () => {
  const every = [
    ["the state", GET, { method: "GET" }],
    ["the key", SAVE_KEY, { body: { revision: 4, key: NEW_KEY } }],
    ["a check", CHECK, {}],
    ["a change", CHANGE, { body: { revision: 4, change: "pause" } }],
  ] as const;

  it.each(every)(
    "keeps %s from a person who is not an administrator",
    async (_name, handler, request) => {
      person.isTenantAdmin = false;

      expect((await ask(handler, request)).status).toBe(403);
      expect(command).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    },
  );

  it.each(every)(
    "says nothing of the reason when the database refuses %s",
    async (_name, handler, request) => {
      const log = vi.spyOn(console, "error").mockReturnValue();
      vi.stubEnv("NODE_ENV", "production");
      command.mockImplementation((name) =>
        name === "mail_read_tenant_sender"
          ? Response.json(sender())
          : Response.json(
              { code: "XX000", message: `Not for ${RECEIVING_KEY}` },
              { status: 400 },
            ),
      );

      const response = await ask(handler, request);

      expect(response.status).toBe(500);
      await expect(response.text()).resolves.not.toContain(RECEIVING_KEY);
      expect(JSON.stringify(log.mock.calls)).not.toContain(RECEIVING_KEY);
      expect(JSON.stringify(log.mock.calls)).toContain("XX000");
    },
  );

  it.each(every)(
    "says who may ask for %s when the database does not take the person",
    async (_name, handler, request) => {
      for (const code of ["42501", "22004"]) {
        command.mockImplementation((name) =>
          name === "mail_read_tenant_sender"
            ? Response.json(sender())
            : Response.json({ code, message: "Not allowed" }, { status: 400 }),
        );

        const response = await ask(handler, request);

        expect(response.status).toBe(403);
        await expect(response.json()).resolves.toMatchObject({
          error:
            "Tenant administrator access is required to manage the Resend connection.",
        });
      }
    },
  );

  it.each([null, undefined, ""])(
    "asks the database nothing for a person whose assignment is %j",
    (membershipId) => {
      expect(() =>
        personOf({
          tenantId: person.tenantId,
          membershipId,
          actorUserId: person.userId,
        }),
      ).toThrow("Tenant administrator access is required");
    },
  );
});
