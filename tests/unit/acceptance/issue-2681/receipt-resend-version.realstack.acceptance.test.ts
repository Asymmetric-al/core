import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Tables } from "@asym/database/types";
import { z } from "zod";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  isRecord,
  isText,
} from "../../../../packages/api/src/shared/json-coerce";
import { readRow, readRows, readText } from "./postgres-result";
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
  asCaller,
  attempt,
  claimEvent,
  endClean,
  outcomeOf,
  person,
  requiredFixture,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  worker,
} from "./wp8a-rest2a-harness";
import { receiptFiles, receiptTransport } from "./wp8b-3-mail-file-fixture";
import {
  mailDeps,
  provider,
  serviceClient,
  sessionClient,
} from "./wp8b-3-p3-harness";
import { humanContext } from "./eve-human-commands-harness";
import { requestReceiptResendArgs } from "../../../../packages/api/src/admin/contribution-operations/session-command-args";
import {
  receiptRequestArgs,
  runMailPart,
} from "../../../../packages/api/src/email/mail-part";
import {
  loadStaffReceiptDeliveryStates,
  receiptDeliveryAction,
  receiptDeliveryMessage,
  staffReceiptDeliveryStatesArgs,
} from "../../../../packages/api/src/admin/contribution-shared/receipt-delivery-state";
import { requestReceiptResendsArgs } from "../../../../packages/api/src/admin/contribution-batches/command-args";
import { receiptProjectionDigest } from "../../../../packages/api/src/receipt-files/publication";
import { CONTRIBUTION_RECEIPT_RESEND_EVENT } from "../../../../packages/api/src/workflows/events";
import { createWorkflowDispatcher } from "../../../../packages/api/src/workflows/dispatch";
import {
  dispatchLedgerRequest,
  mapWorkflowDispatchRequestRow,
  workflowDispatchRequestRowSchema,
} from "../../../../packages/api/src/workflows/ledger";
import { receiptResendPickupArgs } from "../../../../packages/api/src/workflows/receipt-resend-pickup";
import { processReceiptResend } from "../../../../packages/api/src/workflows/functions/mail-schedule";

const { receiptClient, receiptFetch, verifyTransport } = receiptTransport();

class FaultClient extends SupabaseClient<Database> {
  private readonly faultAt: string;

  constructor(fetch: typeof globalThis.fetch, faultAt: string) {
    super(FAKE_SUPABASE_URL, "anon-key", {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
      global: { fetch },
    });
    this.faultAt = faultAt;
  }

  override rpc: SupabaseClient<Database>["rpc"] = (name, args, options) => {
    const query = super.rpc(name, args, options);

    if (name === this.faultAt) {
      query.throwOnError();
    }

    return query;
  };
}

type Row = ReturnType<typeof readRow>;

type Delivery = Row &
  Pick<
    Tables<"email_send_logs">,
    "id" | "idempotency_key" | "resend_message_id" | "status"
  > & { requested_at: Date };

function isDispatch(row: Row): row is Row & { id: string; context: Row } {
  return isText(row.id) && isRecord(row.context);
}

function isDelivery(row: Row): row is Delivery {
  return (
    isText(row.id) &&
    isText(row.idempotency_key) &&
    (row.resend_message_id === null || isText(row.resend_message_id)) &&
    isText(row.status) &&
    row.requested_at instanceof Date
  );
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "receipt requests follow the reviewed version and delivery on the staff session",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const files = receiptFiles(db);
    const transport = provider();
    const client = { ...serviceClient(ADMIN_URL), storage: files.storage };
    const mail = mailDeps(ADMIN_URL, transport.send);

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch");
      });
      await db.connect();
    });

    afterEach(verifyTransport);

    afterAll(async () => {
      try {
        await endClean(db);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    async function commit<T>(action: () => Promise<T>) {
      await db.query("BEGIN");

      try {
        const result = await action();
        await db.query("COMMIT");

        return result;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function setup(withWorker = false) {
      const { A, B } = await commit(() => seedTwoTenants(db));
      const finance = await commit(() => staff(db, A, "finance"));
      const control = await files.posted(B);

      const missionary = withWorker
        ? await commit(() => worker(db, A, "standard"))
        : undefined;

      const gift = await files.posted(A, { missionary });

      return { ...gift, side: A, elsewhere: B, finance, control, missionary };
    }

    type Gift = Awaited<ReturnType<typeof setup>>;

    async function head(g: Gift) {
      return z.looseObject({ id: z.string(), version: z.int() }).parse(
        (
          await db.query(
            `select f.id, f.facts_version as version from public.gift_receipt_facts f
        join public.posted_gifts g on (g.tenant_id,g.id)=(f.tenant_id,f.posted_gift_id)
        where g.tenant_id=$1 and g.staged_gift_id=$2 order by f.facts_version desc limit 1`,
            [g.tenantId, g.stagedGiftId],
          )
        ).rows[0],
      );
    }

    async function refund(g: Gift, amount: number) {
      await commit(async () => {
        const event = await storeEvent(db, g.side, {
          type: "refund.updated",
          payload: (base) => ({
            ...base,
            data: {
              object: {
                object: "refund",
                id: `re_${randomUUID().replaceAll("-", "")}`,
                amount,
                status: "succeeded",
                currency: "usd",
                livemode: false,
                payment_intent: g.pi,
              },
            },
          }),
        });

        const claim = await claimEvent(db, event.id);

        const service = async (sql: string, values: unknown[]) => {
          await role(db, null);
          await db.query("select set_config('app.current_tenant_id','',true)");
          await role(db, "service_role");

          return outcomeOf(await attempt(db, sql, values));
        };

        await service("select public.defer_payment_event($1,$2) r", [
          event.id,
          claim.attempt,
        ]);

        const deferred = await service(
          "select public.claim_deferred_refund($1) r",
          [event.id],
        );

        await service("select public.reduce_deferred_refund($1,$2) r", [
          event.id,
          deferred.attempt,
        ]);
      });

      return await head(g);
    }

    function single(
      g: Gift,
      key: string,
      version: number,
      parent?: string,
      review?: Record<string, string> | boolean,
      copy?: boolean,
    ) {
      const args = requestReceiptResendArgs({
        tenantId: g.tenantId,
        donationId: g.donationId,
        stagedGiftId: g.stagedGiftId,
        requestKey: key,
        resendOf: parent ?? null,
        surface: "contribution_hub",
        expectedFactsVersion: version,
        ...(review === true || review === false
          ? { copy: review }
          : { evidence: review, copy }),
      });

      return commit(() =>
        asCaller(
          db,
          g.finance,
          "select public.request_receipt_resend($1,$2,$3,$4,$5,$6,$7::jsonb) r",
          Object.values(args),
        ),
      );
    }

    function batch(
      g: Gift,
      key: string,
      version: number,
      parent?: string,
      receiptStatus = parent ? "sent" : "pending",
    ) {
      const record = {
        id: g.donationId,
        stagedGiftId: g.stagedGiftId,
        receiptStatus,
        expectedFactsVersion: version,
        resendOf: parent,
      };

      const args = requestReceiptResendsArgs({
        tenantId: g.tenantId,
        confirmationToken: key,
        reason: "Confirmed receipt",
        records: [record],
      });

      return commit(() =>
        asCaller(
          db,
          g.finance,
          "select public.request_receipt_resends($1,$2,$3::jsonb,$4,$5,$6,$7,$8) r",
          [
            args.p_tenant_id,
            args.p_batch_key,
            JSON.stringify(args.p_items),
            args.p_reason,
            args.p_source_surface,
            args.p_selection,
            args.p_preview,
            args.p_confirmation,
          ],
        ),
      );
    }

    async function dispatches(g: Gift) {
      const result = await db.query(
        "select id, context from public.workflow_dispatch_requests where tenant_id=$1 and subject_id=$2 and workflow_name=$3 order by created_at",
        [g.tenantId, g.stagedGiftId, CONTRIBUTION_RECEIPT_RESEND_EVENT],
      );

      const rows = readRows(result.rows);

      if (!rows.every(isDispatch)) {
        throw new TypeError("Expected receipt dispatch rows");
      }

      return rows;
    }

    async function logs(g: Pick<Gift, "tenantId" | "stagedGiftId">) {
      const result = await db.query(
        "select id, status, resend_of, idempotency_key, metadata, consent, error_code, resend_message_id, sent_at, requested_at from public.email_send_logs where tenant_id=$1 and staged_gift_id=$2 and purpose='receipt' order by requested_at, id",
        [g.tenantId, g.stagedGiftId],
      );

      const rows = readRows(result.rows);

      if (!rows.every(isDelivery)) {
        throw new TypeError("Expected receipt delivery rows");
      }

      return rows;
    }

    async function secondDelivery(g: Gift, first: Delivery) {
      const rows = await logs(g);
      expect(rows).toHaveLength(2);
      expect(rows).toContainEqual(
        expect.objectContaining({
          id: first.id,
          idempotency_key: first.idempotency_key,
        }),
      );

      return requiredFixture(rows.find((row) => row.id !== first.id));
    }

    function run(
      g: Gift,
      id: string,
      workerClient = receiptClient(client, "resend"),
    ) {
      return processReceiptResend(
        {
          tenantId: g.tenantId,
          workflowName: CONTRIBUTION_RECEIPT_RESEND_EVENT,
          schemaVersion: 1,
          subject: { type: "staged_gift", id: g.stagedGiftId },
          dispatchRequestId: id,
        },
        `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${id}`,
        { client: workerClient, mail },
      );
    }

    async function staffDelivery(g: Gift) {
      const session = sessionClient(
        ADMIN_URL,
        await humanContext(db, g.finance),
      );

      const staffClient = createFakeSupabaseClient(async (input, init) => {
        const { origin, pathname, searchParams } = postgrestRequestUrl(input);

        if (
          origin !== FAKE_SUPABASE_URL ||
          init?.method !== "POST" ||
          searchParams.size !== 0 ||
          pathname !== "/rest/v1/rpc/staff_receipt_delivery_states"
        ) {
          throw new Error("Unexpected staff receipt delivery request");
        }

        const params = readRow(await new Response(init.body).json());

        const { data, error } = await session.rpc(
          "staff_receipt_delivery_states",
          params,
        );

        return error
          ? Response.json(error, { status: 400 })
          : Response.json(data);
      });

      const answers = await loadStaffReceiptDeliveryStates(staffClient, [
        g.donationId,
      ]);

      return requiredFixture(answers.get(g.donationId)).delivery;
    }

    async function workflowStates(g: Gift) {
      const read = await commit(() =>
        asCaller(
          db,
          g.finance,
          "select dispatch_request_id, state from public.admin_workflow_run_summaries() where subject_id=$1",
          [g.stagedGiftId],
        ),
      );

      expect(read.ok, read.message).toBe(true);

      return Object.fromEntries(
        read.rows.map((row) => [readText(row.dispatch_request_id), row.state]),
      );
    }

    async function receiptState(g: Gift) {
      const read = await commit(() =>
        asCaller(
          db,
          g.finance,
          "select * from public.staff_receipt_delivery_states($1::uuid[], $2)",
          Object.values(staffReceiptDeliveryStatesArgs([g.donationId])),
        ),
      );

      expect(read.ok, read.message).toBe(true);

      return read.rows[0];
    }

    async function providerEvent(
      delivery: Delivery,
      type: string,
      second: number,
    ) {
      const event = await client.rpc("mail_delivery_apply_event", {
        p_event: {
          event_id: randomUUID(),
          message_id: readText(delivery.resend_message_id),
          type,
          occurred_at: new Date(
            Date.UTC(2026, 0, 1, 0, 0, second),
          ).toISOString(),
        },
      });

      expect(event.error).toBeNull();
      expect(event.data).toMatchObject({ id: delivery.id });
    }

    async function failedReplacement() {
      const g = await setup();
      const current = await refund(g, 500);
      await files.readyFile(g.tenantId, g.stagedGiftId, current.id);
      const queued = outcomeOf(await single(g, randomUUID(), 2));
      await run(g, String(queued.dispatch_request_id));
      const parent = requiredFixture((await logs(g))[0]);
      expect(parent.status).toBe("sent");
      await providerEvent(parent, "email.failed", 2);
      const sentAt: unknown = expect.any(Date);
      await expect(logs(g)).resolves.toMatchObject([
        { id: parent.id, status: "failed", sent_at: sentAt },
      ]);
      await expect(receiptState(g)).resolves.toMatchObject({
        state: "failed",
        receipt_status: "failed",
        facts_version: 2,
        attempt_id: parent.id,
      });

      return { g, parent };
    }

    it.each([
      ["bulk", "mail_delivery_receipt_request_anchored", "email.delivered"],
      ["bulk", "mail_delivery_open_anchored", "email.opened"],
      ["bulk", "mail_delivery_claim_anchored", "email.clicked"],
      ["single", "mail_delivery_claim_anchored", "email.delivered"],
    ])(
      "stops a %s retry when the failed receipt is accepted before %s (%s)",
      async (surface, boundary, proof) => {
        const { g, parent } = await failedReplacement();
        const key = randomUUID();

        const request = () =>
          surface === "bulk"
            ? batch(g, key, 2, parent.id, "failed")
            : single(g, key, 2, parent.id, false);

        const queued = outcomeOf(await request());
        expect(queued).toMatchObject(
          surface === "bulk"
            ? { batch: { summary: { succeeded: 1 } } }
            : { outcome: "queued" },
        );
        const retry = requiredFixture((await dispatches(g)).at(-1));
        const before = transport.calls.length;
        let restored = false;

        const rpc: typeof client.rpc = async (name, args) => {
          if (name === boundary && !restored) {
            await providerEvent(parent, proof, 3);
            restored = true;
          }

          return await client.rpc(name, args);
        };

        await run(g, retry.id, receiptClient({ ...client, rpc }, "resend"));
        expect(restored).toBe(true);
        const deliveries = await logs(g);
        expect(deliveries[0]).toMatchObject({ id: parent.id, status: "sent" });
        expect(transport.calls).toHaveLength(before);
        expect(retry.context).toMatchObject({
          intent: "retry",
          resendOf: parent.id,
        });

        expect({
          child: deliveries[1],
          count: deliveries.length,
        }).toMatchObject(
          boundary === "mail_delivery_claim_anchored"
            ? {
                child: {
                  status: "not_sent",
                  error_code: "receipt_already_accepted",
                  resend_of: parent.id,
                },
              }
            : { count: 1 },
        );

        await expect(receiptState(g)).resolves.toMatchObject({
          state: "sent",
          receipt_status: "sent",
          attempt_id: requiredFixture(deliveries.at(-1)).id,
        });
        await expect(workflowStates(g)).resolves.toMatchObject({
          [retry.id]: "completed",
        });
        expect(outcomeOf(await request())).toMatchObject({ outcome: "replay" });
        await run(g, retry.id);
        expect(transport.calls).toHaveLength(before);
        await expect(dispatches(g)).resolves.toHaveLength(2);
        await expect(logs(g.control)).resolves.toEqual([]);
      },
    );

    it("requires the reviewed copy choice even if provider evidence changes before submission", async () => {
      const { g, parent } = await failedReplacement();
      await expect(
        single(g, randomUUID(), 2, parent.id, true),
      ).resolves.toMatchObject({
        ok: false,
        code: "40001",
      });
      await providerEvent(parent, "email.delivered", 3);

      for (const choice of [false, undefined]) {
        await expect(
          single(g, randomUUID(), 2, parent.id, choice),
        ).resolves.toMatchObject({
          ok: false,
          code: "40001",
        });
      }

      expect(
        outcomeOf(await batch(g, randomUUID(), 2, parent.id, "failed")),
      ).toMatchObject({
        batch: { summary: { skipped: 1 } },
      });
      await expect(dispatches(g)).resolves.toHaveLength(1);
      const key = randomUUID();
      const copy = outcomeOf(await single(g, key, 2, parent.id, true));
      await run(g, String(copy.dispatch_request_id));
      await expect(single(g, key, 2, parent.id, false)).resolves.toMatchObject({
        ok: false,
        code: "23505",
      });
      expect(outcomeOf(await single(g, key, 2, parent.id, true))).toMatchObject(
        {
          outcome: "replay",
          dispatch_request_id: copy.dispatch_request_id,
        },
      );
      await expect(logs(g)).resolves.toMatchObject([
        { id: parent.id, status: "sent" },
        { resend_of: parent.id, status: "sent" },
      ]);
    });

    it("retries a still-failed receipt once despite an earlier acceptance timestamp and weaker events", async () => {
      const { g, parent } = await failedReplacement();
      await providerEvent(parent, "email.delivered", 1);
      await providerEvent(parent, "email.sent", 3);
      await providerEvent(parent, "email.delivery_delayed", 4);
      const key = randomUUID();
      const request = () => batch(g, key, 2, parent.id, "failed");
      expect(outcomeOf(await request())).toMatchObject({
        batch: { summary: { succeeded: 1 } },
      });
      const retry = requiredFixture((await dispatches(g)).at(-1));
      const before = transport.calls.length;
      await run(g, retry.id);
      await expect(run(g, retry.id)).resolves.toBe("already_sent");
      expect(outcomeOf(await request())).toMatchObject({ outcome: "replay" });
      expect(transport.calls).toHaveLength(before + 1);
      await expect(logs(g)).resolves.toMatchObject([
        { status: "failed" },
        {
          status: "sent",
          resend_of: parent.id,
          idempotency_key: `${parent.idempotency_key}/resend/${parent.id}`,
        },
      ]);
      expect(retry.context.intent).toBe("retry");
    });

    it("checks a late accepted ancestor through a failed child and retains the true leaf for an approved extra copy", async () => {
      const { g, parent } = await failedReplacement();

      const retry = outcomeOf(
        await single(g, randomUUID(), 2, parent.id, false),
      );

      await run(g, String(retry.dispatch_request_id));
      const second = requiredFixture((await logs(g)).at(-1));
      await providerEvent(second, "email.failed", 3);

      const next = outcomeOf(
        await single(g, randomUUID(), 2, second.id, false),
      );

      const before = transport.calls.length;

      const rpc: typeof client.rpc = async (name, args) => {
        if (name === "mail_delivery_claim_anchored") {
          await providerEvent(parent, "email.delivered", 4);
        }

        return await client.rpc(name, args);
      };

      await run(
        g,
        String(next.dispatch_request_id),
        receiptClient({ ...client, rpc }, "resend"),
      );
      expect(transport.calls).toHaveLength(before);
      const leaf = requiredFixture((await logs(g)).at(-1));
      expect(leaf).toMatchObject({
        resend_of: second.id,
        status: "not_sent",
        error_code: "receipt_already_accepted",
      });
      await expect(receiptState(g)).resolves.toMatchObject({
        state: "sent",
        receipt_status: "sent",
        attempt_id: leaf.id,
        attempted_at: parent.requested_at,
      });
      expect(
        outcomeOf(await batch(g, randomUUID(), 2, leaf.id, "not_sent")),
      ).toMatchObject({
        batch: { summary: { skipped: 1 } },
      });
      await expect(
        single(g, randomUUID(), 2, parent.id, true),
      ).resolves.toMatchObject({
        ok: false,
        code: "40001",
      });
      const copy = outcomeOf(await single(g, randomUUID(), 2, leaf.id, true));
      await run(g, String(copy.dispatch_request_id));
      expect((await logs(g)).at(-1)).toMatchObject({
        status: "sent",
        resend_of: leaf.id,
      });
      expect(transport.calls).toHaveLength(before + 1);
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    it.each(["do_not_contact", "do_not_email"])(
      "allows a suppression repaired by clearing %s without a copy only while no ancestor was accepted",
      async (flag) => {
        const { g, parent } = await failedReplacement();

        const contact = (blocked: boolean) =>
          db.query(
            `update public.donors set ${flag}=$3 where tenant_id=$1 and id=$2`,
            [g.tenantId, g.donorId, blocked],
          );

        await contact(true);

        const request = outcomeOf(
          await single(g, randomUUID(), 2, parent.id, false),
        );

        const before = transport.calls.length;
        await run(g, String(request.dispatch_request_id));
        const suppressed = requiredFixture((await logs(g)).at(-1));
        expect(suppressed).toMatchObject({
          status: "suppressed",
          resend_of: parent.id,
        });
        await expect(receiptState(g)).resolves.toMatchObject({
          state: "withheld",
          receipt_status: "not_sent",
        });
        await contact(false);

        const retry = outcomeOf(
          await single(g, randomUUID(), 2, suppressed.id, false),
        );

        await providerEvent(parent, "email.delivered", 4);
        await run(g, String(retry.dispatch_request_id));
        expect(transport.calls).toHaveLength(before);
        await expect(receiptState(g)).resolves.toMatchObject({
          state: "sent",
          receipt_status: "sent",
          attempt_id: suppressed.id,
        });
        await providerEvent(parent, "email.failed", 5);
        await expect(receiptState(g)).resolves.toMatchObject({
          state: "withheld",
          receipt_status: "not_sent",
        });

        const repaired = outcomeOf(
          await single(g, randomUUID(), 2, suppressed.id, false),
        );

        await run(g, String(repaired.dispatch_request_id));
        expect((await logs(g)).at(-1)).toMatchObject({
          status: "sent",
          resend_of: suppressed.id,
        });
        expect(transport.calls).toHaveLength(before + 1);
      },
    );

    it("rejects a link with no usable mailbox before either command queues, then accepts a repaired contact and preserves replay", async () => {
      const g = await setup();
      const login = await commit(() => person(db, g.side));
      await db.query(
        "update public.donors set email=null where tenant_id=$1 and id=$2",
        [g.tenantId, g.donorId],
      );
      await db.query(
        `insert into public.account_links (tenant_id,user_id,party_id,linked_via)
      select tenant_id,$3,party_id,'account_claim' from public.donors where tenant_id=$1 and id=$2`,
        [g.tenantId, g.donorId, login.user],
      );
      const key = randomUUID();

      for (const address of [null, "   ", "not-an-address"]) {
        await db.query("update auth.users set email=$2 where id=$1", [
          login.user,
          address,
        ]);

        const denied = await commit(() =>
          asCaller(
            db,
            g.finance,
            "select public.request_receipt_resend($1,$2,$3,null,$4,'contribution_hub',null) r",
            [g.tenantId, g.donationId, g.stagedGiftId, key],
          ),
        );

        expect(denied).toMatchObject({
          ok: false,
          message: "receipt_email_unavailable",
        });
        expect(outcomeOf(await batch(g, randomUUID(), 1))).toMatchObject({
          batch: { summary: { succeeded: 0 } },
        });
      }

      await expect(dispatches(g)).resolves.toHaveLength(0);
      await db.query("update auth.users set email=$2 where id=$1", [
        login.user,
        login.email,
      ]);
      await db.query(
        "update public.donors set email='not-an-address' where tenant_id=$1 and id=$2",
        [g.tenantId, g.donorId],
      );
      const other = await commit(() => person(db, g.side));
      await db.query(
        `insert into public.account_links (tenant_id,user_id,party_id,linked_via)
          select tenant_id,$3,party_id,'account_claim' from public.donors where tenant_id=$1 and id=$2`,
        [g.tenantId, g.donorId, other.user],
      );
      await expect(single(g, key, 1)).resolves.toMatchObject({
        ok: false,
        message: "receipt_email_unavailable",
      });
      await expect(dispatches(g)).resolves.toHaveLength(0);
      await db.query(
        "delete from public.account_links where tenant_id=$1 and user_id=$2",
        [g.tenantId, other.user],
      );
      const queued = outcomeOf(await single(g, key, 1));
      expect(queued.outcome).toBe("queued");
      await run(g, String(queued.dispatch_request_id));
      const linked = requiredFixture((await logs(g))[0]);
      expect(linked.status).toBe("sent");
      expect(
        transport.calls.find(
          (c) => c.options.idempotencyKey === linked.idempotency_key,
        )?.options.to,
      ).toMatchObject({ email: login.email });
      await db.query("update auth.users set email=null where id=$1", [
        login.user,
      ]);
      expect(outcomeOf(await single(g, key, 1))).toMatchObject({
        outcome: "replay",
        dispatch_request_id: queued.dispatch_request_id,
      });
      await expect(dispatches(g)).resolves.toHaveLength(1);
      expect(JSON.stringify(await dispatches(g))).not.toContain(login.email);
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    it.each([
      ["the linked login's current address", null],
      ["the donor record's own address first", "donor.record@example.test"],
    ])(
      "sends the receipt to %s after the login's address changed, never the stored copy (AL-2671, FR-37)",
      async (_name, own) => {
        const g = await setup();
        const login = await commit(() => person(db, g.side));
        const stranger = await commit(() => person(db, g.elsewhere));
        const changed = `changed-${randomUUID()}@example.test`;
        await db.query(
          "update public.donors set email=$3 where tenant_id=$1 and id=$2",
          [g.tenantId, g.donorId, own],
        );
        await db.query(
          `insert into public.account_links (tenant_id,user_id,party_id,linked_via)
      select tenant_id,$3,party_id,'account_claim' from public.donors where tenant_id=$1 and id=$2`,
          [g.tenantId, g.donorId, login.user],
        );
        await db.query("update auth.users set email=$2 where id=$1", [
          login.user,
          changed,
        ]);
        const queued = outcomeOf(await single(g, randomUUID(), 1));
        const before = transport.calls.length;
        await run(g, String(queued.dispatch_request_id));
        const sent = transport.calls.slice(before);
        expect(sent.map((call) => call.options.to)).toMatchObject([
          { email: own ?? changed },
        ]);
        expect(JSON.stringify(sent)).not.toContain(login.email);
        expect(JSON.stringify(sent)).not.toContain(stranger.email);
      },
    );

    it("binds a request before the refund, rejects an old confirmation, and returns the original dispatch with today's state on replay", async () => {
      const g = await setup();
      const first = await head(g);
      const key = randomUUID();
      const result = await single(g, key, 1);
      expect(result.ok, result.message).toBe(true);
      const queued = outcomeOf(result);
      await expect(dispatches(g)).resolves.toMatchObject([
        {
          context: {
            factsId: first.id,
            factsVersion: 1,
            donorId: g.donorId,
            intent: "primary",
            resendOf: null,
          },
        },
      ]);

      const crossed = await client.rpc(
        "mail_delivery_receipt_request_anchored",
        receiptRequestArgs(
          {
            tenantId: g.control.tenantId,
            stagedGiftId: g.control.stagedGiftId,
            id: String(queued.dispatch_request_id),
          },
          "receipt_preparation_failed",
        ),
      );

      expect(crossed.data).toMatchObject({ outcome: "inactive" });
      const next = await refund(g, 500);
      expect(next.version).toBe(2);
      await expect(single(g, randomUUID(), 1)).resolves.toMatchObject({
        ok: false,
        code: "40001",
      });
      await expect(single(g, key, 2)).resolves.toMatchObject({
        ok: false,
        code: "23505",
      });
      expect(outcomeOf(await single(g, key, 1))).toMatchObject({
        outcome: "replay",
        dispatch_request_id: queued.dispatch_request_id,
        current: { facts_version: 2 },
      });
      await expect(run(g, String(queued.dispatch_request_id))).resolves.toBe(
        "superseded",
      );
      await expect(logs(g)).resolves.toEqual([]);
      await expect(workflowStates(g)).resolves.toEqual({
        [String(queued.dispatch_request_id)]: "failed",
      });
      await refund(g, 2000);
      expect(outcomeOf(await single(g, key, 1))).toMatchObject({
        outcome: "replay",
        current: { state: "not_due" },
      });
      expect(outcomeOf(await single(g, randomUUID(), 3))).toMatchObject({
        outcome: "not_due",
      });
      await expect(dispatches(g)).resolves.toHaveLength(1);
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    it("requires the same evidence on replay and releases an uncertain predecessor to a distinct primary, never to a child of the old receipt", async () => {
      const g = await setup();
      const initial = await single(g, randomUUID(), 1);
      expect(initial.ok, initial.message).toBe(true);
      await run(g, String(outcomeOf(initial).dispatch_request_id));
      const parent = requiredFixture((await logs(g))[0]);
      await db.query(
        "update public.email_send_logs set status='unknown',resend_message_id=null,sent_at=null where tenant_id=$1 and id=$2",
        [g.tenantId, parent.id],
      );
      const next = await refund(g, 700);
      await files.readyFile(g.tenantId, g.stagedGiftId, next.id);

      const evidence = {
        kind: "provider_case",
        reference: "CASE-800",
        identifier: parent.idempotency_key,
      };

      expect((await single(g, randomUUID(), 2)).ok).toBe(false);
      expect(
        (
          await single(g, randomUUID(), 2, parent.id, {
            ...evidence,
            identifier: "wrong",
          })
        ).ok,
      ).toBe(false);
      const key = randomUUID();
      const reviewed = outcomeOf(await single(g, key, 2, parent.id, evidence));
      await expect(
        single(g, key, 2, parent.id, {
          ...evidence,
          reference: "CASE-801",
        }),
      ).resolves.toMatchObject({ ok: false, code: "23505" });
      await run(g, String(reviewed.dispatch_request_id));
      const current = await secondDelivery(g, parent);
      expect(current).toMatchObject({
        status: "sent",
        resend_of: null,
        idempotency_key: `receipt-reissue/${next.id}`,
      });
      expect(
        (
          await db.query(
            "select child_id from private.receipt_resend_authorizations where tenant_id=$1 and parent_id=$2",
            [g.tenantId, parent.id],
          )
        ).rows,
      ).toEqual([{ child_id: current.id }]);
      expect(
        outcomeOf(await single(g, key, 2, parent.id, evidence)),
      ).toMatchObject({
        outcome: "replay",
        dispatch_request_id: reviewed.dispatch_request_id,
      });
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    async function confirmCopyAfterAcceptance(
      g: Gift,
      parent: Delivery,
      delivery: Delivery,
      current: Awaited<ReturnType<typeof head>>,
    ) {
      await expect(receiptState(g)).resolves.toMatchObject({
        state: "sent",
        receipt_status: "sent",
        attempt_id: delivery.id,
        attempted_at: parent.requested_at,
        reason: null,
      });
      expect(
        outcomeOf(await batch(g, randomUUID(), 1, delivery.id, "not_sent")),
      ).toMatchObject({
        batch: { summary: { skipped: 1, succeeded: 0 } },
      });
      await expect(
        single(g, randomUUID(), 1, delivery.id, false),
      ).resolves.toMatchObject({
        ok: false,
        code: "40001",
      });
      await expect(dispatches(g)).resolves.toHaveLength(2);
      const key = randomUUID();
      const copy = () => batch(g, key, 1, delivery.id);
      expect(outcomeOf(await copy())).toMatchObject({
        batch: { summary: { succeeded: 1 } },
      });
      const dispatch = requiredFixture((await dispatches(g)).at(-1));
      expect(dispatch.context).toMatchObject({
        resendOf: delivery.id,
        intent: "copy",
      });
      await run(g, dispatch.id);
      await expect(run(g, dispatch.id)).resolves.toBe("already_sent");
      expect(outcomeOf(await copy())).toMatchObject({ outcome: "replay" });
      const childKey = `receipt-reissue/${current.id}/resend/${delivery.id}`;
      expect((await logs(g)).at(-1)).toMatchObject({
        resend_of: delivery.id,
        status: "sent",
        idempotency_key: childKey,
      });
      expect(
        transport.calls.filter(
          (call) => call.options.idempotencyKey === childKey,
        ),
      ).toHaveLength(1);
    }

    async function acceptJustBeforeClaim(newer: boolean) {
      const g = await setup();
      const first = outcomeOf(await single(g, randomUUID(), 1));
      await run(g, String(first.dispatch_request_id));
      const parent = requiredFixture((await logs(g))[0]);
      await db.query(
        "update public.email_send_logs set status='unknown',sent_at=null where tenant_id=$1 and id=$2",
        [g.tenantId, parent.id],
      );
      const current = newer ? await refund(g, 400) : await head(g);

      if (newer) {
        await files.readyFile(g.tenantId, g.stagedGiftId, current.id);
      }

      const evidence = {
        kind: "provider_case",
        reference: "CASE-451",
        identifier: parent.idempotency_key,
      };

      const request = (copy?: boolean) =>
        single(g, randomUUID(), current.version, parent.id, evidence, copy);

      await expect(request(true)).resolves.toMatchObject({ ok: false });
      const reviewed = outcomeOf(await request());

      const rpc: typeof client.rpc = async (name, args) => {
        if (name === "mail_delivery_claim_anchored") {
          await providerEvent(parent, "email.delivered", 3);
        }

        return await client.rpc(name, args);
      };

      await run(
        g,
        String(reviewed.dispatch_request_id),
        receiptClient({ ...client, rpc }, "resend"),
      );
      const delivery = await secondDelivery(g, parent);

      const sent = transport.calls.filter(
        (c) => c.options.idempotencyKey === delivery.idempotency_key,
      );

      return { g, parent, delivery, current, sent };
    }

    it("a late acceptance just before claim cancels only a same-version reconciliation (newer version false)", async () => {
      const { g, parent, delivery, current, sent } =
        await acceptJustBeforeClaim(false);

      expect(delivery).toMatchObject({
        status: "not_sent",
        error_code: "receipt_already_accepted",
        resend_of: parent.id,
      });
      expect(sent).toHaveLength(0);
      await confirmCopyAfterAcceptance(g, parent, delivery, current);
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    it("a late acceptance just before claim cancels only a same-version reconciliation (newer version true)", async () => {
      const { g, delivery, current, sent } = await acceptJustBeforeClaim(true);

      expect(delivery).toMatchObject({
        status: "sent",
        resend_of: null,
        idempotency_key: `receipt-reissue/${current.id}`,
      });
      expect(sent).toHaveLength(1);
      await expect(receiptState(g)).resolves.toMatchObject({
        state: "sent",
        facts_version: current.version,
        attempt_id: delivery.id,
      });
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    async function repairedFirstReceipt() {
      const g = await setup();
      const version = await head(g);
      const key = randomUUID();
      const deliveryKey = `donation-receipt/${g.tenantId}/${g.donationId}/${g.stagedGiftId}`;

      for (let failure = 1; failure <= 4; failure += 1) {
        if (failure > 1) {
          await db.query(
            "update private.receipt_reissues set next_attempt_at=clock_timestamp()-interval '1 second' where tenant_id=$1 and successor_facts_id=$2",
            [g.tenantId, version.id],
          );
        }

        const deferred = await client.rpc(
          "mail_delivery_defer_target_anchored",
          {
            p_expected_tenant_id: g.tenantId,
            p_source_id: g.stagedGiftId,
            p_facts_id: version.id,
            p_reason: "sender_missing",
          },
        );

        expect(deferred.error).toBeNull();
        expect(deferred.data).toMatchObject({
          deferred: true,
          failure_count: failure,
          disposition: failure === 4 ? "review" : null,
        });
      }

      const request = () =>
        commit(() =>
          asCaller(
            db,
            g.finance,
            "select public.request_receipt_resend($1,$2,$3,null,$4,'contribution_hub',null) r",
            [g.tenantId, g.donationId, g.stagedGiftId, key],
          ),
        );

      const queued = outcomeOf(await request());
      const id = String(queued.dispatch_request_id);
      expect(queued.outcome).toBe("queued");

      const saved = await db.query(
        `select w.context, q.mail_disposition, q.active_dispatch_id
          from public.workflow_dispatch_requests w
          join private.receipt_reissues q on q.tenant_id=w.tenant_id
          where w.tenant_id=$1 and w.id=$2 and q.successor_facts_id=$3`,
        [g.tenantId, id, version.id],
      );

      expect(saved.rows).toEqual([
        {
          context: {
            donationId: g.donationId,
            requestedBy: g.finance.assignment,
            resendOf: null,
          },
          mail_disposition: "review",
          active_dispatch_id: null,
        },
      ]);

      await run(g, id);

      return { g, id, request, deliveryKey };
    }

    it("preserves the original worker's first send after a missing sender is repaired", async () => {
      const { g, id, request, deliveryKey } = await repairedFirstReceipt();
      expect(outcomeOf(await request())).toMatchObject({
        outcome: "replay",
        dispatch_request_id: id,
      });

      await run(g, id);
      await expect(logs(g)).resolves.toMatchObject([
        {
          idempotency_key: deliveryKey,
          status: "sent",
          resend_of: null,
        },
      ]);
      expect(
        transport.calls.filter((c) => c.options.idempotencyKey === deliveryKey),
      ).toHaveLength(1);
      await expect(
        workflowStates(g),
        "FR-146: a request without a receipt version shows its own delivery's outcome (red on develop: it said processing for good)",
      ).resolves.toEqual({ [id]: "completed" });
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    it("does not open another delivery when a failed first send is confirmed during its original dispatch replay", async () => {
      const { g, id, deliveryKey } = await repairedFirstReceipt();
      const parent = requiredFixture((await logs(g))[0]);
      expect(parent.status).toBe("sent");
      await providerEvent(parent, "email.failed", 2);
      await expect(logs(g)).resolves.toMatchObject([
        { id: parent.id, status: "failed" },
      ]);

      const before = transport.calls.length;
      let restored = false;

      const rpc: typeof client.rpc = async (name, args) => {
        const answer = await client.rpc(name, args);

        if (name !== "mail_delivery_open_anchored" || restored) {
          return answer;
        }

        expect(args?.p_request).toMatchObject({
          submission_key: deliveryKey,
          follow_up: true,
          resend_of: null,
        });
        expect(answer.error).toBeNull();
        await providerEvent(parent, "email.delivered", 3);
        restored = true;

        return answer;
      };

      await run(g, id, receiptClient({ ...client, rpc }, "resend"));
      expect(restored).toBe(true);
      expect(transport.calls).toHaveLength(before);
      await expect(logs(g)).resolves.toMatchObject([
        {
          id: parent.id,
          idempotency_key: deliveryKey,
          status: "sent",
          resend_of: null,
        },
      ]);
      await expect(dispatches(g)).resolves.toMatchObject([{ id }]);
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    it("requires a fresh review of the failed first delivery before retrying it", async () => {
      const { g, id } = await repairedFirstReceipt();
      const parent = requiredFixture((await logs(g))[0]);
      await providerEvent(parent, "email.failed", 2);
      await expect(workflowStates(g)).resolves.toEqual({ [id]: "failed" });
      const before = transport.calls.length;

      await run(g, id);
      expect(transport.calls).toHaveLength(before);
      await expect(logs(g)).resolves.toMatchObject([
        { id: parent.id, status: "failed" },
      ]);

      const next = outcomeOf(
        await single(g, randomUUID(), 1, parent.id, false),
      );

      expect(next.outcome).toBe("queued");
      const retry = String(next.dispatch_request_id);
      expect(retry).not.toBe(id);
      await run(g, retry);
      await run(g, retry);
      expect(transport.calls).toHaveLength(before + 1);
      await expect(logs(g)).resolves.toMatchObject([
        { id: parent.id, status: "failed" },
        { resend_of: parent.id, status: "sent" },
      ]);
      await expect(
        workflowStates(g),
        "FR-146: the later request's delivery says nothing about the first one",
      ).resolves.toEqual({ [id]: "failed", [retry]: "completed" });
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    it("keeps the original unversioned dispatch and refuses its unpinned pending submission after a partial return", async () => {
      const g = await setup();
      const key = `donation-receipt/${g.tenantId}/${g.donationId}/${g.stagedGiftId}`;
      const requestKey = randomUUID();

      const legacy = readRow(
        (
          await db.query(
            `insert into public.workflow_dispatch_requests
        (tenant_id,product_area,workflow_name,subject_type,subject_id,idempotency_key,context)
        values ($1,'contributions',$2,'staged_gift',$3,$4,$5) returning id`,
            [
              g.tenantId,
              CONTRIBUTION_RECEIPT_RESEND_EVENT,
              g.stagedGiftId,
              `receipt-resend/single/${requestKey}`,
              {
                donationId: g.donationId,
                requestedBy: g.finance.assignment,
                resendOf: null,
              },
            ],
          )
        ).rows[0],
      );

      const args = {
        p_expected_tenant_id: g.tenantId,
        p_source_id: g.stagedGiftId,
      };

      const digest = "a".repeat(64);

      const opened = await client.rpc("mail_delivery_open_anchored", {
        ...args,
        p_request: {
          purpose: "receipt",
          source_kind: "staged_gift",
          source_id: g.stagedGiftId,
          staged_gift_id: g.stagedGiftId,
          recipient_kind: "donor",
          recipient_id: g.donorId,
          submission_key: key,
          consent: { allowed: true },
          sender_ready: true,
          follow_up: false,
          request_digest: digest,
          metadata: {},
        },
      });

      expect(opened.error).toBeNull();
      const openedRow = readRow(opened.data);
      expect(openedRow.status).toBe("pending");
      await refund(g, 500);

      const replay = await commit(() =>
        asCaller(
          db,
          g.finance,
          "select public.request_receipt_resend($1,$2,$3,null,$4,'contribution_hub',null) r",
          [g.tenantId, g.donationId, g.stagedGiftId, requestKey],
        ),
      );

      expect(outcomeOf(replay)).toMatchObject({
        outcome: "replay",
        dispatch_request_id: legacy.id,
        current: { facts_version: 2 },
      });
      await expect(run(g, readText(legacy.id))).resolves.toBe("refused");
      await expect(
        workflowStates(g),
        "FR-146: a refused request without a receipt version has failed (red on develop: it said processing for good)",
      ).resolves.toEqual({ [readText(legacy.id)]: "failed" });

      const claim = await client.rpc("mail_delivery_claim_anchored", {
        ...args,
        p_id: openedRow.id,
        p_request_digest: digest,
        p_consent: { allowed: true },
        p_refusal_message: null,
        p_withhold: null,
        p_take_up: true,
      });

      expect(claim.error).toBeNull();
      expect(claim.data).toMatchObject({ claimed: false });
      await expect(logs(g)).resolves.toMatchObject([
        { id: openedRow.id, idempotency_key: key, status: "not_sent" },
      ]);
      expect(
        transport.calls.filter((c) => c.options.idempotencyKey === key),
      ).toEqual([]);
    });

    async function markPickedUp(id: string) {
      const pickedUp = await client.rpc(
        "record_workflow_dispatch_outcome",
        receiptResendPickupArgs({
          dispatchRequestId: id,
          eventId: `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${id}`,
        }),
      );

      expect(pickedUp.error).toBeNull();
    }

    it("FR-146: a request without a receipt version that names a delivery shows the copy sent for it, and one that failed keeps that outcome whatever was sent before it", async () => {
      const { g, id: first } = await repairedFirstReceipt();
      const parent = requiredFixture((await logs(g))[0]);

      const unversioned = async (resendOf: string | null) =>
        readText(
          readRow(
            (
              await db.query(
                `insert into public.workflow_dispatch_requests
                   (tenant_id,product_area,workflow_name,subject_type,subject_id,idempotency_key,context)
                 values ($1,'contributions',$2,'staged_gift',$3,$4,$5) returning id`,
                [
                  g.tenantId,
                  CONTRIBUTION_RECEIPT_RESEND_EVENT,
                  g.stagedGiftId,
                  `receipt-resend/single/${randomUUID()}`,
                  {
                    donationId: g.donationId,
                    requestedBy: g.finance.assignment,
                    resendOf,
                  },
                ],
              )
            ).rows[0],
          ).id,
        );

      const copy = await unversioned(parent.id);
      await run(g, copy);
      await expect(logs(g)).resolves.toMatchObject([
        { id: parent.id, status: "sent" },
        { resend_of: parent.id, status: "sent" },
      ]);

      const exhausted = await unversioned(null);
      await markPickedUp(exhausted);

      const recorded = await client.rpc(
        "mail_delivery_receipt_request_anchored",
        receiptRequestArgs(
          {
            id: exhausted,
            tenantId: g.tenantId,
            stagedGiftId: g.stagedGiftId,
          },
          "receipt_preparation_failed",
        ),
      );

      expect(recorded.error).toBeNull();
      await expect(workflowStates(g)).resolves.toEqual({
        [first]: "completed",
        [copy]: "completed",
        [exhausted]: "failed",
      });
    });

    it("records worker exhaustion for the active dispatch only and allows another review without a late delivery", async () => {
      const g = await setup();
      const initial = await single(g, randomUUID(), 1);
      expect(initial.ok, initial.message).toBe(true);
      await run(g, String(outcomeOf(initial).dispatch_request_id));
      const parent = requiredFixture((await logs(g))[0]);

      const request = outcomeOf(
        await single(g, randomUUID(), 1, parent.id, true),
      );

      const fail = (id = String(request.dispatch_request_id)) =>
        client.rpc(
          "mail_delivery_receipt_request_anchored",
          receiptRequestArgs(
            {
              tenantId: g.tenantId,
              stagedGiftId: g.stagedGiftId,
              id,
            },
            "receipt_preparation_failed",
          ),
        );

      await markPickedUp(String(request.dispatch_request_id));
      expect((await fail()).data).toMatchObject({ outcome: "failed" });

      const state = await receiptState(g);
      expect(state).toMatchObject({
        state: "failed",
        receipt_status: "sent",
        reason: "receipt_preparation_failed",
        attempt_id: parent.id,
      });

      const delivery = requiredFixture(await staffDelivery(g));
      expect(receiptDeliveryMessage(delivery)).toMatch(
        /accepted.*copy.*failed/i,
      );
      expect(receiptDeliveryAction(delivery).description).toMatch(
        /another copy/i,
      );
      expect(receiptDeliveryAction(delivery).sendsCopy).toBe(true);

      const replacement = outcomeOf(
        await single(g, randomUUID(), 1, parent.id, true),
      );

      expect((await fail()).data).toMatchObject({ outcome: "inactive" });
      await run(g, String(request.dispatch_request_id));
      await expect(logs(g)).resolves.toHaveLength(1);
      const secondId = String(replacement.dispatch_request_id);
      await markPickedUp(secondId);
      expect((await fail(secondId)).data).toMatchObject({ outcome: "failed" });
      await run(g, secondId);
      await expect(workflowStates(g)).resolves.toMatchObject({
        [String(request.dispatch_request_id)]: "failed",
        [secondId]: "failed",
      });

      const final = outcomeOf(
        await single(g, randomUUID(), 1, parent.id, true),
      );

      await run(g, String(final.dispatch_request_id));
      await expect(logs(g)).resolves.toHaveLength(2);
      await expect(logs(g.control)).resolves.toEqual([]);

      const expected = {
        [String(outcomeOf(initial).dispatch_request_id)]: "completed",
        [String(request.dispatch_request_id)]: "failed",
        [secondId]: "failed",
        [String(final.dispatch_request_id)]: "completed",
      };

      await expect(workflowStates(g)).resolves.toEqual(expected);
      await providerEvent(await secondDelivery(g, parent), "email.failed", 2);
      await expect(workflowStates(g)).resolves.toEqual({
        ...expected,
        [String(final.dispatch_request_id)]: "failed",
      });
    });

    async function sweepOnly(g: Gift, afterSelection?: () => Promise<void>) {
      const rpc: typeof client.rpc = async (name, args) => {
        const answer = await client.rpc(name, args);

        if (name !== "mail_delivery_sweep" || answer.error) {
          return answer;
        }

        await afterSelection?.();
        const data = readRow(answer.data);

        for (const field of [
          "rows",
          "targets",
          "reissues",
          "receipt_requests",
        ]) {
          const rows = data[field] ?? [];

          if (!Array.isArray(rows)) {
            throw new TypeError("Expected an array of mail sweep rows");
          }

          data[field] = readRows(rows).filter(
            (r) =>
              r.tenant_id === g.tenantId && r.staged_gift_id === g.stagedGiftId,
          );
        }

        return answer;
      };

      return await runMailPart({
        supabaseAdmin: { ...client, rpc },
        deps: mail,
        limit: 200,
      });
    }

    it("keeps expired and replaced receipt requests separate from a later successful copy", async () => {
      const g = await setup();
      const initial = outcomeOf(await single(g, randomUUID(), 1));
      await run(g, String(initial.dispatch_request_id));
      const parent = requiredFixture((await logs(g))[0]);

      const delayedCopy = async (failures: number) => {
        const copy = outcomeOf(
          await single(g, randomUUID(), 1, parent.id, true),
        );

        const id = String(copy.dispatch_request_id);
        await markPickedUp(id);
        await db.query(
          "update private.receipt_reissues set dispatch_until=clock_timestamp()-interval '1 second', failure_count=$3 where tenant_id=$1 and active_dispatch_id=$2",
          [g.tenantId, id, failures],
        );

        return id;
      };

      const replaced = await delayedCopy(0);
      const expired = await delayedCopy(3);
      await sweepOnly(g);
      const next = await delayedCopy(3);
      await sweepOnly(g);

      const final = outcomeOf(
        await single(g, randomUUID(), 1, parent.id, true),
      );

      await run(g, String(final.dispatch_request_id));
      await expect(logs(g)).resolves.toHaveLength(2);
      await expect(workflowStates(g)).resolves.toEqual({
        [String(initial.dispatch_request_id)]: "completed",
        [replaced]: "failed",
        [expired]: "failed",
        [next]: "failed",
        [String(final.dispatch_request_id)]: "completed",
      });
    });

    it("keeps a staff request for the new label on one delivery when a label sweep runs before the worker", async () => {
      const g = await setup(true);
      await db.query(
        `update public.parties p set do_not_publish=true from public.missionaries m
        where (m.tenant_id,m.id)=($1,$2) and (p.tenant_id,p.id)=(m.tenant_id,m.party_id)`,
        [g.tenantId, g.missionary],
      );
      await db.query("select private.process_receipt_reissues(200)");
      const current = await head(g);
      expect(current.version).toBe(2);

      const file = await files.readyFile(
        g.tenantId,
        g.stagedGiftId,
        current.id,
      );

      files.projections.set(
        file.storage_key,
        receiptProjectionDigest([[1, "Project"]]),
      );
      const request = outcomeOf(await single(g, randomUUID(), current.version));
      expect(request.outcome).toBe("queued");
      await expect(sweepOnly(g)).resolves.toMatchObject({ listed: 0 });
      await run(g, String(request.dispatch_request_id));
      await expect(logs(g)).resolves.toMatchObject([
        {
          status: "sent",
          idempotency_key: `receipt-reissue/${current.id}`,
          metadata: { receipt_dispatch_id: request.dispatch_request_id },
        },
      ]);
      await expect(
        single(g, randomUUID(), current.version),
      ).resolves.toMatchObject({
        ok: false,
        code: "40001",
      });
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    it("drops a selected version overtaken by a refund and races a staff request with the schedule on one replacement key", async () => {
      const g = await setup();
      const first = await head(g);
      await sweepOnly(g, async () => {
        const second = await refund(g, 500);
        await files.readyFile(g.tenantId, g.stagedGiftId, second.id);
      });
      await expect(logs(g)).resolves.toEqual([]);
      expect(
        transport.calls.some(
          (c) => c.options.idempotencyKey === `receipt-reissue/${first.id}`,
        ),
      ).toBe(false);
      const current = await head(g);
      let dispatch = "";
      await sweepOnly(g, async () => {
        const request = outcomeOf(
          await single(g, randomUUID(), current.version),
        );

        dispatch = String(request.dispatch_request_id);
        expect(
          outcomeOf(await batch(g, randomUUID(), current.version)),
        ).toMatchObject({ batch: { summary: { skipped: 1 } } });
      });
      await expect(run(g, dispatch)).resolves.toBe("already_sent");
      const key = `receipt-reissue/${current.id}`;
      await expect(logs(g)).resolves.toMatchObject([
        {
          status: "sent",
          idempotency_key: key,
          resend_of: null,
          metadata: { receipt_dispatch_id: dispatch },
        },
      ]);
      expect(
        transport.calls.filter((c) => c.options.idempotencyKey === key),
      ).toHaveLength(1);
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    async function loseCopyClaim(g: Gift, leaf: string) {
      const dispatch = outcomeOf(await single(g, randomUUID(), 1, leaf, true));

      const fault = new Error("Lost claim response");

      const rpc: typeof client.rpc = async (name, args) => {
        const answer = await client.rpc(name, args);

        if (
          name === "mail_delivery_claim_anchored" &&
          isRecord(answer.data) &&
          Boolean(answer.data.claimed)
        ) {
          throw fault;
        }

        return answer;
      };

      const failed = run(
        g,
        String(dispatch.dispatch_request_id),
        new FaultClient(
          receiptFetch({ ...client, rpc }, "resend", fault),
          "mail_delivery_claim_anchored",
        ),
      );

      await expect(failed).rejects.toThrow("Lost claim response");
      await expect(failed).rejects.toBe(fault);

      return requiredFixture((await logs(g)).at(-1));
    }

    it("reuses the exact child and attachment after a lost claim and stops take-up 23 hours after the original request", async () => {
      const g = await setup();
      const first = outcomeOf(await single(g, randomUUID(), 1));
      await run(g, String(first.dispatch_request_id));
      const parent = requiredFixture((await logs(g))[0]);

      const stalled = await loseCopyClaim(g, parent.id);
      expect(stalled).toMatchObject({
        status: "submitting",
        resend_of: parent.id,
      });
      await db.query(
        "update public.email_send_logs set claimed_at=clock_timestamp()-interval '11 minutes' where tenant_id=$1 and id=$2",
        [g.tenantId, stalled.id],
      );
      await expect(sweepOnly(g)).resolves.toMatchObject({
        sent: 1,
        failures: 0,
      });
      const copy = requiredFixture((await logs(g)).at(-1));
      expect(copy).toMatchObject({
        id: stalled.id,
        status: "sent",
        idempotency_key: stalled.idempotency_key,
      });
      expect(
        transport.calls.filter(
          (c) => c.options.idempotencyKey === copy.idempotency_key,
        ),
      ).toHaveLength(1);
      const expired = await loseCopyClaim(g, copy.id);
      await db.query(
        "update public.email_send_logs set requested_at=clock_timestamp()-interval '23 hours',claimed_at=clock_timestamp()-interval '11 minutes' where tenant_id=$1 and id=$2",
        [g.tenantId, expired.id],
      );
      await sweepOnly(g);
      expect((await logs(g)).find((l) => l.id === expired.id)).toMatchObject({
        id: expired.id,
        status: "unknown",
        error_code: "outcome_unknown",
      });
      expect(
        transport.calls.filter(
          (c) => c.options.idempotencyKey === expired.idempotency_key,
        ),
      ).toEqual([]);
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    it("reconciles an unknown approved copy only with its own evidence and a fresh explicit copy choice", async () => {
      const g = await setup();
      const first = outcomeOf(await single(g, randomUUID(), 1));
      await run(g, String(first.dispatch_request_id));
      const original = requiredFixture((await logs(g))[0]);
      const missed = await loseCopyClaim(g, original.id);
      await db.query(
        `update public.email_send_logs
            set requested_at=clock_timestamp()-interval '23 hours',
                claimed_at=clock_timestamp()-interval '11 minutes'
          where tenant_id=$1 and id=$2`,
        [g.tenantId, missed.id],
      );
      await sweepOnly(g);
      expect((await logs(g)).find((l) => l.id === missed.id)).toMatchObject({
        status: "unknown",
        resend_of: original.id,
        resend_message_id: null,
      });

      const evidence = {
        kind: "provider_case",
        reference: "CASE-729",
        identifier: missed.idempotency_key,
      };

      for (const choice of [false, undefined]) {
        await expect(
          single(g, randomUUID(), 1, missed.id, evidence, choice),
        ).resolves.toMatchObject({ ok: false });
      }

      expect(
        outcomeOf(await batch(g, randomUUID(), 1, missed.id, "failed")),
      ).toMatchObject({ batch: { summary: { skipped: 1, succeeded: 0 } } });
      await expect(
        single(g, randomUUID(), 1, missed.id, true),
      ).resolves.toMatchObject({
        ok: false,
        code: "23514",
      });
      const wrong = { ...evidence, identifier: original.idempotency_key };
      await expect(
        single(g, randomUUID(), 1, missed.id, wrong, true),
      ).resolves.toMatchObject({ ok: false });
      await expect(dispatches(g)).resolves.toHaveLength(2);

      const delivery = await staffDelivery(g);
      const key = randomUUID();
      const request = () => single(g, key, 1, missed.id, evidence, true);
      const reviewed = await request();
      expect(reviewed.ok, reviewed.message).toBe(true);
      expect(delivery).toMatchObject({
        state: "unknown",
        attemptId: missed.id,
        factsVersion: 1,
        previouslyAccepted: true,
      });
      expect(receiptDeliveryAction(requiredFixture(delivery)).blocked).toBe(
        true,
      );

      const id = String(outcomeOf(reviewed).dispatch_request_id);
      const dispatch = requiredFixture((await dispatches(g)).at(-1));
      expect(dispatch.context).toMatchObject({
        resendOf: missed.id,
        donorId: g.donorId,
        factsId: readRow(original.metadata).receipt_facts_id,
        factsVersion: 1,
      });
      expect(JSON.stringify(dispatch)).not.toContain(evidence.reference);
      expect(JSON.stringify(dispatch)).not.toContain(evidence.identifier);

      for (const [version, parent, proof, copy] of [
        [1, missed.id, evidence, false],
        [1, missed.id, { ...evidence, reference: "CASE-730" }, true],
        [1, missed.id, wrong, true],
        [2, missed.id, evidence, true],
        [1, original.id, evidence, true],
      ] as const) {
        await expect(
          single(g, key, version, parent, proof, copy),
        ).resolves.toMatchObject({ ok: false, code: "23505" });
      }

      await expect(run(g, id)).resolves.toBe("sent");
      expect(outcomeOf(await request())).toMatchObject({
        outcome: "replay",
        dispatch_request_id: id,
      });
      await expect(run(g, id)).resolves.toBe("already_sent");
      await expect(dispatches(g)).resolves.toHaveLength(3);
      const replacement = requiredFixture((await logs(g)).at(-1));
      expect(replacement).toMatchObject({
        status: "sent",
        resend_of: missed.id,
        metadata: {
          receipt_dispatch_id: id,
          receipt_facts_id: readRow(original.metadata).receipt_facts_id,
          receipt_file_id: g.fileId,
        },
      });

      const proof = await db.query(
        `select evidence_ref, provider_identifier, child_id
           from private.receipt_resend_authorizations
          where (tenant_id, staged_gift_id, donor_id, parent_id)=($1,$2,$3,$4)`,
        [g.tenantId, g.stagedGiftId, g.donorId, missed.id],
      );

      expect(proof.rows).toEqual([
        {
          evidence_ref: evidence.reference,
          provider_identifier: evidence.identifier,
          child_id: replacement.id,
        },
      ]);

      const calls = transport.calls
        .map((call) => call.options)
        .filter((o) => o.idempotencyKey?.startsWith(original.idempotency_key));

      expect(calls.map((o) => o.idempotencyKey)).toEqual([
        original.idempotency_key,
        `${original.idempotency_key}/resend/${missed.id}`,
      ]);
      expect(calls[1]?.attachments).toEqual(calls[0]?.attachments);
      expect(calls[1]?.to).toEqual(calls[0]?.to);
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    async function uncertainReplacementCopy() {
      const g = await setup();
      const current = await refund(g, 500);
      await files.readyFile(g.tenantId, g.stagedGiftId, current.id);
      const first = outcomeOf(await single(g, randomUUID(), 2));
      await run(g, String(first.dispatch_request_id));
      const original = requiredFixture((await logs(g))[0]);

      const copy = outcomeOf(
        await single(g, randomUUID(), 2, original.id, true),
      );

      await run(g, String(copy.dispatch_request_id));
      const parent = await secondDelivery(g, original);
      await db.query(
        "update public.email_send_logs set status='unknown',sent_at=null where tenant_id=$1 and id=$2",
        [g.tenantId, parent.id],
      );
      const key = randomUUID();

      const evidence = {
        kind: "provider_case",
        reference: "CASE-731",
        identifier: readText(parent.resend_message_id),
      };

      const request = () => single(g, key, 2, parent.id, evidence, true);

      return { g, parent, request };
    }

    async function expectStoppedCopy(
      g: Gift,
      parent: Delivery,
      before: number,
      boundary: string,
    ) {
      const deliveries = await logs(g);
      expect(deliveries[1]).toMatchObject({ id: parent.id, status: "sent" });

      expect({
        child: deliveries[2],
        count: deliveries.length,
      }).toMatchObject(
        boundary === "mail_delivery_claim_anchored"
          ? {
              child: {
                status: "not_sent",
                error_code: "receipt_already_accepted",
                resend_of: parent.id,
              },
            }
          : { count: 2 },
      );

      await expect(receiptState(g)).resolves.toMatchObject({
        state: "sent",
        attempt_id: requiredFixture(deliveries.at(-1)).id,
      });
      expect(transport.calls).toHaveLength(before);
      await expect(logs(g.control)).resolves.toEqual([]);
    }

    it("stops an unknown approved copy accepted before reservation", async () => {
      const { g, parent, request } = await uncertainReplacementCopy();
      const before = transport.calls.length;

      await providerEvent(parent, "email.delivered", 3);
      await expect(request()).resolves.toMatchObject({
        ok: false,
        code: "40001",
      });
      await expect(dispatches(g)).resolves.toHaveLength(2);
      await expectStoppedCopy(g, parent, before, "reservation");
    });

    it.each([
      "mail_delivery_receipt_request_anchored",
      "mail_delivery_open_anchored",
      "mail_delivery_claim_anchored",
    ])(
      "stops an unknown approved copy accepted before %s",
      async (boundary) => {
        const { g, parent, request } = await uncertainReplacementCopy();
        const before = transport.calls.length;

        const reviewed = await request();
        expect(reviewed.ok, reviewed.message).toBe(true);
        const id = String(outcomeOf(reviewed).dispatch_request_id);
        let accepted = false;

        const rpc: typeof client.rpc = async (name, args) => {
          if (name === boundary && !accepted) {
            await providerEvent(parent, "email.delivered", 3);
            accepted = true;
          }

          return await client.rpc(name, args);
        };

        await run(g, id, receiptClient({ ...client, rpc }, "resend"));
        expect(accepted).toBe(true);
        expect(outcomeOf(await request())).toMatchObject({
          outcome: "replay",
        });
        await run(g, id);
        await expectStoppedCopy(g, parent, before, boundary);
      },
    );

    it.each(["version", "authorization"])(
      "withholds an unknown approved copy when its %s no longer matches at claim",
      async (changed) => {
        const { g, parent, request } = await uncertainReplacementCopy();
        const reviewed = await request();
        expect(reviewed.ok, reviewed.message).toBe(true);
        const id = String(outcomeOf(reviewed).dispatch_request_id);
        const before = transport.calls.length;

        const invalidateProof = async () => {
          const change =
            changed === "version"
              ? await db.query(
                  `update public.workflow_dispatch_requests
                    set context = context || '{"factsVersion":1}'::jsonb
                  where tenant_id=$1 and id=$2`,
                  [g.tenantId, id],
                )
              : await db.query(
                  `update private.receipt_resend_authorizations set child_id=null
                  where tenant_id=$1 and parent_id=$2 and child_id is not null`,
                  [g.tenantId, parent.id],
                );

          expect(change.rowCount).toBe(1);
        };

        const rpc: typeof client.rpc = async (name, args) => {
          if (name === "mail_delivery_claim_anchored") {
            await invalidateProof();
          }

          return await client.rpc(name, args);
        };

        await run(g, id, receiptClient({ ...client, rpc }, "resend"));
        expect((await logs(g)).at(-1)).toMatchObject({
          status: "not_sent",
          error_code: "receipt_proof_failed",
          resend_of: parent.id,
        });
        expect(transport.calls).toHaveLength(before);
      },
    );

    it("distinguishes a pinned request that expired before any claim from an uncertain handoff", async () => {
      const g = await setup();
      const queued = outcomeOf(await single(g, randomUUID(), 1));

      const fault = new Error("Stopped before first claim");

      const rpc: typeof client.rpc = async (name, args) => {
        if (name === "mail_delivery_claim_anchored") {
          throw fault;
        }

        return await client.rpc(name, args);
      };

      const failed = run(
        g,
        String(queued.dispatch_request_id),
        new FaultClient(
          receiptFetch({ ...client, rpc }, "resend", fault),
          "mail_delivery_claim_anchored",
        ),
      );

      await expect(failed).rejects.toThrow("Stopped before first claim");
      await expect(failed).rejects.toBe(fault);
      const opened = requiredFixture((await logs(g))[0]);
      expect(opened.status).toBe("pending");
      await db.query(
        "update public.email_send_logs set requested_at=clock_timestamp()-interval '23 hours' where tenant_id=$1 and id=$2",
        [g.tenantId, opened.id],
      );
      await sweepOnly(g);
      await expect(logs(g)).resolves.toMatchObject([
        { id: opened.id, status: "not_sent", error_code: "not_taken_up" },
      ]);
      expect(
        transport.calls.filter(
          (c) => c.options.idempotencyKey === opened.idempotency_key,
        ),
      ).toEqual([]);

      const retry = outcomeOf(
        await single(g, randomUUID(), 1, opened.id, false),
      );

      await run(g, String(retry.dispatch_request_id));
      expect((await logs(g)).at(-1)).toMatchObject({
        status: "sent",
        resend_of: opened.id,
      });
      expect(requiredFixture((await dispatches(g)).at(-1)).context.intent).toBe(
        "retry",
      );
      await expect(workflowStates(g)).resolves.toEqual({
        [String(queued.dispatch_request_id)]: "failed",
        [String(retry.dispatch_request_id)]: "completed",
      });
    });

    it("keeps a dispatched copy recoverable after a crash before open and refuses duplicate events and changed consent", async () => {
      const g = await setup();
      const first = outcomeOf(await single(g, randomUUID(), 1));
      await run(g, String(first.dispatch_request_id));
      const parent = requiredFixture((await logs(g))[0]);

      const request = outcomeOf(
        await single(g, randomUUID(), 1, parent.id, true),
      );

      const id = String(request.dispatch_request_id);

      const readRequest = async () => {
        const result = await db.query(
          "select * from public.workflow_dispatch_requests where tenant_id=$1 and id=$2",
          [g.tenantId, id],
        );

        const row = readRow(result.rows[0]);
        const timestamp = z.date().transform((date) => date.toISOString());

        return mapWorkflowDispatchRequestRow(
          workflowDispatchRequestRowSchema.parse({
            ...row,
            created_at: timestamp.parse(row.created_at),
            updated_at: timestamp.parse(row.updated_at),
            next_attempt_at: timestamp.parse(row.next_attempt_at),
            dispatched_at: timestamp.nullable().parse(row.dispatched_at),
            dead_letter_at: timestamp.nullable().parse(row.dead_letter_at),
          }),
        );
      };

      const eventId = `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${id}`;

      const handoff = vi
        .fn()
        .mockRejectedValueOnce(new Error("Unavailable"))
        .mockResolvedValueOnce({ ids: [eventId] });

      const deps = {
        client: receiptClient(client, "resend"),
        dispatcher: createWorkflowDispatcher({ send: handoff }),
      };

      await expect(
        dispatchLedgerRequest(deps, await readRequest()),
      ).resolves.toMatchObject({ outcome: "failed" });
      await expect(
        dispatchLedgerRequest(deps, await readRequest()),
      ).resolves.toMatchObject({ outcome: "dispatched" });
      expect(handoff).toHaveBeenLastCalledWith({
        id: eventId,
        name: CONTRIBUTION_RECEIPT_RESEND_EVENT,
        data: {
          tenantId: g.tenantId,
          workflowName: CONTRIBUTION_RECEIPT_RESEND_EVENT,
          schemaVersion: 1,
          dispatchRequestId: id,
          subject: { type: "staged_gift", id: g.stagedGiftId },
        },
      });
      await expect(logs(g)).resolves.toHaveLength(1);

      await expect(workflowStates(g)).resolves.toMatchObject({
        [id]: "processing",
      });

      const fault = new Error("Worker stopped before open");

      const rpc: typeof client.rpc = async (name, args) => {
        if (name === "mail_delivery_receipt_request_anchored") {
          throw fault;
        }

        return await client.rpc(name, args);
      };

      const failed = run(
        g,
        id,
        new FaultClient(
          receiptFetch({ ...client, rpc }, "resend", fault),
          "mail_delivery_receipt_request_anchored",
        ),
      );

      await expect(failed).rejects.toThrow("Worker stopped before open");
      await expect(failed).rejects.toBe(fault);
      await expect(logs(g)).resolves.toHaveLength(1);
      await db.query(
        "update private.receipt_reissues set dispatch_until=clock_timestamp()-interval '1 second' where tenant_id=$1 and active_dispatch_id=$2",
        [g.tenantId, id],
      );
      await db.query(
        `insert into public.email_suppressions (tenant_id,email,suppression_type,source)
           select tenant_id,email,'unsubscribe','resend' from public.donors where tenant_id=$1 and id=$2`,
        [g.tenantId, g.donorId],
      );
      await expect(sweepOnly(g)).resolves.toMatchObject({
        sent: 1,
        failures: 0,
      });
      await run(g, id);
      const copy = await secondDelivery(g, parent);
      expect(copy).toMatchObject({
        status: "sent",
        resend_of: parent.id,
        consent: { allowed: true, suppressions: [{ type: "unsubscribe" }] },
      });
      expect(
        transport.calls.filter(
          (c) => c.options.idempotencyKey === copy.idempotency_key,
        ),
      ).toHaveLength(1);

      const blocked = outcomeOf(
        await single(g, randomUUID(), 1, copy.id, true),
      );

      await db.query(
        "update public.donors set do_not_contact=true where tenant_id=$1 and id=$2",
        [g.tenantId, g.donorId],
      );
      await run(g, String(blocked.dispatch_request_id));
      const refusal = requiredFixture((await logs(g)).at(-1));
      expect(refusal).toMatchObject({
        status: "suppressed",
        resend_of: copy.id,
        consent: { allowed: false },
      });
      expect(
        transport.calls.filter(
          (c) => c.options.idempotencyKey === refusal.idempotency_key,
        ),
      ).toEqual([]);
      await expect(logs(g.control)).resolves.toEqual([]);
    });

    it("never treats v1 as a copy parent for v2 and sends the reviewed v2 PDF once per leaf across single and bulk replays", async () => {
      const g = await setup();
      const first = await head(g);
      const firstRequest = await single(g, randomUUID(), 1);
      expect(firstRequest.ok, firstRequest.message).toBe(true);
      const initial = outcomeOf(firstRequest);
      await run(g, String(initial.dispatch_request_id));
      const v1 = requiredFixture((await logs(g))[0]);
      expect(v1).toMatchObject({
        status: "sent",
        idempotency_key: `receipt-reissue/${first.id}`,
      });
      const next = await refund(g, 700);
      const pdf = await files.readyFile(g.tenantId, g.stagedGiftId, next.id);
      await expect(
        single(g, randomUUID(), 2, v1.id, true),
      ).resolves.toMatchObject({
        ok: false,
        code: "40001",
      });
      expect(outcomeOf(await batch(g, randomUUID(), 2, v1.id))).toMatchObject({
        batch: { summary: { succeeded: 0 } },
      });
      const primary = outcomeOf(await single(g, randomUUID(), 2));
      await run(g, String(primary.dispatch_request_id));
      const v2 = await secondDelivery(g, v1);
      const base = `receipt-reissue/${next.id}`;
      expect(v2).toMatchObject({
        status: "sent",
        resend_of: null,
        idempotency_key: base,
        metadata: { receipt_file_id: pdf.id },
      });
      const key = randomUUID();
      const copy = outcomeOf(await batch(g, key, 2, v2.id));
      expect(copy).toMatchObject({ batch: { summary: { succeeded: 1 } } });
      const dispatch = requiredFixture((await dispatches(g)).at(-1));
      expect(dispatch.context).toMatchObject({
        factsId: next.id,
        resendOf: v2.id,
        intent: "copy",
      });
      expect(
        outcomeOf(await single(g, randomUUID(), 2, v2.id, true)),
      ).toMatchObject({
        outcome: "in_progress",
      });
      await Promise.all([run(g, dispatch.id), run(g, dispatch.id)]);
      await expect(run(g, dispatch.id)).resolves.toBe("already_sent");
      expect(outcomeOf(await batch(g, key, 2, v2.id))).toMatchObject({
        outcome: "replay",
      });
      await expect(batch(g, key, 1, v2.id)).resolves.toMatchObject({
        ok: false,
        code: "23505",
      });
      await expect(batch(g, key, 2, v1.id)).resolves.toMatchObject({
        ok: false,
        code: "23505",
      });
      const keyOfCopy = `${base}/resend/${v2.id}`;
      await expect(logs(g)).resolves.toMatchObject([
        v1,
        v2,
        {
          status: "sent",
          resend_of: v2.id,
          idempotency_key: keyOfCopy,
          metadata: { receipt_file_id: pdf.id, receipt_facts_id: next.id },
        },
      ]);

      const calls = transport.calls
        .map((c) => c.options)
        .filter((o) => o.idempotencyKey?.startsWith(base));

      expect(calls.map((c) => c.idempotencyKey)).toEqual([base, keyOfCopy]);
      expect(calls[1]?.attachments).toEqual(calls[0]?.attachments);
      expect(calls[1]?.attachments?.[0]?.filename).toMatch(/-v2\.pdf$/);
      await expect(logs(g.control)).resolves.toEqual([]);
    });
  },
);
