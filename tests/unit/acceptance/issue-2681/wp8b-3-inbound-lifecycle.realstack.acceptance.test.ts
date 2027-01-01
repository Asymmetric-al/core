import { inngest } from "../../../../packages/api/src/workflows/inngest/client";
import { createResendValidationSnapshot } from "@asym/email";
import { verifiedResendValidationResult } from "../../packages/api/email/resend-validation-fixtures";
import {
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  dispatchClient,
  summaryClient,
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
import {
  asHumanCommitted,
  asHumanInTx,
  caller,
  humanContext,
} from "./eve-human-commands-harness";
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
import { NextRequest } from "next/server";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { readWorkflowSummaries } from "../../../../packages/api/src/admin/workflows/summaries";
import { workflowSummariesAnswerSchema } from "../../../../packages/api/src/admin/workflows/summaries-answers";
import type { OperationContext } from "../../../../packages/api/src/shared/with-operation";
import { membershipsForRole } from "../../../fixtures/auth-memberships";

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
  body: vi.fn(
    async (): Promise<{
      text: string;
      html: null;
      headers: null;
      reply_to?: string[];
    }> => ({ text: "Hello", html: null, headers: null }),
  ),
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
      await db.query(
        "UPDATE public.support_inboxes SET inbound_address = $3 WHERE tenant_id = $1 AND id = $2",
        [active, `inbox-${active}`, `reply@${active}.example`],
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
        await db.query(
          "UPDATE public.support_inboxes SET inbound_address = $3 WHERE tenant_id = $1 AND id = $2",
          [active, `inbox-${active}`, `reply@${active}.example`],
        );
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

    const clearSupport = async (owner: string) => {
      await db.query(
        "DELETE FROM public.communication_events WHERE tenant_id = $1",
        [owner],
      );
      await db.query(
        "DELETE FROM public.support_conversations WHERE tenant_id = $1",
        [owner],
      );
    };

    const failRouting = async (envelope: WorkflowDispatchInput["envelope"]) => {
      wire.route.mockRejectedValueOnce(
        new Error("inbound_route_reply_invalid"),
      );
      expect((await work(envelope)).error).toMatchObject({
        message: "inbound_routing_failed",
      });
    };

    const staffResume = async (id: string) => {
      const route = randomUUID();

      const result = await db.query(
        `INSERT INTO public.workflow_dispatch_requests
           (tenant_id,product_area,workflow_name,subject_type,subject_id,idempotency_key,context,status,dispatched_at)
         VALUES ($1,'email',$2,'email_inbound_message',$3,$4,$5,'dispatched',now()) RETURNING id`,
        [
          active,
          EMAIL_INBOUND_PROCESS_EVENT,
          id,
          `inbound-email-route-resume/${id}/route-${route}`,
          { resumedByRouteId: route },
        ],
      );

      return readRowId(result.rows[0]);
    };

    const inboundRecords = async () =>
      readRows(
        (
          await db.query(
            `SELECT 'mail' AS kind, pg_catalog.to_jsonb(m) AS record FROM public.email_inbound_messages AS m WHERE m.tenant_id = ANY($1)
             UNION ALL SELECT 'dispatch', pg_catalog.to_jsonb(r) FROM public.workflow_dispatch_requests AS r WHERE r.tenant_id = ANY($1)
             UNION ALL SELECT 'review', pg_catalog.to_jsonb(v) FROM public.support_inbound_routing_reviews AS v WHERE v.tenant_id = ANY($1)
             UNION ALL SELECT 'message', pg_catalog.to_jsonb(s) FROM public.support_messages AS s WHERE s.tenant_id = ANY($1)
             UNION ALL SELECT 'audit', pg_catalog.to_jsonb(a) FROM public.support_audit_log AS a WHERE a.tenant_id = ANY($1)
             ORDER BY 1, 2`,
            [[active, held]],
          )
        ).rows,
      );

    async function mailInTwoOrganizations() {
      const { mail } = await routable(active);
      const { mail: foreignMail } = await routable(held);
      await webhook(mail);
      await webhook(foreignMail);

      const requestFor = (id: string) =>
        requiredFixture(sent().find((event) => event.subject.id === id))
          .dispatchRequestId;

      return {
        target: {
          p_expected_tenant_id: active,
          p_inbound_email_id: mail.id,
          p_dispatch_request_id: requestFor(mail.id),
        },
        foreignRequest: requestFor(foreignMail.id),
      };
    }

    const deliveryArguments = {
      p_inbox_id: `inbox-${active}`,
      p_from_address: "donor@example.org",
      p_from_name: null,
      p_to_addresses: [`reply@${active}.example`],
      p_cc_addresses: [],
      p_bcc_addresses: [],
      p_subject: "Hello",
      p_message_id_header: null,
      p_in_reply_to_header: null,
      p_references_headers: [],
      p_body_text: "Hello",
      p_body_html: null,
      p_received_at: new Date().toISOString(),
    };

    const bodyArguments = {
      p_status: "available",
      p_attempts: 1,
      p_parsed_text: "Hello",
      p_parsed_html: null,
      p_message_id_header: null,
      p_in_reply_to_header: null,
      p_references_headers: [],
      p_error: null,
    };

    const bodySaved = { status: "available", updated: true };

    it.each([
      ["inbound_email_dispatch_state", {}, { outcome: "current" }],
      ["inbound_email_record_dispatch_body", bodyArguments, bodySaved],
      [
        "inbound_email_record_dispatch_reply_body",
        { ...bodyArguments, p_reply_to: ["reply@example.test"] },
        bodySaved,
      ],
      [
        "inbound_email_review_dispatch",
        { p_reason: "no_route", p_candidate_inbox_ids: [] },
        { created: true },
      ],
      [
        "inbound_email_route_dispatch",
        deliveryArguments,
        { outcome: "routed" },
      ],
    ])(
      "%s changes nothing for another organization's email or request (case %#)",
      tracked(async (command, values, accepted) => {
        const { target, foreignRequest } = await mailInTwoOrganizations();

        const call = (ids: Partial<typeof target>) =>
          client.rpc(command, { ...values, ...target, ...ids });

        try {
          const before = await inboundRecords();

          await expect(
            call({ p_expected_tenant_id: held }),
          ).resolves.toMatchObject({
            error: { code: "42501", message: "inbound_email_anchor_not_found" },
          });
          await expect(
            call({ p_dispatch_request_id: foreignRequest }),
          ).resolves.toMatchObject({
            data: { outcome: "superseded" },
            error: null,
          });
          await expect(inboundRecords()).resolves.toEqual(before);
          await expect(call({})).resolves.toMatchObject({
            data: accepted,
            error: null,
          });
        } finally {
          await clearSupport(active);
        }
      }),
    );

    it(
      "a delivery cannot reach another organization's inbox",
      tracked(async () => {
        const { target } = await mailInTwoOrganizations();
        const before = await inboundRecords();

        await expect(
          client.rpc("inbound_email_route_dispatch", {
            ...deliveryArguments,
            ...target,
            p_inbox_id: `inbox-${held}`,
          }),
        ).resolves.toMatchObject({ error: { code: "P0002" } });
        await expect(inboundRecords()).resolves.toEqual(before);
      }),
    );

    it.each([false, true])(
      "releases only the current suspended staff resume with prior failure %s",
      tracked(async (prior: boolean) => {
        const { mail, router } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);

        if (prior) {
          await failRouting(original);
          await recordInboundProcessingFailure(
            dispatchClient(client),
            {
              tenantId: active,
              inboundEmailRowId: mail.id,
              dispatchRequestId: original.dispatchRequestId,
            },
            "inbound_routing_failed",
          );
        }

        const older = await staffResume(mail.id);
        const current = await staffResume(mail.id);

        const record = (dispatchRequestId: string) =>
          client.rpc("inbound_email_record_routing_failure", {
            p_expected_tenant_id: active,
            p_inbound_email_id: mail.id,
            p_dispatch_request_id: dispatchRequestId,
          });

        try {
          wire.route.mockRejectedValueOnce(
            new Error("inbound_route_reply_invalid"),
          );
          expect(
            (await work({ ...original, dispatchRequestId: current })).error,
          ).toMatchObject({ message: "inbound_routing_failed" });
          await status(active, "suspended");
          await expect(record(older)).resolves.toMatchObject({
            data: { outcome: "unchanged" },
          });
          await expect(link(mail.id)).resolves.toBe(original.dispatchRequestId);
          await expect(record(current)).resolves.toMatchObject({
            data: { outcome: "held" },
          });
          await expect(link(mail.id)).resolves.toBeNull();

          const heldMail = await db.query(
            "SELECT routing_failure_dispatch_id FROM public.email_inbound_messages WHERE id = $1",
            [mail.id],
          );

          expect(heldMail.rows).toEqual([
            { routing_failure_dispatch_id: null },
          ]);
          await scan();
          expect(sent()).toHaveLength(1);
          await status(active, "active");
          await scan();
          const resume = requiredFixture(sent()[1]);
          await expect(record(current)).resolves.toMatchObject({
            data: { outcome: "unchanged" },
          });
          await expect(link(mail.id)).resolves.toBe(resume.dispatchRequestId);
          wire.route.mockImplementationOnce(router.routeInboundToSupportHub);
          expect((await work(resume)).result).toMatchObject({
            routing: { status: "routed" },
          });
          expect(wire.body).toHaveBeenCalledOnce();
        } finally {
          await clearSupport(active);
        }
      }),
    );

    it(
      "brings an email back that a saved route let go just before the organization was suspended",
      tracked(async () => {
        const { mail, router } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        const { staff, session } = await staffSummaries(mail.id);
        await db.query(
          "INSERT INTO public.support_agents(tenant_id,id,user_id,name,email) VALUES($1,$2,$3,'Agent',$4)",
          [
            active,
            `agent-${staff.user}`,
            staff.user,
            `${staff.user}@example.org`,
          ],
        );
        await client.rpc("inbound_email_ensure_routing_review", {
          p_expected_tenant_id: active,
          p_inbound_email_id: mail.id,
          p_reason: "no_route",
          p_candidate_inbox_ids: [],
        });

        const run = async (dispatchRequestId = original.dispatchRequestId) =>
          (await work({ ...original, dispatchRequestId })).result;

        try {
          const saved = await session.rpc(
            "support_save_inbound_route_and_resume",
            {
              p_tenant_id: active,
              p_inbound_email_id: mail.id,
              p_inbox_id: `inbox-${active}`,
              p_scope: "recipient",
              p_match_value: mail.recipient,
            },
          );

          const resumed = readRowId(readRow(saved.data).primary_request);
          await setDispatch(resumed, "dispatched");
          await status(active, "suspended");
          await expect(run()).resolves.toEqual({ superseded: true });
          await expect(link(mail.id)).resolves.toBe(resumed);
          await expect(run(resumed)).resolves.toEqual({ held: true });
          await expect(link(mail.id)).resolves.toBeNull();
          await scan();
          expect(sent()).toHaveLength(1);

          await status(active, "active");
          await scan();
          const resume = requiredFixture(sent()[1]);
          await expect(link(mail.id)).resolves.toBe(resume.dispatchRequestId);
          wire.route.mockImplementationOnce(router.routeInboundToSupportHub);
          expect((await work(resume)).result).toMatchObject({
            routing: { status: "routed" },
          });
        } finally {
          await clearSupport(active);
          await db.query(
            "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
            [active],
          );
        }
      }),
    );

    it(
      "records a newer staff route failure once and rejects a delayed retry of the original failure",
      tracked(async () => {
        const { mail } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        const first = requiredFixture(original.dispatchRequestId);

        const record = (dispatchRequestId: string) =>
          recordInboundProcessingFailure(
            dispatchClient(client),
            { tenantId: active, inboundEmailRowId: mail.id, dispatchRequestId },
            "inbound_routing_failed",
          );

        await failRouting(original);
        await record(first);
        const second = await staffResume(mail.id);
        await failRouting({ ...original, dispatchRequestId: second });
        await Promise.all([record(second), record(second)]);
        await record(first);

        const staff = await caller(db, active, "staff");

        const session = sessionClient(
          replay.url,
          await humanContext(db, staff),
        );

        await expect(
          session.rpc("support_retry_inbound_routing", {
            p_tenant_id: active,
            p_inbound_email_id: mail.id,
            p_expected_dispatch_id: first,
          }),
        ).resolves.toMatchObject({ data: { status: "not_needed" } });
        await expect(link(mail.id)).resolves.toBe(first);
        await expect(
          session
            .from("email_inbound_messages")
            .select("routing_failure_dispatch_id")
            .eq("id", mail.id)
            .maybeSingle(),
        ).resolves.toMatchObject({
          data: { routing_failure_dispatch_id: second },
        });

        const audit = await db.query(
          `SELECT tenant_id, verb, metadata->>'dispatchRequestId' AS dispatch_id
             FROM public.support_audit_log WHERE metadata->>'inboundEmailId' = $1 ORDER BY created_at`,
          [mail.id],
        );

        expect(audit.rows).toEqual(
          [first, second].map((id) => ({
            tenant_id: active,
            verb: "inbound_routing_failed",
            dispatch_id: id,
          })),
        );
      }),
    );

    const attachmentRetries = async (owner: string) => {
      const mail = await store(owner);
      await db.query(
        `UPDATE public.email_inbound_messages
            SET body_retrieval_status = 'available', support_message_id = 'routed',
                attachment_retrieval_status = 'failed', attachment_retrieval_attempts = 1
          WHERE id = $1`,
        [mail.id],
      );

      const session = sessionClient(
        replay.url,
        await humanContext(db, await caller(db, owner, "staff")),
      );

      const claim = async () => {
        const { data, error } = await session.rpc(
          "support_request_inbound_retry",
          {
            p_tenant_id: owner,
            p_inbound_email_id: mail.id,
            p_kind: "attachments",
          },
        );

        expect(error).toBeNull();

        return readRow(data);
      };

      const release = (claimId: unknown) =>
        db.query(
          "UPDATE public.workflow_work_claims SET status = 'released', released_at = now() WHERE id = $1",
          [claimId],
        );

      const request = async () => {
        const answer = await claim();
        await release(answer.claim_id);

        return answer;
      };

      const requested = async () => {
        const answer = await request();
        expect(answer).toMatchObject({
          status: "retry_dispatched",
          reused: false,
        });

        return readRowId(answer.request);
      };

      const attachments = async () =>
        readRow(
          (
            await db.query(
              "SELECT attachment_retrieval_status AS status, attachment_retrieval_attempts AS attempts FROM public.email_inbound_messages WHERE id = $1",
              [mail.id],
            )
          ).rows[0],
        );

      return { mail, claim, release, request, requested, attachments };
    };

    const setDispatch = (id: string, state: string) =>
      db.query(
        `UPDATE public.workflow_dispatch_requests
            SET status = $2, dispatch_attempts = 10, next_attempt_at = now() - interval '1 minute',
                dead_letter_at = CASE WHEN $2 = 'dead_letter' THEN now() END
          WHERE id = $1`,
        [id, state],
      );

    const dispatchStatus = async (id: string) =>
      (
        await db.query<{ status: string }>(
          "SELECT status FROM public.workflow_dispatch_requests WHERE id = $1",
          [id],
        )
      ).rows[0]?.status;

    it(
      "ends an attachment retry that was never delivered, so staff can request it again",
      tracked(async () => {
        const { requested, attachments } = await attachmentRetries(active);
        const undelivered = await requested();
        await setDispatch(undelivered, "failed");

        await scan();

        await expect(dispatchStatus(undelivered)).resolves.toBe("dead_letter");
        await expect(attachments()).resolves.toEqual({
          status: "failed",
          attempts: 2,
        });
        await expect(requested()).resolves.not.toBe(undelivered);
        await expect(attachments()).resolves.toEqual({
          status: "retrying",
          attempts: 2,
        });
      }),
    );

    it(
      "frees an email whose retry was dead-lettered before, and leaves a delivered retry running",
      tracked(async () => {
        const stuck = await attachmentRetries(active);
        const other = await attachmentRetries(held);
        const running_ = await attachmentRetries(active);
        await setDispatch(await stuck.requested(), "dead_letter");
        await setDispatch(await other.requested(), "dead_letter");
        await setDispatch(await running_.requested(), "dispatched");
        await expect(stuck.request()).resolves.toMatchObject({
          status: "dead_letter",
        });

        await scan();

        await expect(stuck.attachments()).resolves.toEqual({
          status: "failed",
          attempts: 2,
        });
        await expect(other.attachments()).resolves.toEqual({
          status: "failed",
          attempts: 2,
        });
        await expect(running_.attachments()).resolves.toEqual({
          status: "retrying",
          attempts: 1,
        });
        await stuck.requested();
      }),
    );

    it(
      "ends the email on the next scan when a scan stops after its retry is dead",
      tracked(async () => {
        const { requested, attachments } = await attachmentRetries(active);
        const undelivered = await requested();
        await setDispatch(undelivered, "failed");
        await db.query(
          `CREATE FUNCTION public.refuse_retry_end() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN RAISE EXCEPTION 'connection lost'; END $$;
           CREATE TRIGGER refuse_retry_end BEFORE UPDATE ON public.email_inbound_messages
             FOR EACH ROW WHEN (NEW.attachment_retrieval_status = 'failed') EXECUTE FUNCTION public.refuse_retry_end()`,
        );

        try {
          await expect(scan()).rejects.toThrow("workflow_recovery_run_failed");
          expect(transportFailures.splice(0)).toHaveLength(1);
        } finally {
          await db.query("DROP FUNCTION public.refuse_retry_end() CASCADE");
        }

        await expect(dispatchStatus(undelivered)).resolves.toBe("dead_letter");
        await expect(attachments()).resolves.toEqual({
          status: "retrying",
          attempts: 1,
        });
        await scan();
        await expect(attachments()).resolves.toEqual({
          status: "failed",
          attempts: 2,
        });
        await expect(requested()).resolves.not.toBe(undelivered);
      }),
    );

    it(
      "waits for a staff handoff of an exhausted retry to finish before ending it",
      tracked(async () => {
        const { requested, claim, release, attachments } =
          await attachmentRetries(active);

        const undelivered = await requested();
        await setDispatch(undelivered, "failed");
        const handoff = await claim();
        expect(handoff).toMatchObject({
          status: "retry_dispatched",
          reused: true,
        });

        await scan();
        await expect(dispatchStatus(undelivered)).resolves.toBe("failed");
        await expect(attachments()).resolves.toEqual({
          status: "retrying",
          attempts: 1,
        });

        await release(handoff.claim_id);
        await scan();
        await expect(dispatchStatus(undelivered)).resolves.toBe("dead_letter");
        await expect(attachments()).resolves.toEqual({
          status: "failed",
          attempts: 2,
        });
      }),
    );

    it(
      "ends an attachment retry held by a suspension, so staff can retry once the organization is active",
      tracked(async () => {
        const { mail, requested, attachments } =
          await attachmentRetries(active);

        const dispatchRequestId = await requested();
        await setDispatch(dispatchRequestId, "dispatched");
        await status(active, "suspended");

        const { result } = await work({
          schemaVersion: 1,
          workflowName: EMAIL_INBOUND_PROCESS_EVENT,
          tenantId: active,
          subject: { type: "email_inbound_message", id: mail.id },
          dispatchRequestId,
          context: { retryKind: "attachments" },
        });

        expect(result).toEqual({ held: true });
        await expect(attachments()).resolves.toEqual({
          status: "failed",
          attempts: 2,
        });
        await status(active, "active");
        await expect(requested()).resolves.not.toBe(dispatchRequestId);
      }),
    );

    const staffSummaries = async (emailId: string) => {
      const staff = await caller(db, active, "admin");

      const session = sessionClient(replay.url, await humanContext(db, staff));

      const read = async () => {
        const request = new NextRequest(
          "https://admin.example.test/api/workflows/summaries",
        );

        const auth: OperationContext["auth"] = {
          tenantId: active,
          userId: staff.user,
          profileId: staff.user,
          email: null,
          isAuthenticated: true,
          role: "admin",
          memberships: membershipsForRole("admin", active),
        };

        const response = await readWorkflowSummaries({
          sessionClient: summaryClient(session),
          auth,
          request,
          requestId: "req-routing-summary",
          audit: createAuditLogger(auth, request),
          isPlatformOperator: async () => false,
        });

        expect(response.status).toBe(200);

        return workflowSummariesAnswerSchema.parse(await response.json());
      };

      const states = async () =>
        Object.fromEntries(
          (await read()).summaries
            .filter((row) => row.subjectId === emailId)
            .map((row) => [
              row.dispatchRequestId,
              [row.state, row.lastErrorCode],
            ]),
        );

      return { staff, session, states, read };
    };

    it.each(["legacy", "recorded"])(
      "attributes an exhausted dispatch in staff summaries when a saved route delivers with %s history",
      tracked(async (history) => {
        const { mail, router } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        const first = requiredFixture(original.dispatchRequestId);
        const { staff, session, states } = await staffSummaries(mail.id);
        await db.query(
          "INSERT INTO public.support_agents(tenant_id,id,user_id,name,email) VALUES($1,$2,$3,'Agent',$4)",
          [
            active,
            `agent-${staff.user}`,
            staff.user,
            `${staff.user}@example.org`,
          ],
        );

        try {
          await failRouting(original);
          await recordInboundProcessingFailure(
            dispatchClient(client),
            {
              tenantId: active,
              inboundEmailRowId: mail.id,
              dispatchRequestId: first,
            },
            "inbound_routing_failed",
          );

          const saved = await session.rpc(
            "support_save_inbound_route_and_resume",
            {
              p_tenant_id: active,
              p_inbound_email_id: mail.id,
              p_inbox_id: `inbox-${active}`,
              p_scope: "recipient",
              p_match_value: mail.recipient,
            },
          );

          expect(saved.error).toBeNull();
          await scan();
          const resumed = requiredFixture(sent()[1]);
          const second = requiredFixture(resumed.dispatchRequestId);
          expect(second).not.toBe(first);
          wire.route.mockImplementationOnce(async (message) => {
            const { dispatchRequestId, ...legacy } = message;

            expect(dispatchRequestId).toBe(second);

            return await router.routeInboundToSupportHub(
              history === "recorded" ? message : legacy,
            );
          });
          expect((await work(resumed)).result).toMatchObject({
            routing: { status: "routed" },
          });

          const marker = await db.query(
            "SELECT routing_failure_dispatch_id AS id FROM public.email_inbound_messages WHERE id = $1",
            [mail.id],
          );

          expect(marker.rows).toEqual([{ id: first }]);
          await expect(states()).resolves.toEqual({
            [first]:
              history === "legacy"
                ? ["unconfirmed", null]
                : ["failed", "inbound_routing_failed"],
            [second]: ["completed", null],
          });
        } finally {
          await clearSupport(active);
          await db.query(
            "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
            [active],
          );
        }
      }),
    );

    it.each(["legacy", "recorded"])(
      "attributes a replay in staff summaries when a delivery loses its reply with %s history",
      tracked(async (history) => {
        const { mail, router } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        const first = requiredFixture(original.dispatchRequestId);
        const { states } = await staffSummaries(mail.id);

        const record = () =>
          recordInboundProcessingFailure(
            dispatchClient(client),
            {
              tenantId: active,
              inboundEmailRowId: mail.id,
              dispatchRequestId: first,
            },
            "inbound_routing_failed",
          );

        try {
          await failRouting(original);
          await record();
          await expect(states()).resolves.toEqual({
            [first]: ["failed", "inbound_routing_failed"],
          });

          wire.route.mockImplementationOnce(async (message) => {
            const { dispatchRequestId, ...legacy } = message;

            expect(dispatchRequestId).toBe(first);
            await router.routeInboundToSupportHub(
              history === "recorded" ? message : legacy,
            );
            throw new Error("inbound_route_reply_invalid");
          });
          expect((await work(original)).error).toMatchObject({
            message: "inbound_routing_failed",
          });
          await record();

          const marker = await db.query(
            "SELECT routing_failure_dispatch_id AS id FROM public.email_inbound_messages WHERE id = $1",
            [mail.id],
          );

          expect(marker.rows).toEqual([{ id: null }]);
          await expect(states()).resolves.toEqual({
            [first]: [history === "legacy" ? "unconfirmed" : "completed", null],
          });
        } finally {
          await clearSupport(active);
        }
      }),
    );

    it(
      "keeps every exhausted routing dispatch failed in staff summaries after a retry replaces the marker",
      tracked(async () => {
        const { mail, router } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        const first = requiredFixture(original.dispatchRequestId);

        const record = (dispatchRequestId: string) =>
          recordInboundProcessingFailure(
            dispatchClient(client),
            { tenantId: active, inboundEmailRowId: mail.id, dispatchRequestId },
            "inbound_routing_failed",
          );

        const { session, states } = await staffSummaries(mail.id);

        const retry = (failed: string) =>
          session.rpc("support_retry_inbound_routing", {
            p_tenant_id: active,
            p_inbound_email_id: mail.id,
            p_expected_dispatch_id: failed,
          });

        try {
          await failRouting(original);
          await record(first);
          await expect(states()).resolves.toEqual({
            [first]: ["failed", "inbound_routing_failed"],
          });

          const failures = async (reader: ReturnType<typeof sessionClient>) =>
            (
              await reader
                .from("support_audit_log")
                .select("tenant_id")
                .eq("verb", "inbound_routing_failed")
                .in("metadata->>dispatchRequestId", [first])
            ).data;

          const outsider = await caller(db, held, "admin");
          await expect(failures(session)).resolves.toEqual([
            { tenant_id: active },
          ]);
          await expect(
            failures(
              sessionClient(replay.url, await humanContext(db, outsider)),
            ),
          ).resolves.toEqual([]);

          await expect(retry(first)).resolves.toMatchObject({
            data: { status: "queued_for_recovery" },
          });
          await scan();
          const second = requiredFixture(sent()[1]);
          const secondId = requiredFixture(second.dispatchRequestId);
          await expect(states()).resolves.toEqual({
            [first]: ["failed", "inbound_routing_failed"],
            [secondId]: ["processing", null],
          });

          await failRouting(second);
          await record(secondId);
          await expect(retry(secondId)).resolves.toMatchObject({
            data: { status: "queued_for_recovery" },
          });
          await scan();
          const third = requiredFixture(sent()[2]);
          wire.route.mockImplementation(router.routeInboundToSupportHub);
          expect((await work(third)).result).toMatchObject({
            routing: { status: "routed" },
          });
          await expect(states()).resolves.toEqual({
            [first]: ["failed", "inbound_routing_failed"],
            [secondId]: ["failed", "inbound_routing_failed"],
            [requiredFixture(third.dispatchRequestId)]: ["completed", null],
          });
        } finally {
          await clearSupport(active);
        }
      }),
    );

    it(
      "audits routing exhaustion once and only the owning staff can queue a claimed replay",
      tracked(async () => {
        const { mail, router } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);

        const target = {
          tenantId: active,
          inboundEmailRowId: mail.id,
          dispatchRequestId: requiredFixture(original.dispatchRequestId),
        };

        const record = () =>
          recordInboundProcessingFailure(
            dispatchClient(client),
            target,
            "inbound_routing_failed",
          );

        const state = async () =>
          readRows(
            (
              await db.query(
                `SELECT tenant_id, parsed_text, body_retrieval_status, body_retrieval_attempts,
                  attachment_retrieval_status, routing_failure_dispatch_id, support_message_id
             FROM public.email_inbound_messages WHERE id = $1`,
                [mail.id],
              )
            ).rows,
          );

        const participant = async (tenant: string, role: "staff" | "donor") => {
          const actor = await caller(db, tenant, role);

          const session = sessionClient(
            replay.url,
            await humanContext(db, actor),
          );

          return {
            profileId: actor.user,
            read: () =>
              session
                .from("email_inbound_messages")
                .select("id, routing_failure_dispatch_id")
                .eq("id", mail.id)
                .maybeSingle(),
            retry: (failedId = target.dispatchRequestId) =>
              session.rpc("support_retry_inbound_routing", {
                p_tenant_id: tenant,
                p_inbound_email_id: mail.id,
                p_expected_dispatch_id: failedId,
              }),
          };
        };

        try {
          wire.route.mockRejectedValueOnce(
            new Error("inbound_route_to_support_hub_failed: private"),
          );
          const failed = await work(original);
          expect(failed.error).toMatchObject({
            message: "inbound_routing_failed",
          });
          await Promise.all([record(), record()]);

          const retrieved = {
            tenant_id: active,
            parsed_text: "Hello",
            body_retrieval_status: "available",
            body_retrieval_attempts: 1,
            attachment_retrieval_status: "none",
          };

          await expect(state()).resolves.toEqual([
            {
              ...retrieved,
              routing_failure_dispatch_id: target.dispatchRequestId,
              support_message_id: null,
            },
          ]);
          await expect(ledger(mail.id)).resolves.toMatchObject([
            { status: "dispatched" },
          ]);
          await expect(
            client.rpc("inbound_email_record_routing_failure", {
              p_expected_tenant_id: held,
              p_inbound_email_id: mail.id,
              p_dispatch_request_id: target.dispatchRequestId,
            }),
          ).resolves.toMatchObject({ error: { code: "42501" } });
          const foreign = await participant(held, "staff");
          const donor = await participant(active, "donor");
          const staff = await participant(active, "staff");

          await expect(foreign.read()).resolves.toEqual({
            data: null,
            error: null,
          });
          await expect(donor.read()).resolves.toEqual({
            data: null,
            error: null,
          });
          await expect(staff.read()).resolves.toEqual({
            data: {
              id: mail.id,
              routing_failure_dispatch_id: target.dispatchRequestId,
            },
            error: null,
          });
          await expect(foreign.retry()).resolves.toMatchObject({
            data: { status: "not_found" },
          });
          await expect(donor.retry()).resolves.toMatchObject({
            error: { code: "42501" },
          });
          await expect(staff.retry()).resolves.toMatchObject({
            data: { status: "queued_for_recovery" },
          });
          await expect(staff.retry()).resolves.toMatchObject({
            data: { status: "not_needed" },
          });
          await record();
          await expect(link(mail.id)).resolves.toBeNull();
          await scan();
          await scan();
          expect(sent()).toHaveLength(2);
          const second = requiredFixture(sent()[1]);
          expect(second.dispatchRequestId).not.toBe(target.dispatchRequestId);
          await failRouting(second);
          const nextId = requiredFixture(second.dispatchRequestId);
          await recordInboundProcessingFailure(
            dispatchClient(client),
            { ...target, dispatchRequestId: nextId },
            "inbound_routing_failed",
          );
          await expect(staff.retry()).resolves.toMatchObject({
            data: { status: "not_needed" },
          });
          await expect(state()).resolves.toMatchObject([
            { routing_failure_dispatch_id: nextId },
          ]);
          await expect(link(mail.id)).resolves.toBe(nextId);
          await expect(staff.retry(nextId)).resolves.toMatchObject({
            data: { status: "queued_for_recovery" },
          });
          await scan();
          const resume = requiredFixture(sent()[2]);
          await record();
          await expect(state()).resolves.toEqual([
            {
              ...retrieved,
              routing_failure_dispatch_id: null,
              support_message_id: null,
            },
          ]);
          wire.route.mockImplementation(router.routeInboundToSupportHub);
          expect((await work(resume)).result).toMatchObject({
            routing: { status: "routed" },
          });
          expect((await work(resume)).result).toMatchObject({
            routing: { status: "already_routed" },
          });
          const delivered = await state();
          expect(delivered).toMatchObject([
            { ...retrieved, routing_failure_dispatch_id: null },
          ]);
          await record();
          await expect(state()).resolves.toEqual(delivered);
          expect(wire.body).toHaveBeenCalledOnce();
          await expect(supportRows(active)).resolves.toEqual({
            messages: 1,
            conversations: 1,
          });

          const audit = await db.query(
            `SELECT tenant_id, verb, actor_profile_id, metadata
               FROM public.support_audit_log WHERE metadata->>'inboundEmailId' = $1 ORDER BY created_at`,
            [mail.id],
          );

          expect(audit.rows).toEqual([
            ...[target.dispatchRequestId, nextId].flatMap(
              (dispatchRequestId) => [
                {
                  tenant_id: active,
                  verb: "inbound_routing_failed",
                  actor_profile_id: null,
                  metadata: {
                    inboundEmailId: mail.id,
                    dispatchRequestId,
                  },
                },
                {
                  tenant_id: active,
                  verb: "inbound_routing_retry_requested",
                  actor_profile_id: staff.profileId,
                  metadata: {
                    inboundEmailId: mail.id,
                    dispatchRequestId,
                  },
                },
              ],
            ),
            {
              tenant_id: active,
              verb: "inbound_routing_settled",
              actor_profile_id: null,
              metadata: {
                inboundEmailId: mail.id,
                dispatchRequestId: resume.dispatchRequestId,
                outcome: "completed",
                supportMessageId: readText(delivered[0]?.support_message_id),
              },
            },
          ]);
        } finally {
          await clearSupport(active);
        }
      }),
    );

    it.each([false, true])(
      "repairs the existing message when the route reply is lost at exhaustion with prior marker %s",
      tracked(async (prior: boolean) => {
        const { mail, router } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);

        if (prior) {
          await failRouting(original);
          await recordInboundProcessingFailure(
            dispatchClient(client),
            {
              tenantId: active,
              inboundEmailRowId: mail.id,
              dispatchRequestId: original.dispatchRequestId,
            },
            "inbound_routing_failed",
          );
        }

        const envelope = prior
          ? { ...original, dispatchRequestId: await staffResume(mail.id) }
          : original;

        wire.route.mockImplementationOnce(async (message) => {
          await router.routeInboundToSupportHub(message);
          throw new Error("inbound_route_reply_invalid");
        });

        try {
          const run = await work(envelope);
          expect(run.error).toMatchObject({
            message: "inbound_routing_failed",
          });
          await recordInboundProcessingFailure(
            dispatchClient(client),
            {
              tenantId: active,
              inboundEmailRowId: mail.id,
              dispatchRequestId: envelope.dispatchRequestId,
            },
            "inbound_routing_failed",
          );

          const recovered = await db.query(
            `SELECT i.routing_failure_dispatch_id, i.support_message_id = m.id AS linked
             FROM public.email_inbound_messages i JOIN public.support_messages m
               ON m.inbound_email_id = i.id AND m.tenant_id = i.tenant_id AND m.conversation_id = i.conversation_id
             WHERE i.id = $1`,
            [mail.id],
          );

          expect(recovered.rows).toEqual([
            { routing_failure_dispatch_id: null, linked: true },
          ]);
          expect((await work(envelope)).result).toMatchObject({
            routing: { status: "already_routed" },
          });
          expect(wire.route).toHaveBeenCalledTimes(prior ? 2 : 1);

          const failures = await db.query(
            "SELECT verb FROM public.support_audit_log WHERE metadata->>'inboundEmailId' = $1 AND verb='inbound_routing_failed'",
            [mail.id],
          );

          expect(failures.rows).toHaveLength(prior ? 1 : 0);
        } finally {
          await clearSupport(active);
        }
      }),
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

    async function notifyFailure(
      envelope: WorkflowDispatchInput["envelope"],
      run: Awaited<ReturnType<typeof work>>,
    ) {
      const { ctx, error } = run;
      const failure = new Error(readText(readRow(error).message));

      const onFailure = requiredFixture(inboundEmailProcessing.opts.onFailure);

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
            data: envelope,
          },
        ],
      });

      expect(handled.error).toBeUndefined();
    }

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
          await notifyFailure(
            requiredFixture(envelope),
            requiredFixture(lastRun),
          );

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
          apiKeyFingerprint: "0".repeat(64),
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
          apiKeyFingerprint: "0".repeat(64),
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

    it(
      "an older saved route cannot deliver if another request takes over during inbox lookup",
      tracked(async () => {
        const { mail, router } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        const older = await staffResume(mail.id);
        let newer: string | undefined;
        wire.route.mockImplementationOnce(async (message) => {
          newer = await staffResume(mail.id);

          return await router.routeInboundToSupportHub(message);
        });

        try {
          const stale = await work({ ...original, dispatchRequestId: older });
          await expect(supportRows(active)).resolves.toEqual({
            messages: 0,
            conversations: 0,
          });
          expect(stale.result).toEqual({ superseded: true });
          wire.route.mockImplementationOnce(router.routeInboundToSupportHub);

          const current = await work({
            ...original,
            dispatchRequestId: requiredFixture(newer),
          });

          expect(current.result).toMatchObject({
            routing: { status: "routed" },
          });
        } finally {
          await clearSupport(active);
        }
      }),
    );

    it(
      "an older saved route cannot reopen a review when another request takes over during route selection",
      tracked(async () => {
        const { mail } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        const older = await staffResume(mail.id);
        let newer: string | undefined;

        const review = {
          kind: "review" as const,
          reason: "no_route" as const,
          candidateInboxIds: [],
        };

        wire.decide.mockImplementationOnce(async () => {
          newer = await staffResume(mail.id);

          return review;
        });

        const pending = async () =>
          (
            await db.query<{ id: string }>(
              "SELECT id FROM public.support_inbound_routing_reviews WHERE tenant_id = $1 AND inbound_email_id = $2 AND status = 'pending'",
              [active, mail.id],
            )
          ).rows;

        const stale = await work({ ...original, dispatchRequestId: older });
        await expect(pending()).resolves.toHaveLength(0);
        expect(stale.result).toEqual({ superseded: true });
        wire.decide.mockResolvedValueOnce(review);

        const current = await work({
          ...original,
          dispatchRequestId: requiredFixture(newer),
        });

        expect(current.result).toMatchObject({
          routing: { status: "review_pending" },
        });
        await expect(pending()).resolves.toHaveLength(1);
      }),
    );

    async function createStaffRetry(
      session: ReturnType<typeof sessionClient>,
      id: string,
      kind: "body" | "attachments" = "body",
    ) {
      const target = {
        p_tenant_id: active,
        p_inbound_email_id: id,
        p_kind: kind,
      };

      const requested = await session.rpc(
        "support_request_inbound_retry",
        target,
      );

      expect(requested.error).toBeNull();
      const answer = readRow(requested.data);
      expect(answer).toMatchObject({
        status: "retry_dispatched",
        reused: false,
      });

      const released = await session.rpc("support_finish_inbound_dispatch", {
        ...target,
        p_request_id: null,
        p_claim_id: answer.claim_id,
        p_error_code: null,
        p_error_message: null,
      });

      expect(released.data).toMatchObject({ claim_released: true });

      return readRowId(answer.request);
    }

    async function requestStaffRetry(
      session: ReturnType<typeof sessionClient>,
      id: string,
      kind: "body" | "attachments" = "body",
    ) {
      const dispatchRequestId = await createStaffRetry(session, id, kind);
      await scan();
      const envelope = requiredFixture(sent().at(-1));
      expect(envelope).toMatchObject({
        dispatchRequestId,
        context: { retryKind: kind },
      });

      return envelope;
    }

    async function staffRetryFor(mailId: string, kind: "attachments" | "body") {
      const session = sessionClient(
        replay.url,
        await humanContext(db, await caller(db, active, "staff")),
      );

      return await requestStaffRetry(session, mailId, kind);
    }

    async function mailWithUndeliveredListing() {
      const { mail, router } = await routable(active);
      await webhook(mail);

      const original = requiredFixture(sent()[0]);

      wire.decide.mockImplementationOnce(async () => {
        const request = await staffRetryFor(mail.id, "attachments");
        await setDispatch(
          requiredFixture(request.dispatchRequestId),
          "dead_letter",
        );

        return { kind: "inbox", inboxId: `inbox-${active}`, source: "fixture" };
      });

      return { mail, router, original };
    }

    it(
      "an attachment retry that never arrives does not suppress delivery",
      tracked(async () => {
        const { router, original } = await mailWithUndeliveredListing();

        try {
          wire.route.mockImplementationOnce(router.routeInboundToSupportHub);
          const delivered = await work(original);
          expect(delivered.result).toMatchObject({
            routing: { status: "routed" },
          });
          await expect(supportRows(active)).resolves.toEqual({
            messages: 1,
            conversations: 1,
          });
        } finally {
          await clearSupport(active);
        }
      }),
    );

    it(
      "an attachment retry that never arrives does not suppress routing failure",
      tracked(async () => {
        const { mail, original } = await mailWithUndeliveredListing();
        wire.route.mockRejectedValueOnce(
          new Error("inbound_route_reply_invalid"),
        );

        const failed = await work(original);
        await notifyFailure(original, failed);

        const result = await db.query(
          "SELECT routing_failure_dispatch_id FROM public.email_inbound_messages WHERE id = $1",
          [mail.id],
        );

        expect(result.rows).toEqual([
          { routing_failure_dispatch_id: original.dispatchRequestId },
        ]);
      }),
    );

    it(
      "a newer body retry cannot strand the attachment listing it overtakes",
      tracked(async () => {
        const mail = await store(active);
        await webhook(mail);
        const attachment = await staffRetryFor(mail.id, "attachments");
        wire.attachments.mockImplementationOnce(async () => {
          await staffRetryFor(mail.id, "body");

          return [];
        });

        const older = await work(attachment);
        expect(older.error).toBeUndefined();
        expect(wire.body).not.toHaveBeenCalled();

        const state = await db.query(
          "SELECT body_retrieval_status AS body, attachment_retrieval_status AS files, parsed_text FROM public.email_inbound_messages WHERE id = $1",
          [mail.id],
        );

        expect(state.rows).toEqual([
          { body: "pending", files: "none", parsed_text: null },
        ]);

        const current = requiredFixture(sent().at(-1));
        expect((await work(current)).result).toMatchObject({
          body: { status: "available" },
        });
        expect(wire.attachments).toHaveBeenCalledOnce();
      }),
    );

    it(
      "a suspended staff body retry releases the prior handoff and resumes exactly once",
      tracked(async () => {
        const mail = await store(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        const retry = await staffRetryFor(mail.id, "body");
        await status(active, "suspended");
        expect((await work(original)).result).toEqual({ superseded: true });
        expect((await work(retry)).result).toEqual({ held: true });
        await expect(link(mail.id)).resolves.toBeNull();
        await status(active, "active");
        await scan();
        await scan();
        expect(sent()).toHaveLength(3);
        const resumed = requiredFixture(sent()[2]);
        expect((await work(retry)).result).toEqual({ superseded: true });
        expect((await work(resumed)).result).toMatchObject({
          body: { status: "available" },
        });
        expect(wire.body).toHaveBeenCalledOnce();
      }),
    );

    it(
      "an attachment listing cannot take ownership of an in-flight body or its delivery",
      tracked(async () => {
        const { mail, router } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        wire.route.mockImplementationOnce(router.routeInboundToSupportHub);
        wire.body.mockImplementationOnce(async () => {
          const listing = await staffRetryFor(mail.id, "attachments");
          const files = await work(listing);
          expect(files.error).toBeUndefined();

          return { text: "From the original", html: null, headers: null };
        });

        try {
          const outcome = await work(original);
          expect(outcome.error).toBeUndefined();
          expect(wire.body).toHaveBeenCalledOnce();
          expect(wire.attachments).toHaveBeenCalledOnce();

          const saved = await db.query(
            "SELECT parsed_text, attachment_retrieval_status FROM public.email_inbound_messages WHERE id = $1",
            [mail.id],
          );

          expect(saved.rows).toEqual([
            {
              parsed_text: "From the original",
              attachment_retrieval_status: "none",
            },
          ]);
          await expect(supportRows(active)).resolves.toEqual({
            messages: 1,
            conversations: 1,
          });
        } finally {
          await clearSupport(active);
        }
      }),
    );

    it.each(["completed", "failed"])(
      "shows a %s attachment retry separately from the unlinked routing failure",
      tracked(async (expected) => {
        const { mail, router } = await routable(active);
        await db.query(
          "UPDATE public.email_inbound_messages SET received_via_connection = true WHERE id = $1",
          [mail.id],
        );
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        wire.route.mockRejectedValueOnce(
          new Error("inbound_route_reply_invalid"),
        );
        await notifyFailure(original, await work(original));
        const listing = await staffRetryFor(mail.id, "attachments");
        const { states } = await staffSummaries(mail.id);
        const deliveryId = requiredFixture(original.dispatchRequestId);
        const listingId = requiredFixture(listing.dispatchRequestId);
        await expect(states()).resolves.toEqual({
          [deliveryId]: ["failed", "inbound_routing_failed"],
          [listingId]: ["processing", null],
        });

        if (expected === "failed") {
          wire.settings.mockResolvedValue({
            ...mailConnection(),
            is_connected: false,
          });
        }

        wire.route.mockImplementation(router.routeInboundToSupportHub);
        const result = await work(listing);
        expect(result.error).toBeUndefined();

        const recorded = await db.query(
          "SELECT outcome FROM private.workflow_mail_outcomes WHERE tenant_id = $1 AND dispatch_id = $2",
          [active, listingId],
        );

        expect(recorded.rows).toEqual([
          {
            outcome:
              expected === "failed"
                ? "attachments_failed"
                : "attachments_retrieved",
          },
        ]);
        await expect(supportRows(active)).resolves.toEqual({
          messages: 0,
          conversations: 0,
        });
        await expect(states()).resolves.toEqual({
          [deliveryId]: ["failed", "inbound_routing_failed"],
          [listingId]: [expected, null],
        });
      }),
    );

    it(
      "only the delivery worker can record the routing failure when a listing is dispatched",
      tracked(async () => {
        const { mail } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        wire.route.mockRejectedValueOnce(
          new Error("inbound_route_reply_invalid"),
        );
        const failed = await work(original);
        const listing = await staffRetryFor(mail.id, "attachments");

        for (const request of [original, listing, original]) {
          await notifyFailure(request, failed);
        }

        const result = await db.query(
          "SELECT metadata->>'dispatchRequestId' AS dispatch FROM public.support_audit_log WHERE tenant_id = $1 AND verb = 'inbound_routing_failed' AND metadata->>'inboundEmailId' = $2",
          [active, mail.id],
        );

        expect(result.rows).toEqual([{ dispatch: original.dispatchRequestId }]);
      }),
    );

    it(
      "a body request handed off before an interrupted resume is linked still has a worker",
      tracked(async () => {
        const mail = await store(active);
        await webhook(mail);
        const first = requiredFixture(sent()[0]);
        await status(active, "suspended");
        expect((await work(first)).result).toEqual({ held: true });
        await status(active, "active");
        await expect(link(mail.id)).resolves.toBeNull();
        await db.query(
          `INSERT INTO public.workflow_dispatch_requests(tenant_id,product_area,workflow_name,subject_type,subject_id,idempotency_key)
           VALUES ($1,'email',$2,'email_inbound_message',$3,$4)`,
          [
            active,
            EMAIL_INBOUND_PROCESS_EVENT,
            mail.id,
            `inbound-email-resume/${mail.id}/1`,
          ],
        );

        const session = sessionClient(
          replay.url,
          await humanContext(db, await caller(db, active, "staff")),
        );

        wire.dispatch.mockClear();

        const inFlight = vi.fn(async () => {
          const retryId = await createStaffRetry(session, mail.id, "body");
          await setDispatch(retryId, "dispatched");

          const retry = await work({
            ...first,
            dispatchRequestId: retryId,
            context: { retryKind: "body" },
          });

          expect(retry.error).toBeUndefined();
        });

        const rpc = client.rpc;

        const intercept = vi
          .spyOn(client, "rpc")
          .mockImplementation(async (name, args) => {
            const result = await rpc(name, args);

            if (name === "acquire_workflow_work_claim") {
              await inFlight();
            }

            return result;
          });

        try {
          await webhook(mail);
          expect(inFlight).toHaveBeenCalledOnce();
        } finally {
          intercept.mockRestore();
        }

        for (const event of sent()) {
          await work(event);
        }

        await scan();

        const state = await db.query(
          "SELECT body_retrieval_status AS body, parsed_text FROM public.email_inbound_messages WHERE id = $1",
          [mail.id],
        );

        expect(state.rows).toEqual([
          { body: "available", parsed_text: "Hello" },
        ]);
        expect(wire.body).toHaveBeenCalledOnce();
      }),
    );

    async function pendingReviewFor(
      original: WorkflowDispatchInput["envelope"],
    ) {
      wire.decide.mockResolvedValueOnce({
        kind: "review",
        reason: "no_route",
        candidateInboxIds: [],
      });
      expect((await work(original)).result).toMatchObject({
        routing: { status: "review_pending" },
      });
    }

    async function routingReceipts(inboundId: string) {
      const result = await db.query<{ metadata: unknown }>(
        `SELECT a.metadata
           FROM public.support_audit_log AS a
          WHERE a.tenant_id = $1 AND a.conversation_id IS NULL
            AND a.verb = 'inbound_routing_settled'
            AND a.metadata->>'inboundEmailId' = $2`,
        [active, inboundId],
      );

      return result.rows;
    }

    it(
      "records one delivery owner before the bridge reply even with a newer unsent listing",
      tracked(async () => {
        const { mail, router } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        const { session, states } = await staffSummaries(mail.id);

        try {
          await failRouting(original);
          await recordInboundProcessingFailure(
            dispatchClient(client),
            {
              tenantId: active,
              inboundEmailRowId: mail.id,
              dispatchRequestId: original.dispatchRequestId,
            },
            "inbound_routing_failed",
          );

          const listing = await createStaffRetry(
            session,
            mail.id,
            "attachments",
          );

          expect(listing).not.toBe(original.dispatchRequestId);
          await expect(routingReceipts(mail.id)).resolves.toEqual([]);

          wire.route.mockImplementationOnce(async (message) => {
            await router.routeInboundToSupportHub(message);
            await router.routeInboundToSupportHub(message);
            throw new Error("inbound_route_reply_invalid");
          });
          expect((await work(original)).error).toMatchObject({
            message: "inbound_routing_failed",
          });

          const deliveries = await db.query<{ id: string }>(
            "SELECT id FROM public.support_messages WHERE tenant_id = $1 AND inbound_email_id = $2",
            [active, mail.id],
          );

          expect(deliveries.rows).toHaveLength(1);

          const bridge = async () =>
            (
              await db.query<{ support_message_id: string | null }>(
                "SELECT support_message_id FROM public.email_inbound_messages WHERE tenant_id = $1 AND id = $2",
                [active, mail.id],
              )
            ).rows;

          await expect(bridge()).resolves.toEqual([
            { support_message_id: null },
          ]);

          const receipt = {
            inboundEmailId: mail.id,
            dispatchRequestId: original.dispatchRequestId,
            outcome: "completed",
            supportMessageId: readRowId(deliveries.rows[0]),
          };

          await expect(routingReceipts(mail.id)).resolves.toEqual([
            { metadata: receipt },
          ]);
          await work(original);
          await expect(bridge()).resolves.toEqual([
            { support_message_id: receipt.supportMessageId },
          ]);
          await expect(routingReceipts(mail.id)).resolves.toEqual([
            { metadata: receipt },
          ]);
          await expect(states()).resolves.toMatchObject({
            [requiredFixture(original.dispatchRequestId)]: ["completed", null],
          });
        } finally {
          await clearSupport(active);
        }
      }),
    );

    it(
      "records one review owner across duplicate handoffs even with a newer unsent listing",
      tracked(async () => {
        const { mail } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        const { session, states } = await staffSummaries(mail.id);
        const owner = requiredFixture(original.dispatchRequestId);

        await failRouting(original);
        await recordInboundProcessingFailure(
          dispatchClient(client),
          {
            tenantId: active,
            inboundEmailRowId: mail.id,
            dispatchRequestId: owner,
          },
          "inbound_routing_failed",
        );
        await expect(states()).resolves.toMatchObject({
          [owner]: ["failed", "inbound_routing_failed"],
        });
        await createStaffRetry(session, mail.id, "attachments");
        await pendingReviewFor(original);
        await pendingReviewFor(original);

        const reviews = await db.query<{ id: string }>(
          "SELECT id FROM public.support_inbound_routing_reviews WHERE tenant_id = $1 AND inbound_email_id = $2 AND status = 'pending'",
          [active, mail.id],
        );

        expect(reviews.rows).toHaveLength(1);
        await expect(routingReceipts(mail.id)).resolves.toEqual([
          {
            metadata: {
              inboundEmailId: mail.id,
              dispatchRequestId: original.dispatchRequestId,
              outcome: "action_required",
              routingReviewId: readRowId(reviews.rows[0]),
            },
          },
        ]);
        await expect(states()).resolves.toMatchObject({
          [owner]: ["action_required", null],
        });
      }),
    );

    it.each([
      ["before any review", false, []],
      ["with a pending review", true, [{ status: "resolved" }]],
    ] as const)(
      "a concurrent route save cannot be followed by a stale pending review %s",
      tracked(async (_stage, pending, expectedReviews) => {
        const { mail } = await routable(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);

        await (pending
          ? pendingReviewFor(original)
          : setDispatch(
              requiredFixture(original.dispatchRequestId),
              "dead_letter",
            ));

        const { staff } = await staffSummaries(mail.id);
        const context = await humanContext(db, staff);
        await db.query(
          "INSERT INTO public.support_agents(tenant_id,id,user_id,name,email) VALUES($1,$2,$3,'Agent',$4)",
          [
            active,
            `agent-${staff.user}`,
            staff.user,
            `${staff.user}@example.org`,
          ],
        );

        try {
          await db.query("BEGIN");
          await asHumanInTx(
            db,
            context,
            "SELECT public.support_save_inbound_route_and_resume(p_tenant_id => $1, p_inbound_email_id => $2, p_inbox_id => $3, p_scope => 'recipient', p_match_value => $4)",
            [active, mail.id, `inbox-${active}`, mail.recipient],
          );

          const late = client.rpc("inbound_email_review_dispatch", {
            p_expected_tenant_id: active,
            p_inbound_email_id: mail.id,
            p_dispatch_request_id: original.dispatchRequestId,
            p_reason: "no_route",
            p_candidate_inbox_ids: [],
          });

          await vi.waitFor(
            async () => {
              const waiting = await db.query(
                "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_catalog.pg_blocking_pids(pid))) AS blocked",
              );

              expect(waiting.rows).toEqual([{ blocked: true }]);
            },
            { timeout: 10_000 },
          );
          await db.query("COMMIT");
          await expect(late).resolves.toMatchObject({
            data: { outcome: "superseded" },
            error: null,
          });

          const reviews = await db.query(
            "SELECT status FROM public.support_inbound_routing_reviews WHERE inbound_email_id = $1",
            [mail.id],
          );

          expect(reviews.rows).toEqual(expectedReviews);
        } finally {
          await db.query("ROLLBACK");
          await clearSupport(active);
          await db.query(
            "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
            [active],
          );
        }
      }),
    );

    it(
      "a paused resume cannot reclaim a link released by a later suspended retry",
      tracked(async () => {
        await store(active);
        const mail = await store(active);
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        await status(active, "suspended");
        expect((await work(original)).result).toEqual({ held: true });
        await status(active, "active");

        const interrupted = await db.query<{
          id: string;
          next_attempt_at: Date;
        }>(
          `INSERT INTO public.workflow_dispatch_requests (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
           VALUES ($1, 'email', $2, 'email_inbound_message', $3, $4) RETURNING id, next_attempt_at`,
          [
            active,
            EMAIL_INBOUND_PROCESS_EVENT,
            mail.id,
            `inbound-email-resume/${mail.id}/1`,
          ],
        );

        const old = requiredFixture(interrupted.rows[0]);

        const session = sessionClient(
          replay.url,
          await humanContext(db, await caller(db, active, "staff")),
        );

        const retryId = await createStaffRetry(session, mail.id, "body");
        await setDispatch(retryId, "dispatched");
        await status(active, "suspended");

        const stopped = await work({
          ...original,
          dispatchRequestId: retryId,
          context: { retryKind: "body" },
        });

        expect(stopped.result).toEqual({ held: true });
        await expect(link(mail.id)).resolves.toBeNull();
        await status(active, "active");

        wire.dispatch.mockClear();
        await scan(1, old.next_attempt_at);
        await scan();
        const resumed = sent().filter((event) => event.subject.id === mail.id);

        for (const event of resumed) {
          await work(event);
        }

        const state = await db.query(
          "SELECT body_retrieval_status AS body FROM public.email_inbound_messages WHERE id = $1",
          [mail.id],
        );

        expect(state.rows).toEqual([{ body: "available" }]);
        expect(resumed).toHaveLength(1);
        expect(resumed[0]?.dispatchRequestId).not.toBe(old.id);
        expect(wire.body).toHaveBeenCalledOnce();
      }),
    );

    async function routingAgent(id: string) {
      const { staff, session } = await staffSummaries(id);
      await db.query(
        "INSERT INTO public.support_agents(tenant_id,id,user_id,name,email) VALUES($1,$2,$3,'Agent',$4)",
        [
          active,
          `agent-${staff.user}`,
          staff.user,
          `${staff.user}@example.org`,
        ],
      );

      return { session, context: await humanContext(db, staff) };
    }

    function matchedResume(requests: unknown) {
      if (!Array.isArray(requests) || requests.length !== 1) {
        throw new Error("Expected exactly one resumed review");
      }

      return readRow(requests[0]);
    }

    async function expectRouteStatus(
      saved: Promise<unknown>,
      expectedStatus: "conflict" | "saved",
    ) {
      await expect(saved).resolves.toMatchObject({ status: expectedStatus });
    }

    async function waitingMail() {
      const other = await store(active);
      await db.query(
        "UPDATE public.email_inbound_messages SET body_retrieval_status = 'failed', body_retrieval_error = 'outage' WHERE id = $1",
        [other.id],
      );

      return other;
    }

    async function adminRouteChange(
      route: unknown,
      inbox: string | null,
      enabled: boolean | null = null,
    ) {
      const admin = await humanContext(db, await caller(db, active, "admin"));
      await asHumanCommitted(
        db,
        admin,
        "SELECT public.support_update_inbound_route($1, $2, $3, $4)",
        [active, readText(route), inbox, enabled],
      );
    }

    async function detachInboxAddress() {
      await db.query(
        "UPDATE public.support_inboxes SET inbound_address = $3 WHERE tenant_id = $1 AND id = $2",
        [active, `inbox-${active}`, `direct@${active}.example`],
      );
    }

    async function sharedRoute() {
      const { mail, router } = await routable(active);
      await detachInboxAddress();
      const { session, context } = await routingAgent(mail.id);
      const first = `inbox-${active}`;
      const second = `second-${active}`;
      await db.query(
        "INSERT INTO public.support_inboxes(tenant_id,id,name,inbound_address,from_address,from_name) VALUES($1,$2,'Second',$3,$4,'Team') ON CONFLICT DO NOTHING",
        [active, second, `second@${active}.example`, `other@${active}.example`],
      );

      const save = async (
        inbox: string,
        messageId = mail.id,
        scope: "recipient" | "domain_default" = "recipient",
      ) => {
        const saved = await session.rpc(
          "support_save_inbound_route_and_resume",
          {
            p_tenant_id: active,
            p_inbound_email_id: messageId,
            p_inbox_id: inbox,
            p_scope: scope,
            p_match_value:
              scope === "recipient" ? mail.recipient : `${active}.example`,
            p_domain_default_confirmed: scope === "domain_default",
          },
        );

        expect(saved.error).toBeNull();

        return readRow(saved.data);
      };

      return { mail, router, first, second, save, context };
    }

    const waitingBehind = async (waiting: number) => {
      await vi.waitFor(
        async () => {
          const blocked = await db.query(
            `WITH RECURSIVE blocked(pid) AS (
               SELECT pg_backend_pid()
               UNION
               SELECT l.pid FROM pg_catalog.pg_locks AS l
               JOIN blocked b ON b.pid = ANY(pg_catalog.pg_blocking_pids(l.pid))
               WHERE NOT l.granted
             )
             SELECT count(*)::int AS waiting FROM blocked WHERE pid <> pg_backend_pid()`,
          );

          expect(blocked.rows).toEqual([{ waiting }]);
        },
        { timeout: 10_000 },
      );
    };

    const deliveredInboxes = async () =>
      (
        await db.query<{ inbox_id: string }>(
          "SELECT inbox_id FROM public.support_conversations WHERE tenant_id = $1",
          [active],
        )
      ).rows;

    async function domainDefaultDelivery(path: "new" | "re-enabled") {
      const { mail, router, first, second, save, context } =
        await sharedRoute();

      await db.query(
        "UPDATE public.support_inboxes SET inbound_address = $3 WHERE tenant_id = $1 AND id = $2",
        [active, first, `direct@${active}.example`],
      );
      await webhook(mail);
      await pendingReviewFor(requiredFixture(sent()[0]));
      const original = await save(first, mail.id, "domain_default");
      await scan();

      const delivery = requiredFixture(
        sent().find(
          (event) =>
            event.dispatchRequestId === readRowId(original.primary_request),
        ),
      );

      const other = await waitingMail();

      const disabled = await db.query(
        "INSERT INTO public.support_inbound_routes(tenant_id, scope, match_value, inbox_id, is_active, disabled_at) VALUES ($1, 'recipient', $2, $3, false, now()) RETURNING id",
        [active, mail.recipient, second],
      );

      const admin = await humanContext(db, await caller(db, active, "admin"));

      const change = (on: Client) =>
        path === "new"
          ? asHumanInTx(
              on,
              context,
              "SELECT public.support_save_inbound_route_and_resume($1, $2, $3, 'recipient', $4)",
              [active, other.id, second, mail.recipient],
            )
          : asHumanInTx(
              on,
              admin,
              "SELECT public.support_update_inbound_route($1, $2, NULL, true)",
              [active, readRowId(disabled.rows[0])],
            );

      const restore = async () => {
        await clearSupport(active);
        await db.query(
          "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
          [active],
        );
        await db.query(
          "UPDATE public.support_inboxes SET inbound_address = $3 WHERE tenant_id = $1 AND id = $2",
          [active, first, mail.recipient],
        );
      };

      wire.route.mockImplementation(router.routeInboundToSupportHub);
      wire.decide.mockResolvedValueOnce({
        kind: "inbox",
        inboxId: first,
        source: "domain_default",
      });

      return { first, second, delivery, change, restore };
    }

    async function withdrawMessageAudit(emailId: string) {
      const removed = await db.query(
        `DELETE FROM public.support_audit_log
          WHERE tenant_id = $1 AND metadata->>'inboundEmailId' = $2
          RETURNING verb`,
        [active, emailId],
      );

      expect(removed.rows).toContainEqual({ verb: "inbound_route_saved" });
    }

    it.each([
      "direct",
      "shared recipient",
      "return after an administrator redirect",
      "shared recipient after a redirect",
      "return after another message used the route",
      "return after handover removes the other message’s audit",
      "return after two other saves",
    ])(
      "changing the destination while a delivery is in flight supersedes the old inbox (%s)",
      tracked(async (path) => {
        const { mail, router, first, second, save } = await sharedRoute();

        try {
          await webhook(mail);
          await pendingReviewFor(requiredFixture(sent()[0]));
          const returning = path.startsWith("return after");
          const original = await save(returning ? second : first);
          await scan();

          const other =
            path === "direct" ||
            path === "return after an administrator redirect"
              ? null
              : await waitingMail();

          if (returning) {
            await adminRouteChange(original.route_id, first);

            if (other) {
              await expectRouteStatus(save(first, other.id), "saved");

              if (
                path ===
                "return after handover removes the other message’s audit"
              ) {
                await withdrawMessageAudit(other.id);
              }
            }
          } else if (path === "shared recipient after a redirect") {
            await adminRouteChange(original.route_id, second);
            await adminRouteChange(original.route_id, first);
          }

          const old = requiredFixture(
            sent().find(
              (event) =>
                event.dispatchRequestId === readRowId(original.primary_request),
            ),
          );

          wire.decide.mockImplementationOnce(async () => {
            await expect(save(second)).resolves.toMatchObject({
              status: "conflict",
              primary_request: null,
            });
            await adminRouteChange(original.route_id, second);

            if (
              other &&
              path !== "return after another message used the route"
            ) {
              const waiting = returning ? await waitingMail() : other;
              await expectRouteStatus(save(second, waiting.id), "saved");
            }

            const corrected = await save(second);
            expect(readRow(corrected.primary_request).idempotency_key).toMatch(
              /\/save-[a-f0-9-]+$/,
            );

            return { kind: "inbox", inboxId: first, source: "saved_route" };
          });
          wire.route.mockImplementation(router.routeInboundToSupportHub);
          expect((await work(old)).result).toEqual({ superseded: true });
          await expect(supportRows(active)).resolves.toEqual({
            messages: 0,
            conversations: 0,
          });

          const repeated = await save(second);
          expect(repeated.route_id).toBe(original.route_id);
          expect(readRowId(repeated.primary_request)).not.toBe(
            old.dispatchRequestId,
          );
          wire.dispatch.mockClear();
          await scan();

          const pending = sent().filter(
            (event) => event.subject.id === mail.id,
          );

          expect(pending).toHaveLength(1);
          const current = requiredFixture(pending[0]);
          expect(current.dispatchRequestId).toBe(
            readRowId(repeated.primary_request),
          );
          wire.decide.mockResolvedValueOnce({
            kind: "inbox",
            inboxId: second,
            source: "saved_route",
          });
          expect((await work(current)).result).toMatchObject({
            routing: { status: "routed" },
          });

          const rows = await db.query(
            "SELECT inbox_id FROM public.support_conversations WHERE tenant_id = $1",
            [active],
          );

          expect(rows.rows).toEqual([{ inbox_id: second }]);
        } finally {
          await clearSupport(active);
          await db.query(
            "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
            [active],
          );
        }
      }),
    );

    it.each([
      ["recipient", "recipient"],
      ["domain_default", "recipient"],
      ["domain_default", "domain_default"],
    ] as const)(
      "rechecks a shared %s redirected by a %s save on another email and ignores an invalid CC",
      tracked(async (scope, redirect) => {
        const { mail, router, first, second, save } = await sharedRoute();

        try {
          await db.query(
            "UPDATE public.support_inboxes SET inbound_address = $3 WHERE tenant_id = $1 AND id = $2",
            [active, first, `direct@${active}.example`],
          );
          await webhook(mail);
          await pendingReviewFor(requiredFixture(sent()[0]));
          const ignored = `ｘ@${active}.example`;

          await db.query(
            "UPDATE public.email_inbound_messages SET cc_recipients = ARRAY[$2]::text[] WHERE id = $1",
            [mail.id, ignored],
          );
          await db.query(
            "INSERT INTO public.support_inbound_routes(tenant_id, scope, match_value, inbox_id, is_active) VALUES ($1, 'recipient', $2, $3, true)",
            [active, ignored, first],
          );

          const original = await save(first, mail.id, scope);
          await scan();

          const delivery = requiredFixture(
            sent().find(
              (event) =>
                event.dispatchRequestId === readRowId(original.primary_request),
            ),
          );

          const other = await waitingMail();

          wire.decide.mockImplementationOnce(async () => {
            if (scope === redirect) {
              await expectRouteStatus(
                save(second, other.id, redirect),
                "conflict",
              );
              await adminRouteChange(original.route_id, second);
            }

            await expectRouteStatus(save(second, other.id, redirect), "saved");

            return {
              kind: "inbox",
              inboxId: first,
              source: scope === "recipient" ? "saved_route" : "domain_default",
            };
          });
          wire.route.mockImplementation(router.routeInboundToSupportHub);
          expect((await work(delivery)).error).toMatchObject({
            message: "inbound_routing_failed",
          });
          expect(transportFailures.splice(0)).toMatchObject([
            { code: "40001", message: "inbound_saved_route_changed" },
          ]);
          await expect(supportRows(active)).resolves.toEqual({
            messages: 0,
            conversations: 0,
          });

          wire.decide.mockResolvedValueOnce({
            kind: "inbox",
            inboxId: second,
            source: redirect === "recipient" ? "saved_route" : "domain_default",
          });
          expect((await work(delivery)).result).toMatchObject({
            routing: { status: "routed" },
          });

          const delivered = await db.query(
            "SELECT inbox_id FROM public.support_conversations WHERE tenant_id = $1",
            [active],
          );

          expect(delivered.rows).toEqual([{ inbox_id: second }]);
        } finally {
          await clearSupport(active);
          await db.query(
            "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
            [active],
          );
          await db.query(
            "UPDATE public.support_inboxes SET inbound_address = $3 WHERE tenant_id = $1 AND id = $2",
            [active, first, mail.recipient],
          );
        }
      }),
    );

    it.each(["new", "re-enabled"] as const)(
      "a %s recipient route waits for a delivery that has already checked the routes",
      tracked(async (path) => {
        const { first, delivery, change, restore } =
          await domainDefaultDelivery(path);

        const editor = new Client({ connectionString: replay.url });
        await editor.connect();
        await db.query("BEGIN");
        await db.query("LOCK TABLE public.support_messages IN SHARE MODE");
        const delivering = work(delivery);
        let changing: Promise<unknown> = Promise.resolve();

        try {
          await waitingBehind(1);
          await editor.query("BEGIN");
          changing = change(editor);
          await waitingBehind(2);
          await db.query("COMMIT");
          expect((await delivering).result).toMatchObject({
            routing: { status: "routed" },
          });
          await changing;
          await editor.query("COMMIT");
          await expect(deliveredInboxes()).resolves.toEqual([
            { inbox_id: first },
          ]);
        } finally {
          await db.query("ROLLBACK");
          await Promise.allSettled([delivering, changing]);
          await editor.end();
          await restore();
        }
      }),
    );

    it.each(["new", "re-enabled"] as const)(
      "a delivery waits for a %s recipient route and then reaches its inbox",
      tracked(async (path) => {
        const { second, delivery, change, restore } =
          await domainDefaultDelivery(path);

        await db.query("BEGIN");
        await change(db);
        const delivering = work(delivery);

        try {
          await waitingBehind(1);
          await db.query("COMMIT");
          expect((await delivering).error).toMatchObject({
            message: "inbound_routing_failed",
          });
          expect(transportFailures.splice(0)).toMatchObject([
            { code: "40001", message: "inbound_saved_route_changed" },
          ]);
          await expect(supportRows(active)).resolves.toEqual({
            messages: 0,
            conversations: 0,
          });

          wire.decide.mockResolvedValueOnce({
            kind: "inbox",
            inboxId: second,
            source: "saved_route",
          });
          expect((await work(delivery)).result).toMatchObject({
            routing: { status: "routed" },
          });
          await expect(deliveredInboxes()).resolves.toEqual([
            { inbox_id: second },
          ]);
        } finally {
          await db.query("ROLLBACK");
          await Promise.allSettled([delivering]);
          await restore();
        }
      }),
    );

    it(
      "the same inbox keeps a stopped dispatch after an administrator moves the route away and back",
      tracked(async () => {
        const { mail, first, second, save } = await sharedRoute();
        const other = await waitingMail();

        try {
          await webhook(mail);
          await pendingReviewFor(requiredFixture(sent()[0]));

          const original = await save(first);
          const stopped = readRowId(original.primary_request);

          await setDispatch(stopped, "dead_letter");
          await adminRouteChange(original.route_id, second);
          await expectRouteStatus(save(second, other.id), "saved");
          await adminRouteChange(original.route_id, first);

          const repeated = await save(first);

          expect(readRowId(repeated.primary_request)).toBe(stopped);
          await expect(dispatchStatus(stopped)).resolves.toBe("dead_letter");
        } finally {
          await clearSupport(active);
          await db.query(
            "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
            [active],
          );
        }
      }),
    );

    it.each(["requested", "dead_letter"])(
      "the same inbox reuses a legacy %s dispatch without a destination record",
      tracked(async (state) => {
        const { mail, first, save } = await sharedRoute();

        try {
          await webhook(mail);
          await pendingReviewFor(requiredFixture(sent()[0]));

          const request = readRowId((await save(first)).primary_request);

          const receipt = await db.query(
            `DELETE FROM public.support_audit_log
              WHERE tenant_id = $1 AND id = $2 AND verb = 'inbound_route_resume_queued'
              RETURNING metadata->>'savedInboxId' AS inbox`,
            [active, request],
          );

          expect(receipt.rows).toEqual([{ inbox: `inbox-${active}` }]);

          if (state === "dead_letter") {
            await setDispatch(request, state);
          }

          const before = await dispatchStatus(request);

          const repeated = await save(first);

          expect(readRowId(repeated.primary_request)).toBe(request);
          await expect(dispatchStatus(request)).resolves.toBe(before);
        } finally {
          await clearSupport(active);
          await db.query(
            "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
            [active],
          );
        }
      }),
    );

    it(
      "simultaneous route saves for two matching reviews finish with one dispatch per message",
      tracked(async () => {
        const { mail } = await routable(active);
        const other = await store(active);
        const { session: left } = await routingAgent(mail.id);
        const { session: right } = await routingAgent(other.id);

        for (const item of [mail, other]) {
          await webhook(item);
          await pendingReviewFor(requiredFixture(sent().at(-1)));
        }

        const save = (session: typeof left, id: string) =>
          session.rpc("support_save_inbound_route_and_resume", {
            p_tenant_id: active,
            p_inbound_email_id: id,
            p_inbox_id: `inbox-${active}`,
            p_scope: "recipient",
            p_match_value: mail.recipient,
          });

        await db.query("BEGIN");
        await db.query(
          "LOCK TABLE public.support_inbound_routes IN SHARE MODE",
        );
        const saves = Promise.all([save(left, mail.id), save(right, other.id)]);

        try {
          await waitingBehind(2);
          await db.query("COMMIT");
          const results = await saves;
          expect(results.map((result) => result.error)).toEqual([null, null]);

          const keys = await db.query(
            `SELECT subject_id FROM public.workflow_dispatch_requests
              WHERE tenant_id = $1 AND idempotency_key LIKE 'inbound-email-route-resume/%'
              ORDER BY subject_id`,
            [active],
          );

          expect(keys.rows).toEqual(
            [mail.id, other.id].sort().map((id) => ({ subject_id: id })),
          );
        } finally {
          await db.query("ROLLBACK");
          await saves;
          await clearSupport(active);
          await db.query(
            "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
            [active],
          );
        }
      }),
    );

    it.each(["primary", "matched"])(
      "a corrected route resumes a newly pending %s review exactly once",
      tracked(async (target) => {
        const { mail, router } = await routable(active);
        await detachInboxAddress();
        const { session } = await routingAgent(mail.id);
        const other = await waitingMail();
        const second = `second-${active}`;
        await db.query(
          "INSERT INTO public.support_inboxes(tenant_id,id,name,inbound_address,from_address,from_name) VALUES($1,$2,'Second',$3,$4,'Team') ON CONFLICT DO NOTHING",
          [
            active,
            second,
            `second@${active}.example`,
            `other@${active}.example`,
          ],
        );

        const save = async (id: string, scope: string, inbox: string) => {
          const saved = await session.rpc(
            "support_save_inbound_route_and_resume",
            {
              p_tenant_id: active,
              p_inbound_email_id: id,
              p_inbox_id: inbox,
              p_scope: scope,
              p_match_value: mail.recipient,
            },
          );

          expect(saved.error).toBeNull();

          return readRow(saved.data);
        };

        try {
          await webhook(mail);
          await pendingReviewFor(requiredFixture(sent()[0]));
          const original = await save(mail.id, "recipient", `inbox-${active}`);
          await scan();
          await expectRouteStatus(save(mail.id, "alias", second), "conflict");
          await adminRouteChange(original.route_id, null, false);

          const originalEvent = requiredFixture(
            sent().find(
              (event) =>
                event.dispatchRequestId === readRowId(original.primary_request),
            ),
          );

          await pendingReviewFor(originalEvent);
          const primary = target === "primary" ? mail.id : other.id;
          await adminRouteChange(original.route_id, second, true);
          const corrected = await save(primary, "recipient", second);

          const next =
            target === "primary"
              ? corrected.primary_request
              : matchedResume(corrected.resumed_requests);

          expect(corrected.route_id).toBe(original.route_id);
          expect(readRowId(next)).not.toBe(readRowId(original.primary_request));
          expect(readRow(next).idempotency_key).toMatch(/\/review-[a-f0-9-]+$/);
          const repeat = await save(mail.id, "recipient", second);
          expect(readRowId(repeat.primary_request)).toBe(readRowId(next));
          wire.dispatch.mockClear();
          await scan();
          await scan();

          const deliveries = sent().filter(
            (event) => event.subject.id === mail.id,
          );

          expect(deliveries).toHaveLength(1);
          const delivery = requiredFixture(deliveries[0]);
          expect(delivery.dispatchRequestId).toBe(readRowId(next));

          const evidence = await db.query(
            `SELECT tenant_guard.inbound_route_resume_key_matches(
                     tenant_id, subject_id, context->>'resumedByRouteId', idempotency_key
                   ) AS matched,
                   tenant_guard.inbound_route_resume_key_matches(
                     $2, subject_id, context->>'resumedByRouteId', idempotency_key
                   ) AS other_tenant,
                   tenant_guard.inbound_route_resume_key_matches(
                     tenant_id, $3, context->>'resumedByRouteId', idempotency_key
                   ) AS other_message,
                   tenant_guard.inbound_route_resume_key_matches(
                     tenant_id, subject_id, $4, idempotency_key
                   ) AS other_route,
                   tenant_guard.inbound_route_resume_key_matches(
                     tenant_id, subject_id, context->>'resumedByRouteId',
                     split_part(idempotency_key, '/review-', 1) || '/review-' || $5
                   ) AS other_review
              FROM public.workflow_dispatch_requests WHERE id = $1`,
            [readRowId(next), held, other.id, randomUUID(), randomUUID()],
          );

          expect(evidence.rows).toEqual([
            {
              matched: true,
              other_tenant: false,
              other_message: false,
              other_route: false,
              other_review: false,
            },
          ]);

          wire.decide.mockResolvedValueOnce({
            kind: "inbox",
            inboxId: second,
            source: "saved_route",
          });
          wire.route.mockImplementationOnce(router.routeInboundToSupportHub);
          expect((await work(delivery)).result).toMatchObject({
            routing: { status: "routed" },
          });
          await expect(supportRows(active)).resolves.toEqual({
            messages: 1,
            conversations: 1,
          });
        } finally {
          await clearSupport(active);
          await db.query(
            "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
            [active],
          );
        }
      }),
    );

    it(
      "a route batch started before a matched delivery still resumes its review",
      tracked(async () => {
        const { mail } = await routable(active);
        const primary = await waitingMail();
        const { context } = await routingAgent(primary.id);

        try {
          await db.query("BEGIN");
          await webhook(mail);
          await pendingReviewFor(requiredFixture(sent()[0]));

          const result = await asHumanInTx(
            db,
            context,
            "SELECT public.support_save_inbound_route_and_resume(p_tenant_id => $1, p_inbound_email_id => $2, p_inbox_id => $3, p_scope => 'recipient', p_match_value => $4) AS saved",
            [active, primary.id, `inbox-${active}`, mail.recipient],
          );

          await db.query("COMMIT");
          const saved = readRow(readRow(result.rows[0]).saved);
          expect(saved.resumed_pending_reviews).toBe(1);
          wire.dispatch.mockClear();
          await scan();

          const event = requiredFixture(
            sent().find((entry) => entry.subject.id === mail.id),
          );

          expect(event.dispatchRequestId).toBe(
            readRowId(matchedResume(saved.resumed_requests)),
          );
          await pendingReviewFor(event);
        } finally {
          await db.query("ROLLBACK");
          await clearSupport(active);
          await db.query(
            "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
            [active],
          );
        }
      }),
    );

    async function failBody(envelope: WorkflowDispatchInput["envelope"]) {
      wire.body.mockResolvedValueOnce({ text: "", html: null, headers: null });
      const run = await work(envelope);
      expect(run.error).toMatchObject({
        message: "inbound_body_retrieval_failed: provider returned empty body",
      });
      await notifyFailure(envelope, run);

      return run;
    }

    async function failedStaffRetry() {
      const mail = await store(active);
      await webhook(mail);
      const original = requiredFixture(sent()[0]);

      const session = sessionClient(
        replay.url,
        await humanContext(db, await caller(db, active, "staff")),
      );

      const body = async () =>
        readRow(
          (
            await db.query(
              `SELECT body_retrieval_status AS status, body_retrieval_attempts AS attempts,
                  body_retrieval_error AS error, parsed_text AS text
             FROM public.email_inbound_messages WHERE id = $1`,
              [mail.id],
            )
          ).rows[0],
        );

      await failBody(original);
      const older = await requestStaffRetry(session, mail.id);
      const exhausted = await failBody(older);
      await expect(body()).resolves.toMatchObject({
        status: "failed",
        attempts: 2,
      });

      return { body, session, mail, older, original, exhausted };
    }

    it(
      "a body retry that exhausts before reaching the provider can be requested again without inventing attempts",
      tracked(async () => {
        const mail = await store(active);
        await webhook(mail);
        const { session } = await staffSummaries(mail.id);

        const unconfigured = createInboundEmailProcessing({
          readSystemKey: () => undefined,
        });

        const failBeforeProvider = async (
          event: WorkflowDispatchInput["envelope"],
        ) => {
          const run = await new InngestTestEngine({
            function: unconfigured,
          }).execute({
            events: [{ name: EMAIL_INBOUND_PROCESS_EVENT, data: event }],
          });

          expect(run.error).toMatchObject({
            message: "inbound_email_provider_unconfigured",
          });
          await notifyFailure(event, run);

          const stored = await db.query(
            "SELECT body_retrieval_status, body_retrieval_attempts FROM public.email_inbound_messages WHERE id = $1",
            [mail.id],
          );

          expect(stored.rows).toEqual([
            { body_retrieval_status: "failed", body_retrieval_attempts: 0 },
          ]);
        };

        await failBeforeProvider(requiredFixture(sent()[0]));
        const first = await requestStaffRetry(session, mail.id);
        await failBeforeProvider(first);
        await scan();
        expect(sent()).toHaveLength(2);
        expect(provider()).toBe(0);

        const next = await requestStaffRetry(session, mail.id);
        expect(next.dispatchRequestId).not.toBe(first.dispatchRequestId);
        expect(sent()).toHaveLength(3);
        expect((await work(next)).result).toMatchObject({
          body: { status: "available", attempts: 1 },
        });
        expect(wire.body).toHaveBeenCalledOnce();
      }),
    );

    it(
      "a second body request after handoff cannot claim another key while the retry is still pending",
      tracked(async () => {
        const mail = await store(active);
        await webhook(mail);
        const { session } = await staffSummaries(mail.id);
        const first = requiredFixture(sent()[0]);
        await failBody(first);
        const retry = await requestStaffRetry(session, mail.id);
        wire.body.mockResolvedValueOnce({
          text: "",
          html: null,
          headers: null,
        });
        const attempt = await work(retry);
        expect(attempt.error).toMatchObject({
          message:
            "inbound_body_retrieval_failed: provider returned empty body",
        });

        const row = await db.query(
          "SELECT body_retrieval_status, body_retrieval_attempts FROM public.email_inbound_messages WHERE id = $1",
          [mail.id],
        );

        expect(row.rows).toEqual([
          { body_retrieval_status: "pending", body_retrieval_attempts: 2 },
        ]);

        const again = await session.rpc("support_request_inbound_retry", {
          p_tenant_id: active,
          p_inbound_email_id: mail.id,
          p_kind: "body",
        });

        expect(again).toEqual({
          data: { status: "active_retry_in_progress" },
          error: null,
        });
        await expect(ledger(mail.id)).resolves.toHaveLength(2);
      }),
    );

    it(
      "only a live staff member can consume the exact failed body dispatch once",
      tracked(async () => {
        const { session, mail, original, older } = await failedStaffRetry();

        const request = (
          who: ReturnType<typeof sessionClient>,
          failed: string | undefined,
        ) =>
          who.rpc("support_retry_inbound_body", {
            p_tenant_id: active,
            p_inbound_email_id: mail.id,
            p_expected_dispatch_id: failed,
          });

        for (const actor of [
          await caller(db, held, "admin"),
          await caller(db, active, "donor"),
        ]) {
          const outsider = sessionClient(
            replay.url,
            await humanContext(db, actor),
          );

          await expect(
            request(outsider, older.dispatchRequestId),
          ).resolves.toMatchObject({ error: { code: "42501" } });
        }

        await expect(
          request(session, original.dispatchRequestId),
        ).resolves.toEqual({
          data: { status: "not_needed" },
          error: null,
        });
        await expect(ledger(mail.id)).resolves.toHaveLength(2);

        const tabs = await Promise.all([
          request(session, older.dispatchRequestId),
          request(session, older.dispatchRequestId),
        ]);

        const results = tabs.map(({ data }) => readText(readRow(data).status));

        expect(results.sort()).toEqual([
          "active_retry_in_progress",
          "retry_dispatched",
        ]);

        const winner = readRow(
          tabs.find(({ data }) => readRow(data).status === "retry_dispatched")
            ?.data,
        );

        const release = await session.rpc("support_finish_inbound_dispatch", {
          p_tenant_id: active,
          p_inbound_email_id: mail.id,
          p_kind: "body",
          p_claim_id: winner.claim_id,
          p_request_id: null,
          p_error_code: null,
          p_error_message: null,
        });

        expect(release.data).toMatchObject({ claim_released: true });
        await scan();
        const latest = requiredFixture(sent().at(-1));
        expect(latest.dispatchRequestId).toBe(readRowId(winner.request));
        wire.body.mockResolvedValueOnce({
          text: "",
          html: null,
          headers: null,
        });
        const attempt = await work(latest);
        expect(attempt.error).toMatchObject({
          message:
            "inbound_body_retrieval_failed: provider returned empty body",
        });
        await expect(
          request(session, older.dispatchRequestId),
        ).resolves.toEqual({
          data: { status: "active_retry_in_progress" },
          error: null,
        });
        await notifyFailure(latest, attempt);
        await expect(
          request(session, older.dispatchRequestId),
        ).resolves.toEqual({
          data: { status: "not_needed" },
          error: null,
        });
        await expect(ledger(mail.id)).resolves.toHaveLength(3);

        const audit = await db.query(
          "SELECT metadata->>'dispatchRequestId' AS dispatch FROM public.support_audit_log WHERE tenant_id = $1 AND verb = 'inbound_retry_requested' AND metadata->>'inboundEmailId' = $2",
          [active, mail.id],
        );

        expect(audit.rows).toHaveLength(2);
        expect(audit.rows).toContainEqual({
          dispatch: latest.dispatchRequestId,
        });
      }),
    );

    it(
      "lists current failed dispatches outside the latest 50 runs even when a newer attachment retry exists",
      tracked(async () => {
        const { session, mail, older } = await failedStaffRetry();
        await requestStaffRetry(session, mail.id, "attachments");
        const { mail: routing } = await routable(active);
        await webhook(routing);
        const event = requiredFixture(sent().at(-1));
        await failRouting(event);
        await recordInboundProcessingFailure(
          dispatchClient(client),
          {
            tenantId: active,
            inboundEmailRowId: routing.id,
            dispatchRequestId: event.dispatchRequestId,
          },
          "inbound_routing_failed",
        );
        const foreign = await store(held);
        await webhook(foreign);
        await failBody(requiredFixture(sent().at(-1)));
        await db.query(
          `INSERT INTO public.workflow_dispatch_requests
            (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
           SELECT $1, 'other', 'other', 'other', i::text, 'other/' || i::text FROM generate_series(1, 51) i`,
          [active],
        );

        const issues = () =>
          session.rpc("admin_inbound_processing_issues", {
            p_tenant_id: active,
          });

        const current = await issues();
        expect(current.error).toBeNull();
        expect(current.data).toEqual(
          [
            {
              inbound_email_id: mail.id,
              failed_dispatch_id: older.dispatchRequestId,
              retry_kind: "body",
            },
            {
              inbound_email_id: routing.id,
              failed_dispatch_id: event.dispatchRequestId,
              retry_kind: "routing",
            },
          ].sort((a, b) =>
            a.inbound_email_id.localeCompare(b.inbound_email_id),
          ),
        );
        const { read } = await staffSummaries(mail.id);
        const answer = await read();
        expect(answer.summaries).toHaveLength(50);
        expect(
          answer.summaries.every((row) => row.productArea === "other"),
        ).toBe(true);
        expect(answer.counts).toEqual({ urgent: 0, visible: 50 });
        expect(answer.inboundRecovery).toEqual({
          tenantId: active,
          issues: [
            {
              inboundEmailRowId: mail.id,
              failedDispatchRequestId: older.dispatchRequestId,
              kind: "body",
            },
            {
              inboundEmailRowId: routing.id,
              failedDispatchRequestId: event.dispatchRequestId,
              kind: "routing",
            },
          ].sort((a, b) =>
            a.inboundEmailRowId.localeCompare(b.inboundEmailRowId),
          ),
        });

        const donor = sessionClient(
          replay.url,
          await humanContext(db, await caller(db, active, "donor")),
        );

        await expect(
          donor.rpc("admin_inbound_processing_issues", { p_tenant_id: active }),
        ).resolves.toMatchObject({ error: { code: "42501" } });
        await setDispatch(
          requiredFixture(older.dispatchRequestId),
          "dead_letter",
        );
        await expect(
          session.rpc("support_retry_inbound_body", {
            p_tenant_id: active,
            p_inbound_email_id: mail.id,
            p_expected_dispatch_id: older.dispatchRequestId,
          }),
        ).resolves.toMatchObject({ data: { status: "dead_letter" } });
        await expect(
          session.rpc("support_retry_inbound_routing", {
            p_tenant_id: active,
            p_inbound_email_id: routing.id,
            p_expected_dispatch_id: event.dispatchRequestId,
          }),
        ).resolves.toMatchObject({ data: { status: "queued_for_recovery" } });
        await expect(issues()).resolves.toEqual({ data: [], error: null });
        await clearSupport(active);
      }),
    );

    it(
      "keeps held and linked messages out of recovery even with an inconsistent failed body",
      tracked(async () => {
        const { mail: heldMail } = await routable(active);
        await webhook(heldMail);
        const heldDispatch = requiredFixture(sent()[0]);
        await pendingReviewFor(heldDispatch);

        const { mail: linked, router } = await routable(active);
        await webhook(linked);
        const linkedDispatch = requiredFixture(sent()[1]);
        wire.route.mockImplementationOnce(router.routeInboundToSupportHub);
        expect((await work(linkedDispatch)).result).toMatchObject({
          routing: { status: "routed" },
        });

        try {
          await db.query(
            "UPDATE public.email_inbound_messages SET body_retrieval_status = 'failed' WHERE id IN ($1, $2)",
            [heldMail.id, linked.id],
          );
          const { session, read } = await staffSummaries(heldMail.id);
          expect((await read()).inboundRecovery).toEqual({
            tenantId: active,
            issues: [],
          });

          for (const dispatch of [heldDispatch, linkedDispatch]) {
            await expect(
              session.rpc("support_retry_inbound_body", {
                p_tenant_id: active,
                p_inbound_email_id: dispatch.subject.id,
                p_expected_dispatch_id: dispatch.dispatchRequestId,
              }),
            ).resolves.toEqual({ data: { status: "not_needed" }, error: null });
            await expect(ledger(dispatch.subject.id)).resolves.toHaveLength(1);
          }
        } finally {
          await clearSupport(active);
        }
      }),
    );

    it(
      "an older body retry and its delayed exhaustion cannot take over a newer staff retry",
      tracked(async () => {
        const { body, session, mail, older, original, exhausted } =
          await failedStaffRetry();

        const newer = await requestStaffRetry(session, mail.id);

        const pending = {
          status: "pending",
          attempts: 2,
          error: null,
          text: null,
        };

        await expect(body()).resolves.toEqual(pending);
        await notifyFailure(older, exhausted);
        await expect(body()).resolves.toEqual(pending);

        for (const stale of [older, original]) {
          expect((await work(stale)).result).toEqual({ superseded: true });
        }

        expect(wire.body).toHaveBeenCalledTimes(2);
        await expect(body()).resolves.toEqual(pending);
        await failBody(newer);
        const failed = await body();
        expect(failed).toMatchObject({ status: "failed", attempts: 3 });
        const replayed = await work(older);
        await expect(body()).resolves.toEqual(failed);
        expect(replayed.result).toEqual({ superseded: true });
        expect((await work(newer)).result).toMatchObject({
          body: { status: "available", attempts: 4 },
        });
      }),
    );

    it(
      "an older body retry cannot replace a newer result or its Reply-To while its provider call is in flight",
      tracked(async () => {
        const { body, session, mail, older } = await failedStaffRetry();
        wire.body.mockImplementationOnce(async () => {
          const newer = await requestStaffRetry(session, mail.id);
          wire.body.mockResolvedValueOnce({
            text: "Hello",
            html: null,
            headers: null,
            reply_to: ["current@example.test"],
          });
          expect((await work(newer)).result).toMatchObject({
            body: { status: "available", attempts: 3 },
          });
          await expect(body()).resolves.toMatchObject({ text: "Hello" });

          return {
            text: "stale",
            html: null,
            headers: null,
            reply_to: ["stale@example.test"],
          };
        });

        const replayed = await work(older);
        await expect(body()).resolves.toEqual({
          status: "available",
          attempts: 3,
          error: null,
          text: "Hello",
        });
        expect(replayed.result).toEqual({ superseded: true });

        const saved = await db.query(
          "SELECT reply_to_addresses FROM public.email_inbound_messages WHERE id = $1",
          [mail.id],
        );

        expect(saved.rows).toEqual([
          { reply_to_addresses: ["current@example.test"] },
        ]);
      }),
    );

    async function failedRoutingForRecovery() {
      const { mail, router } = await routable(active);
      const { session, read } = await staffSummaries(mail.id);
      await webhook(mail);
      const original = requiredFixture(sent()[0]);
      const id = requiredFixture(original.dispatchRequestId);
      wire.route.mockRejectedValueOnce(
        new Error("inbound_route_reply_invalid"),
      );
      await notifyFailure(original, await work(original));
      expect((await read()).inboundRecovery?.issues).toEqual([
        {
          kind: "routing",
          inboundEmailRowId: mail.id,
          failedDispatchRequestId: id,
        },
      ]);

      const retry = () =>
        session.rpc("support_retry_inbound_routing", {
          p_tenant_id: active,
          p_inbound_email_id: mail.id,
          p_expected_dispatch_id: id,
        });

      return { mail, router, id, retry, read };
    }

    it(
      "a routing retry waiting on a route save cannot release the new worker before delivery",
      tracked(async () => {
        const { mail, router, id, retry, read } =
          await failedRoutingForRecovery();

        const { context } = await routingAgent(mail.id);

        try {
          await db.query("BEGIN");

          const saved = await asHumanInTx(
            db,
            context,
            "SELECT public.support_save_inbound_route_and_resume($1, $2, $3, 'recipient', $4) AS saved",
            [active, mail.id, `inbox-${active}`, mail.recipient],
          );

          const resumed = readRow(readRow(saved.rows[0]).saved);
          const late = retry();

          await vi.waitFor(
            async () => {
              const waits = await db.query(
                "SELECT 1 FROM pg_catalog.pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_catalog.pg_blocking_pids(pid))",
              );

              expect(waits.rows).toHaveLength(1);
            },
            { timeout: 10_000 },
          );
          await db.query("COMMIT");
          await expect(late).resolves.toEqual({
            data: { status: "not_needed" },
            error: null,
          });
          await expect(link(mail.id)).resolves.toBe(
            readRowId(resumed.primary_request),
          );
          await expect(
            client.rpc("inbound_email_dispatch_state", {
              p_expected_tenant_id: active,
              p_inbound_email_id: mail.id,
              p_dispatch_request_id: id,
            }),
          ).resolves.toMatchObject({ data: { outcome: "superseded" } });
          expect((await read()).inboundRecovery?.issues).toEqual([]);
          await scan();
          const delivery = requiredFixture(sent()[1]);
          expect(delivery.dispatchRequestId).toBe(
            readRowId(resumed.primary_request),
          );
          wire.route.mockImplementationOnce(router.routeInboundToSupportHub);
          expect((await work(delivery)).result).toMatchObject({
            routing: { status: "routed" },
          });
        } finally {
          await db.query("ROLLBACK");
          await clearSupport(active);
          await db.query(
            "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
            [active],
          );
        }
      }),
    );

    it(
      "a stopped routing failure cannot be released by a delayed staff request",
      tracked(async () => {
        wire.dispatch.mockResolvedValueOnce(outage);
        const { mail, id, retry, read } = await failedRoutingForRecovery();
        await setDispatch(id, "failed");
        await scan();
        await expect(dispatchStatus(id)).resolves.toBe("dead_letter");
        expect((await read()).inboundRecovery?.issues).toEqual([]);
        await expect(retry()).resolves.toEqual({
          data: { status: "not_needed" },
          error: null,
        });
        await expect(link(mail.id)).resolves.toBe(id);
      }),
    );

    it(
      "a new route owns the body fetch until it fails and an identical save preserves that failure",
      tracked(async () => {
        const { mail, first, save } = await sharedRoute();
        const { session, read } = await staffSummaries(mail.id);
        const target = { p_tenant_id: active, p_inbound_email_id: mail.id };
        await webhook(mail);
        const original = requiredFixture(sent()[0]);
        await failBody(original);
        const issues = async () => (await read()).inboundRecovery?.issues;

        const failure = {
          kind: "body",
          inboundEmailRowId: mail.id,
          failedDispatchRequestId: original.dispatchRequestId,
        };

        await expect(issues()).resolves.toEqual([failure]);

        try {
          const id = readRowId((await save(first)).primary_request);

          const retry = () =>
            session.rpc("support_retry_inbound_body", {
              ...target,
              p_expected_dispatch_id: id,
            });

          await scan();
          const resumed = requiredFixture(sent()[1]);
          expect(resumed.dispatchRequestId).toBe(id);

          const pending = await db.query(
            "SELECT body_retrieval_status, body_retrieval_attempts, body_retrieval_error FROM public.email_inbound_messages WHERE id = $1",
            [mail.id],
          );

          expect(pending.rows).toEqual([
            {
              body_retrieval_status: "pending",
              body_retrieval_attempts: 1,
              body_retrieval_error: null,
            },
          ]);

          const duringFetch: unknown[] = [];
          wire.body.mockImplementationOnce(async () => {
            duringFetch.push(
              await issues(),
              await retry(),
              await session.rpc("support_request_inbound_retry", {
                ...target,
                p_kind: "body",
              }),
            );

            return { text: "", html: null, headers: null };
          });
          const attempt = await work(resumed);
          expect(duringFetch).toEqual([
            [],
            { data: { status: "not_needed" }, error: null },
            { data: { status: "active_retry_in_progress" }, error: null },
          ]);
          await expect(ledger(mail.id)).resolves.toHaveLength(2);
          await expect(issues()).resolves.toEqual([]);
          await notifyFailure(resumed, attempt);
          expect(readRowId((await save(first)).primary_request)).toBe(id);
          await expect(issues()).resolves.toEqual([
            { ...failure, failedDispatchRequestId: id },
          ]);
          await expect(retry()).resolves.toMatchObject({
            data: { status: "retry_dispatched", reused: false },
            error: null,
          });
        } finally {
          await db.query(
            "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
            [active],
          );
        }
      }),
    );

    it(
      "an older saved route cannot deliver over a newer routing failure when dispatch times tie",
      tracked(async () => {
        const { mail, router } = await routable(active);
        await webhook(mail);
        await detachInboxAddress();
        await pendingReviewFor(requiredFixture(sent()[0]));
        const { staff, session } = await staffSummaries(mail.id);
        await db.query(
          "INSERT INTO public.support_agents(tenant_id,id,user_id,name,email) VALUES($1,$2,$3,'Agent',$4)",
          [
            active,
            `agent-${staff.user}`,
            staff.user,
            `${staff.user}@example.org`,
          ],
        );

        const save = async (scope: string) => {
          const saved = await session.rpc(
            "support_save_inbound_route_and_resume",
            {
              p_tenant_id: active,
              p_inbound_email_id: mail.id,
              p_inbox_id: `inbox-${active}`,
              p_scope: scope,
              p_match_value: mail.recipient,
            },
          );

          expect(saved.error).toBeNull();
          await scan();
          const event = requiredFixture(sent().at(-1));
          expect(event.context).toEqual({
            resumedByRouteId: readRow(saved.data).route_id,
          });

          return event;
        };

        try {
          const recipient = await save("recipient");
          const route = readRow(recipient.context).resumedByRouteId;
          await adminRouteChange(route, null, false);
          await pendingReviewFor(recipient);
          await adminRouteChange(route, null, true);
          const alias = await save("alias");

          const ids = [
            requiredFixture(recipient.dispatchRequestId),
            requiredFixture(alias.dispatchRequestId),
          ];

          expect(ids[0]).not.toBe(ids[1]);
          await db.query(
            "UPDATE public.workflow_dispatch_requests SET created_at = now() WHERE id = ANY($1)",
            [ids],
          );

          const [older, newer] =
            readText(ids[0]) < readText(ids[1])
              ? [recipient, alias]
              : [alias, recipient];

          wire.route.mockRejectedValueOnce(
            new Error("inbound_route_reply_invalid"),
          );
          const failed = await work(newer);
          expect(failed.error).toMatchObject({
            message: "inbound_routing_failed",
          });
          await notifyFailure(newer, failed);

          const late = await client.rpc(
            "inbound_email_record_routing_failure",
            {
              p_expected_tenant_id: active,
              p_inbound_email_id: mail.id,
              p_dispatch_request_id: older.dispatchRequestId,
            },
          );

          expect(late.data).toEqual({ outcome: "unchanged" });

          const row = async () =>
            readRow(
              (
                await db.query(
                  "SELECT routing_failure_dispatch_id AS failed, support_message_id AS linked FROM public.email_inbound_messages WHERE id = $1",
                  [mail.id],
                )
              ).rows[0],
            );

          const failure = { failed: newer.dispatchRequestId, linked: null };
          await expect(row()).resolves.toEqual(failure);

          wire.route.mockImplementation(router.routeInboundToSupportHub);
          const replayed = await work(older);
          await expect(row()).resolves.toEqual(failure);
          expect(replayed.result).toEqual({ superseded: true });
          expect((await work(newer)).result).toMatchObject({
            routing: { status: "routed" },
          });
          const delivered = await row();
          expect(delivered.linked).toEqual(expect.any(String));
          expect((await work(older)).result).toEqual({ superseded: true });
          await expect(row()).resolves.toEqual(delivered);
          await expect(supportRows(active)).resolves.toEqual({
            messages: 1,
            conversations: 1,
          });
        } finally {
          await clearSupport(active);
          await db.query(
            "DELETE FROM public.support_inbound_routes WHERE tenant_id = $1",
            [active],
          );
        }
      }),
    );
  },
);
