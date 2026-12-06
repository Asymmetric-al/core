import { randomUUID } from "node:crypto";
import { InngestTestEngine } from "@inngest/test";
import pg from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB, serviceClient } from "./wp8b-3-p3-harness";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import { recoverInboundReplies } from "../../../../packages/api/src/email/inbound-recovery";
import { POST } from "../../../../packages/api/src/email/webhooks/resend";
import { EMAIL_INBOUND_PROCESS_EVENT } from "../../../../packages/api/src/workflows/events";
import { inboundEmailProcessing } from "../../../../packages/api/src/workflows/functions/inbound-email-processing";
import { runDispatchRecoveryScan } from "../../../../packages/api/src/workflows/recovery";
import type { WorkflowDispatchInput } from "../../../../packages/api/src/workflows/dispatch";

const wire = vi.hoisted(() => ({
  client: undefined as unknown,
  dispatch: vi.fn(),
  verify: vi.fn(),
  body: vi.fn(),
  attachments: vi.fn(),
  list: vi.fn(),
  route: vi.fn(),
  decide: vi.fn(),
}));
vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: wire.client, error: null }),
}));
vi.mock("@asym/email", async (original) => ({
  ...(await original<typeof import("@asym/email")>()),
  verifyResendWebhookSignature: wire.verify,
  getReceivedEmail: wire.body,
  listReceivedEmailAttachments: wire.attachments,
  listReceivedEmails: wire.list,
}));
vi.mock("@asym/env", async (original) => {
  const actual = await original<typeof import("@asym/env")>();
  return {
    ...actual,
    serverEnv: new Proxy(actual.serverEnv, {
      get: (target, k) =>
        k === "RESEND_WEBHOOK_SECRET" || k === "RESEND_API_KEY"
          ? "local-fixture"
          : Reflect.get(target, k),
    }),
  };
});
vi.mock(
  "../../../../packages/api/src/workflows/dispatch",
  async (original) => ({
    ...(await original<
      typeof import("../../../../packages/api/src/workflows/dispatch")
    >()),
    dispatchWorkflowEvent: wire.dispatch,
  }),
);
vi.mock(
  "../../../../packages/api/src/admin/support-hub/inbound-router",
  async (original) => ({
    ...(await original<
      typeof import("../../../../packages/api/src/admin/support-hub/inbound-router")
    >()),
    routeInboundToSupportHub: wire.route,
  }),
);
vi.mock(
  "../../../../packages/api/src/workflows/adapters/inbound-routing",
  async (original) => ({
    ...(await original<
      typeof import("../../../../packages/api/src/workflows/adapters/inbound-routing")
    >()),
    resolveInboundRouteDecision: wire.decide,
  }),
);

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies its local database",
  () => expect(ADMIN_URL).toBeTruthy(),
);
describe.skipIf(!ADMIN_URL)(
  "inbound mail of a suspended or closed organization on PostgreSQL",
  () => {
    let replay: Awaited<ReturnType<typeof openMailReplay>>,
      db: pg.Client,
      client: ReturnType<typeof serviceClient>;
    const [active, held] = [randomUUID(), randomUUID()];
    beforeAll(async () => {
      replay = await openMailReplay(ADMIN_URL);
      db = new pg.Client({ connectionString: replay.url });
      await db.connect();
      client = serviceClient(replay.url);
      wire.client = client;
      for (const tenant of [active, held]) {
        const domain = tenant + ".example";
        await db.query(
          "INSERT INTO public.tenants(id,name,slug) VALUES($1,'Mail',$1::uuid::text)",
          [tenant],
        );
        await db.query(
          "INSERT INTO public.tenant_email_settings(tenant_id,is_connected,default_from_email,inbound_domain_proven) VALUES($1,true,$2,$3)",
          [tenant, "team@" + domain, domain],
        );
      }
    }, 240_000);
    beforeEach(async () => {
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
      wire.verify.mockReset();
      wire.body.mockReset().mockResolvedValue({
        success: true,
        error: null,
        data: { text: "Hello", html: null, headers: null },
      });
      wire.attachments
        .mockReset()
        .mockResolvedValue({ success: true, error: null, data: [] });
      wire.list.mockReset().mockResolvedValue([]);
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
    });
    afterAll(async () => {
      try {
        await db?.end();
      } finally {
        await replay?.close();
      }
    });
    const status = (tenant: string, value: string) =>
      db.query("UPDATE public.tenants SET status = $2 WHERE id = $1", [
        tenant,
        value,
      ]);
    const store = async (owner: string) => {
      const email = randomUUID(),
        event = randomUUID(),
        recipient = "reply@" + owner + ".example";
      const result = await client.rpc("mail_inbound_store", {
        p_message: {
          event_id: event,
          resend_email_id: email,
          to_recipients: [recipient],
        },
      });
      expect(result.error).toBeNull();
      return { id: result.data.id as string, email, event, recipient, owner };
    };
    const webhook = async (mail: Awaited<ReturnType<typeof store>>) => {
      wire.verify.mockReturnValueOnce({
        success: true,
        event: {
          type: "email.received",
          created_at: new Date().toISOString(),
          data: { email_id: mail.email, to: [mail.recipient] },
        },
      });
      const response = await POST(
        new Request("http://localhost/api/email/webhooks/resend", {
          method: "POST",
          headers: {
            "svix-id": mail.event,
            "svix-timestamp": "123",
            "svix-signature": "fixture",
          },
          body: "{}",
        }) as never,
      );
      return { status: response.status, body: await response.json() };
    };
    const scan = (limit?: number) =>
      runDispatchRecoveryScan({ client: client as never }, { limit });
    const sent = () =>
      wire.dispatch.mock.calls.map(
        ([call]: [WorkflowDispatchInput]) => call.envelope,
      );
    const subjects = () => sent().map((e) => [e.tenantId, e.subject.id]);
    const work = (envelope: WorkflowDispatchInput["envelope"]) =>
      new InngestTestEngine({ function: inboundEmailProcessing }).execute({
        events: [{ name: EMAIL_INBOUND_PROCESS_EVENT, data: envelope }],
      });
    const link = async (id: string) =>
      (
        await db.query(
          "SELECT initial_dispatch_request_id AS link FROM public.email_inbound_messages WHERE id = $1",
          [id],
        )
      ).rows[0]?.link as string | null;
    const ledger = async (id: string) =>
      (
        await db.query(
          "SELECT id, idempotency_key, status FROM public.workflow_dispatch_requests WHERE subject_id = $1 ORDER BY created_at, idempotency_key",
          [id],
        )
      ).rows;
    const provider = () =>
      wire.body.mock.calls.length +
      wire.attachments.mock.calls.length +
      wire.list.mock.calls.length;

    it("the inbound table has one foreign key to organizations, so the scan's organization join is unambiguous", async () => {
      const keys = await db.query(
        `SELECT count(*)::int AS n FROM pg_constraint
          WHERE contype = 'f' AND conrelid = 'public.email_inbound_messages'::regclass
            AND confrelid = 'public.tenants'::regclass`,
      );
      expect(keys.rows).toEqual([{ n: 1 }]);
    });

    for (const lifecycle of ["suspended", "closed"]) {
      it(`a ${lifecycle} organization's mail reaches no provider and no Support Hub through the webhook, reconnect or scan, and the webhook answer stays neutral`, async () => {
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
          client as never,
          held,
          new Date().toISOString(),
          "local-fixture",
        );
        for (let pass = 0; pass < 3; pass++) await scan();
        expect(sent()).toEqual([]);
        expect(provider()).toBe(0);
        expect(wire.route).not.toHaveBeenCalled();
        expect(await ledger(mail.id)).toEqual([]);
        expect(await link(mail.id)).toBeNull();
      });
    }

    it("a suspension after the handoff stops the worker before the provider and clears the handoff", async () => {
      const mail = await store(held);
      expect((await webhook(mail)).body).toMatchObject({
        dispatch: "dispatched",
      });
      const [envelope] = sent();
      await status(held, "suspended");
      const { result } = await work(envelope!);
      expect(result).toEqual({ held: true });
      expect(provider()).toBe(0);
      expect(wire.route).not.toHaveBeenCalled();
      expect(await link(mail.id)).toBeNull();
    });

    it("a suspension while the body is fetched stops the worker before attachments and routing", async () => {
      const mail = await store(held);
      await webhook(mail);
      const [envelope] = sent();
      wire.body.mockImplementationOnce(async () => {
        await status(held, "suspended");
        return {
          success: true,
          error: null,
          data: { text: "Hello", html: null, headers: null },
        };
      });
      const { result } = await work(envelope!);
      expect(result).toEqual({ held: true });
      expect(wire.body).toHaveBeenCalledTimes(1);
      expect(wire.attachments).not.toHaveBeenCalled();
      expect(wire.route).not.toHaveBeenCalled();
      expect(await link(mail.id)).toBeNull();
    });

    it("reactivation resumes held mail once, a repeated scan dispatches nothing more, and the resumed run routes it", async () => {
      const before = await store(held);
      await webhook(before);
      const [first] = sent();
      await status(held, "suspended");
      await work(first!);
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
        "inbound-email/" + before.email,
        `inbound-email-resume/${before.id}/1`,
      ]);
      expect(await link(before.id)).toBe(resumed[1]!.id);
      expect((await ledger(quiet.id)).map((r) => r.idempotency_key)).toEqual([
        "inbound-email/" + quiet.email,
      ]);

      const { result } = await work(sent()[1]!);
      expect(result).toMatchObject({ routing: { status: "skipped" } });
      expect(wire.body).toHaveBeenCalledTimes(1);
      expect(wire.route).toHaveBeenCalledTimes(1);
    });

    it("a closed organization's held mail stays held across scans", async () => {
      const mail = await store(held);
      await webhook(mail);
      const [envelope] = sent();
      await status(held, "suspended");
      await work(envelope!);
      await status(held, "closed");
      for (let pass = 0; pass < 3; pass++) await scan();
      expect(sent()).toHaveLength(1);
      expect(await ledger(mail.id)).toHaveLength(1);
      expect(await link(mail.id)).toBeNull();
      expect(provider()).toBe(0);
    });

    it("an active organization keeps processing beside a held one, even when the held mail is older", async () => {
      const older = [await store(held), await store(held)];
      await status(held, "suspended");
      const mine = await store(active);
      await scan(1);
      expect(subjects()).toEqual([[active, mine.id]]);
      const { result } = await work(sent()[0]!);
      expect(result).toMatchObject({ routing: { status: "skipped" } });
      expect(wire.body).toHaveBeenCalledTimes(1);
      expect(wire.route).toHaveBeenCalledTimes(1);
      for (const mail of older) expect(await link(mail.id)).toBeNull();
    });
  },
);
