import { inngest } from "../../../../packages/api/src/workflows/inngest/client";
import { createResendValidationSnapshot } from "@asym/email";
import { verifiedResendValidationResult } from "../../packages/api/email/resend-validation-fixtures";
import {
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  dispatchClient,
  dispatchTransport,
  inboundRecovery,
  inboundWebhook,
  recoveryDeps,
  transportFailures,
} from "./wp8b-3-inbound-transport";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { requiredFixture } from "./wp8a-rest1-harness";
import { randomUUID } from "node:crypto";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import { InngestTestEngine } from "@inngest/test";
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
import { caller, humanContext } from "./eve-human-commands-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  serviceClient,
  sessionClient,
} from "./wp8b-3-p3-harness";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import { dispatchInboundMessage } from "../../../../packages/api/src/email/inbound-delivery";
import { recoverInboundReplies } from "../../../../packages/api/src/email/inbound-recovery";
import { recordVerifiedProviderFacts } from "../../../../packages/api/src/email/sender-secrets";
import { upsertTenantEmailSettings } from "../../../../packages/api/src/email/settings-store";
import {
  holdInboundForInactiveTenant,
  recordInboundProcessingFailure,
  routeReadyInboundEmail,
} from "../../../../packages/api/src/workflows/adapters/inbound-email";
import { EMAIL_INBOUND_PROCESS_EVENT } from "../../../../packages/api/src/workflows/events";
import { createInboundEmailProcessing } from "../../../../packages/api/src/workflows/functions/inbound-email-processing";
import { runDispatchRecoveryScan } from "../../../../packages/api/src/workflows/recovery";
import type {
  WorkflowDispatchInput,
  WorkflowDispatchResult,
} from "../../../../packages/api/src/workflows/dispatch";
import { readRow, readRowId, readRows, readText } from "./postgres-result";

function validationSnapshot(tenant: string, verifiedAt: string) {
  const validation = verifiedResendValidationResult();
  const domain = `${tenant}.example`;

  return createResendValidationSnapshot(
    {
      ...validation,
      senderIdentities: validation.senderIdentities?.map((sender) => ({
        ...sender,
        from_email: `team@${domain}`,
        from_name: "Team",
      })),
      domainAuthentication: validation.domainAuthentication?.map((record) => ({
        ...record,
        domain,
      })),
    },
    verifiedAt,
  );
}

function missedReplies(id: string, owner: string) {
  return [
    {
      id,
      from: "donor@example.org",
      subject: "Reply",
      to: [`reply@${owner}.example`],
      cc: [],
      bcc: [],
      created_at: new Date().toISOString(),
    },
  ];
}

const wire = {
  dispatch:
    vi.fn<(call: WorkflowDispatchInput) => Promise<WorkflowDispatchResult>>(),
  body: vi.fn(async () => ({ text: "Hello", html: null, headers: null })),
  attachments: vi.fn(async () => []),
  list: vi.fn<() => Promise<ReturnType<typeof missedReplies>>>(),
  route:
    vi.fn<
      typeof import("../../../../packages/api/src/admin/support-hub/inbound-router").routeInboundToSupportHub
    >(),
  decide: vi.fn<NonNullable<Parameters<typeof routeReadyInboundEmail>[3]>>(),
  settings: vi.fn<() => Promise<ReturnType<typeof mailConnection>>>(),
};

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "dispatch-test-client");
  vi.stubEnv("RESEND_API_KEY", "local-fixture");
  vi.stubEnv("RESEND_WEBHOOK_SECRET", "local-fixture");
});

beforeAll(() => {
  vi.stubEnv("RESEND_ENCRYPTION_KEY", randomUUID());
});

function mailConnection() {
  return {
    is_connected: true,
    resend_api_key_encrypted: encryptResendApiKey("local-fixture"),
  };
}

afterAll(() => {
  vi.unstubAllEnvs();
});

function lifecycleTransport(
  resolve: () => ReturnType<typeof serviceClient>,
  messages: Map<string, string>,
  statusOutage: () => string | undefined,
): typeof fetch {
  const database = dispatchTransport(resolve);

  return async (input, init) => {
    try {
      const url = postgrestRequestUrl(input);
      const { origin, pathname, searchParams } = url;

      if (origin === FAKE_SUPABASE_URL) {
        const owner = statusOutage();

        if (
          owner &&
          pathname === "/rest/v1/tenants" &&
          init?.method === "GET" &&
          searchParams.get("select") === "status" &&
          searchParams.get("id") === `eq.${owner}` &&
          searchParams.size === 2
        ) {
          return Response.json({ message: "fixture outage" }, { status: 400 });
        }

        if (
          pathname === "/rest/v1/rpc/mail_read_tenant_sender" &&
          init?.method === "POST" &&
          searchParams.size === 0
        ) {
          const params = readRow(await new Response(init.body).json());
          const tenant = readText(params.p_tenant_id);

          if (![...messages.values()].includes(tenant)) {
            throw new Error("Unexpected sender tenant");
          }

          return Response.json({
            id: randomUUID(),
            tenant_id: tenant,
            domain_authenticated: true,
            default_from_email: `team@${tenant}.example`,
            default_from_name: "Team",
            reply_to_email: null,
            ...(await wire.settings()),
          });
        }

        return await database(input, init);
      }

      if (
        origin !== "https://api.resend.com" ||
        init?.method !== "GET" ||
        new Headers(init.headers).get("authorization") !==
          "Bearer local-fixture"
      ) {
        throw new Error("Unexpected inbound request");
      }

      if (pathname === "/emails/receiving" && url.search === "?limit=100") {
        const data = await wire.list();

        return Response.json({ object: "list", has_more: false, data });
      }

      const match =
        /^\/emails\/receiving\/([a-zA-Z0-9_-]+)(\/attachments)?$/.exec(
          pathname,
        );

      const expectedSearch = match?.[2] ? "?limit=100" : "";

      if (
        !match?.[1] ||
        !messages.has(match[1]) ||
        url.search !== expectedSearch
      ) {
        throw new Error("Unexpected inbound provider request");
      }

      if (match[2]) {
        return Response.json({
          object: "list",
          has_more: false,
          data: await wire.attachments(),
        });
      }

      return Response.json(await wire.body());
    } catch (error) {
      if (!transportFailures.includes(error)) {
        transportFailures.push(error);
      }

      throw error;
    }
  };
}

const inboundEmailProcessing = createInboundEmailProcessing({
  routeReadyInboundEmail: (client, target, route, decide, getWorkerClient) =>
    routeReadyInboundEmail(
      client,
      target,
      route ?? wire.route,
      decide ?? wire.decide,
      getWorkerClient,
    ),
});

const running = new Set<Promise<unknown>>();

const tracked =
  <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
  (...args: A) => {
    const inFlight = call(...args);
    running.add(inFlight);
    const settle = () => running.delete(inFlight);
    void inFlight.then(settle).catch(settle);

    return inFlight;
  };

let caseEnded = Promise.withResolvers<undefined>();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies its local database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "inbound mail of a suspended or closed organization on PostgreSQL",
  () => {
    let replay: Awaited<ReturnType<typeof openMailReplay>>;
    let db: Client;
    let client: ReturnType<typeof serviceClient>;
    let webhookClient: ReturnType<typeof serviceClient>;
    let statusOutage: string | undefined;
    const messages = new Map<string, string>();

    const [active, held] = [randomUUID(), randomUUID()];
    beforeAll(async () => {
      replay = await openMailReplay(ADMIN_URL);
      db = new Client({ connectionString: replay.url });
      await db.connect();
      client = serviceClient(replay.url);
      webhookClient = client;
      vi.stubGlobal(
        "fetch",
        lifecycleTransport(
          () => webhookClient,
          messages,
          () => statusOutage,
        ),
      );

      for (const tenant of [active, held]) {
        const domain = `${tenant}.example`;
        await db.query(
          "INSERT INTO public.tenants(id,name,slug) VALUES($1,'Mail',$1::uuid::text)",
          [tenant],
        );
        await db.query(
          "INSERT INTO public.tenant_email_settings(tenant_id,is_connected,default_from_email,inbound_domain_proven) VALUES($1,true,$2,$3)",
          [tenant, `team@${domain}`, domain],
        );
      }
    }, 240_000);
    beforeEach(async () => {
      if (running.size > 0) {
        throw new Error(
          `${running.size} store, webhook, worker or scan call of an earlier case is still running`,
        );
      }

      await db.query(
        "TRUNCATE public.email_inbound_messages, public.workflow_dispatch_requests, public.workflow_work_claims, private.mail_event_holds CASCADE",
      );
      await db.query(
        "UPDATE public.tenants SET status = 'active' WHERE id = ANY($1)",
        [[active, held]],
      );
      wire.dispatch.mockReset().mockResolvedValue({
        dispatched: true,
        eventIds: ["accepted"],
        error: null,
      });
      messages.clear();
      wire.body.mockReset();
      wire.attachments.mockReset();
      wire.list
        .mockReset()
        .mockRejectedValue(new Error("Unexpected inbound list request"));
      wire.route.mockReset().mockResolvedValue({
        status: "skipped",
        conversationId: null,
        messageId: null,
        reason: "fixture",
      });
      wire.decide.mockReset().mockResolvedValue({
        kind: "inbox",
        inboxId: randomUUID(),
        source: "fixture",
      });
      wire.settings.mockReset().mockResolvedValue(mailConnection());
      caseEnded.resolve(undefined);
      caseEnded = Promise.withResolvers<undefined>();
    });
    afterEach(async () => {
      caseEnded.resolve(undefined);

      while (running.size > 0) {
        await Promise.allSettled(running);
      }

      if (transportFailures.length > 0) {
        throw new AggregateError(
          transportFailures.splice(0),
          "Unexpected inbound requests",
        );
      }
    });

    afterAll(async () => {
      try {
        await db?.end();
      } finally {
        vi.unstubAllGlobals();
        await replay?.close();
      }
    });

    const status = (tenant: string, value: string) =>
      db.query("UPDATE public.tenants SET status = $2 WHERE id = $1", [
        tenant,
        value,
      ]);

    async function storeMail(owner: string) {
      const email = randomUUID();
      const event = randomUUID();
      const recipient = `reply@${owner}.example`;

      const result = await client.rpc("mail_inbound_store", {
        p_message: {
          event_id: event,
          resend_email_id: email,
          to_recipients: [recipient],
        },
      });

      expect(result.error).toBeNull();

      messages.set(email, owner);

      return { id: readRowId(result.data), email, event, recipient, owner };
    }

    const store = tracked(storeMail);

    const webhook = tracked(async (mail: Awaited<ReturnType<typeof store>>) => {
      const response = await inboundWebhook(mail, wire.dispatch);

      const body: unknown = await response.json();

      return { status: response.status, body };
    });

    const scan = tracked((limit?: number, afterDueAt?: Date) =>
      runDispatchRecoveryScan(recoveryDeps(client, wire.dispatch), {
        limit,
        now: afterDueAt && new Date(afterDueAt.getTime() + 1),
      }),
    );

    const sent = () =>
      wire.dispatch.mock.calls.map(
        ([call]: [WorkflowDispatchInput]) => call.envelope,
      );

    const subjects = () => sent().map((e) => [e.tenantId, e.subject.id]);

    const work = tracked((envelope: WorkflowDispatchInput["envelope"]) =>
      new InngestTestEngine({ function: inboundEmailProcessing }).execute({
        events: [{ name: EMAIL_INBOUND_PROCESS_EVENT, data: envelope }],
      }),
    );

    const link = async (id: string) =>
      (
        await db.query<{ link: string | null }>(
          "SELECT initial_dispatch_request_id AS link FROM public.email_inbound_messages WHERE id = $1",
          [id],
        )
      ).rows[0]?.link;

    const ledger = async (id: string) =>
      readRows(
        (
          await db.query(
            "SELECT id, idempotency_key, status FROM public.workflow_dispatch_requests WHERE subject_id = $1 ORDER BY created_at, idempotency_key",
            [id],
          )
        ).rows,
      );

    const provider = () =>
      wire.body.mock.calls.length +
      wire.attachments.mock.calls.length +
      wire.list.mock.calls.length;

    it(
      "the inbound table has one foreign key to organizations, so the scan's organization join is unambiguous",
      tracked(async () => {
        const keys = await db.query(
          `SELECT count(*)::int AS n FROM pg_constraint
          WHERE contype = 'f' AND conrelid = 'public.email_inbound_messages'::regclass
            AND confrelid = 'public.tenants'::regclass`,
        );

        expect(keys.rows).toEqual([{ n: 1 }]);
      }),
    );

    it.each(["suspended", "closed"])(
      "a %s organization's mail reaches no provider and no Support Hub through the webhook, reconnect or scan, and the webhook answer stays neutral",
      tracked(async (lifecycle) => {
        const mail = await store(held);
        await status(held, lifecycle);
        const answer = await webhook(mail);
        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({
          accepted: true,
          dispatch: "pending",
        });
        expect(JSON.stringify(answer.body)).not.toMatch(
          /held|suspend|closed|status/i,
        );
        await recoverInboundReplies(
          dispatchClient(client),
          held,
          new Date().toISOString(),
          "local-fixture",
          undefined,
          inboundRecovery(wire.dispatch),
        );

        for (let pass = 0; pass < 3; pass++) {
          await scan();
        }

        expect(sent()).toEqual([]);
        expect(provider()).toBe(0);
        expect(wire.route).not.toHaveBeenCalled();
        await expect(ledger(mail.id)).resolves.toEqual([]);
        await expect(link(mail.id)).resolves.toBeNull();
      }),
    );

    it(
      "a suspension after the handoff stops the worker before the provider and clears the handoff",
      tracked(async () => {
        const mail = await store(held);
        expect((await webhook(mail)).body).toMatchObject({
          dispatch: "dispatched",
        });
        const [envelope] = sent();
        await status(held, "suspended");
        const { result } = await work(requiredFixture(envelope));
        expect(result).toEqual({ held: true });
        expect(provider()).toBe(0);
        expect(wire.route).not.toHaveBeenCalled();
        await expect(link(mail.id)).resolves.toBeNull();
      }),
    );

    it(
      "a suspension while the body is fetched stops the worker before attachments and routing",
      tracked(async () => {
        const mail = await store(held);
        await webhook(mail);
        const [envelope] = sent();
        wire.body.mockImplementationOnce(async () => {
          await status(held, "suspended");

          return { text: "Hello", html: null, headers: null };
        });
        const { result } = await work(requiredFixture(envelope));
        expect(result).toEqual({ held: true });
        expect(wire.body).toHaveBeenCalledOnce();
        expect(wire.attachments).not.toHaveBeenCalled();
        expect(wire.route).not.toHaveBeenCalled();
        await expect(link(mail.id)).resolves.toBeNull();
      }),
    );

    it(
      "a webhook still running when its case ends is finished before the next case starts",
      tracked(async () => {
        const mail = await store(held);
        const ended = caseEnded.promise;
        const atStore = Promise.withResolvers<undefined>();
        webhookClient = {
          ...client,
          async rpc(name: string, args: Parameters<typeof client.rpc>[1]) {
            if (name === "mail_inbound_store") {
              webhookClient = client;
              atStore.resolve(undefined);
              await ended;
            }

            return await client.rpc(name, args);
          },
        };
        let settled = false;

        const markSettled = () => {
          settled = true;
        };

        void webhook(mail).then(markSettled).catch(markSettled);
        await atStore.promise;
        expect(settled).toBe(false);
      }),
    );

    it(
      "reactivation resumes held mail once, a repeated scan dispatches nothing more, and the resumed run routes it",
      tracked(async () => {
        const before = await store(held);
        await webhook(before);
        const [first] = sent();
        await status(held, "suspended");
        await work(requiredFixture(first));
        const quiet = await store(held);
        await webhook(quiet);
        expect(sent()).toHaveLength(1);

        await status(held, "active");
        await scan();
        await scan();
        expect(subjects()).toEqual([
          [held, before.id],
          [held, before.id],
          [held, quiet.id],
        ]);
        const resumed = await ledger(before.id);
        expect(resumed.map((r) => r.idempotency_key)).toEqual([
          `inbound-email/${before.email}`,
          `inbound-email-resume/${before.id}/1`,
        ]);
        await expect(link(before.id)).resolves.toBe(readRow(resumed[1]).id);
        expect((await ledger(quiet.id)).map((r) => r.idempotency_key)).toEqual([
          `inbound-email/${quiet.email}`,
        ]);

        const { result } = await work(requiredFixture(sent()[1]));
        expect(result).toMatchObject({ routing: { status: "skipped" } });
        expect(wire.body).toHaveBeenCalledOnce();
        expect(wire.route).toHaveBeenCalledOnce();
      }),
    );

    it(
      "a closed organization's held mail stays held across scans",
      tracked(async () => {
        const mail = await store(held);
        await webhook(mail);
        const [envelope] = sent();
        await status(held, "suspended");
        await work(requiredFixture(envelope));
        await status(held, "closed");

        for (let pass = 0; pass < 3; pass++) {
          await scan();
        }

        expect(sent()).toHaveLength(1);
        await expect(ledger(mail.id)).resolves.toHaveLength(1);
        await expect(link(mail.id)).resolves.toBeNull();
        expect(provider()).toBe(0);
      }),
    );

    it(
      "an active organization keeps processing beside a held one, even when the held mail is older",
      tracked(async () => {
        const older: [
          Awaited<ReturnType<typeof store>>,
          Awaited<ReturnType<typeof store>>,
        ] = [await store(held), await store(held)];

        await status(held, "suspended");
        const mine = await store(active);
        await scan(1);
        expect(subjects()).toEqual([[active, mine.id]]);
        const { result } = await work(requiredFixture(sent()[0]));
        expect(result).toMatchObject({ routing: { status: "skipped" } });
        expect(wire.body).toHaveBeenCalledOnce();
        expect(wire.route).toHaveBeenCalledOnce();

        for (const mail of older) {
          await expect(link(mail.id)).resolves.toBeNull();
        }
      }),
    );

    const outage = { dispatched: false, eventIds: [], error: "fixture outage" };

    const held_ = async (mail: Awaited<ReturnType<typeof store>>) => {
      await webhook(mail);
      const envelope = requiredFixture(sent().at(-1));
      await status(mail.owner, "suspended");
      await work(envelope);
      await status(mail.owner, "active");

      return envelope;
    };

    const resumeKeys = async (id: string) =>
      (await ledger(id))
        .map((r) => readText(r.idempotency_key))
        .filter((key) => key.startsWith("inbound-email-resume/"));

    it(
      "the organization joins of the ledger and email settings scans are unambiguous",
      tracked(async () => {
        const keys = await db.query(
          `SELECT conrelid::regclass::text AS t, count(*)::int AS n FROM pg_constraint
          WHERE contype = 'f' AND confrelid = 'public.tenants'::regclass
            AND conrelid IN ('public.workflow_dispatch_requests'::regclass, 'public.tenant_email_settings'::regclass)
          GROUP BY 1 ORDER BY 1`,
        );

        expect(keys.rows).toEqual([
          { t: "tenant_email_settings", n: 1 },
          { t: "workflow_dispatch_requests", n: 1 },
        ]);
      }),
    );

    it(
      "the ledger scan neither retries nor dead-letters a suspended organization's failed handoffs, and they do not fill its limit",
      tracked(async () => {
        const older: [
          Awaited<ReturnType<typeof store>>,
          Awaited<ReturnType<typeof store>>,
        ] = [await store(held), await store(held)];

        wire.dispatch.mockResolvedValue(outage);

        for (const mail of older) {
          await webhook(mail);
        }

        const mine = await store(active);
        await webhook(mine);
        await db.query(
          `UPDATE public.workflow_dispatch_requests
            SET next_attempt_at = now() - CASE WHEN tenant_id = $1 THEN interval '2 hours' ELSE interval '1 hour' END,
                dispatch_attempts = CASE WHEN subject_id = $2 THEN 10 ELSE 1 END`,
          [held, older[0].id],
        );
        await status(held, "suspended");
        wire.dispatch.mockReset().mockResolvedValue({
          dispatched: true,
          eventIds: ["accepted"],
          error: null,
        });

        for (let pass = 0; pass < 2; pass++) {
          await scan(1);
        }

        expect(subjects()).toEqual([[active, mine.id]]);

        for (const mail of older) {
          expect((await ledger(mail.id)).map((r) => r.status)).toEqual([
            "failed",
          ]);
          await expect(link(mail.id)).resolves.not.toBeNull();
        }

        await status(held, "active");
        await scan();
        expect(
          subjects()
            .slice(1)
            .map(([, id]) => id),
        ).toEqual([older[1].id]);
      }),
    );

    it.each(["body", "attachments"])(
      "a suspension during the connection key lookup for the %s makes no provider call (D-18: AL-2677 WP4b Wave 3: the inbound worker reads the organization's key through the mail hub, so the lookup stub moves from the settings store to the hub)",
      tracked(async (step) => {
        const mail = await store(held);
        await db.query(
          "UPDATE public.email_inbound_messages SET received_via_connection = true WHERE id = $1",
          [mail.id],
        );
        await webhook(mail);
        const [envelope] = sent();

        if (step === "attachments") {
          wire.settings.mockResolvedValueOnce(mailConnection());
        }

        wire.settings.mockImplementationOnce(async () => {
          await status(held, "suspended");

          return mailConnection();
        });
        const { result } = await work(requiredFixture(envelope));
        expect(result).toEqual({ held: true });
        expect(wire.body).toHaveBeenCalledTimes(step === "body" ? 0 : 1);
        expect(wire.attachments).not.toHaveBeenCalled();
        expect(wire.route).not.toHaveBeenCalled();
        await expect(link(mail.id)).resolves.toBeNull();
      }),
    );

    it(
      "a suspension during the route decision writes nothing to Support Hub",
      tracked(async () => {
        const mail = await store(held);
        await webhook(mail);
        const [envelope] = sent();
        wire.decide.mockImplementationOnce(async () => {
          await status(held, "suspended");

          return { kind: "inbox", inboxId: randomUUID(), source: "fixture" };
        });
        const { result } = await work(requiredFixture(envelope));
        expect(result).toEqual({ held: true });
        expect(wire.route).not.toHaveBeenCalled();
        await expect(link(mail.id)).resolves.toBeNull();
      }),
    );

    it(
      "a closure during the Support Hub inbox and thread lookups writes no conversation and no message",
      tracked(async () => {
        const inbox = `inbox-${held}`;
        await db.query(
          "INSERT INTO public.support_inboxes(tenant_id,id,name,inbound_address,from_address,from_name) VALUES($1,$2,'Support',$3,$4,'Team') ON CONFLICT DO NOTHING",
          [held, inbox, `reply@${held}.example`, `team@${held}.example`],
        );
        const mail = await store(held);
        await webhook(mail);
        const [envelope] = sent();
        wire.decide.mockResolvedValueOnce({
          kind: "inbox",
          inboxId: inbox,
          source: "fixture",
        });

        const router =
          await import("../../../../packages/api/src/admin/support-hub/inbound-router");

        wire.route.mockImplementationOnce(async (message) => {
          await status(held, "closed");

          return await router.routeInboundToSupportHub(message);
        });
        const { result } = await work(requiredFixture(envelope));
        expect(result).toEqual({ held: true });

        const written = await db.query(
          `SELECT (SELECT count(*)::int FROM public.support_messages WHERE tenant_id = $1) AS messages,
                (SELECT count(*)::int FROM public.support_conversations WHERE tenant_id = $1) AS conversations`,
          [held],
        );

        expect(written.rows).toEqual([{ messages: 0, conversations: 0 }]);
        await expect(link(mail.id)).resolves.toBeNull();
      }),
    );

    const routable = async (owner: string) => {
      const inbox = `inbox-${owner}`;
      await db.query(
        "INSERT INTO public.support_inboxes(tenant_id,id,name,inbound_address,from_address,from_name) VALUES($1,$2,'Support',$3,$4,'Team') ON CONFLICT DO NOTHING",
        [owner, inbox, `reply@${owner}.example`, `team@${owner}.example`],
      );
      const mail = await store(owner);
      await db.query(
        "UPDATE public.email_inbound_messages SET from_email = 'donor@example.org' WHERE id = $1",
        [mail.id],
      );

      const router =
        await import("../../../../packages/api/src/admin/support-hub/inbound-router");

      wire.decide.mockResolvedValue({
        kind: "inbox",
        inboxId: inbox,
        source: "fixture",
      });

      return { mail, router };
    };

    const supportRows = async (owner: string) =>
      (
        await db.query<{ messages: number; conversations: number }>(
          `SELECT (SELECT count(*)::int FROM public.support_messages WHERE tenant_id = $1) AS messages,
                  (SELECT count(*)::int FROM public.support_conversations WHERE tenant_id = $1) AS conversations`,
          [owner],
        )
      ).rows[0];

    const clearSupport = (owner: string) =>
      db.query(
        "DELETE FROM public.support_conversations WHERE tenant_id = $1",
        [owner],
      );

    it(
      "a closure while the new conversation is written and read back writes no message",
      tracked(async () => {
        const { mail, router } = await routable(held);
        await webhook(mail);
        const [envelope] = sent();
        wire.route.mockImplementationOnce(router.routeInboundToSupportHub);
        const close = `close_on_conversation_${randomUUID().replaceAll("-", "")}`;
        await db.query(
          `CREATE FUNCTION public.${close}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
         BEGIN UPDATE public.tenants SET status = 'closed' WHERE id = NEW.tenant_id; RETURN NEW; END $$`,
        );
        await db.query(
          `CREATE TRIGGER ${close} AFTER INSERT ON public.support_conversations FOR EACH ROW EXECUTE FUNCTION public.${close}()`,
        );

        try {
          const { result } = await work(requiredFixture(envelope));
          expect(result).toEqual({ held: true });
          await expect(supportRows(held)).resolves.toEqual({
            messages: 0,
            conversations: 1,
          });
          await expect(link(mail.id)).resolves.toBeNull();
        } finally {
          await db.query(
            `DROP TRIGGER ${close} ON public.support_conversations`,
          );
          await db.query(`DROP FUNCTION public.${close}()`);
          await clearSupport(held);
        }
      }),
    );

    it(
      "an exhausted Support Hub status read releases the handoff for the scan",
      tracked(async () => {
        const { mail, router } = await routable(held);
        await webhook(mail);
        const [envelope] = sent();

        wire.route.mockImplementation(async (message) => {
          statusOutage = held;

          try {
            return await router.routeInboundToSupportHub(message);
          } finally {
            statusOutage = undefined;
          }
        });

        try {
          const attempts =
            1 + requiredFixture(inboundEmailProcessing.opts.retries);

          let lastRun: Awaited<ReturnType<typeof work>> | undefined;

          const statusFailure: unknown = expect.stringContaining(
            "inbound_tenant_status_failed",
          );

          for (let attempt = 0; attempt < attempts; attempt++) {
            const run = await work(requiredFixture(envelope));
            expect(run.error).toMatchObject({
              message: statusFailure,
            });
            lastRun = run;
          }

          expect(wire.route).toHaveBeenCalledTimes(attempts);
          const { ctx, error } = requiredFixture(lastRun);
          const failure = new Error(readText(readRow(error).message));

          const onFailure = requiredFixture(
            inboundEmailProcessing.opts.onFailure,
          );

          const failureHandler = inngest.createFunction(
            {
              id: "inbound-exhausted-retries",
              triggers: [{ event: EMAIL_INBOUND_PROCESS_EVENT }],
            },
            async (context) => {
              await onFailure({
                ...context,
                event: {
                  name: "inngest/function.failed",
                  data: {
                    function_id: inboundEmailProcessing.opts.id,
                    run_id: ctx.runId,
                    error: { name: failure.name, message: failure.message },
                    event: context.event,
                  },
                },
                error: failure,
              });
            },
          );

          const handled = await new InngestTestEngine({
            function: failureHandler,
          }).execute({
            events: [
              {
                name: EMAIL_INBOUND_PROCESS_EVENT,
                data: requiredFixture(envelope),
              },
            ],
          });

          expect(handled.error).toBeUndefined();

          const row = await db.query(
            "SELECT body_retrieval_status AS body, initial_dispatch_request_id AS link FROM public.email_inbound_messages WHERE id = $1",
            [mail.id],
          );

          expect(row.rows[0]).toMatchObject({ link: null });
          expect(readRow(row.rows[0]).body).not.toBe("failed");
          await expect(supportRows(held)).resolves.toEqual({
            messages: 0,
            conversations: 0,
          });
        } finally {
          statusOutage = undefined;
          await clearSupport(held);
        }
      }),
    );

    it.each(["failed", "unrecorded"])(
      "replaces a held resume after a %s handoff outcome",
      tracked(async (outcome) => {
        const mail = await store(held);
        await held_(mail);
        wire.dispatch.mockClear();

        if (outcome === "failed") {
          wire.dispatch.mockResolvedValueOnce(outage);
        } else {
          wire.dispatch.mockRejectedValueOnce(new Error("handoff answer lost"));
        }

        const handoff = await webhook(mail);
        expect(handoff.status).toBe(outcome === "failed" ? 200 : 503);
        expect(handoff.body).toMatchObject(
          outcome === "failed"
            ? { accepted: true, dispatch: "failed" }
            : { accepted: false, code: "workflow_dispatch_unrecorded" },
        );
        const [old] = sent();
        await status(held, "suspended");
        expect((await work(requiredFixture(old))).result).toEqual({
          held: true,
        });
        await expect(link(mail.id)).resolves.toBeNull();
        await status(held, "active");
        await scan();
        await scan();
        const ids = sent().map((e) => e.dispatchRequestId);
        expect(ids).toHaveLength(2);
        expect(ids[1]).not.toBe(ids[0]);
        await expect(link(mail.id)).resolves.toBe(ids[1]);
        expect((await work(requiredFixture(old))).result).toEqual({
          superseded: true,
        });
        await work(requiredFixture(sent()[1]));
        expect(wire.body).toHaveBeenCalledOnce();
      }),
    );

    it(
      "an accepted initial handoff whose answer was lost cannot also run after its replacement",
      tracked(async () => {
        const mail = await store(held);
        wire.dispatch.mockResolvedValueOnce(outage);
        await webhook(mail);
        const [initial] = sent();
        await status(held, "suspended");
        expect((await work(requiredFixture(initial))).result).toEqual({
          held: true,
        });
        await status(held, "active");
        await scan(undefined, new Date(Date.now() + 120_000));
        expect(sent()).toHaveLength(2);
        expect(readRow(sent()[1]).dispatchRequestId).not.toBe(
          readRow(initial).dispatchRequestId,
        );
        expect((await work(requiredFixture(initial))).result).toEqual({
          superseded: true,
        });
        expect(provider()).toBe(0);
        await work(requiredFixture(sent()[1]));
        expect(wire.body).toHaveBeenCalledOnce();
      }),
    );

    it(
      "a stale reader cannot relink a resume after the winning worker holds it",
      tracked(async () => {
        const mail = await store(held);
        await held_(mail);

        const orphan = await db.query(
          "INSERT INTO public.workflow_dispatch_requests(tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key) VALUES ($1,'email',$2,'email_inbound_message',$3,$4) RETURNING id",
          [
            held,
            EMAIL_INBOUND_PROCESS_EVENT,
            mail.id,
            `inbound-email-resume/${mail.id}/1`,
          ],
        );

        const priorId = readRow(orphan.rows[0]).id;
        wire.dispatch.mockClear();
        let interleaved = false;

        async function suspendDuringRead() {
          await webhook(mail);
          await status(held, "suspended");
          expect((await work(requiredFixture(sent()[0]))).result).toEqual({
            held: true,
          });
          await expect(link(mail.id)).resolves.toBeNull();
        }

        const staleClient = {
          ...client,
          from(table: string) {
            const q = client.from(table);

            if (table !== "workflow_dispatch_requests") {
              return q;
            }

            const read = q.maybeSingle;
            q.maybeSingle = async () => {
              const previous = await read();

              if (
                !interleaved &&
                isRecord(previous.data) &&
                "id" in previous.data &&
                previous.data.id === priorId
              ) {
                interleaved = true;
                await suspendDuringRead();
              }

              return previous;
            };

            return q;
          },
        };

        await dispatchInboundMessage(
          dispatchClient(staleClient),
          held,
          mail.id,
          mail.email,
          wire.dispatch,
        );
        expect(interleaved).toBe(true);
        await expect(link(mail.id)).resolves.toBeNull();
        expect(sent().map((e) => e.dispatchRequestId)).toEqual([priorId]);
      }),
    );

    it(
      "a losing resume caller leaves the link empty for the claim owner",
      tracked(async () => {
        const mail = await store(held);
        await held_(mail);
        wire.dispatch.mockClear();

        const params = {
          p_tenant_id: held,
          p_subject_type: "email_inbound_message",
          p_subject_id: mail.id,
          p_claimed_by: "other-caller",
          p_ttl_seconds: 300,
        };

        const claim = await client.rpc("acquire_workflow_work_claim", params);
        expect(readRow(claim.data).acquired).toBe(true);
        await webhook(mail);
        await expect(link(mail.id)).resolves.toBeNull();
        expect(sent()).toHaveLength(0);
        await client.rpc("release_workflow_work_claim", {
          p_tenant_id: held,
          p_claim_id: readRow(claim.data).claim_id,
          p_status: "released",
        });
        await webhook(mail);
        const [winner] = sent();
        await status(held, "suspended");
        expect((await work(requiredFixture(winner))).result).toEqual({
          held: true,
        });
        await expect(link(mail.id)).resolves.toBeNull();
        expect(sent()).toHaveLength(1);
      }),
    );

    it.each(["inbound_email_run_claim_failed", "inbound_email_hold_failed"])(
      "releases the owning link on exhausted %s before any body read",
      tracked(async (code) => {
        const mail = await store(held);
        await webhook(mail);
        const [run] = sent();

        if (!run) {
          throw new TypeError("Expected the first dispatch");
        }

        await recordInboundProcessingFailure(
          dispatchClient(client),
          {
            tenantId: held,
            inboundEmailRowId: mail.id,
            dispatchRequestId: run.dispatchRequestId,
          },
          `${code}: fixture`,
        );

        const state = await db.query(
          "SELECT body_retrieval_status AS body, initial_dispatch_request_id AS link FROM public.email_inbound_messages WHERE id = $1",
          [mail.id],
        );

        expect(state.rows).toEqual([{ body: "pending", link: null }]);
      }),
    );

    it(
      "a stale or unidentified hold preserves the replacement handoff",
      tracked(async () => {
        const mail = await store(held);
        const old = await held_(mail);
        await webhook(mail);
        const current = await link(mail.id);
        expect(current).toBeTruthy();
        expect(current).not.toBe(old.dispatchRequestId);
        await status(held, "suspended");

        for (const dispatchRequestId of [old.dispatchRequestId, undefined]) {
          const target = {
            tenantId: held,
            inboundEmailRowId: mail.id,
            dispatchRequestId,
          };

          await expect(
            holdInboundForInactiveTenant(dispatchClient(client), target),
          ).resolves.toBe(true);
          await expect(link(mail.id)).resolves.toBe(current);
        }
      }),
    );

    it(
      "a suspension during resume claim acquisition prevents handoff",
      tracked(async () => {
        const mail = await store(held);
        await held_(mail);
        wire.dispatch.mockClear();
        const rpc = client.rpc;

        const intercept = vi
          .spyOn(client, "rpc")
          .mockImplementation(async (name, args) => {
            const result = await rpc(name, args);

            if (name === "acquire_workflow_work_claim") {
              await status(held, "suspended");
            }

            return result;
          });

        try {
          await webhook(mail);
          expect(sent()).toHaveLength(0);
          await expect(link(mail.id)).resolves.toBeNull();
        } finally {
          intercept.mockRestore();
        }

        await status(held, "active");
        await scan();
        expect(sent()).toHaveLength(1);
      }),
    );

    it(
      "a resume request left unlinked by an interrupted handoff is reused and dispatched once while a webhook races the scan, and a losing request does nothing",
      tracked(async () => {
        const mail = await store(held);
        await held_(mail);

        const orphan = await db.query(
          `INSERT INTO public.workflow_dispatch_requests(tenant_id,product_area,workflow_name,subject_type,subject_id,idempotency_key)
         VALUES ($1,'email',$2,'email_inbound_message',$3,$4) RETURNING id`,
          [
            held,
            EMAIL_INBOUND_PROCESS_EVENT,
            mail.id,
            `inbound-email-resume/${mail.id}/1`,
          ],
        );

        const resumeId = readRowId(orphan.rows[0]);
        wire.dispatch.mockClear();
        await Promise.all([scan(), webhook(mail)]);
        await scan();
        await expect(resumeKeys(mail.id)).resolves.toEqual([
          `inbound-email-resume/${mail.id}/1`,
        ]);
        await expect(link(mail.id)).resolves.toBe(resumeId);
        expect(sent().map((e) => e.dispatchRequestId)).toEqual([resumeId]);

        const loser = await db.query<{ id: string; next_attempt_at: Date }>(
          `INSERT INTO public.workflow_dispatch_requests(tenant_id,product_area,workflow_name,subject_type,subject_id,idempotency_key)
         VALUES ($1,'email',$2,'email_inbound_message',$3,$4) RETURNING id, next_attempt_at`,
          [
            held,
            EMAIL_INBOUND_PROCESS_EVENT,
            mail.id,
            `inbound-email-resume/${mail.id}/9`,
          ],
        );

        const loserId = readRowId(loser.rows[0]);
        await scan(undefined, requiredFixture(loser.rows[0]).next_attempt_at);
        expect(sent().map((e) => e.dispatchRequestId)).toEqual([resumeId]);

        const retired = await db.query(
          "SELECT status, last_error_code AS code FROM public.workflow_dispatch_requests WHERE id = $1",
          [loserId],
        );

        expect(retired.rows).toEqual([
          { status: "dispatched", code: "inbound_resume_superseded" },
        ]);
        await scan();
        expect(sent().map((e) => e.dispatchRequestId)).toEqual([resumeId]);

        const stale = await work({
          ...requiredFixture(sent()[0]),
          dispatchRequestId: loserId,
        });

        expect(stale.result).toEqual({ superseded: true });
        expect(wire.body).not.toHaveBeenCalled();
        expect(wire.route).not.toHaveBeenCalled();

        const { router } = await routable(held);
        await db.query(
          "UPDATE public.email_inbound_messages SET from_email = 'donor@example.org' WHERE id = $1",
          [mail.id],
        );
        wire.route.mockImplementation(router.routeInboundToSupportHub);

        try {
          const { result } = await work(requiredFixture(sent()[0]));
          expect(result).toMatchObject({ routing: { status: "routed" } });
          expect(wire.body).toHaveBeenCalledOnce();
          expect(wire.route).toHaveBeenCalledOnce();
          await expect(link(mail.id)).resolves.toBe(resumeId);

          const persisted = await db.query(
            "SELECT count(*)::int AS n FROM public.support_messages WHERE tenant_id = $1 AND inbound_email_id = $2",
            [held, mail.id],
          );

          expect(persisted.rows).toEqual([{ n: 1 }]);
        } finally {
          await clearSupport(held);
        }
      }),
    );

    it(
      "a resume request outside the unlinked batch is linked before the retry pass dispatches it, and is dispatched once",
      tracked(async () => {
        const first = await store(active);
        const mail = await store(held);
        await held_(mail);

        const orphan = await db.query<{ id: string; next_attempt_at: Date }>(
          `INSERT INTO public.workflow_dispatch_requests(tenant_id,product_area,workflow_name,subject_type,subject_id,idempotency_key)
         VALUES ($1,'email',$2,'email_inbound_message',$3,$4) RETURNING id, next_attempt_at`,
          [
            held,
            EMAIL_INBOUND_PROCESS_EVENT,
            mail.id,
            `inbound-email-resume/${mail.id}/1`,
          ],
        );

        const resumeId = readRowId(orphan.rows[0]);
        wire.dispatch.mockClear();
        await scan(1, requiredFixture(orphan.rows[0]).next_attempt_at);
        expect(subjects()).toEqual([
          [active, first.id],
          [held, mail.id],
        ]);
        await expect(link(mail.id)).resolves.toBe(resumeId);
        await scan();
        await scan();
        expect(
          sent()
            .filter((e) => e.subject.id === mail.id)
            .map((e) => e.dispatchRequestId),
        ).toEqual([resumeId]);
        await expect(resumeKeys(mail.id)).resolves.toEqual([
          `inbound-email-resume/${mail.id}/1`,
        ]);
      }),
    );

    it(
      "a repeat webhook retries a failed linked resume instead of reporting the original handoff",
      tracked(async () => {
        const mail = await store(held);
        await held_(mail);
        wire.dispatch.mockClear().mockResolvedValueOnce(outage);
        await scan();

        const resume = (await ledger(mail.id)).find((r) =>
          String(r.idempotency_key).startsWith("inbound-email-resume/"),
        );

        expect(resume).toMatchObject({ status: "failed" });
        await expect(link(mail.id)).resolves.toBe(readRow(resume).id);
        const answer = await webhook(mail);
        expect(answer.body).toMatchObject({ dispatch: "dispatched" });
        expect(sent().map((e) => e.dispatchRequestId)).toEqual([
          readRow(resume).id,
          readRow(resume).id,
        ]);
      }),
    );

    it(
      "an empty attachment list already fetched is not fetched again when held mail resumes",
      tracked(async () => {
        const mail = await store(held);
        await webhook(mail);
        const [envelope] = sent();
        wire.decide.mockImplementationOnce(async () => {
          await status(held, "suspended");

          return { kind: "inbox", inboxId: randomUUID(), source: "fixture" };
        });
        expect((await work(requiredFixture(envelope))).result).toEqual({
          held: true,
        });
        await status(held, "active");
        await scan();
        const { result } = await work(requiredFixture(sent().at(-1)));
        expect(result).toMatchObject({ routing: { status: "skipped" } });
        expect(wire.attachments).toHaveBeenCalledOnce();
        expect(wire.body).toHaveBeenCalledOnce();
      }),
    );

    it(
      "a lifecycle read that outlasts the worker's retries leaves the message for the scan, while a provider failure still marks the body failed",
      tracked(async () => {
        const [lost, failed] = [await store(held), await store(held)];
        await webhook(lost);
        await webhook(failed);
        const [one, two] = sent();

        if (!one) {
          throw new TypeError("Expected the lost-message dispatch");
        }

        await recordInboundProcessingFailure(
          dispatchClient(client),
          {
            tenantId: held,
            inboundEmailRowId: lost.id,
            dispatchRequestId: one.dispatchRequestId,
          },
          "inbound_tenant_status_failed: fixture",
        );

        if (!two) {
          throw new TypeError("Expected the failed-message dispatch");
        }

        await recordInboundProcessingFailure(
          dispatchClient(client),
          {
            tenantId: held,
            inboundEmailRowId: failed.id,
            dispatchRequestId: two.dispatchRequestId,
          },
          "inbound_body_retrieval_failed: fixture",
        );

        const rows = await db.query(
          "SELECT id, body_retrieval_status AS body, initial_dispatch_request_id AS link FROM public.email_inbound_messages WHERE id = ANY($1)",
          [[lost.id, failed.id]],
        );

        const byId = new Map(
          readRows(rows.rows).map((row) => [readRowId(row), row]),
        );

        expect(byId.get(lost.id)).toMatchObject({
          body: "pending",
          link: null,
        });
        expect(byId.get(failed.id)).toMatchObject({
          body: "failed",
          link: two.dispatchRequestId,
        });
        await scan();
        expect(subjects().slice(2)).toEqual([[held, lost.id]]);
      }),
    );

    it(
      "a reconnect keeps the recovery pending while the organization is suspended, and the scan recovers the missed reply after reactivation (D-18: AL-2677 WP4b Wave 3 fix W1: a tenant administrator's own session saves the connection and the mail hub records the provider's proof, which a suspended organization's staff cannot do, so the reconnect comes before the suspension; since fix W7 the scan takes the row up at once, so the fixture no longer ages it past a grace period)",
      tracked(async () => {
        await status(held, "active");
        const who = await caller(db, held, "admin");

        const saved = await upsertTenantEmailSettings({
          client: dispatchClient(
            sessionClient(replay.url, await humanContext(db, who)),
            "session",
          ),
          tenantId: held,
          defaultFromEmail: `team@${held}.example`,
          defaultFromName: "Team",
          encryptedApiKey: encryptResendApiKey("local-fixture"),
          apiKeyHint: "fixture",
        });

        expect(saved.last_error).toBeNull();

        const proved = await recordVerifiedProviderFacts({
          membershipId: who.assignment,
          actorUserId: who.user,
          connectionVerifiedAt: requiredFixture(saved.connection_verified_at),
          facts: {
            domainAuthenticated: true,
            dkimVerified: true,
            spfVerified: true,
            deliverabilityScore: 100,
            validationSnapshot: validationSnapshot(
              held,
              requiredFixture(saved.connection_verified_at),
            ),
            inboundDomainProven: `${held}.example`,
          },
        });

        expect(proved?.last_error).toBe("inbound_recovery_pending");
        await status(held, "suspended");
        expect(wire.list).not.toHaveBeenCalled();
        await scan();
        expect(wire.list).not.toHaveBeenCalled();

        await status(held, "active");
        const missed = randomUUID();
        wire.list.mockResolvedValueOnce(missedReplies(missed, held));
        await scan();
        expect(wire.list).toHaveBeenCalledOnce();

        const marker = await db.query(
          "SELECT last_error FROM public.tenant_email_settings WHERE tenant_id = $1",
          [held],
        );

        expect(marker.rows).toEqual([{ last_error: null }]);

        const recovered = await db.query(
          "SELECT id FROM public.email_inbound_messages WHERE tenant_id = $1 AND resend_email_id = $2",
          [held, missed],
        );

        expect(recovered.rows).toHaveLength(1);
        expect(subjects()).toEqual([[held, readRow(recovered.rows[0]).id]]);
        await scan();
        expect(wire.list).toHaveBeenCalledOnce();
      }),
    );

    it(
      "W7 (AL-2677 WP4b Wave 3 fix): a connection proven a moment ago is recovered on the very next scan, with no grace period",
      tracked(async () => {
        await status(active, "active");
        const who = await caller(db, active, "admin");

        const saved = await upsertTenantEmailSettings({
          client: dispatchClient(
            sessionClient(replay.url, await humanContext(db, who)),
            "session",
          ),
          tenantId: active,
          defaultFromEmail: `team@${active}.example`,
          defaultFromName: "Team",
          encryptedApiKey: encryptResendApiKey("local-fixture"),
          apiKeyHint: "fixture",
        });

        const proved = await recordVerifiedProviderFacts({
          membershipId: who.assignment,
          actorUserId: who.user,
          connectionVerifiedAt: requiredFixture(saved.connection_verified_at),
          facts: {
            domainAuthenticated: true,
            dkimVerified: true,
            spfVerified: true,
            deliverabilityScore: 100,
            validationSnapshot: validationSnapshot(
              active,
              requiredFixture(saved.connection_verified_at),
            ),
            inboundDomainProven: `${active}.example`,
          },
        });

        expect(proved?.last_error).toBe("inbound_recovery_pending");
        const missed = randomUUID();
        wire.list.mockResolvedValueOnce(missedReplies(missed, active));
        await scan();
        expect(wire.list).toHaveBeenCalledOnce();
        expect(
          (
            await db.query(
              "SELECT last_error FROM public.tenant_email_settings WHERE tenant_id = $1",
              [active],
            )
          ).rows,
        ).toEqual([{ last_error: null }]);
        expect(
          (
            await db.query(
              "SELECT 1 FROM public.email_inbound_messages WHERE tenant_id = $1 AND resend_email_id = $2",
              [active, missed],
            )
          ).rows,
        ).toHaveLength(1);
      }),
    );
  },
);
