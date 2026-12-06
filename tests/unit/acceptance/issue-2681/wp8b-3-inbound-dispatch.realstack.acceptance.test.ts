import { randomUUID } from "node:crypto";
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
import { runDispatchRecoveryScan } from "../../../../packages/api/src/workflows/recovery";
import { createOrReuseDispatchRequest } from "../../../../packages/api/src/workflows/ledger";
import { POST } from "../../../../packages/api/src/email/webhooks/resend";
import type { WorkflowDispatchInput } from "../../../../packages/api/src/workflows/dispatch";

const wire = vi.hoisted(() => ({
  client: undefined as unknown,
  dispatch: vi.fn(),
  verify: vi.fn(),
}));
vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: wire.client, error: null }),
}));
vi.mock("@asym/email", async (original) => ({
  ...(await original<typeof import("@asym/email")>()),
  verifyResendWebhookSignature: wire.verify,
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

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies its local database",
  () => expect(ADMIN_URL).toBeTruthy(),
);
describe.skipIf(!ADMIN_URL)("scheduled inbound dispatch on PostgreSQL", () => {
  let replay: Awaited<ReturnType<typeof openMailReplay>>,
    db: pg.Client,
    client: ReturnType<typeof serviceClient>;
  const owners = [randomUUID(), randomUUID()];
  beforeAll(async () => {
    replay = await openMailReplay(ADMIN_URL);
    db = new pg.Client({ connectionString: replay.url });
    await db.connect();
    client = serviceClient(replay.url);
    wire.client = client;
    for (const tenant of owners) {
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
    wire.dispatch
      .mockReset()
      .mockResolvedValue({
        dispatched: true,
        eventIds: ["accepted"],
        error: null,
      });
    wire.verify.mockReset();
  });
  afterAll(async () => {
    try {
      await db?.end();
    } finally {
      await replay?.close();
    }
  });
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
    return {
      id: result.data.id as string,
      email,
      event,
      recipient,
      tenant: owner,
      stored: result.data.stored,
    };
  };
  const scan = () => runDispatchRecoveryScan({ client: client as never });
  const sent = () =>
    wire.dispatch.mock.calls.map(([call]: [WorkflowDispatchInput]) => [
      call.envelope.tenantId,
      call.envelope.subject.id,
    ]);
  const ledger = async () =>
    (
      await db.query(
        "SELECT tenant_id, subject_id, idempotency_key, status, dispatch_attempts FROM public.workflow_dispatch_requests ORDER BY subject_id",
      )
    ).rows;
  it("dispatches a stored message with no ledger request and a second scan sends nothing", async () => {
    const mail = await store(owners[0]!);
    expect(mail.stored).toBe(true);
    expect(await ledger()).toEqual([]);
    await scan();
    await scan();
    expect(sent()).toEqual([[mail.tenant, mail.id]]);
    expect(await ledger()).toEqual([
      {
        tenant_id: mail.tenant,
        subject_id: mail.id,
        idempotency_key: "inbound-email/" + mail.email,
        status: "dispatched",
        dispatch_attempts: 1,
      },
    ]);
  });
  it("takes each owner from its stored message and leaves a held envelope alone", async () => {
    const a = await store(owners[0]!),
      b = await store(owners[1]!),
      held = await store(randomUUID());
    expect(held.stored).toBe(false);
    await scan();
    expect(sent().sort()).toEqual(
      [
        [a.tenant, a.id],
        [b.tenant, b.id],
      ].sort(),
    );
    expect(
      (await db.query("SELECT message_id FROM private.mail_event_holds")).rows,
    ).toEqual([{ message_id: held.email }]);
    expect(await ledger()).toHaveLength(2);
  });
  it("keeps the ordinary due ledger batch and leaves excess inbox work for the next scan", async () => {
    const messages = [];
    for (let i = 0; i < 26; i++) messages.push(await store(owners[i % 2]!));
    const due = await createOrReuseDispatchRequest(client as never, {
      tenantId: owners[0]!,
      productArea: "workflows",
      workflowName: "workflows/smoke.requested",
      subject: { type: "smoke", id: randomUUID() },
      idempotencyKey: "ordinary-due",
    });
    await scan();
    expect(sent()).toHaveLength(26);
    expect(sent()).toContainEqual([
      due.request.tenantId,
      due.request.subject.id,
    ]);
    expect(sent()).not.toContainEqual([messages[25]!.tenant, messages[25]!.id]);
    await scan();
    expect(sent()).toHaveLength(27);
    expect(sent()).toContainEqual([messages[25]!.tenant, messages[25]!.id]);
  });
  it.each(["scan", "webhook"] as const)(
    "dispatches once when a %s overlaps an in-flight handoff",
    async (path) => {
      const mail = await store(owners[0]!);
      const entered = Promise.withResolvers<void>(),
        release = Promise.withResolvers<void>();
      wire.dispatch.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return { dispatched: true, eventIds: ["first"], error: null };
      });
      const first = scan();
      try {
        await Promise.race([
          entered.promise,
          first.then(() => {
            throw Error("scan returned without starting a handoff");
          }),
        ]);
        if (path === "scan") await scan();
        else {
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
          expect(response.status).toBe(200);
        }
      } finally {
        release.resolve();
        await first;
      }
      expect(sent()).toEqual([[mail.tenant, mail.id]]);
      expect(await ledger()).toEqual([
        expect.objectContaining({ status: "dispatched", dispatch_attempts: 1 }),
      ]);
    },
  );
});
