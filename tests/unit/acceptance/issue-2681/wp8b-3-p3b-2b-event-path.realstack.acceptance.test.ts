import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { isString } from "../../helpers/workflow-values";
import { NextRequest } from "next/server";
import { sendPriorBuildReceipt } from "./wp8b-3-legacy-receipt-fixture";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { storedMailLink } from "./wp8b-3-auth-mail-sources";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  receiptClient,
  registerMailGuard,
  guardMailFetch,
  authMailResponse,
  mailRequest,
  staffMailSession,
  staffMailRequest,
  MAIL_PART_WAIT_MS,
  accepted,
  holdMailPart,
  mailDeps,
  mailSide,
  provider,
  recordsOf,
  releaseMailPart,
  removeMailSides,
  serviceClient,
  sessionClient,
} from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";
import { caller, humanContext } from "./eve-human-commands-harness";
import type { Caller } from "./eve-human-commands-harness";
import { recoveryMail } from "../../../../packages/api/src/auth/auth-mail";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import { inboundMailboxSpellings } from "../../../fixtures/email-mailboxes";
import {
  extractEmailAddress,
  isBareMailbox,
} from "../../../../packages/api/src/email/address";
import {
  evaluateEmailConsentRecord,
  suppressionKey,
} from "../../../../packages/api/src/email/consent";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import { resumeDeferredInboundRecovery } from "../../../../packages/api/src/email/inbound-recovery";
import {
  GET as readConnection,
  createConnectHandler,
} from "../../../../packages/api/src/email/connect";
import { processResendWebhook } from "../../../../packages/api/src/email/webhooks/resend";
import { verifyResendWebhookSignature } from "@asym/email";
import type { requestWorkflowDispatch } from "../../../../packages/api/src/workflows/ledger";
import { dispatchInboundMessage } from "../../../../packages/api/src/email/inbound-delivery";
import { sendStagedGiftReceipt } from "../../../../packages/api/src/giving/receipts";
import {
  authMailConsent,
  deliverAuthMail,
} from "../../../../packages/api/src/identity/auth-mail-store";
import { requiredFixture as must } from "./wp8a-rest1-harness";
import {
  readBoolean,
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";
import type { JsonObject, Tables } from "@asym/database/types";

const signingKey = vi.hoisted(() => {
  const key = Buffer.from("fixture-not-a-secret");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "mail-event-service");
  vi.stubEnv("RESEND_API_KEY", "fixture-not-a-key");
  vi.stubEnv("RESEND_BASE_URL", "https://api.resend.com");
  vi.stubEnv("RESEND_WEBHOOK_SECRET", `whsec_${key.toString("base64")}`);

  return key;
});

const dispatchMock = vi.fn<typeof requestWorkflowDispatch>(
  async (_deps, input) => {
    const now = new Date().toISOString();

    return {
      outcome: "dispatched",
      reused: false,
      error: null,
      request: {
        ...input,
        id: "fixture-dispatch",
        status: "dispatched",
        schemaVersion: 1,
        dispatchAttempts: 1,
        nextAttemptAt: now,
        lastErrorCode: null,
        lastErrorMessage: null,
        eventIds: ["fixture-dispatch"],
        context: input.context ?? {},
        dispatchedAt: now,
        deadLetterAt: null,
        createdAt: now,
        updatedAt: now,
      },
    };
  },
);

const transportFailures: unknown[] = [];

afterEach(() => {
  if (transportFailures.length > 0) {
    throw new AggregateError(
      transportFailures.splice(0),
      "Unexpected Supabase requests",
    );
  }
});

afterAll(() => {
  vi.unstubAllEnvs();
});

function suppressionReader(client: ReturnType<typeof serviceClient>) {
  return createFakeSupabaseClient(async (input, init) => {
    try {
      const { origin, pathname, searchParams } = postgrestRequestUrl(input);

      if (origin !== FAKE_SUPABASE_URL) {
        throw new Error("Unexpected Supabase origin");
      }

      const name = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(pathname)?.[1];

      if (
        init?.method !== "POST" ||
        searchParams.size !== 0 ||
        !name ||
        !["mail_suppression_key"].includes(name)
      ) {
        throw new Error(`Unexpected RPC request ${pathname}`);
      }

      const params = readRow(await new Response(init.body).json());
      const { data, error } = await client.rpc(name, params);

      if (error) {
        return Response.json(error, { status: 400 });
      }

      return Response.json(data);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  });
}

function compareEventIds(left: unknown, right: unknown) {
  const a = String(left);
  const b = String(right);

  if (a === b) {
    return 0;
  }

  return a < b ? -1 : 1;
}

const MARK = { asym_record: "1" };

const CLEAN = {
  recipient_email: null,
  click_url: null,
  user_agent: null,
  ip_address: null,
  campaign_id: null,
  raw_event: {},
};

registerMailGuard();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("inbound mail settings on PostgreSQL", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  const owner = randomUUID();
  const other = randomUUID();

  const domain = `${owner}.example.test`;
  const otherDomain = `${other}.example.test`;

  beforeAll(async () => {
    await db.connect();
    await db.query(
      "INSERT INTO public.tenants(id,name,slug) SELECT t,'Mail settings',t::text FROM unnest($1::uuid[]) t",
      [[owner, other]],
    );
    await db.query(
      "INSERT INTO public.tenant_email_settings(tenant_id,is_connected,default_from_email,inbound_domain_proven) VALUES($1,true,$2,NULL),($3,true,$4,$5)",
      [owner, `help@${domain}`, other, `help@${otherDomain}`, otherDomain],
    );
    staffMailSession();
  });
  const administrators = new Map<string, Caller>();

  const service = serviceClient(ADMIN_URL);

  const asAdministrator = async (
    tenant: string,
    handle: typeof readConnection,
    request: NextRequest,
  ) => {
    let who = administrators.get(tenant);

    if (!who) {
      who = await caller(db, tenant, "admin");
      administrators.set(tenant, who);
    }

    const session = sessionClient(ADMIN_URL, await humanContext(db, who));

    return await staffMailRequest(
      request,
      {
        userId: who.user,
        tenantId: tenant,
        assignmentId: must(who.assignment),
        staffRole: "finance",
        isTenantAdmin: true,
      },
      handle,
      { client: session, scope: "settings", facts: service },
    );
  };

  afterAll(async () => {
    try {
      await db.query("BEGIN");

      for (const table of [
        "workflow_work_claims",
        "workflow_dispatch_requests",
        "email_inbound_messages",
        "tenant_email_settings",
      ]) {
        await db.query(
          `DELETE FROM public.${table} WHERE tenant_id=ANY($1::uuid[])`,
          [[owner, other]],
        );
      }

      const users = [...administrators.values()].map((who) => who.user);
      await db.query(
        "DELETE FROM authz.memberships WHERE tenant_id=ANY($1::uuid[])",
        [[owner, other]],
      );
      await db.query("DELETE FROM auth.users WHERE id=ANY($1::uuid[])", [
        users,
      ]);
      await db.query("DELETE FROM public.tenants WHERE id=ANY($1::uuid[])", [
        [owner, other],
      ]);
      await db.query("COMMIT");
    } finally {
      await db.end();
    }
  });

  it("documents a true committed-state check and reloads the inbound schema after commit", async () => {
    const source = readFileSync(
      "supabase/migrations/20261221020000_inbound_mail_organization.sql",
      "utf-8",
    );

    expect(source.trimEnd()).toMatch(
      /\nCOMMIT;\s*SELECT (?:pg_catalog\.)?pg_notify\('pgrst', 'reload schema'\);$/,
    );

    const probe = /^-- Recovery:[^\n]*\n((?:-- (?:SELECT|  )[^\n]*\n)+)/m.exec(
      source,
    )?.[1];

    expect(probe).toBeTruthy();
    expect((await db.query(must(probe).replaceAll(/^-- /gm, ""))).rows).toEqual(
      [{ installed: true }],
    );
  });

  it("AL-2681 E2: an administrator reads only the inbound proof for their own connection (D-18, AL-2677 WP4b Wave 3: the connection route runs on the administrator's own session, so the fixture signs in a real tenant administrator with an active assignment)", async () => {
    const read = async () => {
      const response = await asAdministrator(
        owner,
        readConnection,
        new NextRequest(
          `https://example.test/api/email/connect?tenantId=${other}`,
        ),
      );

      expect(response.status).toBe(200);
      const answer = readRow(await response.json());
      expect(answer.connected).toBe(true);
      expect(JSON.stringify(answer)).not.toContain(otherDomain);
      expect(answer).not.toHaveProperty("resend_api_key_encrypted");
      expect(answer).not.toHaveProperty("apiKey");

      return answer.inboundProof;
    };

    await expect(read()).resolves.toEqual({ status: "unproved", domain });
    const when = "2026-10-20T09:00:00.000Z";
    await db.query(
      "UPDATE public.tenant_email_settings SET inbound_domain_proven=$2, inbound_domain_proven_at=$3 WHERE tenant_id=$1",
      [owner, domain, when],
    );
    await expect(read()).resolves.toEqual({
      status: "proved",
      domain,
      provedAt: when,
    });
    await db.query(
      "UPDATE public.tenant_email_settings SET default_from_email=$2 WHERE tenant_id=$1",
      [owner, "team@replacement.example.test"],
    );
    await expect(read()).resolves.toEqual({
      status: "unproved",
      domain: "replacement.example.test",
    });
  });

  it("AL-2681 E3: proof recovers recent replies only for this tenant and its provider account, once (D-18, AL-2677 WP4b Wave 3: the connection route runs on the administrator's own session, so the fixture signs in a real tenant administrator of each organization; the route can neither read the stored key nor call the service-role store, so it answers that recovery is pending and the dispatch recovery scan recovers the replies, which the fixture runs after each connect, and the incomplete notice is read from the connection's next read; since fix W7 the scan runs at the current time, with no grace period to step past; since AL-1806 the route first asks the service-role store whether the typed key is one that reads arriving mail, so that one more command is allowed)", async () => {
    const mine = randomUUID();
    const theirs = randomUUID();
    const separate = randomUUID();
    const old = randomUUID();

    const recent = new Date().toISOString();

    const row = (id: string, recipient: string, created_at = recent) => ({
      id,
      created_at,
      to: [],
      cc: [`Team <help@${recipient}>`],
      bcc: [],
      from: "reply@example.invalid",
      subject: "Reply",
    });

    const shared = [
      { ...row(mine, domain), to: null },
      row(theirs, otherDomain),
      row(old, domain, new Date(Date.now() - 31 * 86_400_000).toISOString()),
    ];

    const separateAccount = [row(separate, domain)];

    const rpc = vi.spyOn(service, "rpc");
    const unavailable = new Error("provider temporarily unavailable");

    type MailboxRow = Omit<ReturnType<typeof row>, "to"> & {
      to: string[] | null;
    };

    const listReceivedMock = vi.fn<
      (
        key: string,
        limit: number,
        after: string | null,
      ) => Promise<MailboxRow[] | { data: MailboxRow[]; has_more: boolean }>
    >(async (key, limit) => {
      if (limit !== 100) {
        throw new Error("Unexpected mailbox recovery limit");
      }

      if (key === "fixture-shared") {
        return shared;
      }

      if (key === "fixture-other") {
        return separateAccount;
      }

      throw new Error("Unknown fixture account");
    });

    const sender = vi.fn(async () => ({
      dispatched: true,
      eventIds: ["fixture-dispatch"],
      error: null,
    }));

    let mailboxKey: string | undefined;
    const mailboxRequests: string[] = [];

    const fetchMailbox = vi.spyOn(globalThis, "fetch").mockImplementation(
      guardMailFetch(async (input, init) => {
        const request = new Request(input, init);
        const { origin, pathname, searchParams } = new URL(request.url);
        const authorization = request.headers.get("authorization");

        if (
          origin !== "https://api.resend.com" ||
          pathname !== "/emails/receiving" ||
          request.method !== "GET" ||
          searchParams.size !== (searchParams.has("after") ? 2 : 1) ||
          searchParams.get("limit") !== "100" ||
          searchParams.get("after") === "" ||
          !mailboxKey ||
          authorization !== `Bearer ${mailboxKey}`
        ) {
          throw new Error("Unexpected recovery provider request");
        }

        mailboxRequests.push(searchParams.toString());

        try {
          const listed = await listReceivedMock(
            authorization.slice(7),
            Number(searchParams.get("limit")),
            searchParams.get("after"),
          );

          return Response.json(
            Array.isArray(listed)
              ? { object: "list", has_more: false, data: listed }
              : { object: "list", ...listed },
          );
        } catch (error) {
          if (error !== unavailable) {
            throw error;
          }

          return Response.json(
            {
              message: unavailable.message,
              name: "application_error",
              statusCode: 503,
            },
            { status: 503 },
          );
        }
      }),
    );

    vi.stubEnv("RESEND_ENCRYPTION_KEY", randomBytes(32).toString("base64url"));

    const connect = async (
      tenant: string,
      senderDomain: string,
      apiKey: string,
    ) => {
      const validate = vi.fn<Parameters<typeof createConnectHandler>[0]>(
        async () => ({
          valid: true,
          domainAuthentication: [
            {
              id: 1,
              domain: senderDomain,
              subdomain: null,
              valid: true,
              records: [],
            },
          ],
          warnings: [],
        }),
      );

      const response = await asAdministrator(
        tenant,
        createConnectHandler(validate),
        new NextRequest("https://example.test/api/email/connect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            apiKey,
            defaultFromEmail: `help@${senderDomain}`,
            defaultFromName: "Team",
          }),
        }),
      );

      expect(validate).toHaveBeenCalledExactlyOnceWith(apiKey, {
        defaultFromEmail: `help@${senderDomain}`,
      });
      const answer = readRow(await response.json());
      expect(response.status).toBe(200);
      expect(answer.inboundProof).toMatchObject({
        status: "proved",
        domain: senderDomain,
      });
      expect(answer.warnings).toContainEqual(
        expect.objectContaining({ code: "INBOUND_RECOVERY_PENDING" }),
      );
      const requestsBefore = mailboxRequests.length;
      mailboxKey = apiKey;
      await resumeDeferredInboundRecovery(
        receiptClient(service, "recovery"),
        new Date(),
        100,
        {
          dispatchInboundMessage: (client, org, id, emailId) =>
            dispatchInboundMessage(client, org, id, emailId, sender),
        },
      );

      mailboxKey = undefined;
      expect(
        mailboxRequests.length,
        "each connect's recovery scan lists the provider mailbox",
      ).toBeGreaterThan(requestsBefore);

      return answer;
    };

    const rows = async () =>
      (
        await db.query<
          Pick<
            Tables<"email_inbound_messages">,
            "resend_email_id" | "tenant_id"
          >
        >(
          "SELECT resend_email_id, tenant_id FROM public.email_inbound_messages WHERE resend_email_id = ANY($1) ORDER BY tenant_id",
          [[mine, theirs, old, separate]],
        )
      ).rows;

    try {
      await db.query(
        "UPDATE public.tenant_email_settings SET default_from_email=$2, inbound_domain_proven=NULL WHERE tenant_id=$1",
        [owner, `help@${domain}`],
      );

      const held = await db.query(
        "SELECT public.mail_inbound_store($1::jsonb) AS result",
        [
          {
            resend_email_id: mine,
            event_id: randomUUID(),
            cc_recipients: must(shared[0]).cc,
          },
        ],
      );

      expect(readRow(held.rows[0]).result).toMatchObject({
        held: true,
        cause: "inbound_domain_unproved",
      });
      await connect(owner, domain, "fixture-shared");

      const message: unknown = expect.objectContaining({
        resend_email_id: mine,
        to_recipients: [],
        cc_recipients: must(shared[0]).cc,
      });

      expect(rpc).toHaveBeenCalledWith("mail_inbound_store", {
        p_message: message,
      });
      expect(listReceivedMock).toHaveBeenCalledWith(
        "fixture-shared",
        expect.any(Number),
        null,
      );
      await expect(rows()).resolves.toEqual([
        { resend_email_id: mine, tenant_id: owner },
      ]);
      expect(
        (
          await db.query(
            "SELECT cause FROM private.mail_event_holds WHERE message_id=$1",
            [mine],
          )
        ).rows,
      ).toEqual([]);
      expect(
        (
          await db.query(
            "SELECT received_via_connection FROM public.email_inbound_messages WHERE resend_email_id=$1",
            [mine],
          )
        ).rows,
      ).toEqual([{ received_via_connection: true }]);
      const staleId = randomUUID();

      const stale = await db.query(
        "SELECT public.mail_inbound_store($1::jsonb) AS result",
        [
          {
            event_id: randomUUID(),
            resend_email_id: staleId,
            cc_recipients: must(shared[0]).cc,
            recovery_tenant_id: owner,
            recovery_verified_at: "2001-01-01T00:00:00Z",
          },
        ],
      );

      expect(readRow(stale.rows[0]).result).toEqual({ skipped: true });
      expect(
        (
          await db.query(
            "SELECT id FROM public.email_inbound_messages WHERE resend_email_id=$1",
            [staleId],
          )
        ).rowCount,
      ).toBe(0);
      await connect(other, otherDomain, "fixture-other");
      await expect(rows()).resolves.toHaveLength(1);
      await connect(other, otherDomain, "fixture-shared");
      await connect(owner, domain, "fixture-shared");
      await expect(rows()).resolves.toEqual(
        expect.arrayContaining([
          { resend_email_id: mine, tenant_id: owner },
          { resend_email_id: theirs, tenant_id: other },
        ]),
      );
      await expect(rows()).resolves.toHaveLength(2);
      expect(sender).toHaveBeenCalledTimes(2);
      expect(
        (
          await db.query(
            "SELECT status, dispatch_attempts FROM public.workflow_dispatch_requests WHERE tenant_id=ANY($1) ORDER BY tenant_id",
            [[owner, other]],
          )
        ).rows,
      ).toEqual([
        { status: "dispatched", dispatch_attempts: 1 },
        { status: "dispatched", dispatch_attempts: 1 },
      ]);
      listReceivedMock.mockRejectedValueOnce(unavailable);
      await connect(owner, domain, "fixture-shared");

      const incomplete = readRow(
        await (
          await asAdministrator(
            owner,
            readConnection,
            new NextRequest("https://example.test/api/email/connect"),
          )
        ).json(),
      );

      expect(incomplete.warnings).toContainEqual(
        expect.objectContaining({ code: "INBOUND_RECOVERY_INCOMPLETE" }),
      );
      expect(
        (
          await db.query(
            "SELECT last_error FROM public.tenant_email_settings WHERE tenant_id=$1",
            [owner],
          )
        ).rows,
      ).toEqual([{ last_error: "inbound_recovery_incomplete" }]);
      const afterLimit = randomUUID();
      const unrelated = row(randomUUID(), otherDomain);
      listReceivedMock.mockImplementationOnce(async (_key, limit) => [
        ...Array.from({ length: limit }, () => unrelated),
        row(afterLimit, domain),
      ]);
      await connect(owner, domain, "fixture-shared");
      expect(
        (
          await db.query(
            "SELECT id FROM public.email_inbound_messages WHERE resend_email_id=$1",
            [afterLimit],
          )
        ).rowCount,
        "a row past the requested limit is never processed",
      ).toBe(0);
      expect(
        (
          await db.query(
            "SELECT last_error FROM public.tenant_email_settings WHERE tenant_id=$1",
            [owner],
          )
        ).rows,
        "ISM-26: a page longer than the requested limit is malformed, so recovery fails closed as incomplete instead of recovered",
      ).toEqual([{ last_error: "inbound_recovery_incomplete" }]);
      const pageFiller = row(randomUUID(), otherDomain);
      const onSecondPage = randomUUID();
      const requestsBeforePaging = mailboxRequests.length;
      listReceivedMock
        .mockImplementationOnce(async (_key, limit, after) => {
          if (after !== null) {
            throw new Error("The first page is requested without a cursor");
          }

          return {
            data: Array.from({ length: limit }, () => pageFiller),
            has_more: true,
          };
        })
        .mockImplementationOnce(async (_key, _limit, after) => {
          if (after !== pageFiller.id) {
            throw new Error("The second page follows the first page's last id");
          }

          return { data: [row(onSecondPage, domain)], has_more: false };
        });
      await connect(owner, domain, "fixture-shared");
      expect(
        mailboxRequests.slice(requestsBeforePaging),
        "ISM-26: recovery follows the provider cursor to the second page",
      ).toEqual(["limit=100", `limit=100&after=${pageFiller.id}`]);
      expect(
        (
          await db.query(
            "SELECT tenant_id FROM public.email_inbound_messages WHERE resend_email_id=$1",
            [onSecondPage],
          )
        ).rows,
        "ISM-26: in-window mail on the second provider page is recovered",
      ).toEqual([{ tenant_id: owner }]);
      expect(
        (
          await db.query(
            "SELECT last_error FROM public.tenant_email_settings WHERE tenant_id=$1",
            [owner],
          )
        ).rows,
        "a fully paged listing marks recovery complete",
      ).toEqual([{ last_error: null }]);
    } finally {
      rpc.mockRestore();
      fetchMailbox.mockRestore();
      vi.stubEnv("RESEND_ENCRYPTION_KEY", undefined);
      await db.query(
        "DELETE FROM private.mail_event_holds WHERE message_id=ANY($1)",
        [[mine, theirs, old, separate]],
      );
    }
  });
});

test.runIf(ADMIN_URL)(
  "AL-2681 E1: a recipient without a connected organization is held by the store itself",
  async () => {
    const email = randomUUID();
    const client = new Client({ connectionString: ADMIN_URL });
    await client.connect();

    try {
      await client.query("BEGIN");

      const { rows } = await client.query(
        "SELECT public.mail_inbound_store($1::jsonb) AS answer",
        [
          {
            event_id: randomUUID(),
            resend_email_id: email,
            to_recipients: [`reply@${randomUUID()}.invalid`],
          },
        ],
      );

      expect(readRow(rows[0]).answer).toMatchObject({
        held: true,
        cause: "inbound_no_organization",
      });
      expect(
        (
          await client.query(
            "SELECT cause FROM private.mail_event_holds WHERE message_id=$1",
            [email],
          )
        ).rows,
      ).toEqual([{ cause: "inbound_no_organization" }]);
    } finally {
      await client.query("ROLLBACK");
      await client.end();
    }
  },
);

test.runIf(ADMIN_URL)(
  "resolves the complete mailbox corpus despite a contradictory received_for",
  async () => {
    const migration = "20261221020000_inbound_mail_organization.sql";
    const replay = await openMailReplay(ADMIN_URL, migration);
    const db = new Client({ connectionString: replay.url });

    try {
      replay.apply(migration);
      await db.connect();

      const owner = randomUUID();
      const other = randomUUID();
      const otherDomain = "contradiction.example";

      await db.query(
        "INSERT INTO public.tenants(id,name,slug) SELECT id,'Envelope',id::text FROM unnest($1::uuid[]) id",
        [[owner, other]],
      );
      await db.query(
        "INSERT INTO public.tenant_email_settings(tenant_id,is_connected,default_from_email,inbound_domain_proven) VALUES($1,true,'team@example.org','example.org'),($2,true,$3,$4)",
        [owner, other, `team@${otherDomain}`, otherDomain],
      );
      const client = serviceClient(replay.url);
      const fields = ["to_recipients", "cc_recipients", "bcc_recipients"];

      const cases: { raw: unknown; domain: string; matched: boolean }[] =
        inboundMailboxSpellings.map((raw) => {
          const domain = extractEmailAddress(raw)?.split("@")[1];

          return {
            raw,
            domain: domain ?? "example.org",
            matched: Boolean(domain),
          };
        });

      cases.push(
        { raw: "reply@sub.example.org", domain: "example.org", matched: false },
        { raw: "reply@example.org.", domain: "example.org", matched: false },
      );

      for (const [i, { raw, domain, matched }] of cases.entries()) {
        await db.query(
          "UPDATE public.tenant_email_settings SET default_from_email=$2,inbound_domain_proven=$3 WHERE tenant_id=$1",
          [owner, `team@${domain}`, domain],
        );
        const id = randomUUID();

        const result = await client.rpc("mail_inbound_store", {
          p_message: {
            event_id: randomUUID(),
            resend_email_id: id,
            [must(fields[i % 3])]: [raw],
            payload: { received_for: `reply@${otherDomain}` },
          },
        });

        const label = JSON.stringify(raw);

        const invalidEncoding = isString(raw) && raw.includes("\0");

        const expectedData = matched
          ? { stored: true, tenant_id: owner }
          : { held: true, cause: "inbound_no_organization" };

        expect(result, label).toMatchObject(
          invalidEncoding
            ? { error: { code: "22P05" } }
            : { error: null, data: expectedData },
        );

        const stored = await db.query(
          "SELECT tenant_id FROM public.email_inbound_messages WHERE resend_email_id=$1",
          [id],
        );

        expect(stored.rows, label).toEqual(
          matched ? [{ tenant_id: owner }] : [],
        );
      }
    } finally {
      try {
        await db.end();
      } finally {
        await replay.close();
      }
    }
  },
  240_000,
);

test.runIf(ADMIN_URL)(
  "a suppression rewrite preserves the base reader's mailbox comparison",
  async () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const reader = serviceClient(ADMIN_URL);

    const cases = [
      ["lowercase", "gift", "gift", true],
      ["case", "GIFT", "gift", true],
      ["legacy domain case", "gift@booKs.invalid", "gift@books.invalid", true],
      ["tag and dot", "A.B+TAG", "a.b+tag", true],
      ["literal percent", "A%B", "a%b", true],
      ["literal underscore", "A_B", "a_b", true],
      ["literal asterisk", "A*B", "a*b", true],
      ["fullwidth asterisk", "A＊B", "a*b", true],
      ["small asterisk", "A﹡B", "a*b", true],
      ["Unicode domain", "reader@bücher.de", "reader@bücher.de", true, false],
      ["compatibility ligature", "ﬁ", "fi", false, true, true],
      ["asterisk candidate", "axb", "a*b", false],
      ["accented letter", "É", "é", true],
      ["uppercase text", "ΟΣ", "ΟΣ", true],
      ["upper dotted letter", "İ", "İ", true],
      ["starred uppercase letter", "İ*", "İ*", true],
      [
        "same stored letter, lowercase lookup: en-US lowers İ to i and a combining dot, so i is another mailbox (FR-26)",
        "İ",
        "i",
        false,
      ],
      ["combining mark", "J\u030C", "J\u030C", true],
      ["surrounding space", " gift", "gift", false],
      ["display name", "Accounts <gift@example.invalid>", "gift", false],
      ["unreadable", "two mailboxes", "gift", false, true, true],
    ] as const;

    await db.connect();

    try {
      await db.query(
        "CREATE COLLATION pg_temp.legacy_accent (provider = icu, locale = 'en-u-ks-level2', deterministic = false)",
      );
      await db.query(String.raw`
        CREATE FUNCTION pg_temp.legacy_candidate(stored text, recipient text) RETURNS boolean
        LANGUAGE sql AS $fn$
          SELECT stored ILIKE replace(replace(replace(replace(recipient,
                    E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_'), '*', '_')
        $fn$;
        CREATE FUNCTION pg_temp.legacy_match(stored text, recipient text) RETURNS boolean
        LANGUAGE sql AS $fn$
          SELECT pg_temp.legacy_candidate(stored, recipient)
             AND (strpos(recipient, '*') = 0 OR stored COLLATE pg_temp.legacy_accent = recipient)
        $fn$`);

      const compare = async (
        stored: string,
        address: string,
        label: string,
      ) => {
        const {
          rows: [answer],
        } = await db.query<{
          candidate: boolean;
          matched: boolean;
          rewritten: string | null;
        }>(
          `SELECT pg_temp.legacy_candidate($1, $2) AS candidate,
                  pg_temp.legacy_match($1, $2) AS matched,
                  public.mail_suppression_key($1) AS rewritten`,
          [stored, address],
        );

        if (!answer) {
          throw new TypeError("Missing suppression key comparison");
        }

        if (!address.includes("*")) {
          return answer;
        }

        const sameAddress =
          stored.localeCompare(address, "en", { sensitivity: "accent" }) === 0;

        expect(answer.matched, label).toBe(answer.candidate && sameAddress);

        return answer;
      };

      for (const [
        label,
        stored,
        recipient,
        matched,
        sendable = true,
        unreadable = false,
      ] of cases) {
        const original = stored.includes("@")
          ? stored
          : `${stored}@Example.invalid`;

        const address = recipient.includes("@")
          ? recipient
          : `${recipient}@example.invalid`;

        expect(isBareMailbox(address), label).toBe(sendable);
        const before = await compare(original, address, label);
        expect(before.matched, label).toBe(matched);

        const nonBlankKey: unknown = expect.stringMatching(/\S/);
        expect(before.rewritten, label).toEqual(
          !sendable || unreadable ? null : nonBlankKey,
        );

        const verifyDistinctAddress = async () => {
          const key = await suppressionKey(suppressionReader(reader), address);

          const canonicalAlias =
            label === "surrounding space" || label === "display name";

          expect(before.rewritten === key, label).toBe(canonicalAlias);
        };

        if (!matched && sendable) {
          await verifyDistinctAddress();
        }

        const verifyMatchedAddress = async () => {
          const key = await suppressionKey(suppressionReader(reader), address);
          expect.soft(before.rewritten, label).toBe(key);
          await expect(
            compare(readText(before.rewritten), address, label),
          ).resolves.toMatchObject({
            matched: true,
            rewritten: key,
          });
        };

        if (matched && sendable) {
          await verifyMatchedAddress();
        }
      }
    } finally {
      await db.end();
    }
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b 3 P3b-2b: a provider event attaches to the record of its message or is held; no event row and no hold keeps an address, a link or a payload (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const sides: MailSide[] = [];
    const users: string[] = [];
    const messages: string[] = [];
    const eventIds: string[] = [];

    const side = async (label: string) => {
      const made = await mailSide(db, label);
      sides.push(made);
      await db.query(
        `INSERT INTO public.tenant_email_settings
           (tenant_id, is_connected, domain_authenticated, default_from_email, default_from_name, resend_api_key_encrypted)
         VALUES ($1, true, true, 'accounts@example.test', $2, $3)`,
        [made.tenant, `Org ${label}`, encryptResendApiKey("fixture-not-a-key")],
      );

      return made;
    };

    const message = () => {
      const id = `msg_${randomUUID()}`;
      messages.push(id);

      return id;
    };

    const eventId = () => {
      const id = `evt_${randomUUID()}`;
      eventIds.push(id);

      return id;
    };

    const outbound = (
      type: string,
      emailId: string,
      data: JsonObject = {},
    ) => ({
      type,
      created_at: new Date().toISOString(),
      data: {
        email_id: emailId,
        created_at: new Date().toISOString(),
        from: "Accounts <accounts@example.test>",
        subject: "Quarterly letter",
        ...data,
      },
    });

    const deliver = async (event: unknown, svix = `evt_${randomUUID()}`) => {
      const body = JSON.stringify(event);
      const timestamp = String(Math.floor(Date.now() / 1000));

      const signature = createHmac("sha256", signingKey)
        .update(`${svix}.${timestamp}.${body}`)
        .digest("base64");

      const response = await processResendWebhook(
        new NextRequest("https://example.test/api/email/webhooks/resend", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "svix-id": svix,
            "svix-timestamp": timestamp,
            "svix-signature": `v1,${signature}`,
          },
          body,
        }),
        verifyResendWebhookSignature,
        dispatchMock,
      );

      return {
        status: response.status,
        body: readRow(await response.json()),
      };
    };

    let send: ReturnType<typeof provider>["send"] | undefined;

    const recovery = async (s: MailSide) => {
      const user = randomUUID();
      users.push(user);
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, s.email],
      );
      await db.query(
        "INSERT INTO public.profiles (id, email) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
        [user, s.email],
      );

      const { selector } = await storedMailLink(
        db,
        s.tenant,
        user,
        s.email,
        "recovery",
      );

      const verifier = `ver${randomUUID().replaceAll("-", "")}`;
      const link = `https://staff.example.test/auth/link/${selector}#v1.${verifier}`;
      const p = provider([accepted()]);
      send = p.send;

      const outcome = await deliverAuthMail(
        {
          tenantId: s.tenant,
          purpose: "auth_recovery",
          requestId: randomUUID(),
          recipient: { kind: "login", id: user, email: s.email },
        },
        recoveryMail("Org", link),
        { selector },
      );

      send = undefined;
      expect(p.calls).toHaveLength(1);
      expect(outcome).toMatchObject({ status: "sent", called: true });
      const record = readRow((await recordsOf(db, s.tenant))[0]);
      const messageId = String(record.resend_message_id);
      messages.push(messageId);

      return { record, messageId, link, selector, verifier };
    };

    const receipt = async (s: MailSide) => {
      const p = provider([accepted()]);
      await sendPriorBuildReceipt({
        supabaseAdmin: receiptClient(serviceClient(ADMIN_URL)),
        tenantId: s.tenant,
        stagedGiftId: s.gift,
        mail: mailDeps(ADMIN_URL, p.send),
      });
      const record = readRow((await recordsOf(db, s.tenant))[0]);
      const messageId = String(record.resend_message_id);
      messages.push(messageId);

      return { record, messageId };
    };

    const eventRows = async (messageId: string) =>
      (
        await db.query(
          `SELECT pg_catalog.to_jsonb(e) - 'id' - 'created_at' - 'occurred_at' AS row
             FROM public.email_events AS e
            WHERE e.resend_message_id = $1
            ORDER BY e.created_at, e.resend_event_id`,
          [messageId],
        )
      ).rows.map((r) => readRow(readRow(r).row));

    const holdsOf = async (
      column: "message_id" | "provider_event_id",
      value: string,
    ) =>
      (
        await db.query(
          `SELECT pg_catalog.to_jsonb(h) - 'id' - 'received_at' - 'occurred_at' AS row
             FROM private.mail_event_holds AS h
            WHERE h.${column} = $1`,
          [value],
        )
      ).rows.map((r) => readRow(readRow(r).row));

    const purgeExpiredHolds = async () => {
      const c = serviceClient(ADMIN_URL);

      const count = await db.query(
        "SELECT count(*)::int AS n FROM private.mail_event_holds WHERE received_at < clock_timestamp() - interval '90 days'",
      );

      const maxCalls =
        Math.ceil(readInteger(readRow(count.rows[0]).n) / 500) + 1;

      let total = 0;

      for (let call = 0; call < maxCalls; call++) {
        const sweep = await c.rpc("mail_delivery_sweep", {
          p_limit: 0,
          p_purpose: "receipt",
          p_source_kind: "staged_gift",
        });

        expect(sweep.error).toBeNull();
        const data = readRow(sweep.data);
        expect(data.rows).toEqual([]);
        const purged = Number(data.purged);

        if (purged === 0) {
          return total;
        }

        total += purged;
      }

      throw new Error("The sweep did not reach a call with zero expired holds");
    };

    const scrub = async (
      rows = 500,
    ): Promise<ReturnType<typeof readCommand>> => {
      const totals = {
        events: 0,
        test_sends: 0,
        event_errors: 0,
        suppressions_rewritten: 0,
        suppressions_merged: 0,
        failed: 0,
      };

      for (let call = 0; call < 20; call++) {
        const result = await db.query(
          "SELECT private.mail_addresses_scrub($1, 15) AS r",
          [rows],
        );

        const step = readCommand(result.rows[0]);

        totals.events += Number(step.events);
        totals.test_sends += Number(step.test_sends);
        totals.event_errors += Number(step.event_errors);
        totals.suppressions_rewritten += Number(step.suppressions_rewritten);
        totals.suppressions_merged += Number(step.suppressions_merged);
        totals.failed += Number(step.failed);

        if (step.timed_out === false) {
          return { ...step, ...totals };
        }
      }

      throw new Error("The scrub exhausted all bounded attempts");
    };

    const everyHold = async () =>
      (
        await db.query(
          "SELECT pg_catalog.to_jsonb(h)::text AS row FROM private.mail_event_holds AS h",
        )
      ).rows.map((r) => readText(readRow(r).row));

    const suppressionsOf = async (tenant: string) =>
      readRows(
        (
          await db.query(
            `SELECT email, suppression_type FROM public.email_suppressions
            WHERE tenant_id = $1 ORDER BY suppression_type`,
            [tenant],
          )
        ).rows,
      );

    const eventsOf = async (tenant: string) =>
      readInteger(
        readRow(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.email_events WHERE tenant_id = $1",
              [tenant],
            )
          ).rows[0],
        ).n,
      );

    const domainOf = () => `in-${randomUUID().slice(0, 8)}.example.test`;

    const settle = (s: MailSide, domain: string, proven: string | null) =>
      db.query(
        `UPDATE public.tenant_email_settings
            SET default_from_email = $2, inbound_domain_proven = $3
          WHERE tenant_id = $1`,
        [s.tenant, `team@${domain}`, proven],
      );

    const inbound = (domain: string, data: { email_id?: string } = {}) => {
      const emailId = `inb_${randomUUID()}`;
      messages.push(emailId);

      return {
        emailId,
        event: {
          type: "email.received",
          created_at: new Date().toISOString(),
          data: {
            email_id: emailId,
            created_at: new Date().toISOString(),
            from: "sender@elsewhere.example",
            to: [`Help <help@${domain}>`],
            cc: [],
            bcc: [],
            subject: "A reply",
            ...data,
          },
        },
      };
    };

    const inboundRows = async (emailId: string) =>
      (
        await db.query(
          "SELECT pg_catalog.to_jsonb(m) AS row FROM public.email_inbound_messages AS m WHERE m.resend_email_id = $1",
          [emailId],
        )
      ).rows.map((r) => readRow(readRow(r).row));

    const dispatched = () =>
      dispatchMock.mock.calls.map(([, request]) =>
        readText(readRow(request).tenantId),
      );

    const dirtyEvents = async (
      tenant: string,
      email: string,
      ids: string[],
    ) => {
      await db.query("BEGIN");

      try {
        await db.query("SET LOCAL session_replication_role = replica");

        for (const messageId of ids) {
          await db.query(
            `INSERT INTO public.email_events
               (tenant_id, resend_event_id, resend_message_id, event_type, recipient_email,
                occurred_at, raw_event)
             VALUES ($1, $2, $3, 'email.delivered', $4, pg_catalog.now(),
                     pg_catalog.jsonb_build_object('to', $4::text))`,
            [tenant, eventId(), messageId, email],
          );
        }

        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    };

    const asRole = async (
      role: string,
      sql: string,
      params: unknown[] = [],
    ) => {
      const c = new Client({ connectionString: ADMIN_URL });
      await c.connect();

      let rows: unknown[];

      try {
        await c.query("BEGIN");
        await c.query(`SET LOCAL ROLE ${role}`);
        rows = (await c.query(sql, params)).rows;
      } catch (error) {
        return { rows: [], code: readRow(error).code ?? "?" };
      } finally {
        await c.query("ROLLBACK").catch(() => undefined);
        await c.end();
      }

      return { rows: readRows(rows), code: null };
    };

    beforeAll(async () => {
      const client = serviceClient(ADMIN_URL);
      vi.stubGlobal(
        "fetch",
        guardMailFetch(async (input, init) => {
          const request = new Request(input, init);

          if (new URL(request.url).origin === "https://api.resend.com") {
            return await authMailResponse(request, send);
          }

          if (
            request.headers.get("apikey") !== "mail-event-service" ||
            request.headers.get("authorization") !== "Bearer mail-event-service"
          ) {
            throw new Error("Unexpected mail event client");
          }

          return await mailRequest(client, "events", request);
        }),
      );
      vi.stubEnv(
        "RESEND_ENCRYPTION_KEY",
        randomBytes(32).toString("base64url"),
      );
      await db.connect();
      await holdMailPart(db);
    }, MAIL_PART_WAIT_MS);

    afterEach(() => {
      send = undefined;
    });

    afterAll(async () => {
      try {
        const holds = readBoolean(
          readRow(
            (
              await db.query(
                "SELECT pg_catalog.to_regclass('private.mail_event_holds') IS NOT NULL AS present",
              )
            ).rows[0],
          ).present,
        );

        if (holds) {
          await db.query(
            "DELETE FROM private.mail_event_holds WHERE message_id = ANY($1) OR provider_event_id = ANY($2)",
            [messages, eventIds],
          );
        }

        await db.query(
          "DELETE FROM public.email_inbound_messages WHERE resend_email_id = ANY($1)",
          [messages],
        );

        if (sides.length > 0) {
          await db.query(
            "DELETE FROM public.tenant_email_settings WHERE tenant_id = ANY($1::uuid[])",
            [sides.map((s) => s.tenant)],
          );
          await db.query(
            "DELETE FROM public.protected_action_links WHERE tenant_id=ANY($1::uuid[])",
            [sides.map((s) => s.tenant)],
          );
          await removeMailSides(db, sides);
        }

        if (users.length > 0) {
          await db.query(
            "DELETE FROM public.profiles WHERE id = ANY($1::uuid[])",
            [users],
          );
          await db.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
            users,
          ]);
        }
      } finally {
        try {
          await releaseMailPart(db);
        } finally {
          await db.end();
        }
      }
    });

    it("a sendable receipt stops before the provider when the database returns no suppression key", async () => {
      const s = await side("MissingKey");
      const client = serviceClient(ADMIN_URL);
      const p = provider();

      const noKey = {
        ...client,
        rpc: (name: string, args: Parameters<typeof client.rpc>[1]) =>
          client.rpc(
            name,
            name === "mail_suppression_key" ? { raw: null } : args,
          ),
      };

      await expect(
        sendStagedGiftReceipt({
          supabaseAdmin: receiptClient(client),
          tenantId: s.tenant,
          stagedGiftId: s.gift,
          mail: {
            ...mailDeps(ADMIN_URL, p.send),
            evaluateConsent: (request) =>
              evaluateEmailConsentRecord({
                ...request,
                supabaseAdmin: suppressionReader(noKey),
                messageType: "transactional",
                hardSuppressionsOnly: true,
              }),
          },
        }),
      ).rejects.toThrow("the address has no key");
      expect(p.calls).toHaveLength(0);
      await expect(recordsOf(db, s.tenant)).resolves.toEqual([]);
    });

    it.each(["not a mailbox", "", null])(
      "keeps a mixed recipient list with an unreadable entry (%s) from suppressing an address",
      async (invalid) => {
        const s = await side("Mixed");
        const sent = await receipt(s);

        const warning = vi.spyOn(console, "warn").mockReturnValue(undefined);

        try {
          const bounced = await deliver(
            outbound("email.bounced", sent.messageId, {
              to: [s.email, invalid],
            }),
            eventId(),
          );

          expect(bounced.status).toBe(200);
          await expect(recordsOf(db, s.tenant)).resolves.toContainEqual(
            expect.objectContaining({ id: sent.record.id, status: "bounced" }),
          );
          await expect(suppressionsOf(s.tenant)).resolves.toEqual([]);
          expect(warning).toHaveBeenCalledWith(
            expect.stringMatching(/suppression skipped/i),
            expect.objectContaining({ messageId: sent.messageId }),
          );

          const same = await deliver(
            outbound("email.bounced", sent.messageId, {
              to: [s.email, s.email.toUpperCase()],
            }),
            eventId(),
          );

          expect(same.status).toBe(200);
          await expect(suppressionsOf(s.tenant)).resolves.toEqual([
            { email: s.email, suppression_type: "bounce" },
          ]);
        } finally {
          warning.mockRestore();
        }
      },
    );

    it("a clicked recovery link: the event row keeps only its type, time, event id and message id, no hold keeps the link, the older build's call keeps none of it, and its direct insert and update are refused", async () => {
      const s = await side("Clicked");
      const r = await recovery(s);
      const clickedId = eventId();

      const clicked = await deliver(
        outbound("email.clicked", r.messageId, {
          resend_event_id: clickedId,
          to: [s.email],
          tags: MARK,
          url: r.link,
          useragent: "Fixture Agent",
          ip: "203.0.113.9",
          click: {
            link: r.link,
            userAgent: "Fixture Agent",
            ipAddress: "203.0.113.9",
            timestamp: new Date().toISOString(),
          },
        }),
        clickedId,
      );

      expect(clicked.status).toBe(200);
      expect(clicked.body).toMatchObject({
        accepted: true,
        tenantId: s.tenant,
        recordId: r.record.id,
      });

      const olderId = eventId();

      const older = await serviceClient(ADMIN_URL).rpc(
        "mail_delivery_apply_event",
        {
          p_event: {
            message_id: r.messageId,
            type: "email.clicked",
            occurred_at: new Date().toISOString(),
            event_id: olderId,
            recipients: [s.email],
            bounce_type: null,
            reason: null,
            click_url: r.link,
            user_agent: "Fixture Agent",
            ip_address: "203.0.113.9",
            raw: { email_id: r.messageId, to: [s.email], url: r.link },
          },
        },
      );

      expect(older.error).toBeNull();
      expect(older.data).toMatchObject({ attached: true, duplicate: false });

      const directId = eventId();

      const direct = await serviceClient(ADMIN_URL)
        .from("email_events")
        .insert({
          tenant_id: s.tenant,
          resend_event_id: directId,
          resend_message_id: r.messageId,
          event_type: "email.clicked",
          recipient_email: s.email,
          occurred_at: new Date().toISOString(),
          bounce_type: "Permanent",
          bounce_reason: `clicked ${r.link} by ${s.email}`,
          click_url: r.link,
          user_agent: "Fixture Agent",
          ip_address: "203.0.113.9",
          raw_event: { email_id: r.messageId, to: [s.email], url: r.link },
        });

      expect(direct.error).toMatchObject({ code: "42501" });

      const updated = await serviceClient(ADMIN_URL)
        .from("email_events")
        .update({
          recipient_email: s.email,
          click_url: r.link,
          raw_event: { url: r.link },
        })
        .eq("resend_message_id", r.messageId);

      expect(updated.error).toMatchObject({ code: "42501" });

      const rows = await eventRows(r.messageId);
      expect(
        rows.map((row) => row.resend_event_id).sort(compareEventIds),
      ).toEqual([clickedId, olderId].sort());

      for (const row of rows) {
        expect(row).toEqual({
          tenant_id: s.tenant,
          resend_event_id: row.resend_event_id,
          resend_message_id: r.messageId,
          event_type: "email.clicked",
          bounce_type: null,
          failure_reason: null,
          bounce_reason: null,
          ...CLEAN,
        });
      }

      const kept = JSON.stringify([rows, await everyHold()]);
      expect(kept).not.toContain(r.selector);
      expect(kept).not.toContain(r.verifier);
      expect(kept).not.toContain(s.email);
    });

    it("an event on a sign-in record suppresses the address in the record's organization, the next recovery reads suppressed, and the event row keeps no bounce text", async () => {
      const s = await side("AuthBounce");
      const r = await recovery(s);

      const bounced = await deliver(
        outbound("email.bounced", r.messageId, {
          resend_event_id: eventId(),
          to: [s.email],
          tags: MARK,
          bounce: {
            type: "Permanent",
            message: `550 5.1.1 <${s.email}>: unknown`,
          },
        }),
      );

      expect(bounced.status).toBe(200);
      expect(bounced.body).toMatchObject({
        accepted: true,
        tenantId: s.tenant,
        recordId: r.record.id,
      });
      await expect(suppressionsOf(s.tenant)).resolves.toEqual([
        { email: s.email, suppression_type: "bounce" },
      ]);
      await expect(
        authMailConsent({
          tenantId: s.tenant,
          purpose: "auth_recovery",
          email: s.email,
        }),
      ).resolves.toMatchObject({
        allowed: false,
        reason: "suppressed",
        suppression_type: "bounce",
      });
      const [row] = await eventRows(r.messageId);
      expect(row).toMatchObject({
        event_type: "email.bounced",
        bounce_type: null,
        bounce_reason: null,
        ...CLEAN,
      });
      const [record] = await recordsOf(db, s.tenant);
      expect(record).toMatchObject({ status: "bounced" });
      expect(JSON.stringify(record)).not.toContain(s.email);
    });

    it("an event naming an organization in its payload, metadata and tag, for a message no record carries, changes nothing in that organization or in the one whose record it does not touch, and is held once however often it comes", async () => {
      const named = await side("Named");
      const untouched = await side("Untouched");
      const kept = await receipt(untouched);
      const lost = message();
      const lostId = eventId();

      const event = outbound("email.bounced", lost, {
        resend_event_id: lostId,
        to: [named.email],
        tenant_id: named.tenant,
        metadata: { tenant_id: named.tenant },
        tags: [
          { name: "tenant_id", value: named.tenant },
          { name: "asym_tenant", value: untouched.tenant },
        ],
        bounce: {
          type: "Permanent",
          message: `550 <${named.email}> unknown`,
        },
      });

      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        const first = await deliver(event, lostId);
        const again = await deliver(event, lostId);
        expect(first.status).toBe(200);
        expect(first.body).toEqual({
          accepted: true,
          held: true,
          duplicate: false,
          eventType: "email.bounced",
          messageId: lost,
        });
        expect(again.status).toBe(200);
        expect(again.body).toMatchObject({ held: true, duplicate: true });

        for (const s of [named, untouched]) {
          await expect(eventsOf(s.tenant)).resolves.toBe(0);
          await expect(suppressionsOf(s.tenant)).resolves.toEqual([]);
        }

        await expect(recordsOf(db, named.tenant)).resolves.toEqual([]);
        expect((await recordsOf(db, untouched.tenant))[0]).toMatchObject({
          id: kept.record.id,
          status: "sent",
        });
        await expect(holdsOf("message_id", lost)).resolves.toEqual([
          {
            provider_event_id: lostId,
            message_id: lost,
            event_type: "email.bounced",
            cause: "no_record",
          },
        ]);
        expect(warn).toHaveBeenCalledExactlyOnceWith(
          expect.stringMatching(/held/i),
          expect.objectContaining({ messageId: lost, cause: "no_record" }),
        );
        const logged = JSON.stringify(warn.mock.calls);

        for (const secret of [
          "@",
          "Quarterly",
          named.tenant,
          untouched.tenant,
        ]) {
          expect(logged).not.toContain(secret);
        }
      } finally {
        warn.mockRestore();
      }
    });

    it("a marked event that comes before its record carries the message is held and answered 503; once the record carries it, the same event attaches and its hold is gone", async () => {
      const s = await side("Late");
      const sent = await receipt(s);
      const late = message();
      const lateId = eventId();

      const event = outbound("email.delivered", late, {
        resend_event_id: lateId,
        to: [s.email],
        tags: MARK,
      });

      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        const early = await deliver(event, lateId);
        expect(early.status).toBe(503);
        expect(early.body).toMatchObject({ code: "mail_record_not_found" });
        await expect(
          holdsOf("provider_event_id", lateId),
        ).resolves.toHaveLength(1);
        await db.query(
          "UPDATE public.email_send_logs SET resend_message_id = $2 WHERE id = $1",
          [sent.record.id, late],
        );
        const attached = await deliver(event, lateId);
        expect(attached.status).toBe(200);
        expect(attached.body).toMatchObject({
          accepted: true,
          tenantId: s.tenant,
          recordId: sent.record.id,
        });
        await expect(holdsOf("provider_event_id", lateId)).resolves.toEqual([]);
        await expect(eventRows(late)).resolves.toHaveLength(1);
      } finally {
        warn.mockRestore();
      }
    });

    it("a row written before the gateway is attached under its own organization: its status, an event row without the address, and a suppression there; an organization the payload names gets nothing", async () => {
      const legacy = await side("Legacy");
      const elsewhere = await side("ElsewhereL");
      const legacyMessage = message();

      const row = readRowId(
        (
          await db.query(
            `INSERT INTO public.email_send_logs
             (tenant_id, idempotency_key, correlation_id, status, resend_message_id)
           VALUES ($1, $2, $3, 'sent', $4) RETURNING id`,
            [
              legacy.tenant,
              `legacy/${randomUUID()}`,
              randomUUID(),
              legacyMessage,
            ],
          )
        ).rows[0],
      );

      const answer = await deliver(
        outbound("email.bounced", legacyMessage, {
          resend_event_id: eventId(),
          to: [legacy.email],
          tenant_id: elsewhere.tenant,
          bounce: {
            type: "Permanent",
            message: `550 5.1.1 <${legacy.email}> see https://help.example.test/auth/link/abc#v1.def`,
          },
        }),
      );

      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({
        accepted: true,
        tenantId: legacy.tenant,
        recordId: row,
        resolutionSource: "record",
      });

      const stored = readRow(
        (
          await db.query(
            "SELECT status, error_code, error_message, purpose FROM public.email_send_logs WHERE id = $1",
            [row],
          )
        ).rows[0],
      );

      expect(stored).toMatchObject({
        status: "bounced",
        error_code: "email.bounced",
        purpose: null,
      });
      expect(String(stored.error_message)).not.toMatch(/@|auth\/link|def/);
      await expect(suppressionsOf(legacy.tenant)).resolves.toEqual([
        { email: legacy.email, suppression_type: "bounce" },
      ]);
      await expect(eventRows(legacyMessage)).resolves.toEqual([
        expect.objectContaining({
          tenant_id: legacy.tenant,
          event_type: "email.bounced",
          bounce_type: "Permanent",
          bounce_reason: "Permanent 550 5.1.1",
          ...CLEAN,
        }),
      ]);
      await expect(eventsOf(elsewhere.tenant)).resolves.toBe(0);
      await expect(suppressionsOf(elsewhere.tenant)).resolves.toEqual([]);
    });

    it("an older build's direct insert under an organization other than its message's record, or for a message no record carries, is refused and not stored", async () => {
      const owner = await side("Owner");
      const named = await side("NamedInsert");
      const sent = await receipt(owner);
      const c = serviceClient(ADMIN_URL);

      const row = (messageId: string) => ({
        tenant_id: named.tenant,
        resend_event_id: eventId(),
        resend_message_id: messageId,
        event_type: "email.bounced",
        recipient_email: named.email,
        occurred_at: new Date().toISOString(),
        raw_event: { to: [named.email] },
      });

      expect(
        (await c.from("email_events").insert(row(sent.messageId))).error,
      ).toMatchObject({ code: "42501" });
      expect(
        (await c.from("email_events").insert(row(message()))).error,
      ).toMatchObject({ code: "42501" });
      await expect(eventsOf(named.tenant)).resolves.toBe(0);
      await expect(eventsOf(owner.tenant)).resolves.toBe(0);
    });

    it("an older build's direct insert for a receipt's message is refused, and the owner's insert keeps the bounce type and only the SMTP codes of its text, and nothing else of the address", async () => {
      const s = await side("OlderInsert");
      const sent = await receipt(s);

      const event = {
        tenant_id: s.tenant,
        resend_event_id: eventId(),
        resend_message_id: sent.messageId,
        event_type: "email.bounced",
        recipient_email: s.email,
        occurred_at: new Date().toISOString(),
        bounce_type: "Permanent",
        bounce_reason: `550 <${s.email}> see https://help.example.test/x`,
        click_url: `https://help.example.test/?e=${s.email}`,
        user_agent: "Fixture Agent",
        ip_address: "203.0.113.9",
        raw_event: { to: [s.email] },
      };

      expect(
        (await serviceClient(ADMIN_URL).from("email_events").insert(event))
          .error,
      ).toMatchObject({ code: "42501" });
      await expect(eventRows(sent.messageId)).resolves.toEqual([]);
      await db.query(
        `INSERT INTO public.email_events
           (tenant_id, resend_event_id, resend_message_id, event_type, recipient_email,
            occurred_at, bounce_type, bounce_reason, click_url, user_agent, ip_address, raw_event)
         SELECT tenant_id, resend_event_id, resend_message_id, event_type, recipient_email,
                occurred_at, bounce_type, bounce_reason, click_url, user_agent, ip_address, raw_event
           FROM pg_catalog.jsonb_populate_record(NULL::public.email_events, $1::jsonb)`,
        [JSON.stringify(event)],
      );
      await expect(eventRows(sent.messageId)).resolves.toEqual([
        expect.objectContaining({
          bounce_type: "Permanent",
          bounce_reason: "550",
          ...CLEAN,
        }),
      ]);
    });

    it("the service key reads email_suppressions and writes it no more: insert, upsert, update and delete are refused", async () => {
      const s = await side("Closed");
      await db.query(
        "INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source) VALUES ($1, $2, 'manual', 'resend')",
        [s.tenant, s.email],
      );
      const c = serviceClient(ADMIN_URL);

      const row = {
        tenant_id: s.tenant,
        email: `other-${s.email}`,
        suppression_type: "bounce",
        source: "resend",
      };

      expect(
        (await c.from("email_suppressions").insert(row)).error,
      ).toMatchObject({
        code: "42501",
      });
      expect(
        (
          await c.from("email_suppressions").upsert(row, {
            onConflict: "tenant_id,email,suppression_type,group_id",
          })
        ).error,
      ).toMatchObject({ code: "42501" });
      expect(
        (
          await c
            .from("email_suppressions")
            .update({ reason: "changed" })
            .eq("tenant_id", s.tenant)
        ).error,
      ).toMatchObject({ code: "42501" });
      await expect(
        asRole(
          "service_role",
          "DELETE FROM public.email_suppressions WHERE tenant_id = $1",
          [s.tenant],
        ),
      ).resolves.toMatchObject({ code: "42501" });

      const read = await c
        .from("email_suppressions")
        .select("email")
        .eq("tenant_id", s.tenant);

      expect(read).toEqual({ data: [{ email: s.email }], error: null });
    });

    it("holds are read by no anon, authenticated or service caller, and the address scrub runs for none of them", async () => {
      for (const role of ["anon", "authenticated", "service_role"]) {
        await expect(
          asRole(role, "SELECT count(*) FROM private.mail_event_holds"),
        ).resolves.toMatchObject({ code: "42501" });
        await expect(
          asRole(role, "SELECT private.mail_addresses_scrub(1, 1)"),
        ).resolves.toMatchObject({ code: "42501" });
      }
    });

    it("holds older than 90 days go at the sweep, the next sweep finds none, and younger ones stay", async () => {
      const tag = randomUUID();

      const before = Number(
        readRow(
          (
            await db.query(
              "SELECT count(*) AS n FROM private.mail_event_holds WHERE received_at < pg_catalog.clock_timestamp() - INTERVAL '90 days'",
            )
          ).rows[0],
        ).n,
      );

      await db.query(
        `INSERT INTO private.mail_event_holds
           (provider_event_id, message_id, event_type, cause, occurred_at, received_at)
         SELECT $1 || '/' || g, $1 || '/' || g, 'email.delivered', 'no_record',
                pg_catalog.now() - INTERVAL '91 days', pg_catalog.now() - INTERVAL '91 days'
           FROM pg_catalog.generate_series(1, 502) AS g`,
        [`old/${tag}`],
      );
      const young = `young/${tag}`;
      eventIds.push(young);
      await db.query(
        `INSERT INTO private.mail_event_holds
           (provider_event_id, message_id, event_type, cause, occurred_at, received_at)
         VALUES ($1, $1, 'email.delivered', 'no_record',
                 pg_catalog.now() - INTERVAL '89 days', pg_catalog.now() - INTERVAL '89 days')`,
        [young],
      );
      await expect(purgeExpiredHolds()).resolves.toBe(before + 502);
      expect(
        Number(
          readRow(
            (
              await db.query(
                "SELECT count(*) AS n FROM private.mail_event_holds WHERE provider_event_id LIKE $1",
                [`old/${tag}/%`],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
      await expect(holdsOf("provider_event_id", young)).resolves.toHaveLength(
        1,
      );
    });

    it("the address scrub empties old event rows and old test sends of addresses, leaves other old rows for an independent release count, and a second run finds nothing", async () => {
      const s = await side("Scrub");
      const oldMessage = message();
      const testSend = randomUUID();
      const other = randomUUID();
      await db.query("BEGIN");

      try {
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          `INSERT INTO public.email_events
             (tenant_id, resend_event_id, resend_message_id, event_type, recipient_email,
              occurred_at, bounce_type, bounce_reason, click_url, user_agent, ip_address, raw_event)
           VALUES ($1, $2, $3, 'email.bounced', $4, pg_catalog.now(), 'Permanent',
                   '550 <' || $4 || '>', 'https://help.example.test/?e=' || $4,
                   'Fixture Agent', '203.0.113.9', pg_catalog.jsonb_build_object('to', $4::text))`,
          [s.tenant, eventId(), oldMessage, s.email],
        );
        await db.query(
          `INSERT INTO public.email_send_logs
             (id, tenant_id, idempotency_key, correlation_id, status, metadata)
           VALUES ($1, $2, $3, $4, 'sent', $5::jsonb),
                  ($6, $2, $7, $8, 'sent', $9::jsonb)`,
          [
            testSend,
            s.tenant,
            `test/${testSend}`,
            randomUUID(),
            JSON.stringify({
              source: "admin_test_send",
              toEmail: s.email,
              fromEmail: "accounts@example.test",
              fromName: "Org Scrub",
            }),
            other,
            `other/${other}`,
            randomUUID(),
            JSON.stringify({ source: "imported", note: `kept ${s.email}` }),
          ],
        );
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }

      const first = await scrub();
      expect(first).toMatchObject({ done: true, locked: 0, failed: 0 });

      const diagnosticSql =
        "SELECT count(*) AS others_left FROM public.email_send_logs WHERE purpose IS NULL AND strpos(metadata::text, '@') > 0";

      const observer = new Client({ connectionString: ADMIN_URL });
      await observer.connect();

      try {
        await db.query("BEGIN");
        await db.query(
          "LOCK TABLE public.email_send_logs IN ACCESS EXCLUSIVE MODE",
        );
        await observer.query("SET statement_timeout = '100ms'");
        await expect(observer.query(diagnosticSql)).rejects.toMatchObject({
          code: "57014",
        });
      } finally {
        await db.query("ROLLBACK");
        await observer.end();
      }

      expect(
        Number(readRow((await db.query(diagnosticSql)).rows[0]).others_left),
      ).toBeGreaterThanOrEqual(1);
      expect(first).not.toHaveProperty("others_left");
      expect(Number(first.events)).toBeGreaterThanOrEqual(1);
      expect(Number(first.test_sends)).toBeGreaterThanOrEqual(1);
      await expect(eventRows(oldMessage)).resolves.toEqual([
        expect.objectContaining({
          event_type: "email.bounced",
          bounce_type: null,
          bounce_reason: null,
          ...CLEAN,
        }),
      ]);

      const metadata = async (id: string) =>
        readRow(
          readRow(
            (
              await db.query(
                "SELECT metadata FROM public.email_send_logs WHERE id = $1",
                [id],
              )
            ).rows[0],
          ).metadata,
        );

      await expect(metadata(testSend)).resolves.toEqual({
        source: "admin_test_send",
        fromName: "Org Scrub",
      });
      await expect(metadata(other)).resolves.toEqual({
        source: "imported",
        note: `kept ${s.email}`,
      });

      const second = await scrub();
      expect(second).toMatchObject({ done: true, events: 0, test_sends: 0 });
      expect(
        Number(
          readRow(
            (
              await db.query(
                "SELECT count(*) AS n FROM public.email_events AS e WHERE pg_catalog.strpos(pg_catalog.to_jsonb(e)::text, '@') > 0",
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
    });

    it("AL-2681 P3b-2b fix 1: a complaint whose event row the older build stored without its suppression or status, delivered again, applies both and keeps one event row; a third delivery changes nothing", async () => {
      const s = await side("Idem");
      const sent = await receipt(s);
      const older = eventId();
      await db.query(
        `INSERT INTO public.email_events
           (tenant_id, resend_event_id, resend_message_id, event_type, occurred_at)
         VALUES ($1, $2, $3, 'email.complained', pg_catalog.now())`,
        [s.tenant, older, sent.messageId],
      );

      const event = outbound("email.complained", sent.messageId, {
        resend_event_id: older,
        to: [s.email],
        tags: MARK,
      });

      const again = await deliver(event);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({
        accepted: true,
        duplicate: true,
        tenantId: s.tenant,
        recordId: sent.record.id,
      });
      await expect(suppressionsOf(s.tenant)).resolves.toEqual([
        { email: s.email, suppression_type: "spam" },
      ]);
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        id: sent.record.id,
        status: "complained",
      });
      await expect(eventRows(sent.messageId)).resolves.toHaveLength(1);

      const before = JSON.stringify([
        await recordsOf(db, s.tenant),
        await suppressionsOf(s.tenant),
        await eventRows(sent.messageId),
      ]);

      const third = await deliver(event);
      expect(third.body).toMatchObject({ accepted: true, duplicate: true });
      expect(
        JSON.stringify([
          await recordsOf(db, s.tenant),
          await suppressionsOf(s.tenant),
          await eventRows(sent.messageId),
        ]),
      ).toBe(before);
    });

    it("AL-2681 P3b-2b fix 2: a bounce whose recipient is written with a display name holding another address suppresses the real mailbox and nobody else", async () => {
      const s = await side("Display");
      const sent = await receipt(s);
      const other = `other-${randomUUID().slice(0, 8)}@example.org`;

      const answer = await deliver(
        outbound("email.bounced", sent.messageId, {
          to: [`"Evil <${other}>" <${s.email}>`],
          tags: MARK,
          bounce: { type: "Permanent", subType: "General", message: "550" },
        }),
      );

      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({
        accepted: true,
        recordId: sent.record.id,
      });
      await expect(suppressionsOf(s.tenant)).resolves.toEqual([
        { email: s.email, suppression_type: "bounce" },
      ]);
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.email_suppressions WHERE pg_catalog.strpos(email, $1) > 0",
                [other],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
    });

    it("AL-2681 P3b-2b fix 3: suppressions written as the provider wrote the address are rewritten to the normal form, merged with an equal row, or left and counted, and each blocks a send to the bare address", async () => {
      const named = await side("LegacyName");
      const padded = await side("LegacyPad");
      const merged = await side("LegacyMerge");
      const tag = randomUUID().slice(0, 8);
      const bare = `a-${tag}@b.org`;
      const unreadable = `not an address ${tag}`;
      await db.query("BEGIN");

      try {
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          `INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source)
           VALUES ($1, $4, 'bounce', 'resend'),
                  ($2, $5, 'bounce', 'resend'),
                  ($3, $4, 'bounce', 'resend'),
                  ($3, $6, 'bounce', 'resend'),
                  ($3, $7, 'spam', 'resend')`,
          [
            named.tenant,
            padded.tenant,
            merged.tenant,
            `"Name" <A-${tag}@B.org>`,
            ` ${bare} `,
            bare,
            unreadable,
          ],
        );
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }

      const answer = await scrub();
      expect(answer).toMatchObject({ done: true, failed: 0 });
      expect(Number(answer.suppressions_rewritten)).toBeGreaterThanOrEqual(2);
      expect(Number(answer.suppressions_merged)).toBeGreaterThanOrEqual(1);

      const retained = await db.query(
        "SELECT count(*)::int AS n FROM public.email_suppressions WHERE tenant_id=$1 AND public.mail_suppression_key(email) IS NULL",
        [merged.tenant],
      );

      expect(readRow(retained.rows[0]).n).toBe(1);

      const stored = async (tenant: string) =>
        readRows(
          (
            await db.query(
              `SELECT email, suppression_type FROM public.email_suppressions
              WHERE tenant_id = $1 ORDER BY suppression_type`,
              [tenant],
            )
          ).rows,
        );

      await expect(stored(named.tenant)).resolves.toEqual([
        { email: bare, suppression_type: "bounce" },
      ]);
      await expect(stored(padded.tenant)).resolves.toEqual([
        { email: bare, suppression_type: "bounce" },
      ]);
      await expect(stored(merged.tenant)).resolves.toEqual([
        { email: bare, suppression_type: "bounce" },
        { email: unreadable, suppression_type: "spam" },
      ]);

      for (const s of [named, padded, merged]) {
        await expect(
          authMailConsent({
            tenantId: s.tenant,
            purpose: "auth_recovery",
            email: bare,
          }),
        ).resolves.toMatchObject({
          allowed: false,
          reason: "suppressed",
          suppression_type: "bounce",
        });
      }
    });

    it("AL-2681 P3b-2b fix 3: for every spelling of an address, every writer stores the normal form of the bare address and the suppression read asks for exactly that key", async () => {
      const s = await side("Spellings");
      const tag = randomUUID().slice(0, 8);
      const key = `spell-${tag}@example.org`;

      const spellings = [
        `Spell-${tag}@Example.ORG`,
        `  spell-${tag}@example.org\t`,
        `"Name, Inc." <SPELL-${tag}@example.org>`,
        `Name <spell-${tag}@EXAMPLE.org>  `,
      ];

      const types = ["bounce", "spam", "manual", "unsubscribe"];
      const c = serviceClient(ADMIN_URL);

      for (const [index, spelling] of spellings.entries()) {
        const written = readText(
          readRow(
            (
              await db.query(
                `INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source)
             VALUES ($1, $2, $3, 'resend') RETURNING email`,
                [s.tenant, spelling, types[index]],
              )
            ).rows[0],
          ).email,
        );

        expect(written).toBe(key);
        await expect(
          suppressionKey(suppressionReader(c), spelling),
        ).resolves.toBe(written);
        await expect(suppressionKey(suppressionReader(c), key)).resolves.toBe(
          written,
        );
      }

      await expect(
        asRole(
          "postgres",
          `INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source)
           VALUES ($1, 'Name <not an address>', 'bounce', 'resend')`,
          [s.tenant],
        ),
      ).resolves.toMatchObject({ code: "22023" });
    });

    it("treats omitted and null recipient lists as empty when deciding ownership", async () => {
      const owner = await side("NullRecipients");
      const domain = domainOf();

      await settle(owner, domain, domain);
      const fields = ["to_recipients", "cc_recipients", "bcc_recipients"];

      for (const [i, field] of fields.entries()) {
        const id = message();
        const address = `reply@${domain}`;

        const result = await serviceClient(ADMIN_URL).rpc(
          "mail_inbound_store",
          {
            p_message: {
              event_id: eventId(),
              resend_email_id: id,
              [field]: [address],
              [must(fields[(i + 1) % 3])]: null,
            },
          },
        );

        expect(result.error).toBeNull();
        expect(result.data).toMatchObject({
          stored: true,
          tenant_id: owner.tenant,
        });

        const stored = await db.query(
          "SELECT to_recipients,cc_recipients,bcc_recipients FROM public.email_inbound_messages WHERE resend_email_id=$1",
          [id],
        );

        expect(stored.rows).toEqual([
          {
            to_recipients: [],
            cc_recipients: [],
            bcc_recipients: [],
            [field]: [address],
          },
        ]);
      }
    });

    it("holds all three null recipient lists without assigning an organization", async () => {
      const id = message();
      const signed = eventId();

      const result = await serviceClient(ADMIN_URL).rpc("mail_inbound_store", {
        p_message: {
          event_id: signed,
          resend_email_id: id,
          to_recipients: null,
          cc_recipients: null,
          bcc_recipients: null,
        },
      });

      expect(result.error).toBeNull();
      expect(result.data).toMatchObject({
        stored: false,
        held: true,
        cause: "inbound_no_organization",
      });
      expect(result.data).not.toHaveProperty("tenant_id");
      await expect(inboundRows(id)).resolves.toEqual([]);
      await expect(holdsOf("provider_event_id", signed)).resolves.toEqual([
        expect.objectContaining({
          message_id: id,
          cause: "inbound_no_organization",
        }),
      ]);
    });

    it("AL-2681 E1: the store resolves the envelope in one database decision", async () => {
      const owner = await side("DomainOwner");
      const domain = domainOf();
      await settle(owner, domain, domain.toUpperCase());

      for (const [field, recipient, valid] of [
        ["to_recipients", ` Reply <reply@${domain.toUpperCase()}> `, true],
        ["cc_recipients", `A <first@elsewhere.org> <copy@${domain}>`, true],
        ["bcc_recipients", `hidden@${domain}`, true],
        ["to_recipients", `bad address@${domain}`, false],
        ["to_recipients", `Help <help@${domain}> trailing`, false],
        ["cc_recipients", `Ａ@${domain}`, false],
        ["bcc_recipients", "not-an-email", false],
      ] as const) {
        const email = message();

        const result = await serviceClient(ADMIN_URL).rpc(
          "mail_inbound_store",
          {
            p_message: {
              event_id: eventId(),
              resend_email_id: email,
              [field]: [recipient],
            },
          },
        );

        expect(result.error).toBeNull();
        expect(result.data).toMatchObject(
          valid
            ? { stored: true, tenant_id: owner.tenant }
            : { held: true, cause: "inbound_no_organization" },
        );
        await expect(inboundRows(email)).resolves.toHaveLength(valid ? 1 : 0);
      }
    });

    it("holds a new message when the earlier caller's organization conflicts with domain proof", async () => {
      const owner = await side("EnvelopeOwner");
      const other = await side("Caller");

      const domain = domainOf();
      const id = message();
      const signed = eventId();

      await settle(owner, domain, domain);

      const result = await serviceClient(ADMIN_URL).rpc("mail_inbound_store", {
        p_message: {
          event_id: signed,
          resend_email_id: id,
          to_recipients: [`help@${domain}`],
          tenant_id: other.tenant,
        },
      });

      expect(result.error).toBeNull();
      expect(result.data).toMatchObject({
        held: true,
        cause: "inbound_other_organization",
        duplicate: false,
      });
      await expect(inboundRows(id)).resolves.toEqual([]);
      await expect(holdsOf("provider_event_id", signed)).resolves.toEqual([
        expect.objectContaining({
          message_id: id,
          cause: "inbound_other_organization",
        }),
      ]);
    });

    it("AL-2681 E1: a disconnected owner receives its stored message after the ledger recovers", async () => {
      const owner = await side("LedgerRetry");
      const domain = domainOf();
      await settle(owner, domain, domain);
      const mail = inbound(domain);
      const event = eventId();
      dispatchMock
        .mockClear()
        .mockRejectedValueOnce(new Error("Ledger unavailable"));
      const first = await deliver(mail.event, event);
      expect(first.status).toBe(503);
      expect(first.body.code).toBe("workflow_dispatch_unrecorded");
      const [stored] = await inboundRows(mail.emailId);
      expect(stored).toMatchObject({ tenant_id: owner.tenant });
      await db.query(
        "UPDATE public.tenant_email_settings SET is_connected=false WHERE tenant_id=$1",
        [owner.tenant],
      );
      const retry = await deliver(mail.event, event);
      expect(retry.status).toBe(200);
      expect(retry.body).toMatchObject({
        tenantId: owner.tenant,
        inboundEmailRowId: readRow(stored).id,
        dispatch: "dispatched",
      });
      await expect(inboundRows(mail.emailId)).resolves.toEqual([stored]);
      await expect(holdsOf("message_id", mail.emailId)).resolves.toEqual([]);
      expect(dispatched()).toEqual([owner.tenant, owner.tenant]);
      expect(
        dispatchMock.mock.calls.map(
          ([, request]) => readRow(request).idempotencyKey,
        ),
      ).toEqual([
        `inbound-email/${mail.emailId}`,
        `inbound-email/${mail.emailId}`,
      ]);
    });

    it("AL-2681 E1: a store racing an atomic domain handover sees one connected owner", async () => {
      const first = await side("HandoverFirst");
      const next = await side("HandoverNext");
      const a = domainOf();
      const b = domainOf();
      await settle(first, a, a);
      await settle(next, b, b);
      await db.query(
        "UPDATE public.tenant_email_settings SET is_connected=false WHERE tenant_id=$1",
        [next.tenant],
      );

      const store = async () => {
        const email = message();

        const stored = await serviceClient(ADMIN_URL).rpc(
          "mail_inbound_store",
          {
            p_message: {
              event_id: eventId(),
              resend_email_id: email,
              to_recipients: [`help@${a}`],
              cc_recipients: [`help@${b}`],
            },
          },
        );

        expect(stored.error).toBeNull();
        const data = readRow(stored.data);

        const verifyHold = async () => {
          expect(data.cause).toBe("inbound_no_organization");
          await expect(inboundRows(email)).resolves.toEqual([]);
          await expect(holdsOf("message_id", email)).resolves.toEqual([
            expect.objectContaining({ cause: "inbound_no_organization" }),
          ]);

          return null;
        };

        if (data.held === true) {
          return await verifyHold();
        }

        expect(data).toMatchObject({ stored: true });
        await expect(inboundRows(email)).resolves.toEqual([
          expect.objectContaining({ tenant_id: data.tenant_id }),
        ]);

        return readText(data.tenant_id);
      };

      await db.query("BEGIN");

      try {
        await db.query(
          "UPDATE public.tenant_email_settings SET is_connected = tenant_id=$2 WHERE tenant_id IN ($1,$2)",
          [first.tenant, next.tenant],
        );
        await expect(store()).resolves.toBe(first.tenant);
        const [racing] = await Promise.all([store(), db.query("COMMIT")]);
        expect([first.tenant, next.tenant]).toContain(racing);
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }

      await expect(store()).resolves.toBe(next.tenant);
      await db.query("BEGIN");

      try {
        await db.query(
          "UPDATE public.tenant_email_settings SET is_connected=false WHERE tenant_id=$1",
          [next.tenant],
        );
        await expect(store()).resolves.toBe(next.tenant);
        const [racing] = await Promise.all([store(), db.query("COMMIT")]);
        expect([next.tenant, null]).toContain(racing);
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }

      await expect(store()).resolves.toBeNull();
    });

    it("AL-2681 P3b-2b fix 4: inbound mail to a domain whose only setting has no proof is held with a cause of its own, stored nowhere and dispatched nowhere", async () => {
      const domain = domainOf();
      const unproved = await side("Unproved");
      await settle(unproved, domain, null);
      const mail = inbound(domain);
      const svix = eventId();
      dispatchMock.mockClear();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        const answer = await deliver(mail.event, svix);
        expect(answer.status).toBe(200);
        expect(answer.body).toEqual({
          accepted: true,
          held: true,
          duplicate: false,
          eventType: "email.received",
          emailId: mail.emailId,
        });
        await expect(holdsOf("provider_event_id", svix)).resolves.toEqual([
          {
            provider_event_id: svix,
            message_id: mail.emailId,
            event_type: "email.received",
            cause: "inbound_domain_unproved",
          },
        ]);
        await expect(inboundRows(mail.emailId)).resolves.toEqual([]);
        expect(dispatched()).toEqual([]);
      } finally {
        warn.mockRestore();
      }
    });

    it("AL-2681 P3b-2b fix 4: of an unproved and a proved setting on one domain the proved one receives the mail, matched in any case; two proved settings hold it", async () => {
      const domain = domainOf();
      const unproved = await side("UnprovedX");
      const proved = await side("ProvedY");
      await settle(unproved, domain, null);
      await settle(proved, domain, domain.toUpperCase());
      const mail = inbound(domain);
      dispatchMock.mockClear();
      const answer = await deliver(mail.event);
      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({
        accepted: true,
        tenantId: proved.tenant,
        emailId: mail.emailId,
      });
      await expect(inboundRows(mail.emailId)).resolves.toEqual([
        expect.objectContaining({ tenant_id: proved.tenant }),
      ]);
      expect(dispatched()).toEqual([proved.tenant]);

      const second = await side("ProvedZ");
      await settle(second, domain, domain);
      const contested = inbound(domain);
      const svix = eventId();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        const held = await deliver(contested.event, svix);
        expect(held.status).toBe(200);
        expect(held.body).toMatchObject({ accepted: true, held: true });
        await expect(holdsOf("provider_event_id", svix)).resolves.toEqual([
          expect.objectContaining({ cause: "inbound_many_organizations" }),
        ]);
        await expect(inboundRows(contested.emailId)).resolves.toEqual([]);
      } finally {
        warn.mockRestore();
      }
    });

    it("AL-2681 P3b-2b fix 4: no browser role may write the inbound proof", async () => {
      for (const role of ["anon", "authenticated"]) {
        for (const privilege of ["INSERT", "UPDATE"]) {
          expect(
            readRow(
              (
                await db.query(
                  "SELECT pg_catalog.has_column_privilege($1, 'public.tenant_email_settings', 'inbound_domain_proven', $2) AS allowed",
                  [role, privilege],
                )
              ).rows[0],
            ).allowed,
          ).toBe(false);
        }
      }
    });

    it("AL-2681 E1: a webhook replay dispatches to the stored owner after a domain changes hands", async () => {
      const domain = domainOf();
      const first = await side("FirstOwner");
      const later = await side("LaterOwner");
      await settle(first, domain, domain);
      const mail = inbound(domain);
      const svix = eventId();
      dispatchMock.mockClear();
      const stored = await deliver(mail.event, svix);
      expect(stored.body).toMatchObject({ tenantId: first.tenant });
      const [row] = await inboundRows(mail.emailId);
      expect(row).toMatchObject({ tenant_id: first.tenant });

      await settle(first, domainOf(), null);
      await settle(later, domain, domain);
      dispatchMock.mockClear();
      const replay = await deliver(mail.event, svix);
      expect(replay.status).toBe(200);
      expect(replay.body).toMatchObject({
        tenantId: first.tenant,
        inboundEmailRowId: readRow(row).id,
      });
      expect(dispatched()).toEqual([first.tenant]);
      await expect(inboundRows(mail.emailId)).resolves.toEqual([row]);
      await expect(holdsOf("message_id", mail.emailId)).resolves.toEqual([]);
    });

    it("AL-2681 P3b-2b fix 5: a held inbound message replayed after its mapping is repaired is stored and its hold is gone", async () => {
      const domain = domainOf();
      const s = await side("Repaired");
      await settle(s, domain, null);
      const mail = inbound(domain);
      const svix = eventId();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        const held = await deliver(mail.event, svix);
        expect(held.body).toMatchObject({ held: true });
        await expect(holdsOf("message_id", mail.emailId)).resolves.toHaveLength(
          1,
        );
      } finally {
        warn.mockRestore();
      }

      await settle(s, domain, domain);
      dispatchMock.mockClear();
      const repaired = await deliver(mail.event, svix);
      expect(repaired.status).toBe(200);
      expect(repaired.body).toMatchObject({
        accepted: true,
        tenantId: s.tenant,
        emailId: mail.emailId,
      });
      await expect(inboundRows(mail.emailId)).resolves.toEqual([
        expect.objectContaining({ tenant_id: s.tenant }),
      ]);
      await expect(holdsOf("message_id", mail.emailId)).resolves.toEqual([]);
      expect(dispatched()).toEqual([s.tenant]);
    });

    it("AL-2681 P3b-2b fix 5: an inbound event with no message id is held, not answered 202 with nothing kept", async () => {
      const domain = domainOf();
      const s = await side("NoInboundId");
      await settle(s, domain, domain);
      const mail = inbound(domain, { email_id: undefined });
      const svix = eventId();
      dispatchMock.mockClear();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        const answer = await deliver(mail.event, svix);
        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({ accepted: true, held: true });
        await expect(holdsOf("provider_event_id", svix)).resolves.toEqual([
          {
            provider_event_id: svix,
            message_id: null,
            event_type: "email.received",
            cause: "no_message",
          },
        ]);
        expect(dispatched()).toEqual([]);
      } finally {
        warn.mockRestore();
      }
    });

    it("reserves inbound message creation and deletion to the owner while the service can store and process mail", async () => {
      const { rows } = await db.query(`SELECT role,
        has_table_privilege(role,'public.email_inbound_messages','INSERT') OR
          has_any_column_privilege(role,'public.email_inbound_messages','INSERT') AS direct_insert,
        has_table_privilege(role,'public.email_inbound_messages','DELETE') AS direct_delete,
        has_table_privilege(role,'public.email_inbound_messages','TRUNCATE') AS truncate,
        has_table_privilege(role,'public.email_inbound_messages','SELECT') AS read,
        has_column_privilege(role,'public.email_inbound_messages','body_retrieval_status','UPDATE') AS process,
        has_function_privilege(role,'public.mail_inbound_store(jsonb)','EXECUTE') AS store
        FROM unnest(ARRAY['service_role','anon','authenticated']) AS role`);

      expect(rows).toEqual(
        ["service_role", "anon", "authenticated"].map((role) => ({
          role,
          direct_insert: false,
          direct_delete: false,
          truncate: false,
          read: role === "service_role",
          process: role === "service_role",
          store: role === "service_role",
        })),
      );
    });

    it("AL-2681 P3b-2b fix 5: the database refuses to move a stored inbound message to another organization for every role but the owner", async () => {
      const domain = domainOf();
      const owner = await side("InboundOwner");
      const other = await side("InboundOther");
      await settle(owner, domain, domain);
      const mail = inbound(domain);
      await deliver(mail.event);
      const [row] = await inboundRows(mail.emailId);

      const move =
        "UPDATE public.email_inbound_messages SET tenant_id = $2 WHERE id = $1";

      await expect(
        asRole("service_role", move, [readRow(row).id, other.tenant]),
      ).resolves.toMatchObject({ code: "42501" });
      await expect(
        asRole("authenticated", move, [readRow(row).id, other.tenant]),
      ).resolves.toMatchObject({ code: "42501" });
      expect(
        (
          await serviceClient(ADMIN_URL).from("email_inbound_messages").upsert(
            {
              tenant_id: other.tenant,
              resend_email_id: mail.emailId,
              event_type: "email.received",
              from_email: "sender@elsewhere.example",
            },
            { onConflict: "resend_email_id" },
          )
        ).error,
      ).toMatchObject({ code: "42501" });
      await expect(
        asRole("postgres", `${move} RETURNING tenant_id`, [
          readRow(row).id,
          other.tenant,
        ]),
      ).resolves.toEqual({
        rows: [{ tenant_id: other.tenant }],
        code: null,
      });
      await expect(inboundRows(mail.emailId)).resolves.toEqual([row]);
    });

    it("a short scrub reaches dirty reasons after already-clean unreadable addresses", async () => {
      const s = await side("UnreadableReasons");
      const low = `00000000-0000-0000-0000-${randomUUID().slice(-12)}`;
      const second = `00000001-0000-0000-0000-${randomUUID().slice(-12)}`;
      const dirty = `ffffffff-ffff-ffff-ffff-${randomUUID().slice(-12)}`;
      await db.query("BEGIN");

      try {
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          "INSERT INTO public.email_suppressions(id,tenant_id,email,suppression_type,reason) VALUES ($1,$3,'unreadable clean','manual',NULL),($4,$3,'unreadable second','manual',NULL),($2,$3,'unreadable dirty','manual','550 old text')",
          [low, dirty, s.tenant, second],
        );
        await db.query("SET LOCAL session_replication_role = origin");
        await db.query(
          "CREATE FUNCTION pg_temp.slow_clean_reason() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1.1); RETURN NEW; END $$",
        );
        await db.query(
          `CREATE TRIGGER slow_clean_reason BEFORE UPDATE ON public.email_suppressions FOR EACH ROW WHEN (OLD.id = '${
            low
          }') EXECUTE FUNCTION pg_temp.slow_clean_reason()`,
        );

        const result = await db.query(
          "SELECT private.mail_addresses_scrub(1,1) AS r",
        );

        expect(readRow(result.rows[0]).r).toMatchObject({
          failed: 0,
          locked: 0,
        });

        const kept = await db.query(
          "SELECT email,reason FROM public.email_suppressions WHERE tenant_id=$1 ORDER BY id",
          [s.tenant],
        );

        expect(kept.rows).toEqual([
          { email: "unreadable clean", reason: null },
          { email: "unreadable second", reason: null },
          { email: "unreadable dirty", reason: "550" },
        ]);
      } finally {
        await db.query("ROLLBACK");
      }
    });

    it("AL-2681 P3b-2b fix 6: the data step skips a row another session locks, cleans every available row, and answers that rows remain until the lock is gone", async () => {
      const s = await side("Locked");
      const locked = message();
      const free = message();
      await dirtyEvents(s.tenant, s.email, [locked, free]);
      const other = new Client({ connectionString: ADMIN_URL });
      await other.connect();

      try {
        await other.query("BEGIN");
        await other.query(
          "SELECT id FROM public.email_events WHERE resend_message_id = $1 FOR UPDATE",
          [locked],
        );
        const answer = await scrub(1);
        expect(answer).toMatchObject({ done: false, failed: 0 });
        expect(Number(answer.locked)).toBeGreaterThanOrEqual(1);
        await expect(eventRows(free)).resolves.toEqual([
          expect.objectContaining(CLEAN),
        ]);
        await expect(eventRows(locked)).resolves.toEqual([
          expect.objectContaining({ recipient_email: s.email }),
        ]);
      } finally {
        await other.query("ROLLBACK").catch(() => undefined);
        await other.end();
      }

      const after = await scrub();
      expect(after).toMatchObject({ done: true, locked: 0, failed: 0 });
      await expect(eventRows(locked)).resolves.toEqual([
        expect.objectContaining(CLEAN),
      ]);
    });

    it("AL-2681 P3b-2b fix 6: a row that makes its batch fail stops only that batch: the call returns with the error's SQLSTATE and rows left, and the statements around it stand", async () => {
      const s = await side("FailingBatch");
      const bad = message();
      const good = message();
      await dirtyEvents(s.tenant, s.email, [bad, good]);
      const name = `fixture_scrub_failure_${randomUUID().replaceAll("-", "")}`;
      await db.query(
        `CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $f$
         BEGIN
           IF NEW.resend_message_id = '${bad}' THEN
             RAISE EXCEPTION 'fixture batch failure' USING ERRCODE = 'U0001';
           END IF;
           RETURN NEW;
         END $f$`,
      );
      await db.query(
        `CREATE TRIGGER ${name} BEFORE UPDATE ON public.email_events
           FOR EACH ROW EXECUTE FUNCTION public.${name}()`,
      );

      try {
        await db.query("BEGIN");
        const answer = await scrub(1);

        const still = readRow(
          (await db.query("SELECT 1 AS still")).rows[0],
        ).still;

        await db.query("COMMIT");
        expect(answer).toMatchObject({ done: false, sqlstate: "U0001" });
        expect(Number(answer.failed)).toBeGreaterThanOrEqual(1);
        expect(still).toBe(1);
        await expect(eventRows(good)).resolves.toEqual([
          expect.objectContaining(CLEAN),
        ]);
        await expect(eventRows(bad)).resolves.toEqual([
          expect.objectContaining({ recipient_email: s.email }),
        ]);
      } finally {
        await db.query("ROLLBACK").catch(() => undefined);
        await db.query(`DROP TRIGGER IF EXISTS ${name} ON public.email_events`);
        await db.query(`DROP FUNCTION IF EXISTS public.${name}()`);
      }

      const after = await scrub();
      expect(after).toMatchObject({ done: true, failed: 0 });
      await expect(eventRows(bad)).resolves.toEqual([
        expect.objectContaining(CLEAN),
      ]);
    });

    it("AL-2681 P3b-2b fix 7: the verified svix-id is the event's id: one notification delivered twice makes one row, two notifications with equal bodies make two, and a hold carries the svix-id", async () => {
      const s = await side("Svix");
      const sent = await receipt(s);

      const event = outbound("email.delivered", sent.messageId, {
        to: [s.email],
        tags: MARK,
      });

      const first = eventId();
      const second = eventId();
      await deliver(event, first);
      await deliver(event, first);
      expect(
        (await eventRows(sent.messageId)).map((row) => row.resend_event_id),
      ).toEqual([first]);
      await deliver(event, second);
      expect(
        (await eventRows(sent.messageId))
          .map((row) => row.resend_event_id)
          .sort(compareEventIds),
      ).toEqual([first, second].sort());

      const lost = message();
      const lostSvix = eventId();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        await deliver(outbound("email.delivered", lost), lostSvix);
      } finally {
        warn.mockRestore();
      }

      await expect(holdsOf("message_id", lost)).resolves.toEqual([
        {
          provider_event_id: lostSvix,
          message_id: lost,
          event_type: "email.delivered",
          cause: "no_record",
        },
      ]);
    });

    it("AL-2681 P3b-2b fix 8: a bounce keeps only the provider's type and sub-type and the SMTP codes on the event row, the record and the suppression, and an unknown type keeps nothing", async () => {
      const s = await side("Tokens");
      const sent = await receipt(s);
      const text = `smtp; 550 5.1.1 <${s.email}>: user unknown at mx.example.test (203.0.113.9) see https://help.example.test/x?u=${s.email} and more`;

      const answer = await deliver(
        outbound("email.bounced", sent.messageId, {
          to: [s.email],
          tags: MARK,
          bounce: {
            type: "Permanent",
            subType: "General",
            message: text,
            diagnosticCode: [text],
          },
        }),
      );

      expect(answer.status).toBe(200);
      const tokens = "Permanent General 550 5.1.1";
      await expect(eventRows(sent.messageId)).resolves.toEqual([
        expect.objectContaining({
          bounce_type: "Permanent",
          bounce_reason: tokens,
          ...CLEAN,
        }),
      ]);
      expect(
        (
          await db.query(
            "SELECT error_code, error_message FROM public.email_send_logs WHERE id = $1",
            [sent.record.id],
          )
        ).rows[0],
      ).toEqual({ error_code: "email.bounced", error_message: tokens });
      expect(
        (
          await db.query(
            "SELECT reason FROM public.email_suppressions WHERE tenant_id = $1",
            [s.tenant],
          )
        ).rows,
      ).toEqual([{ reason: tokens }]);

      const odd = await side("TokensOdd");
      const oddSent = await receipt(odd);
      await deliver(
        outbound("email.bounced", oddSent.messageId, {
          to: [odd.email],
          tags: MARK,
          bounce: {
            type: `Bogus <${odd.email}>`,
            subType: "Free text",
            message: "no code here",
          },
        }),
      );
      await expect(eventRows(oddSent.messageId)).resolves.toEqual([
        expect.objectContaining({ bounce_type: null, bounce_reason: null }),
      ]);
    });

    it("AL-2681 P3b-2b fix 8: every writer is held to tokens, and the data step turns texts that events wrote before into tokens", async () => {
      const s = await side("TokensWriters");
      const sent = await receipt(s);
      await db.query(
        `INSERT INTO public.email_events
           (tenant_id, resend_event_id, resend_message_id, event_type, occurred_at, bounce_type, bounce_reason)
         VALUES ($1, $2, $3, 'email.bounced', pg_catalog.now(), 'Transient', $4)`,
        [
          s.tenant,
          eventId(),
          sent.messageId,
          `452 4.2.2 mailbox full for ${s.email} MailboxFull`,
        ],
      );
      await expect(eventRows(sent.messageId)).resolves.toEqual([
        expect.objectContaining({
          bounce_type: "Transient",
          bounce_reason: "452 4.2.2 MailboxFull",
        }),
      ]);

      const suppressed = readRow(
        (
          await db.query(
            `INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source, reason)
           VALUES ($1, $2, 'bounce', 'resend', $3) RETURNING reason`,
            [s.tenant, s.email, `550 5.1.1 <${s.email}> gone`],
          )
        ).rows[0],
      ).reason;

      expect(suppressed).toBe("550 5.1.1");

      const legacyLog = randomUUID();
      const legacyNote = `see ${s.email}`;
      const legacy = await side("TokensLegacy");
      await db.query("BEGIN");

      try {
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          `INSERT INTO public.email_send_logs
             (id, tenant_id, idempotency_key, correlation_id, status, error_code, error_message)
           VALUES ($1, $2, $3, $4, 'bounced', 'email.bounced', $5)`,
          [
            legacyLog,
            legacy.tenant,
            `legacy/${legacyLog}`,
            randomUUID(),
            `550 5.1.1 <${legacy.email}>: ${legacyNote}`,
          ],
        );
        await db.query(
          `INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source, reason)
           VALUES ($1, $2, 'spam', 'resend', $3)`,
          [legacy.tenant, legacy.email, `complaint from ${legacy.email}`],
        );
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }

      await expect(scrub()).resolves.toMatchObject({ done: true, failed: 0 });
      expect(
        readRow(
          (
            await db.query(
              "SELECT error_message FROM public.email_send_logs WHERE id = $1",
              [legacyLog],
            )
          ).rows[0],
        ).error_message,
      ).toBe("550 5.1.1");
      expect(
        (
          await db.query(
            "SELECT reason FROM public.email_suppressions WHERE tenant_id = $1",
            [legacy.tenant],
          )
        ).rows,
      ).toEqual([{ reason: null }]);
    });

    it("AL-2681 P3b-2b fix 10: the service key reads email_events and writes it no more: insert, update and delete are refused", async () => {
      const s = await side("EventsClosed");
      const sent = await receipt(s);
      await deliver(
        outbound("email.delivered", sent.messageId, {
          to: [s.email],
          tags: MARK,
        }),
      );
      const c = serviceClient(ADMIN_URL);
      expect(
        (
          await c.from("email_events").insert({
            tenant_id: s.tenant,
            resend_event_id: eventId(),
            resend_message_id: sent.messageId,
            event_type: "email.opened",
            occurred_at: new Date().toISOString(),
          })
        ).error,
      ).toMatchObject({ code: "42501" });
      expect(
        (
          await c
            .from("email_events")
            .update({ event_type: "email.opened" })
            .eq("tenant_id", s.tenant)
        ).error,
      ).toMatchObject({ code: "42501" });
      await expect(
        asRole(
          "service_role",
          "DELETE FROM public.email_events WHERE tenant_id = $1",
          [s.tenant],
        ),
      ).resolves.toMatchObject({ code: "42501" });

      const read = await c
        .from("email_events")
        .select("event_type")
        .eq("tenant_id", s.tenant);

      expect(read).toEqual({
        data: [{ event_type: "email.delivered" }],
        error: null,
      });
    });

    it("AL-2681 P3b-2b fix 11: the sweep deletes every hold older than 90 days in bounded calls, however many there are, and keeps the younger ones", async () => {
      const tag = randomUUID();
      await db.query(
        `INSERT INTO private.mail_event_holds
           (provider_event_id, message_id, event_type, cause, occurred_at, received_at)
         SELECT $1 || '/' || g, $1 || '/' || g, 'email.delivered', 'no_record',
                pg_catalog.now() - INTERVAL '91 days', pg_catalog.now() - INTERVAL '91 days'
           FROM pg_catalog.generate_series(1, 1203) AS g`,
        [`many/${tag}`],
      );
      const young = `many-young/${tag}`;
      eventIds.push(young);
      await db.query(
        `INSERT INTO private.mail_event_holds
           (provider_event_id, message_id, event_type, cause, occurred_at, received_at)
         VALUES ($1, $1, 'email.delivered', 'no_record',
                 pg_catalog.now() - INTERVAL '89 days', pg_catalog.now() - INTERVAL '89 days')`,
        [young],
      );
      await expect(purgeExpiredHolds()).resolves.toBeGreaterThanOrEqual(1203);
      expect(
        Number(
          readRow(
            (
              await db.query(
                "SELECT count(*) AS n FROM private.mail_event_holds WHERE provider_event_id LIKE $1",
                [`many/${tag}/%`],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
      await expect(holdsOf("provider_event_id", young)).resolves.toHaveLength(
        1,
      );
    });
  },
);
