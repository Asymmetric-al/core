import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { serverEnv } from "@asym/env";

import { receivingDomainAnswerSchema } from "../../../../../packages/api/src/email/receiving/answers";
import { POST } from "../../../../../packages/api/src/email/receiving/domain-check";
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

const NAME = "support.example.org";
const MAIL_SERVER = "inbound.example.test";
const ASKED_AT = "2026-12-29T11:59:58.000001+00:00";
const CHECKED_AT = "2026-12-29T12:00:00.000001+00:00";

const person = { ...mailCaller };

const session = sessionRequests(async () => {
  throw new Error("Unexpected request with the person's session");
}, person);

const { command, read } = receivingRequests(session);

const mx = (changes: JsonObject = {}) => ({
  record: "Receiving",
  name: "support",
  value: MAIL_SERVER,
  type: "MX",
  ttl: "Auto",
  status: "verified",
  priority: 10,
  ...changes,
});

const domain = (changes: JsonObject = {}) => ({
  object: "domain",
  id: "domain_1",
  name: NAME,
  status: "verified",
  capabilities: { sending: "disabled", receiving: "enabled" },
  records: [mx()],
  ...changes,
});

function resendHas(details: JsonObject | null) {
  read.mockImplementation(({ pathname }) =>
    pathname === "/domains"
      ? Response.json({
          object: "list",
          has_more: false,
          data: details ? [{ id: details.id, name: details.name }] : [],
        })
      : Response.json(details),
  );
}

const refusal = (statusCode: number, name: string) => () =>
  Response.json(
    { statusCode, name, message: `No for ${RECEIVING_KEY}` },
    { status: statusCode },
  );

const recorded = (found: string, state = "ready") => ({
  outcome: "recorded",
  found,
  domain:
    found === "read" ? { name: NAME, state, checked_at: CHECKED_AT } : null,
});

function databaseSays(context: Json, record?: Json) {
  command.mockImplementation((name) => {
    if (name === "mail_receiving_domain_context") {
      return Response.json(context);
    }

    if (name === "mail_receiving_record_domain" && record !== undefined) {
      return Response.json(record);
    }

    throw new Error(`Unexpected command ${name}`);
  });
}

const ready = (key: JsonObject = sealedKey()) => ({
  outcome: "ready",
  asked_at: ASKED_AT,
  key,
});

const ask = async (body: Json) =>
  await POST(
    new NextRequest("https://admin.example.test/api/email/receiving/domains", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...callerHeaders(person),
      },
      body: JSON.stringify(body),
    }),
  );

async function answerTo(name: string) {
  const response = await ask({ domain: name });
  expect(response.status).toBe(200);

  return receivingDomainAnswerSchema.parse(await response.json());
}

const keptCheck = () => command.mock.calls.at(-1)?.[1].p_check;

beforeEach(() => {
  person.isTenantAdmin = true;
  vi.spyOn(console, "error").mockReturnValue();
});

describe("checking one receiving domain", () => {
  it("asks Resend with the receiving key and answers what the database kept", async () => {
    databaseSays(ready(), recorded("read"));
    resendHas(domain());

    const response = await ask({ domain: NAME });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({
      outcome: "checked",
      domain: { name: NAME, state: "ready", checkedAt: CHECKED_AT },
    });
    expect(read.mock.calls.map(([url]) => url.pathname)).toEqual([
      "/domains",
      "/domains/domain_1",
    ]);
    expect(command.mock.calls).toEqual([
      ["mail_receiving_domain_context", CALLER],
      [
        "mail_receiving_record_domain",
        {
          ...CALLER,
          p_check: {
            key_id: KEY_ID,
            asked_at: ASKED_AT,
            name: NAME,
            outcome: "read",
            item: {
              name: NAME,
              state: "ready",
              server: MAIL_SERVER,
              records: [
                {
                  record_type: "MX",
                  name: "support",
                  value: MAIL_SERVER,
                  priority: 10,
                  status: "verified",
                },
              ],
            },
          },
        },
      ],
    ]);
  });

  it.each(["not_moved", "pending", "failed", "unqualified", "unknown"])(
    "answers the state %s as the database decided it",
    async (state) => {
      databaseSays(ready(), recorded("read", state));
      resendHas(domain());

      await expect(answerTo(NAME)).resolves.toEqual({
        outcome: "checked",
        domain: { name: NAME, state, checkedAt: CHECKED_AT },
      });
    },
  );

  it("knows a domain however it is typed", async () => {
    databaseSays(ready(), recorded("read"));
    resendHas(domain());

    await expect(answerTo("Support.EXAMPLE.org")).resolves.toMatchObject({
      outcome: "checked",
    });
    expect(keptCheck()).toMatchObject({ name: NAME });
  });

  it.each([
    "",
    "example",
    "help@support.example.org",
    "https://support.example.org",
    "support.example.org/domains",
    "192.0.2.1",
    `${"a".repeat(64)}.example.org`,
    null,
    7,
    ["support.example.org"],
  ])("refuses %j and asks nobody", async (value) => {
    const response = await ask({ domain: value });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "Enter a domain, such as support.example.org.",
    });
    expect(command).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses a person who is not an administrator and asks nobody", async () => {
    person.isTenantAdmin = false;

    const response = await ask({ domain: NAME });

    expect(response.status).toBe(403);
    expect(command).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it.each(["no_key", "other_environment", "key_unproved", "wait"])(
    "answers %s and never asks Resend",
    async (outcome) => {
      databaseSays({ outcome });

      await expect(answerTo(NAME)).resolves.toEqual({ outcome });
      expect(command).toHaveBeenCalledOnce();
      expect(read).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["missing", null],
    [
      "not_receiving",
      domain({ capabilities: { sending: "enabled", receiving: "disabled" } }),
    ],
    ["unavailable", domain({ id: "domain_1", records: [] })],
  ])("keeps and answers %s", async (outcome, details) => {
    databaseSays(ready(), recorded(outcome));
    resendHas(details);

    await expect(answerTo(NAME)).resolves.toEqual({ outcome });
    expect(keptCheck()).toEqual({
      key_id: KEY_ID,
      asked_at: ASKED_AT,
      name: NAME,
      outcome,
      item: null,
    });
  });

  it.each([
    ["key_refused", refusal(403, "invalid_api_key")],
    ["key_sends_only", refusal(401, "restricted_api_key")],
  ])(
    "keeps %s, and sends the person back to the connection",
    async (outcome, provider) => {
      databaseSays(ready(), recorded(outcome));
      read.mockImplementation(provider);

      await expect(answerTo(NAME)).resolves.toEqual({
        outcome: "key_unproved",
      });
      expect(keptCheck()).toMatchObject({ outcome, item: null });
    },
  );

  it("keeps no state when Resend is out of reach", async () => {
    databaseSays(ready(), recorded("unavailable"));
    read.mockImplementation(refusal(500, "internal_server_error"));

    await expect(answerTo(NAME)).resolves.toEqual({ outcome: "unavailable" });
  });

  it("names nobody when another organization has the domain", async () => {
    databaseSays(ready(), recorded("in_use"));
    resendHas(domain());

    const response = await ask({ domain: NAME });

    await expect(response.json()).resolves.toStrictEqual({ outcome: "in_use" });
  });

  it("saves nothing when the connection changed during the check", async () => {
    databaseSays(ready(), { outcome: "stale" });
    resendHas(domain());

    await expect(answerTo(NAME)).resolves.toEqual({ outcome: "changed" });
  });

  it("asks nobody while receiving is switched off", async () => {
    vi.spyOn(serverEnv, "RESEND_RECEIVING_ENABLED", "get").mockReturnValue(
      false,
    );

    await expect(answerTo(NAME)).resolves.toEqual({ outcome: "off" });
    expect(command).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("speaks for the deployment it runs in", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("VERCEL_TARGET_ENV", "core-development");
    databaseSays(
      ready(sealedKey(RECEIVING_KEY, "core-development")),
      recorded("read"),
    );
    resendHas(domain());

    await expect(answerTo(NAME)).resolves.toMatchObject({
      outcome: "checked",
    });

    for (const [, args] of command.mock.calls) {
      expect(args.p_environment).toBe("core-development");
    }
  });

  it.each([
    [
      "was sealed for another deployment",
      () => sealedKey(RECEIVING_KEY, "production"),
    ],
    [
      "was sealed under another id",
      () => ({ ...sealedKey(), id: "60000000-0000-4000-8000-000000000002" }),
    ],
    [
      "was sealed with a key nobody holds",
      () => ({ ...sealedKey(), key_id: "nobody" }),
    ],
  ])("stops when the stored key %s", async (_, key) => {
    databaseSays(ready(key()));

    const response = await ask({ domain: NAME });

    expect(response.status).toBe(500);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    ["42501", 403],
    ["22004", 403],
    ["XX000", 500],
  ])("answers a database refusal %s with %i", async (code, status) => {
    command.mockReturnValue(
      Response.json(
        { code, message: `Not for ${RECEIVING_KEY}` },
        { status: 400 },
      ),
    );

    const response = await ask({ domain: NAME });

    expect(response.status).toBe(status);
    await expect(response.text()).resolves.not.toContain(RECEIVING_KEY);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    [() => ({ outcome: "ready" }), undefined],
    [() => ({ outcome: "ready", key: sealedKey() }), undefined],
    [() => ({ outcome: "something" }), undefined],
    [() => null, undefined],
    [ready, { outcome: "recorded" }],
    [ready, { outcome: "recorded", found: "read", domain: null }],
    [ready, { outcome: "recorded", found: "something", domain: null }],
  ])(
    "takes no unclear answer of the database for a finding",
    async (context, record) => {
      databaseSays(context(), record);
      resendHas(domain());

      expect((await ask({ domain: NAME })).status).toBe(500);
    },
  );

  it("lets the key out nowhere", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue();
    vi.stubEnv("NODE_ENV", "production");
    databaseSays(ready(), recorded("key_refused"));
    read.mockImplementation(refusal(403, "invalid_api_key"));

    const response = await ask({ domain: NAME });

    await expect(response.text()).resolves.not.toContain(RECEIVING_KEY);
    expect(JSON.stringify(command.mock.calls)).not.toContain(RECEIVING_KEY);
    expect(JSON.stringify(log.mock.calls)).not.toContain(RECEIVING_KEY);
  });
});
