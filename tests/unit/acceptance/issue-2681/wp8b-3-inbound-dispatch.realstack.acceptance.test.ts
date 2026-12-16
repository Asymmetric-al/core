import { NextRequest } from "next/server";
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
import { ADMIN_URL, IN_MIGRATE_JOB, serviceClient } from "./wp8b-3-p3-harness";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import { runDispatchRecoveryScan } from "../../../../packages/api/src/workflows/recovery";
import { createOrReuseDispatchRequest } from "../../../../packages/api/src/workflows/ledger";
import { POST } from "../../../../packages/api/src/email/webhooks/resend";
import type {
  WorkflowDispatchInput,
  WorkflowDispatchResult,
} from "../../../../packages/api/src/workflows/dispatch";
import { readRow, readRowId, readRows } from "./postgres-result";

const wire = vi.hoisted(() => ({
  client: undefined as unknown,
  dispatch:
    vi.fn<(call: WorkflowDispatchInput) => Promise<WorkflowDispatchResult>>(),
  verify: vi.fn(),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: wire.client, error: null }),
}));

vi.mock("@asym/email", async (original) => ({
  ...(await original<typeof import("@asym/email")>()),
  verifyResendWebhookSignature: wire.verify,
}));

vi.hoisted(() => {
  vi.stubEnv("RESEND_WEBHOOK_SECRET", "local-fixture");
  vi.stubEnv("RESEND_API_KEY", "local-fixture");
});

afterAll(() => {
  vi.unstubAllEnvs();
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

describe.skipIf(!ADMIN_URL)("scheduled inbound dispatch on PostgreSQL", () => {
  let replay: Awaited<ReturnType<typeof openMailReplay>>;
  let db: Client;
  let client: ReturnType<typeof serviceClient>;

  const owners = [randomUUID(), randomUUID()] as const;
  beforeAll(async () => {
    replay = await openMailReplay(ADMIN_URL);
    db = new Client({ connectionString: replay.url });
    await db.connect();
    client = serviceClient(replay.url);
    wire.client = client;

    for (const tenant of owners) {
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
        `${running.size} store, webhook or scan call of an earlier case is still running`,
      );
    }

    await db.query(
      "TRUNCATE public.email_inbound_messages, public.workflow_dispatch_requests, public.workflow_work_claims, private.mail_event_holds CASCADE",
    );
    wire.dispatch.mockReset().mockResolvedValue({
      dispatched: true,
      eventIds: ["accepted"],
      error: null,
    });
    wire.verify.mockReset();
    caseEnded.resolve(undefined);
    caseEnded = Promise.withResolvers<undefined>();
  });
  afterEach(async () => {
    caseEnded.resolve(undefined);

    while (running.size > 0) {
      await Promise.allSettled(running);
    }
  });

  afterAll(async () => {
    try {
      await db?.end();
    } finally {
      await replay?.close();
    }
  });

  async function storeMailRecord(owner: string, email: string = randomUUID()) {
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

    return {
      data: readRow(result.data),
      email,
      event,
      recipient,
      tenant: owner,
    };
  }

  const storeMail = tracked(storeMailRecord);

  async function store(owner: string, email?: string) {
    const { data, ...mail } = await storeMail(owner, email);

    return { ...mail, id: readRowId(data), stored: data.stored };
  }

  const webhook = tracked((mail: Awaited<ReturnType<typeof store>>) => {
    wire.verify.mockReturnValueOnce({
      success: true,
      event: {
        type: "email.received",
        created_at: new Date().toISOString(),
        data: { email_id: mail.email, to: [mail.recipient] },
      },
    });

    return POST(
      new NextRequest("http://localhost/api/email/webhooks/resend", {
        method: "POST",
        headers: {
          "svix-id": mail.event,
          "svix-timestamp": "123",
          "svix-signature": "fixture",
        },
        body: "{}",
      }),
    );
  });

  const recoveryScan = tracked(runDispatchRecoveryScan);
  const scan = () => recoveryScan({ client: client as never });

  const sent = () =>
    wire.dispatch.mock.calls.map(([call]: [WorkflowDispatchInput]) => [
      call.envelope.tenantId,
      call.envelope.subject.id,
    ]);

  const ledger = async () =>
    readRows(
      (
        await db.query(
          "SELECT tenant_id, subject_id, idempotency_key, status, dispatch_attempts FROM public.workflow_dispatch_requests ORDER BY subject_id",
        )
      ).rows,
    );

  it(
    "a scan that acquired its claim after another handoff completed rechecks the ledger",
    tracked(async () => {
      const mail = await store(owners[0]);
      await createOrReuseDispatchRequest(client as never, {
        tenantId: mail.tenant,
        productArea: "email",
        workflowName: "email/inbound-email.process.requested",
        subject: { type: "email_inbound_message", id: mail.id },
        idempotencyKey: `inbound-email/${mail.email}`,
      });

      const waiting = Promise.withResolvers<undefined>();
      const resume = Promise.withResolvers<undefined>();

      const staleClient = {
        ...client,
        rpc: async (name: string, args: Parameters<typeof client.rpc>[1]) => {
          if (name === "acquire_workflow_work_claim") {
            waiting.resolve(undefined);
            await resume.promise;
          }

          return await client.rpc(name, args);
        },
      };

      const stale = recoveryScan({ client: staleClient as never });

      try {
        await Promise.race([
          waiting.promise,
          stale.then(() => {
            throw new Error("scan did not claim its due row");
          }),
        ]);
        await scan();
      } finally {
        resume.resolve(undefined);
        await stale;
      }

      expect(sent()).toEqual([[mail.tenant, mail.id]]);
      await expect(ledger()).resolves.toEqual([
        expect.objectContaining({ status: "dispatched", dispatch_attempts: 1 }),
      ]);
    }),
  );

  it(
    "dispatches once when two scans both discover the same unlinked message",
    tracked(async () => {
      const mail = await store(owners[0]);
      const finish = Promise.withResolvers<undefined>();
      wire.dispatch.mockImplementationOnce(async () => {
        await finish.promise;

        return { dispatched: true, eventIds: ["accepted"], error: null };
      });

      await db.query("BEGIN");
      await db.query(
        "LOCK TABLE public.workflow_dispatch_requests IN SHARE MODE",
      );
      const scans = [scan(), scan()];
      const settled = Promise.allSettled(scans);

      try {
        try {
          await vi.waitFor(
            async () => {
              const waiting = await db.query(
                `SELECT count(*)::int AS writers FROM pg_locks
             WHERE relation = 'public.workflow_dispatch_requests'::regclass
               AND mode = 'RowExclusiveLock' AND NOT granted
               AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`,
              );

              expect(waiting.rows).toEqual([{ writers: 2 }]);
            },
            { timeout: 10_000 },
          );
        } finally {
          await db.query("ROLLBACK");
        }

        await expect(Promise.race(scans)).resolves.toMatchObject({
          scanned: 1,
          skippedClaimed: 1,
          dispatched: 0,
          failed: 0,
        });
      } finally {
        finish.resolve(undefined);
        await settled;
      }

      await expect(Promise.all(scans)).resolves.toContainEqual(
        expect.objectContaining({ scanned: 1, dispatched: 1, failed: 0 }),
      );
      expect(sent()).toEqual([[mail.tenant, mail.id]]);
      await expect(ledger()).resolves.toEqual([
        expect.objectContaining({
          subject_id: mail.id,
          status: "dispatched",
          dispatch_attempts: 1,
        }),
      ]);
    }),
  );

  it(
    "a webhook still running when its case ends is finished before the next case starts",
    tracked(async () => {
      const mail = await store(owners[0]);
      const ended = caseEnded.promise;
      const atStore = Promise.withResolvers<undefined>();
      wire.client = {
        ...client,
        rpc: async (name: string, args: Parameters<typeof client.rpc>[1]) => {
          if (name === "mail_inbound_store") {
            wire.client = client;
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
    "dispatches a stored message with no ledger request and a second scan sends nothing",
    tracked(async () => {
      const mail = await store(owners[0]);
      expect(mail.stored).toBe(true);
      await expect(ledger()).resolves.toEqual([]);
      await scan();
      await scan();
      expect(sent()).toEqual([[mail.tenant, mail.id]]);
      await expect(ledger()).resolves.toEqual([
        {
          tenant_id: mail.tenant,
          subject_id: mail.id,
          idempotency_key: `inbound-email/${mail.email}`,
          status: "dispatched",
          dispatch_attempts: 1,
        },
      ]);
    }),
  );

  it(
    "dispatches stored provider IDs at and beyond the ledger key length limit",
    tracked(async () => {
      const fits = await store(owners[0], "💌".repeat(242));
      const longer = await store(owners[0], "a".repeat(243));
      await scan();
      await scan();
      expect(sent()).toEqual([
        [fits.tenant, fits.id],
        [longer.tenant, longer.id],
      ]);
      expect((await scan()).scanned).toBe(0);
      const requests = await ledger();
      expect(requests).toContainEqual(
        expect.objectContaining({
          subject_id: fits.id,
          idempotency_key: `inbound-email/${fits.email}`,
        }),
      );
      expect(requests).toContainEqual(
        expect.objectContaining({
          subject_id: longer.id,
          idempotency_key: `inbound-email-row/${longer.id}`,
          status: "dispatched",
          dispatch_attempts: 1,
        }),
      );
    }),
  );

  it(
    "takes each owner from its stored message and leaves a held envelope alone",
    tracked(async () => {
      const a = await store(owners[0]);
      const b = await store(owners[1]);
      const held = await storeMail(randomUUID());

      expect(held.data.stored).toBe(false);
      await db.query(
        "INSERT INTO public.email_inbound_messages(tenant_id,resend_email_id,from_email) VALUES(NULL,$1,'old@example.org')",
        [randomUUID()],
      );
      await expect(scan()).resolves.toMatchObject({
        scanned: 2,
        dispatched: 2,
        failed: 0,
      });

      function compareDispatches(first: string[], second: string[]) {
        const left = String(first);
        const right = String(second);

        if (left === right) {
          return 0;
        }

        return left < right ? -1 : 1;
      }

      expect(sent().sort(compareDispatches)).toEqual(
        [
          [a.tenant, a.id],
          [b.tenant, b.id],
        ].sort(compareDispatches),
      );
      expect(
        (await db.query("SELECT message_id FROM private.mail_event_holds"))
          .rows,
      ).toEqual([{ message_id: held.email }]);
      await expect(ledger()).resolves.toHaveLength(2);
    }),
  );

  it(
    "dispatches equal-time messages in id order on separate runs at the chosen limit",
    tracked(async () => {
      const pair = [await store(owners[0]), await store(owners[1])].sort(
        (a, b) => a.id.localeCompare(b.id),
      );

      const ids = pair.map((mail) => mail.id);
      expect(
        (
          await db.query(
            "UPDATE public.email_inbound_messages SET created_at = '2026-01-01T00:00:00Z' WHERE id = ANY($1::uuid[]) RETURNING id",
            [ids],
          )
        ).rowCount,
      ).toBe(2);
      const one = () => recoveryScan({ client: client as never }, { limit: 1 });

      for (const [index, mail] of pair.entries()) {
        await expect(one()).resolves.toMatchObject({
          scanned: 1,
          dispatched: 1,
          failed: 0,
        });
        expect(sent()).toHaveLength(index + 1);
        expect(sent()[index]).toEqual([mail.tenant, mail.id]);
      }

      expect((await one()).scanned).toBe(0);
      await expect(ledger()).resolves.toHaveLength(2);
    }),
  );

  it.each([
    {
      path: "webhook",
      deliver: async (mail: Awaited<ReturnType<typeof store>>) => {
        const response = await webhook(mail);
        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toMatchObject({
          accepted: true,
          dispatch: "dispatched",
        });
      },
    },
    {
      path: "scan",
      deliver: async () => {
        await expect(scan()).rejects.toMatchObject({
          name: "DispatchRecoveryRunError",
          summary: { scanned: 1, dispatched: 1, failed: 0 },
        });
      },
    },
  ])(
    "preserves the $path delivery when releasing its claim fails",
    tracked(async ({ deliver }) => {
      const mail = await store(owners[0]);
      const rpc = client.rpc;

      const releaseFailure = vi
        .spyOn(client, "rpc")
        .mockImplementation(async (name, args) => {
          if (name === "release_workflow_work_claim") {
            throw new Error("release unavailable");
          }

          return await rpc(name, args);
        });

      const warning = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        await deliver(mail);

        const requests = await db.query(
          "SELECT id, status, dispatch_attempts FROM public.workflow_dispatch_requests WHERE subject_id=$1",
          [mail.id],
        );

        expect(requests.rows).toEqual([
          expect.objectContaining({
            status: "dispatched",
            dispatch_attempts: 1,
          }),
        ]);
        expect(warning).toHaveBeenCalledWith(
          "[workflows] dispatch_claim_release_failed",
          { requestId: readRow(requests.rows[0]).id },
        );
        expect(
          (
            await db.query(
              "SELECT expires_at - created_at = interval '5 minutes' AS bounded FROM public.workflow_work_claims WHERE subject_id=$1 AND status='active'",
              [mail.id],
            )
          ).rows,
        ).toEqual([{ bounded: true }]);
        expect((await scan()).scanned).toBe(0);
        expect(sent()).toEqual([[mail.tenant, mail.id]]);
      } finally {
        releaseFailure.mockRestore();
        warning.mockRestore();
      }
    }),
  );

  it(
    "keeps the ordinary due ledger batch and leaves excess inbox work for the next scan",
    tracked(async () => {
      const messages = [];

      for (let i = 0; i < 26; i++) {
        messages.push(await store(owners[i % 2 === 0 ? 0 : 1]));
      }

      const due = await createOrReuseDispatchRequest(client as never, {
        tenantId: owners[0],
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
      const excess = readRow(messages[25]);
      expect(sent()).not.toContainEqual([excess.tenant, excess.id]);
      await scan();
      expect(sent()).toHaveLength(27);
      expect(sent()).toContainEqual([excess.tenant, excess.id]);
    }),
  );

  it.each([
    {
      path: "scan",
      overlap: async () => {
        await scan();
      },
    },
    {
      path: "webhook",
      overlap: async (mail: Awaited<ReturnType<typeof store>>) => {
        const response = await webhook(mail);
        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toMatchObject({
          dispatch: "pending",
          tenantId: mail.tenant,
          inboundEmailRowId: mail.id,
        });
      },
    },
  ])(
    "dispatches once when a $path overlaps an in-flight handoff",
    tracked(async ({ overlap }) => {
      const mail = await store(owners[0]);

      const entered = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();

      wire.dispatch.mockImplementationOnce(async () => {
        entered.resolve(undefined);
        await release.promise;

        return { dispatched: true, eventIds: ["first"], error: null };
      });
      const first = scan();

      try {
        await Promise.race([
          entered.promise,
          first.then(() => {
            throw new Error("scan returned without starting a handoff");
          }),
        ]);

        await overlap(mail);
      } finally {
        release.resolve(undefined);
        await first;
      }

      expect(sent()).toEqual([[mail.tenant, mail.id]]);
      await expect(ledger()).resolves.toEqual([
        expect.objectContaining({ status: "dispatched", dispatch_attempts: 1 }),
      ]);
    }),
  );
});

test.runIf(ADMIN_URL)(
  "links historical handoffs only to their original tenant and subject during upgrade",
  async () => {
    const migration = "20261221030000_inbound_dispatch_recovery.sql";
    const replay = await openMailReplay(ADMIN_URL, migration);
    const db = new Client({ connectionString: replay.url });

    try {
      await db.connect();

      const a = randomUUID();
      const b = randomUUID();

      await db.query(
        "INSERT INTO public.tenants(id,name,slug) SELECT id,'Mail',id::text FROM unnest($1::uuid[]) id",
        [[a, b]],
      );

      const store = async (tenant: string) => {
        const email = randomUUID();

        const q = await db.query(
          "INSERT INTO public.email_inbound_messages(tenant_id,resend_email_id,from_email) VALUES($1,$2,'test@example.org') RETURNING id",
          [tenant, email],
        );

        return { id: readRowId(q.rows[0]), email };
      };

      const linked = await store(a);
      const missing = await store(b);

      const initial = async (tenant: string, subject: string, email: string) =>
        readRowId(
          (
            await db.query(
              "INSERT INTO public.workflow_dispatch_requests(tenant_id,product_area,workflow_name,subject_type,subject_id,idempotency_key,status) VALUES($1,'email','email/inbound-email.process.requested','email_inbound_message',$2,$3,'dispatched') RETURNING id",
              [tenant, subject, `inbound-email/${email}`],
            )
          ).rows[0],
        );

      const request = await initial(a, linked.id, linked.email);
      await initial(a, missing.id, missing.email);
      replay.apply(migration);

      const pointer = async (id: string) =>
        readRow(
          (
            await db.query(
              "SELECT initial_dispatch_request_id AS request FROM public.email_inbound_messages WHERE id=$1",
              [id],
            )
          ).rows[0],
        ).request;

      await expect(pointer(linked.id)).resolves.toBe(request);
      await expect(pointer(missing.id)).resolves.toBeNull();
      const next = await initial(b, missing.id, missing.email);
      await expect(pointer(missing.id)).resolves.toBe(next);
      await expect(
        db.query("DELETE FROM public.workflow_dispatch_requests WHERE id=$1", [
          request,
        ]),
      ).rejects.toMatchObject({ code: "23503" });
      await expect(pointer(linked.id)).resolves.toBe(request);
      await expect(
        runDispatchRecoveryScan({
          client: serviceClient(replay.url) as never,
        }),
      ).resolves.toMatchObject({
        scanned: 0,
        dispatched: 0,
        failed: 0,
      });
      await db.query("BEGIN");
      expect(
        (
          await db.query(
            "DELETE FROM public.workflow_dispatch_requests WHERE tenant_id=$1 RETURNING id",
            [a],
          )
        ).rowCount,
      ).toBe(2);
      expect(
        (
          await db.query(
            "DELETE FROM public.email_inbound_messages WHERE tenant_id=$1 RETURNING id",
            [a],
          )
        ).rows,
      ).toEqual([{ id: linked.id }]);
      expect(
        (
          await db.query(
            "DELETE FROM public.tenants WHERE id=$1 RETURNING id",
            [a],
          )
        ).rows,
      ).toEqual([{ id: a }]);
      await db.query("COMMIT");
      expect(
        (
          await db.query(
            "SELECT id FROM public.email_inbound_messages WHERE id=$1",
            [linked.id],
          )
        ).rows,
      ).toEqual([]);
      expect(
        (
          await db.query(
            "SELECT id FROM public.workflow_dispatch_requests WHERE tenant_id=$1",
            [a],
          )
        ).rows,
      ).toEqual([]);
      await expect(pointer(missing.id)).resolves.toBe(next);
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
