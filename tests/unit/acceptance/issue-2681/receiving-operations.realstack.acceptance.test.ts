import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { serverEnv } from "@asym/env";

import {
  encryptResendApiKey,
  fingerprintOf,
} from "../../../../packages/api/src/email/crypto";
import {
  deliverMail,
  mailClient,
} from "../../../../packages/api/src/email/gateway";
import { reencryptStoredReceivingSecrets } from "../../../../packages/api/src/email/key-rotation";
import {
  RECEIVING_EVENTS,
  receivingImpactSchema,
  receivingStatusSchema,
} from "../../../../packages/api/src/email/receiving/answers";
import type { ReceivingChange } from "../../../../packages/api/src/email/receiving/answers";
import { receivingOperations } from "../../../../packages/api/src/email/receiving/operations";
import type { ReceivingPorts } from "../../../../packages/api/src/email/receiving/operations";
import {
  openReceivingSecret,
  sealReceivingSecret,
} from "../../../../packages/api/src/email/receiving/sealing";
import { storedReceivingSecretsOf } from "../../../../packages/api/src/email/receiving/stored-secrets";
import { disconnectTenantEmailSettings } from "../../../../packages/api/src/email/settings-store";
import { readReceivingAccount } from "../../../../packages/email/resend";
import {
  readColumn,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import {
  answerAsResend,
  resendDomain,
  resendRefusal,
  resendWebhook,
  SIGNING_SECRET,
} from "../../../fixtures/resend-account";
import type { ResendAccount } from "../../../fixtures/resend-account";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  checkDomain,
  comparedKey,
  checkReceiving,
  domainItem,
  insertPeople,
  newIds,
  qualify,
  saveKey,
  connectSender,
  digest,
  domainOf,
  ENVIRONMENT,
  inTransaction,
  keyOf,
  letTimePass,
  MAIL_SERVER,
  makeReady,
  receivingStatus,
  sendMail,
  serverClient,
  serverOk,
  callerOf,
} from "./receiving-harness";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import type { Ids, Person } from "./receiving-harness";

import type { JsonObject } from "@asym/database/types";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const SENDING_KEY = "re_sending_fixture";
const RECEIVING_KEY = "re_receiving_fixture";

const ORIGIN = "http://localhost:3030";
const SIGNED_PATH = "/api/email/webhooks/resend/connection";

const NEW_DOMAIN = "new.example.test";

const OTHER_SECRET = `whsec_${Buffer.from("another fixture secret").toString("base64")}`;

const someTime: unknown = expect.any(String);

type ReadDomain = ReceivingPorts["readDomain"];

type ReadSender = ReceivingPorts["readSender"];

const caller = (id: Ids, who: Person = "ADMIN") => ({
  tenantId: id[who === "BRAVO" ? "TB" : "TA"] ?? "",
  membershipId: id[`m${who}`],
  actorUserId: id[who] ?? "",
});

const found = (
  name: string,
  state: "ready" | "pending" | "failed" = "ready",
): Awaited<ReturnType<ReadDomain>> => ({
  outcome: "read",
  domain: {
    name,
    state,
    server: MAIL_SERVER,
    records: [
      {
        type: "MX",
        name: "new",
        value: MAIL_SERVER,
        priority: 10,
        status: state === "ready" ? "verified" : state,
      },
    ],
  },
});

describe.runIf(ADMIN_URL)("the operations of the receiving connection", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const readDomain = vi.fn<ReadDomain>();
  const asked = vi.fn<(key: string, path: string) => void>();
  const resend = new Map<string, (url: URL) => Response>();

  const readSender: ReadSender = async (tenantId) => {
    const { data } = await serverClient(db).rpc("mail_read_tenant_sender", {
      p_tenant_id: tenantId,
    });

    return data === null
      ? null
      : {
          resend_api_key_encrypted: readText(
            readRow(data).resend_api_key_encrypted,
          ),
        };
  };

  const operations = receivingOperations({
    client: () => serverClient(db),
    readDomain,
    readSender,
    readAccount: async (key, question) =>
      await readReceivingAccount(key, question, async () => {}),
  });

  beforeAll(() => db.connect());

  beforeEach(() => {
    vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("VERCEL_TARGET_ENV", "");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    vi.spyOn(serverEnv, "RESEND_RECEIVING_ENABLED", "get").mockReturnValue(
      true,
    );
    vi.spyOn(console, "error").mockReturnValue();
    asked.mockReset();
    resend.clear();
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      const url = new URL(input);
      const token = new Headers(init.headers).get("authorization");
      const key = token?.replace("Bearer ", "") ?? "";

      if (url.origin !== "https://api.resend.com" || init.method !== "GET") {
        throw new Error("Resend may only be read");
      }

      asked(key, `${url.pathname}${url.search}`);
      const answer = resend.get(key);

      return answer ? answer(url) : resendRefusal(403, "invalid_api_key");
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  afterAll(() => db.end());

  const opens = (key: string, account: ResendAccount) =>
    resend.set(key, (url) => answerAsResend(account, url));

  async function saveSealed(id: Ids, plain = RECEIVING_KEY) {
    const key = keyOf(plain);

    const { sealed, keyId } = sealReceivingSecret(plain, {
      tenantId: id.TA ?? "",
      environment: ENVIRONMENT,
      purpose: "receiving_key",
      id: key.id,
    });

    const { revision } = await receivingStatus(db, id);

    await expect(
      serverOk(db, "mail_receiving_save_key", [
        ...callerOf(id, "ADMIN"),
        revision,
        await comparedKey(db, id.TA, { ...key, sealed, key_id: keyId }),
      ]),
    ).resolves.toEqual({ outcome: "saved" });
  }

  const withProvedKey = (body: (id: Ids) => Promise<void>) =>
    inTransaction(db, async (id) => {
      readDomain.mockReset();
      await connectSender(db, id.TA, "sending-ADMIN", domainOf(id.TA));
      await sendMail(db, id.TA);
      await saveSealed(id);
      await expect(checkReceiving(db, id)).resolves.toMatchObject({
        state: "ready",
      });
      await letTimePass(db, id.TA, "1 minute");
      await body(id);
    });

  const statesOf = async (tenant: unknown) => {
    const { rows } = await db.query(
      `select receiving_domain || ' ' || domain_state as known
         from private.mail_receiving_connections($1)`,
      [tenant],
    );

    return readRows(rows).map(({ known }) => readText(known));
  };

  const onlyFirst = ({ TA }: Ids) => [`in.${domainOf(TA)} ready`];

  const generationOf = async (tenant: unknown) => {
    const { rows } = await db.query(
      "select generation from private.tenant_resend_receiving where tenant_id = $1",
      [tenant],
    );

    return readColumn(rows[0], "generation");
  };

  const statusOf = async (id: Ids, who: Person = "ADMIN") =>
    await operations.status(caller(id, who));

  const connect = async (id: Ids, key = SENDING_KEY) => {
    await connectSender(db, id.TA, key, domainOf(id.TA), encryptResendApiKey);
  };

  const save = async (id: Ids, key = RECEIVING_KEY) => {
    const { revision } = await statusOf(id);

    return await operations.saveKey(caller(id), { revision, key });
  };

  const check = async (id: Ids) => {
    await letTimePass(db, id.TA, "1 minute");

    return await operations.check(caller(id));
  };

  const change = async (
    id: Ids,
    wanted: ReceivingChange,
    domain: string | null = null,
  ) => {
    const impact = receivingImpactSchema.parse(await statusOf(id));

    return await operations.change(caller(id), {
      revision: impact.revision,
      impact,
      change: wanted,
      domain,
    });
  };

  const receivingDomain = (name: string, id = "domain_1") =>
    resendDomain({
      id,
      name,
      records: [
        {
          record: "Receiving",
          name: "in",
          value: MAIL_SERVER,
          type: "MX",
          ttl: "Auto",
          status: "verified",
          priority: 10,
        },
      ],
    });

  const ownWebhook = async (id: Ids, changes: JsonObject = {}) =>
    resendWebhook({
      endpoint: (await statusOf(id)).signedAddress,
      events: [...RECEIVING_EVENTS],
      ...changes,
    });

  const accountOf = async (id: Ids, message: string) => ({
    emails: [{ id: message }],
    webhooks: [await ownWebhook(id)],
    domains: [receivingDomain(`in.${domainOf(id.TA)}`)],
  });

  const withSavedKey = (
    body: (id: Ids, account: ResendAccount) => Promise<void>,
  ) =>
    inTransaction(db, async (id) => {
      await connect(id);
      const message = await sendMail(db, id.TA);
      await expect(save(id)).resolves.toEqual({
        outcome: "saved",
        revision: 1,
      });
      const account = await accountOf(id, message);
      opens(RECEIVING_KEY, account);
      await body(id, account);
    });

  const whenReady = (
    body: (id: Ids, account: ResendAccount) => Promise<void>,
  ) =>
    withSavedKey(async (id, account) => {
      await expect(check(id)).resolves.toEqual({ outcome: "checked" });
      await expect(statusOf(id)).resolves.toMatchObject({ state: "ready" });
      asked.mockReset();
      await body(id, account);
    });

  const secretsOf = async (
    tenant: unknown,
    purpose: "receiving_key" | "signing_secret",
  ) => {
    const { rows } = await db.query(
      `select id, state, sealed, key_id, fingerprint, hint
         from private.tenant_resend_secret_revisions
        where tenant_id = $1 and purpose = $2 order by created_at, id`,
      [tenant, purpose],
    );

    return readRows(rows).map((row) => ({
      id: readText(row.id),
      state: readText(row.state),
      fingerprint: readText(row.fingerprint),
      hint: row.hint,
      plain:
        row.sealed === null
          ? null
          : openReceivingSecret(
              { sealed: readText(row.sealed), keyId: readText(row.key_id) },
              {
                tenantId: readText(tenant),
                environment: ENVIRONMENT,
                purpose,
                id: readText(row.id),
              },
            ),
    }));
  };

  const switchOff = () =>
    vi
      .spyOn(serverEnv, "RESEND_RECEIVING_ENABLED", "get")
      .mockReturnValue(false);

  describe("showing how the connection stands", () => {
    it("says that nothing is connected, and offers nothing", async () => {
      await inTransaction(db, async (id) => {
        await expect(statusOf(id)).resolves.toStrictEqual({
          isOn: true,
          isConnected: false,
          isOtherEnvironment: false,
          revision: 0,
          state: "unproved",
          reason: "disconnected",
          pausedReason: null,
          keyHint: null,
          waitingKeyHint: null,
          hasRecentMessage: false,
          account: null,
          signedAddress: null,
          address: null,
          domains: null,
          movedDomains: [],
          lookupSince: null,
          heldMessages: 0,
          waitingMessages: 0,
          lastMessageAt: null,
          lastRefusedAt: null,
        });
      });
    });

    it("shows a new key as waiting, and the address to register", async () => {
      await withSavedKey(async (id) => {
        const { route_id: route } = await receivingStatus(db, id);

        await expect(statusOf(id)).resolves.toMatchObject({
          isConnected: true,
          state: "unproved",
          reason: "key_unproved",
          keyHint: null,
          waitingKeyHint: "ture",
          hasRecentMessage: true,
          signedAddress: `${ORIGIN}${SIGNED_PATH}?id=${readText(route)}`,
          account: null,
          address: null,
          domains: null,
        });
      });
    });

    it("shows everything the last check found, and no secret", async () => {
      await whenReady(async (id) => {
        const status = await statusOf(id);
        const { route_id: route } = await receivingStatus(db, id);
        const own = `in.${domainOf(id.TA)}`;

        expect(status).toStrictEqual({
          isOn: true,
          isConnected: true,
          isOtherEnvironment: false,
          revision: expect.any(Number) as unknown,
          state: "ready",
          reason: null,
          pausedReason: null,
          keyHint: "ture",
          waitingKeyHint: null,
          hasRecentMessage: true,
          account: { outcome: "same", checkedAt: someTime },
          signedAddress: `${ORIGIN}${SIGNED_PATH}?id=${readText(route)}`,
          address: { outcome: "ready", checkedAt: someTime, missingEvents: [] },
          domains: {
            checkedAt: someTime,
            isComplete: true,
            items: [
              {
                name: own,
                state: "ready",
                checkedAt: someTime,
                isOnSharedPath: false,
                records: [
                  {
                    type: "MX",
                    name: "in",
                    value: MAIL_SERVER,
                    priority: 10,
                    status: "verified",
                  },
                ],
              },
            ],
          },
          movedDomains: [own],
          lookupSince: someTime,
          heldMessages: 0,
          waitingMessages: 0,
          lastMessageAt: null,
          lastRefusedAt: null,
        });
        expect(receivingStatusSchema.parse(status)).toStrictEqual(status);

        const shown = JSON.stringify(status);

        const { rows } = await db.query(
          `select sealed, fingerprint from private.tenant_resend_secret_revisions where tenant_id = $1`,
          [id.TA],
        );

        for (const secret of [
          SENDING_KEY,
          RECEIVING_KEY,
          SIGNING_SECRET,
          ...readRows(rows).flatMap(({ sealed, fingerprint }) => [
            readText(sealed),
            readText(fingerprint),
          ]),
        ]) {
          expect(shown).not.toContain(secret);
        }
      });
    });

    it("shows the address under the path the app is served from", async () => {
      await withSavedKey(async (id) => {
        vi.stubEnv("CORE_APP_BASE_PATH", "/admin");

        const { signedAddress } = await statusOf(id);

        expect(signedAddress).toMatch(
          /^http:\/\/localhost:3030\/admin\/api\/email\/webhooks\/resend\/connection\?id=[\da-f-]{36}$/u,
        );
      });
    });

    it("shows no address when this installation has none of its own", async () => {
      await withSavedKey(async (id) => {
        vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://elsewhere.example.org");

        await expect(statusOf(id)).resolves.toMatchObject({
          signedAddress: null,
        });
      });
    });

    it("shows no address while the release has not tested how Resend marks mail", async () => {
      await withSavedKey(async (id) => {
        await db.query("delete from private.mail_receiving_sources");

        await expect(statusOf(id)).resolves.toMatchObject({
          signedAddress: null,
        });
      });
    });

    it("can be read while receiving is switched off, and in another deployment", async () => {
      await whenReady(async (id) => {
        switchOff();
        await expect(statusOf(id)).resolves.toMatchObject({
          isOn: false,
          state: "ready",
        });

        vi.stubEnv("VERCEL_ENV", "production");
        await expect(statusOf(id)).resolves.toMatchObject({
          isOtherEnvironment: true,
          signedAddress: null,
        });
      });
    });

    it.each(["AGENT", "CARER", "DONOR"] as const)("refuses %s", async (who) => {
      await inTransaction(db, async (id) => {
        await expect(statusOf(id, who)).rejects.toMatchObject({
          status: 403,
        });
      });
    });
  });

  describe("saving the receiving key", () => {
    it("keeps it sealed for this organization, and waiting", async () => {
      await withSavedKey(async (id) => {
        await expect(secretsOf(id.TA, "receiving_key")).resolves.toEqual([
          {
            id: someTime,
            state: "pending",
            fingerprint: digest(RECEIVING_KEY),
            hint: "ture",
            plain: RECEIVING_KEY,
          },
        ]);
        expect(asked).not.toHaveBeenCalled();
      });
    });

    it("refuses the key that sends", async () => {
      await inTransaction(db, async (id) => {
        await connect(id);

        await expect(save(id, SENDING_KEY)).resolves.toEqual({
          outcome: "same_key",
        });
        await expect(secretsOf(id.TA, "receiving_key")).resolves.toEqual([]);
      });
    });

    it("refuses it too when a colleague began to send with it after the comparison", async () => {
      await inTransaction(db, async (id) => {
        await connect(id);

        const late = receivingOperations({
          client: () => serverClient(db),
          readDomain,
          readAccount: async () => ({ outcome: "unavailable" }),
          readSender: async (tenantId) => {
            const sender = await readSender(tenantId);
            await connect(id, RECEIVING_KEY);

            return sender;
          },
        });

        await expect(
          late.saveKey(caller(id), { revision: 0, key: RECEIVING_KEY }),
        ).resolves.toEqual({ outcome: "changed" });
        await expect(secretsOf(id.TA, "receiving_key")).resolves.toEqual([]);
        await expect(save(id)).resolves.toEqual({ outcome: "same_key" });
      });
    });

    it("needs a connection to Resend", async () => {
      await inTransaction(db, async (id) => {
        await expect(save(id)).resolves.toEqual({ outcome: "not_connected" });
      });
    });

    it("does not overwrite what a colleague saved meanwhile", async () => {
      await withSavedKey(async (id) => {
        await expect(
          operations.saveKey(caller(id, "COLLEAGUE"), {
            revision: 0,
            key: "re_receiving_other",
          }),
        ).resolves.toEqual({ outcome: "changed" });
        await expect(secretsOf(id.TA, "receiving_key")).resolves.toMatchObject([
          { plain: RECEIVING_KEY },
        ]);
      });
    });

    it("does not take back a key that was stopped", async () => {
      await whenReady(async (id) => {
        await expect(change(id, "stop_secrets")).resolves.toEqual({
          outcome: "done",
        });
        await expect(save(id)).resolves.toEqual({ outcome: "key_stopped" });
      });
    });

    it("belongs to one deployment", async () => {
      await withSavedKey(async (id) => {
        vi.stubEnv("VERCEL_ENV", "production");

        await expect(save(id, "re_receiving_other")).resolves.toEqual({
          outcome: "other_environment",
        });
      });
    });

    it("is not possible while receiving is switched off", async () => {
      await inTransaction(db, async (id) => {
        await connect(id);
        switchOff();

        await expect(save(id)).resolves.toEqual({ outcome: "off" });
        await expect(secretsOf(id.TA, "receiving_key")).resolves.toEqual([]);
      });
    });

    it.each(["AGENT", "BRAVO"] as const)(
      "is not for %s in this organization",
      async (who) => {
        await inTransaction(db, async (id) => {
          await connect(id);

          await expect(
            operations.saveKey(
              { ...caller(id), actorUserId: id[who] ?? "" },
              { revision: 0, key: RECEIVING_KEY },
            ),
          ).rejects.toMatchObject({ status: 403 });
        });
      },
    );
  });

  describe("checking the whole connection", () => {
    it("proves the key, finds the address and stores its secret sealed", async () => {
      await withSavedKey(async (id, { emails }) => {
        await expect(check(id)).resolves.toEqual({ outcome: "checked" });
        await expect(statusOf(id)).resolves.toMatchObject({
          state: "ready",
          account: { outcome: "same" },
        });
        await expect(secretsOf(id.TA, "signing_secret")).resolves.toEqual([
          {
            id: someTime,
            state: "current",
            fingerprint: digest(SIGNING_SECRET),
            hint: null,
            plain: SIGNING_SECRET,
          },
        ]);
        expect(asked.mock.calls).toEqual([
          [RECEIVING_KEY, `/emails/${readText(emails[0]?.id)}`],
          [RECEIVING_KEY, "/webhooks?limit=100"],
          [RECEIVING_KEY, "/domains?limit=100"],
          [RECEIVING_KEY, "/webhooks/webhook_1"],
          [RECEIVING_KEY, "/domains/domain_1"],
        ]);
      });
    });

    it("finds an address that was registered without the path of the app", async () => {
      await withSavedKey(async (id) => {
        vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
        await expect(check(id)).resolves.toEqual({ outcome: "checked" });
        await expect(statusOf(id)).resolves.toMatchObject({ state: "ready" });
      });
    });

    it("asks for no message again, and keeps the secret it has", async () => {
      await whenReady(async (id) => {
        const before = await secretsOf(id.TA, "signing_secret");

        await expect(check(id)).resolves.toEqual({ outcome: "checked" });
        await expect(secretsOf(id.TA, "signing_secret")).resolves.toEqual(
          before,
        );
        expect(asked.mock.calls.map(([, path]) => path)).toEqual([
          "/webhooks/webhook_1",
          "/webhooks?limit=100",
          "/domains?limit=100",
          "/webhooks/webhook_1",
          "/domains/domain_1",
        ]);
      });
    });

    it("takes a new secret, and lets the old one count for a day", async () => {
      await whenReady(async (id, account) => {
        account.webhooks = [
          await ownWebhook(id, { signing_secret: OTHER_SECRET }),
        ];

        await check(id);

        const secrets = await secretsOf(id.TA, "signing_secret");

        expect(
          new Map(secrets.map(({ state, plain }) => [state, plain])),
        ).toEqual(
          new Map([
            ["current", OTHER_SECRET],
            ["overlap", SIGNING_SECRET],
          ]),
        );
      });
    });

    it("replaces the key only when the new one is proved", async () => {
      await whenReady(async (id, account) => {
        await expect(save(id, "re_receiving_second")).resolves.toEqual({
          outcome: "saved",
          revision: 3,
        });
        await check(id);
        await expect(statusOf(id)).resolves.toMatchObject({
          state: "ready",
          keyHint: "ture",
          waitingKeyHint: "cond",
          account: { outcome: "key_refused" },
        });

        opens("re_receiving_second", account);
        await check(id);
        await expect(statusOf(id)).resolves.toMatchObject({
          state: "ready",
          keyHint: "cond",
          waitingKeyHint: null,
          account: { outcome: "same" },
        });
      });
    });

    it.each([
      [
        "belongs to another account",
        () => resendRefusal(404, "not_found"),
        "other_account",
      ],
      [
        "only sends",
        () => resendRefusal(401, "restricted_api_key"),
        "key_sends_only",
      ],
      [
        "gets no answer",
        () => resendRefusal(500, "application_error"),
        "unavailable",
      ],
    ])(
      "says that a new key %s, and learns nothing else",
      async (_name, answer, outcome) => {
        await withSavedKey(async (id) => {
          resend.set(RECEIVING_KEY, answer);

          await expect(check(id)).resolves.toEqual({ outcome: "checked" });
          await expect(statusOf(id)).resolves.toMatchObject({
            state: "unproved",
            reason: "key_unproved",
            account: { outcome },
            address: null,
            domains: null,
          });
          expect(asked).toHaveBeenCalledOnce();
        });
      },
    );

    it("asks for a message first when none was sent with the saved key", async () => {
      await inTransaction(db, async (id) => {
        await connect(id);
        await save(id);

        await expect(check(id)).resolves.toEqual({ outcome: "checked" });
        await expect(statusOf(id)).resolves.toMatchObject({
          hasRecentMessage: false,
          account: { outcome: "no_recent_message" },
        });
        expect(asked).not.toHaveBeenCalled();
      });
    });

    it("takes a test mail that left with the stored key for its proof", async () => {
      await inTransaction(db, async (id) => {
        await connect(id);
        await save(id);

        const stored = (await readSender(id.TA ?? ""))
          ?.resend_api_key_encrypted;

        const request = randomUUID();

        await serverOk(db, "mail_prepare_test_request", [
          id.TA,
          id.mADMIN,
          null,
          request,
        ]);

        await expect(
          deliverMail(
            mailClient(serverClient(db)),
            {
              tenantId: id.TA ?? "",
              purpose: "test_send",
              source: { kind: "test_request", id: request },
              stagedGiftId: null,
              recipient: {
                kind: "typed",
                id: id.ADMIN ?? "",
                email: "admin@example.test",
                name: null,
                donorId: null,
              },
              submissionKey: `test-send/${request}`,
              followUp: false,
              metadata: {
                source: "admin_test_send",
                connection_key: fingerprintOf(stored ?? ""),
              },
              content: () => ({
                subject: "Resend connection test",
                html: "<p>Resend integration is active</p>",
                text: "Resend integration is active",
              }),
            },
            {
              sendEmail: async () => ({
                success: true,
                messageId: "email_test",
                correlationId: request,
                recipientCount: 1,
              }),
              readSender: async () => ({
                apiKey: SENDING_KEY,
                fromEmail: `news@${domainOf(id.TA)}`,
                fromName: "News",
                replyToEmail: null,
              }),
              evaluateConsent: async () => ({
                allowed: true,
                reason: null,
                suppression_type: null,
                flags: {
                  donor_found: false,
                  do_not_contact: false,
                  do_not_email: false,
                },
                suppressions: [],
                message_type: "transactional",
                rule_version: "fixture",
              }),
            },
          ),
        ).resolves.toMatchObject({ status: "sent", messageId: "email_test" });
        opens(RECEIVING_KEY, await accountOf(id, "email_test"));

        await expect(check(id)).resolves.toEqual({ outcome: "checked" });
        await expect(statusOf(id)).resolves.toMatchObject({
          state: "ready",
          account: { outcome: "same" },
        });
        expect(asked).toHaveBeenNthCalledWith(
          1,
          RECEIVING_KEY,
          "/emails/email_test",
        );
      });
    });

    it("never uses one key for both", async () => {
      await withSavedKey(async (id) => {
        await connect(id, RECEIVING_KEY);

        await expect(check(id)).resolves.toEqual({ outcome: "checked" });
        await expect(statusOf(id)).resolves.toMatchObject({
          account: { outcome: "same_key" },
        });
        expect(asked).not.toHaveBeenCalled();
      });
    });

    it("counts again once the sender is saved with the same key", async () => {
      await whenReady(async (id) => {
        await connect(id);
        await expect(statusOf(id)).resolves.toMatchObject({
          reason: "account_changed",
        });

        await check(id);
        await expect(statusOf(id)).resolves.toMatchObject({ state: "ready" });
        expect(asked).toHaveBeenCalledWith(
          RECEIVING_KEY,
          "/webhooks/webhook_1",
        );
      });
    });

    it("stays in its account when both keys are new", async () => {
      await whenReady(async (id, account) => {
        await connect(id, "re_sending_second");
        const message = await sendMail(db, id.TA);
        account.emails.push({ id: message });
        await save(id, "re_receiving_second");
        opens("re_receiving_second", account);

        await check(id);
        await expect(statusOf(id)).resolves.toMatchObject({ state: "ready" });
        await expect(generationOf(id.TA)).resolves.toBe(1);
      });
    });

    it("starts anew in another account", async () => {
      await whenReady(async (id) => {
        await connect(id, "re_sending_second");
        const message = await sendMail(db, id.TA);
        await save(id, "re_receiving_second");
        opens("re_receiving_second", {
          ...(await accountOf(id, message)),
          webhooks: [
            await ownWebhook(id, {
              id: "webhook_2",
              signing_secret: OTHER_SECRET,
            }),
          ],
        });

        await check(id);
        await expect(statusOf(id)).resolves.toMatchObject({ state: "ready" });
        await expect(generationOf(id.TA)).resolves.toBe(2);
      });
    });

    it.each(["webhook", "domain"])(
      "names nobody when the account has the %s of another organization",
      async (kind) => {
        await withSavedKey(async (id, account) => {
          await makeReady(db, id, "BRAVO");
          const { route_id: route } = await receivingStatus(db, id, "BRAVO");

          if (kind === "webhook") {
            account.webhooks.push(
              resendWebhook({ id: `webhook_${readText(route)}` }),
            );
          } else {
            account.domains.push(
              receivingDomain(`in.${domainOf(id.TB)}`, "domain_2"),
            );
          }

          await expect(check(id)).resolves.toEqual({ outcome: "checked" });

          const status = await statusOf(id);

          expect(status).toMatchObject({
            reason: "key_unproved",
            account: { outcome: "account_in_use" },
            domains: null,
          });
          expect(JSON.stringify(status)).not.toContain(id.TB);
        });
      },
    );

    it.each([
      ["missing", { endpoint: "https://elsewhere.example.org/hook" }],
      ["disabled", { status: "disabled" }],
      ["events_missing", { events: ["email.received"] }],
    ])("says that the address is %s", async (outcome, changes) => {
      await withSavedKey(async (id, account) => {
        account.webhooks = [await ownWebhook(id, changes)];
        await check(id);

        await expect(statusOf(id)).resolves.toMatchObject({
          state: "unproved",
          account: { outcome: "same" },
          address: {
            outcome,
            missingEvents:
              outcome === "events_missing" ? RECEIVING_EVENTS.slice(1) : [],
          },
        });
      });
    });

    it("looks for no address that nobody was shown", async () => {
      await withSavedKey(async (id) => {
        await db.query("delete from private.mail_receiving_sources");
        await check(id);

        await expect(statusOf(id)).resolves.toMatchObject({
          reason: "source_unqualified",
          address: null,
          domains: { items: [{ state: "unqualified" }] },
        });
        await expect(secretsOf(id.TA, "signing_secret")).resolves.toEqual([]);
      });
    });

    it("does not start checking the second save on behalf of the first", async () => {
      await withSavedKey(async (id, account) => {
        const { revision } = await statusOf(id);
        const replacement = "re_second_fixture";

        await save(id, replacement);
        opens(replacement, account);
        await letTimePass(db, id.TA, "1 minute");

        await expect(operations.check(caller(id), revision)).resolves.toEqual({
          outcome: "changed",
        });
        expect(asked).not.toHaveBeenCalled();
        await expect(statusOf(id)).resolves.toMatchObject({
          keyHint: null,
          waitingKeyHint: "ture",
          account: null,
        });
      });
    });

    it.each([false, true])(
      "keeps a failed webhook attempt distinct from previous proof (%s)",
      async (proved) => {
        await withSavedKey(async (id, account) => {
          if (proved) {
            await check(id);
          }

          await letTimePass(db, id.TA, "1 minute");
          const before = await statusOf(id);
          account.webhooks = [await ownWebhook(id, { signing_secret: null })];

          await operations.check(caller(id));
          const after = await statusOf(id);

          expect(after.address).toEqual(before.address);
          expect(after.account?.outcome).toBe("same");
          expect(after.domains?.checkedAt).toBe(after.account?.checkedAt);
          expect(after.domains?.checkedAt).not.toBe(after.address?.checkedAt);
        });
      },
    );

    it("saves nothing when the key is replaced while Resend answers", async () => {
      await withSavedKey(async (id, account) => {
        const saving = vi.fn(async () => {
          await expect(save(id, "re_receiving_second")).resolves.toEqual({
            outcome: "saved",
            revision: 2,
          });
        });

        const slow = receivingOperations({
          client: () => serverClient(db),
          readDomain,
          readSender,
          readAccount: async (key, question) => {
            await saving();

            return await readReceivingAccount(key, question, async () => {});
          },
        });

        opens(RECEIVING_KEY, account);
        await letTimePass(db, id.TA, "1 minute");

        await expect(slow.check(caller(id))).resolves.toEqual({
          outcome: "changed",
        });
        expect(saving).toHaveBeenCalledOnce();
        await expect(statusOf(id)).resolves.toMatchObject({
          account: null,
          waitingKeyHint: "cond",
        });
      });
    });

    it("asks Resend at most once in ten seconds", async () => {
      await whenReady(async (id) => {
        await expect(
          operations.check(caller(id, "COLLEAGUE")),
        ).resolves.toEqual({ outcome: "wait" });
        expect(asked).not.toHaveBeenCalled();
      });
    });

    it("needs a key, the switch, this deployment and an administrator", async () => {
      await inTransaction(db, async (id) => {
        await connect(id);
        await expect(check(id)).resolves.toEqual({ outcome: "no_key" });
        await save(id);
        await expect(
          operations.check(caller(id, "AGENT")),
        ).rejects.toMatchObject({ status: 403 });

        vi.stubEnv("VERCEL_ENV", "production");
        await expect(check(id)).resolves.toEqual({
          outcome: "other_environment",
        });

        switchOff();
        await expect(check(id)).resolves.toEqual({ outcome: "off" });
        expect(asked).not.toHaveBeenCalled();
      });
    });
  });

  describe("changing the connection", () => {
    it("pauses and goes on", async () => {
      await whenReady(async (id) => {
        await expect(change(id, "pause")).resolves.toEqual({ outcome: "done" });
        await expect(statusOf(id)).resolves.toMatchObject({
          state: "paused",
          reason: "paused",
          pausedReason: "administrator",
        });
        await expect(change(id, "pause")).resolves.toEqual({
          outcome: "not_needed",
        });
        await expect(change(id, "resume")).resolves.toEqual({
          outcome: "done",
        });
        await expect(statusOf(id)).resolves.toMatchObject({ state: "ready" });
      });
    });

    it("stops a key at once, and does not go on without a new one", async () => {
      await whenReady(async (id) => {
        await expect(change(id, "stop_secrets")).resolves.toEqual({
          outcome: "done",
        });
        await expect(statusOf(id)).resolves.toMatchObject({
          state: "paused",
          pausedReason: "compromised",
          keyHint: null,
        });
        await expect(change(id, "resume")).resolves.toEqual({
          outcome: "not_ready",
        });
      });
    });

    it("drops a key that waits", async () => {
      await whenReady(async (id) => {
        await save(id, "re_receiving_second");
        await expect(change(id, "cancel_key")).resolves.toEqual({
          outcome: "done",
        });
        await expect(statusOf(id)).resolves.toMatchObject({
          state: "ready",
          keyHint: "ture",
          waitingKeyHint: null,
        });
      });
    });

    it("moves the domain of the shared path when it is named", async () => {
      await whenReady(async (id, account) => {
        const own = domainOf(id.TA);
        account.domains.push(receivingDomain(own, "domain_2"));
        await check(id);

        const stateOf = async () =>
          new Map(
            (await statusOf(id)).domains?.items.map((item) => [
              item.name,
              [item.state, item.isOnSharedPath],
            ]),
          ).get(own);

        await expect(stateOf()).resolves.toEqual(["not_moved", true]);
        await expect(change(id, "move_domain", own)).resolves.toEqual({
          outcome: "done",
        });
        await expect(stateOf()).resolves.toEqual(["ready", false]);
        await expect(
          change(id, "move_domain", "nobody.example.test"),
        ).resolves.toEqual({ outcome: "not_ready" });
      });
    });

    it("ends receiving and erases its secrets", async () => {
      await whenReady(async (id) => {
        await expect(change(id, "remove")).resolves.toEqual({
          outcome: "done",
        });
        await expect(statusOf(id)).resolves.toMatchObject({
          reason: "no_key",
          signedAddress: null,
          movedDomains: [`in.${domainOf(id.TA)}`],
        });

        for (const purpose of ["receiving_key", "signing_secret"] as const) {
          await expect(secretsOf(id.TA, purpose)).resolves.toMatchObject([
            { state: "retired", plain: null },
          ]);
        }
      });
    });

    it("can stop and end while receiving is switched off, but start nothing", async () => {
      await whenReady(async (id) => {
        switchOff();

        await expect(change(id, "pause")).resolves.toEqual({ outcome: "done" });
        await expect(change(id, "resume")).resolves.toEqual({ outcome: "off" });
        await expect(
          change(id, "move_domain", domainOf(id.TA)),
        ).resolves.toEqual({ outcome: "off" });
        await expect(change(id, "stop_secrets")).resolves.toEqual({
          outcome: "done",
        });
        await expect(change(id, "remove")).resolves.toEqual({
          outcome: "done",
        });
      });
    });

    it("starts nothing from another deployment", async () => {
      await whenReady(async (id) => {
        await change(id, "pause");
        vi.stubEnv("VERCEL_ENV", "production");

        await expect(change(id, "resume")).resolves.toEqual({
          outcome: "other_environment",
        });
        await expect(change(id, "remove")).resolves.toEqual({
          outcome: "done",
        });
      });
    });

    it("does nothing when a colleague changed it meanwhile", async () => {
      await whenReady(async (id) => {
        const impact = receivingImpactSchema.parse(await statusOf(id));

        await change(id, "pause");

        await expect(
          operations.change(caller(id, "COLLEAGUE"), {
            revision: impact.revision,
            impact,
            change: "remove",
            domain: null,
          }),
        ).resolves.toEqual({ outcome: "changed" });
        await expect(statusOf(id)).resolves.toMatchObject({ state: "paused" });
      });
    });
  });

  describe("a receiving decision waits for the transaction changing its impact", () => {
    const writer = new Client({ connectionString: ADMIN_URL });
    let id: Ids;
    let readerPid: unknown;

    beforeAll(async () => {
      await writer.connect();
      readerPid = readColumn(
        (await db.query("select pg_backend_pid() as pid")).rows[0],
        "pid",
      );
    });

    const prepare = async (what: string) => {
      id = newIds();
      await writer.query("begin");
      await insertPeople(writer, id);
      await qualify(writer, MAIL_SERVER);

      await (what === "first key"
        ? connectSender(writer, id.TA, "sending")
        : makeReady(writer, id));

      if (what === "waiting mail" || what === "resumed mail") {
        await writer.query(
          `insert into public.email_inbound_messages
            (tenant_id, resend_email_id, from_email, body_retrieval_status, body_retrieval_error)
           values ($1, $2, 'sender@example.test', 'pending', $3)`,
          [
            id.TA,
            randomUUID(),
            what === "waiting mail" ? null : "inbound_receiving_waiting",
          ],
        );
      }

      await writer.query("commit");
      await db.query("begin");
      await db.query("set local statement_timeout = '15s'");
      await writer.query("begin");
    };

    afterEach(async () => {
      await writer.query("rollback");
      await db.query("rollback");
      await writer.query(
        "delete from private.mail_receiving_sources where mail_server = $1",
        [MAIL_SERVER],
      );
      await removeTenantsAndLogins(writer, {
        tenants: [readText(id.TA), readText(id.TB)],
        users: ["ADMIN", "COLLEAGUE", "AGENT", "CARER", "DONOR", "BRAVO"].map(
          (who) => readText(id[who]),
        ),
      });
    });

    afterAll(() => writer.end());

    const alterImpact = async (what: string) => {
      switch (what) {
        case "first key":
        case "key": {
          await saveKey(writer, id, "replacement", "COLLEAGUE");
          break;
        }

        case "domain": {
          await checkDomain(writer, id, domainItem(`new.${domainOf(id.TA)}`));
          break;
        }

        case "lookup": {
          const { rows } = await writer.query(
            `select generation, changed_at::text as token from private.tenant_resend_lookups
              where tenant_id = $1 and since is not null`,
            [id.TA],
          );

          await expect(
            serverOk(writer, "mail_receiving_note_lookup", [
              id.TA,
              readColumn(rows[0], "generation"),
              readColumn(rows[0], "token"),
              null,
              true,
            ]),
          ).resolves.toMatchObject({ outcome: "noted" });
          break;
        }

        default: {
          await writer.query(
            `update public.email_inbound_messages set body_retrieval_error = $2 where tenant_id = $1`,
            [
              id.TA,
              what === "waiting mail" ? "inbound_receiving_waiting" : null,
            ],
          );
        }
      }
    };

    it.each([
      ["disconnect", "first key"],
      ["disconnect", "key"],
      ["disconnect", "domain"],
      ["disconnect", "lookup"],
      ["disconnect", "waiting mail"],
      ["disconnect", "resumed mail"],
      ["stop_secrets", "domain"],
      ["stop_secrets", "lookup"],
      ["stop_secrets", "waiting mail"],
      ["remove", "domain"],
      ["remove", "lookup"],
      ["remove", "waiting mail"],
    ] as const)(
      "refuses %s after a concurrent change to %s",
      async (action, what) => {
        await prepare(what);

        const impact = receivingImpactSchema.parse(await statusOf(id));

        await alterImpact(what);

        const current = await receivingStatus(writer, id);

        expect(current).not.toMatchObject({
          revision: impact.revision,
          moved_domains: impact.movedDomains,
          lookup_since: impact.lookupSince,
          waiting_messages: impact.waitingMessages,
        });
        expect(receivingImpactSchema.parse(await statusOf(id))).toEqual(impact);

        const write =
          action === "disconnect"
            ? disconnectTenantEmailSettings(
                serverClient(db, id),
                readText(id.TA),
                impact,
              )
            : operations.change(caller(id), {
                revision: impact.revision,
                change: action,
                domain: null,
                impact,
              });

        let finished = false;

        const outcome = async () => {
          try {
            return { value: await write };
          } catch (error) {
            return { error };
          } finally {
            finished = true;
          }
        };

        const result = outcome();

        await expect
          .poll(
            async () => {
              const { rows } = await writer.query(
                "select pg_backend_pid() = any(pg_blocking_pids($1)) as blocked",
                [readerPid],
              );

              return finished || readColumn(rows[0], "blocked");
            },
            { timeout: 4500, interval: 40 },
          )
          .toBe(true);

        const completedBeforeCommit = finished;

        await writer.query("commit");
        await expect(result).resolves.toMatchObject(
          action === "disconnect"
            ? { error: { status: 409 } }
            : { value: { outcome: "changed" } },
        );
        expect(completedBeforeCommit).toBe(false);
        await expect(receivingStatus(db, id)).resolves.toEqual(current);
      },
    );
  });

  describe("changing the encryption key", () => {
    const reencrypt = async (write: boolean) =>
      await reencryptStoredReceivingSecrets(
        storedReceivingSecretsOf(() => serverClient(db)),
        { write },
      );

    it("carries the receiving key and the signing secret over", async () => {
      await whenReady(async (id) => {
        const [key] = await secretsOf(id.TA, "receiving_key");
        const [signing] = await secretsOf(id.TA, "signing_secret");
        vi.stubEnv("RESEND_ENCRYPTION_KEY", "new-encryption");
        vi.stubEnv("RESEND_ENCRYPTION_KEY_PREVIOUS", "fixture-encryption");

        const expected = await reencrypt(false);
        expect(expected.changed).toBeGreaterThan(1);
        await expect(reencrypt(true)).resolves.toEqual(expected);
        await expect(reencrypt(true)).resolves.toMatchObject({ changed: 0 });

        vi.stubEnv("RESEND_ENCRYPTION_KEY_PREVIOUS", "");
        await expect(secretsOf(id.TA, "receiving_key")).resolves.toEqual([key]);
        await expect(secretsOf(id.TA, "signing_secret")).resolves.toEqual([
          signing,
        ]);
      });
    });

    it("recovers from a lost one as soon as both keys are saved and checked again", async () => {
      await whenReady(async (id) => {
        const [signing] = await secretsOf(id.TA, "signing_secret");
        vi.stubEnv("RESEND_ENCRYPTION_KEY", "new-encryption");
        await expect(check(id)).rejects.toMatchObject({ status: 500 });

        await connect(id);
        await expect(save(id)).resolves.toEqual({
          outcome: "saved",
          revision: 3,
        });
        await expect(check(id)).resolves.toEqual({ outcome: "checked" });

        await expect(statusOf(id)).resolves.toMatchObject({ state: "ready" });
        await expect(secretsOf(id.TA, "signing_secret")).resolves.toEqual([
          signing,
        ]);
      });
    });
  });

  describe("telling the two keys apart", () => {
    const isReceivingKey = async (id: Ids, key: string) =>
      await operations.isReceivingKey(caller(id), key);

    it("knows every receiving key that was ever saved, and no other", async () => {
      await whenReady(async (id) => {
        await save(id, "re_receiving_second");
        await change(id, "remove");
        switchOff();

        await expect(isReceivingKey(id, RECEIVING_KEY)).resolves.toBe(true);
        await expect(isReceivingKey(id, "re_receiving_second")).resolves.toBe(
          true,
        );
        await expect(isReceivingKey(id, SENDING_KEY)).resolves.toBe(false);
      });
    });

    it("does not say so about the key of another organization", async () => {
      await withSavedKey(async (id) => {
        await expect(
          operations.isReceivingKey(caller(id, "BRAVO"), RECEIVING_KEY),
        ).resolves.toBe(false);
      });
    });
  });

  describe("checking one domain", () => {
    it("reads it with the stored key and keeps what Resend said", async () => {
      await withProvedKey(async (id) => {
        readDomain.mockResolvedValue(found(NEW_DOMAIN));

        await expect(
          operations.checkDomain(caller(id), NEW_DOMAIN),
        ).resolves.toEqual({
          outcome: "checked",
          domain: { name: NEW_DOMAIN, state: "ready", checkedAt: someTime },
        });
        expect(readDomain).toHaveBeenCalledExactlyOnceWith(
          RECEIVING_KEY,
          NEW_DOMAIN,
        );
        await expect(statesOf(id.TA)).resolves.toContain(`${NEW_DOMAIN} ready`);

        const { rows } = await db.query(
          `select record_type, name, value, priority, status
             from private.mail_receiving_domain_records($1, (
               select id from public.tenant_email_settings where tenant_id = $1), $2)`,
          [id.TA, NEW_DOMAIN],
        );

        expect(rows).toEqual([
          {
            record_type: "MX",
            name: "new",
            value: MAIL_SERVER,
            priority: 10,
            status: "verified",
          },
        ]);
      });
    });

    it.each(["pending", "failed"] as const)(
      "keeps a domain that is %s",
      async (state) => {
        await withProvedKey(async (id) => {
          readDomain.mockResolvedValue(found(NEW_DOMAIN, state));

          await expect(
            operations.checkDomain(caller(id), NEW_DOMAIN),
          ).resolves.toMatchObject({ outcome: "checked", domain: { state } });
          await expect(statesOf(id.TA)).resolves.toContain(
            `${NEW_DOMAIN} ${state}`,
          );
        });
      },
    );

    it.each(["missing", "not_receiving", "unavailable"] as const)(
      "answers %s and shows no such domain",
      async (outcome) => {
        await withProvedKey(async (id) => {
          readDomain.mockResolvedValue({ outcome });

          await expect(
            operations.checkDomain(caller(id), NEW_DOMAIN),
          ).resolves.toEqual({ outcome });
          await expect(statesOf(id.TA)).resolves.toEqual(onlyFirst(id));
        });
      },
    );

    it.each(["key_refused", "key_sends_only"] as const)(
      "answers that the key has to be looked at when Resend says %s",
      async (outcome) => {
        await withProvedKey(async (id) => {
          readDomain.mockResolvedValue({ outcome });

          await expect(
            operations.checkDomain(caller(id), NEW_DOMAIN),
          ).resolves.toEqual({ outcome: "key_unproved" });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            reason: "key_unproved",
            account: outcome,
          });
          await expect(statesOf(id.TA)).resolves.toEqual(onlyFirst(id));
        });
      },
    );

    it("says that a domain on the path of today has not moved yet", async () => {
      await withProvedKey(async (id) => {
        const own = domainOf(id.TA);
        readDomain.mockResolvedValue(found(own));

        await expect(
          operations.checkDomain(caller(id), own),
        ).resolves.toMatchObject({
          outcome: "checked",
          domain: { name: own, state: "not_moved" },
        });
      });
    });

    it("asks Resend at most once in ten seconds", async () => {
      await withProvedKey(async (id) => {
        readDomain.mockResolvedValue(found(NEW_DOMAIN));
        await operations.checkDomain(caller(id), NEW_DOMAIN);

        await expect(
          operations.checkDomain(caller(id, "COLLEAGUE"), NEW_DOMAIN),
        ).resolves.toEqual({ outcome: "wait" });
        expect(readDomain).toHaveBeenCalledOnce();
      });
    });

    it("saves nothing when the key is replaced while Resend answers", async () => {
      await withProvedKey(async (id) => {
        readDomain.mockImplementation(async (_key, name) => {
          await saveSealed(id, "re_receiving_second");
          await checkReceiving(db, id);

          return found(name);
        });

        await expect(
          operations.checkDomain(caller(id), NEW_DOMAIN),
        ).resolves.toEqual({ outcome: "changed" });
        await expect(statesOf(id.TA)).resolves.toEqual(onlyFirst(id));
      });
    });

    it("names nobody when another organization receives that domain", async () => {
      await withProvedKey(async (id) => {
        await makeReady(db, id, "BRAVO");
        const theirs = `in.${domainOf(id.TB)}`;
        readDomain.mockResolvedValue(found(theirs));

        await expect(
          operations.checkDomain(caller(id), theirs),
        ).resolves.toEqual({ outcome: "in_use" });
        await expect(statesOf(id.TA)).resolves.toEqual(onlyFirst(id));
      });
    });

    it.each(["AGENT", "CARER", "DONOR"] as const)(
      "refuses %s before the key is opened",
      async (who) => {
        await withProvedKey(async (id) => {
          await expect(
            operations.checkDomain(caller(id, who), NEW_DOMAIN),
          ).rejects.toMatchObject({ status: 403 });
          expect(readDomain).not.toHaveBeenCalled();
        });
      },
    );

    it("needs a key that is proved", async () => {
      await inTransaction(db, async (id) => {
        readDomain.mockReset();
        await connectSender(db, id.TA, "sending-ADMIN", domainOf(id.TA));

        await expect(
          operations.checkDomain(caller(id), NEW_DOMAIN),
        ).resolves.toEqual({ outcome: "no_key" });

        await saveSealed(id);

        await expect(
          operations.checkDomain(caller(id), NEW_DOMAIN),
        ).resolves.toEqual({ outcome: "key_unproved" });
        expect(readDomain).not.toHaveBeenCalled();
      });
    });

    it("belongs to one deployment", async () => {
      await withProvedKey(async (id) => {
        vi.stubEnv("VERCEL_ENV", "production");

        await expect(
          operations.checkDomain(caller(id), NEW_DOMAIN),
        ).resolves.toEqual({ outcome: "other_environment" });
        expect(readDomain).not.toHaveBeenCalled();
      });
    });
  });
});
