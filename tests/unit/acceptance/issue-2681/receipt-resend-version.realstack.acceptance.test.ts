import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  outcomeOf,
  person,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
} from "./wp8a-rest2a-harness";
import { receiptFiles } from "./wp8b-3-mail-file-fixture";
import { mailDeps, provider, serviceClient } from "./wp8b-3-p3-harness";
import { requestReceiptResendsArgs } from "../../../../packages/api/src/admin/contribution-batches/command-args";
import { CONTRIBUTION_RECEIPT_RESEND_EVENT } from "../../../../packages/api/src/workflows/events";
import { processReceiptResend } from "../../../../packages/api/src/workflows/functions/mail-schedule";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "receipt requests follow the reviewed version and delivery on the staff session",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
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

    afterAll(async () => {
      await db.end();
      vi.unstubAllGlobals();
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

    async function setup() {
      const { A, B } = await commit(() => seedTwoTenants(db));
      const finance = await commit(() => staff(db, A, "finance"));
      const control = await files.posted(B);
      const gift = await files.posted(A);

      return { ...gift, side: A, finance, control };
    }

    type Gift = Awaited<ReturnType<typeof setup>>;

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

    async function head(g: Gift) {
      return (
        await db.query(
          `select f.id, f.facts_version as version from public.gift_receipt_facts f
        join public.posted_gifts g on (g.tenant_id,g.id)=(f.tenant_id,f.posted_gift_id)
        where g.tenant_id=$1 and g.staged_gift_id=$2 order by f.facts_version desc limit 1`,
          [g.tenantId, g.stagedGiftId],
        )
      ).rows[0] as { id: string; version: number };
    }

    function single(
      g: Gift,
      key: string,
      version: number,
      parent?: string,
      evidence?: Record<string, string>,
    ) {
      return commit(() =>
        asCaller(
          db,
          g.finance,
          "select public.request_receipt_resend($1,$2,$3,$4,$5,$6,$7::jsonb) r",
          [
            g.tenantId,
            g.donationId,
            g.stagedGiftId,
            parent ?? null,
            key,
            "contribution_hub",
            { expectedFactsVersion: version, ...evidence },
          ],
        ),
      );
    }

    function batch(g: Gift, key: string, version: number, parent?: string) {
      const record = {
        id: g.donationId,
        stagedGiftId: g.stagedGiftId,
        receiptStatus: parent ? "sent" : "pending",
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
      return (
        await db.query(
          "select id, context from public.workflow_dispatch_requests where tenant_id=$1 and subject_id=$2 and workflow_name=$3 order by created_at",
          [g.tenantId, g.stagedGiftId, CONTRIBUTION_RECEIPT_RESEND_EVENT],
        )
      ).rows;
    }

    async function logs(g: Pick<Gift, "tenantId" | "stagedGiftId">) {
      return (
        await db.query(
          "select id, status, resend_of, idempotency_key, metadata from public.email_send_logs where tenant_id=$1 and staged_gift_id=$2 and purpose='receipt' order by requested_at, id",
          [g.tenantId, g.stagedGiftId],
        )
      ).rows;
    }

    function run(g: Gift, id: string) {
      return processReceiptResend(
        {
          tenantId: g.tenantId,
          workflowName: CONTRIBUTION_RECEIPT_RESEND_EVENT,
          schemaVersion: 1,
          subject: { type: "staged_gift", id: g.stagedGiftId },
          dispatchRequestId: id,
        },
        `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${id}`,
        { client: client as never, mail },
      );
    }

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
        await db.query("update public.profiles set email=$2 where id=$1", [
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

      expect(await dispatches(g)).toHaveLength(0);
      await db.query("update public.profiles set email=$2 where id=$1", [
        login.user,
        login.email,
      ]);
      const queued = outcomeOf(await single(g, key, 1));
      expect(queued.outcome).toBe("queued");
      await db.query("update public.profiles set email=null where id=$1", [
        login.user,
      ]);
      expect(outcomeOf(await single(g, key, 1))).toMatchObject({
        outcome: "replay",
        dispatch_request_id: queued.dispatch_request_id,
      });
      expect(await dispatches(g)).toHaveLength(1);
      expect(JSON.stringify(await dispatches(g))).not.toContain(login.email);
      expect(await logs(g.control)).toEqual([]);
    });

    it("binds a request before the refund, rejects an old confirmation, and returns the original dispatch with today's state on replay", async () => {
      const g = await setup();
      const first = await head(g);
      const key = randomUUID();
      const result = await single(g, key, 1);
      expect(result.ok, result.message).toBe(true);
      const queued = outcomeOf(result);
      expect(await dispatches(g)).toMatchObject([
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
      const next = await refund(g, 500);
      expect(next.version).toBe(2);
      expect(await single(g, randomUUID(), 1)).toMatchObject({
        ok: false,
        code: "40001",
      });
      expect(await single(g, key, 2)).toMatchObject({
        ok: false,
        code: "23505",
      });
      expect(outcomeOf(await single(g, key, 1))).toMatchObject({
        outcome: "replay",
        dispatch_request_id: queued.dispatch_request_id,
        current: { facts_version: 2 },
      });
      expect(await run(g, String(queued.dispatch_request_id))).toBe(
        "superseded",
      );
      expect(await logs(g)).toEqual([]);
      await refund(g, 2000);
      expect(outcomeOf(await single(g, key, 1))).toMatchObject({
        outcome: "replay",
        current: { state: "not_due" },
      });
      expect(outcomeOf(await single(g, randomUUID(), 3))).toMatchObject({
        outcome: "not_due",
      });
      expect(await dispatches(g)).toHaveLength(1);
      expect(await logs(g.control)).toEqual([]);
    });

    it("requires the same evidence on replay and releases an uncertain predecessor to a distinct primary, never to a child of the old receipt", async () => {
      const g = await setup();
      const initial = await single(g, randomUUID(), 1);
      expect(initial.ok, initial.message).toBe(true);
      await run(g, String(outcomeOf(initial).dispatch_request_id));
      const [parent] = await logs(g);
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
      expect(
        await single(g, key, 2, parent.id, {
          ...evidence,
          reference: "CASE-801",
        }),
      ).toMatchObject({ ok: false, code: "23505" });
      await run(g, String(reviewed.dispatch_request_id));
      const [, current] = await logs(g);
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
      expect(await logs(g.control)).toEqual([]);
    });

    it("records worker exhaustion for the active dispatch only and allows another review without a late delivery", async () => {
      const g = await setup();
      const initial = await single(g, randomUUID(), 1);
      expect(initial.ok, initial.message).toBe(true);
      await run(g, String(outcomeOf(initial).dispatch_request_id));
      const [parent] = await logs(g);
      const request = outcomeOf(await single(g, randomUUID(), 1, parent.id));

      const fail = () =>
        client.rpc("mail_delivery_receipt_request_anchored", {
          p_expected_tenant_id: g.tenantId,
          p_source_id: g.stagedGiftId,
          p_dispatch_id: request.dispatch_request_id,
          p_failure_code: "receipt_preparation_failed",
        });

      expect((await fail()).data).toMatchObject({ outcome: "failed" });

      const read = await commit(() =>
        asCaller(
          db,
          g.finance,
          "select * from public.staff_receipt_delivery_states($1::uuid[], true)",
          [[g.donationId]],
        ),
      );

      expect(read.rows).toMatchObject([
        {
          state: "failed",
          reason: "receipt_preparation_failed",
          attempt_id: parent.id,
        },
      ]);

      const replacement = outcomeOf(
        await single(g, randomUUID(), 1, parent.id),
      );

      expect((await fail()).data).toMatchObject({ outcome: "inactive" });
      await run(g, String(request.dispatch_request_id));
      expect(await logs(g)).toHaveLength(1);
      await run(g, String(replacement.dispatch_request_id));
      expect(await logs(g)).toHaveLength(2);
      expect(await logs(g.control)).toEqual([]);
    });

    it("never treats v1 as a copy parent for v2 and sends the reviewed v2 PDF once per leaf across single and bulk replays", async () => {
      const g = await setup();
      const first = await head(g);
      const firstRequest = await single(g, randomUUID(), 1);
      expect(firstRequest.ok, firstRequest.message).toBe(true);
      const initial = outcomeOf(firstRequest);
      await run(g, String(initial.dispatch_request_id));
      const [v1] = await logs(g);
      expect(v1).toMatchObject({
        status: "sent",
        idempotency_key: `receipt-reissue/${first.id}`,
      });
      const next = await refund(g, 700);
      const pdf = await files.readyFile(g.tenantId, g.stagedGiftId, next.id);
      expect(await single(g, randomUUID(), 2, v1.id)).toMatchObject({
        ok: false,
        code: "40001",
      });
      expect(outcomeOf(await batch(g, randomUUID(), 2, v1.id))).toMatchObject({
        batch: { summary: { succeeded: 0 } },
      });
      const primary = outcomeOf(await single(g, randomUUID(), 2));
      await run(g, String(primary.dispatch_request_id));
      const [, v2] = await logs(g);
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
      const dispatch = (await dispatches(g)).at(-1);
      expect(dispatch.context).toMatchObject({
        factsId: next.id,
        resendOf: v2.id,
        intent: "copy",
      });
      expect(outcomeOf(await single(g, randomUUID(), 2, v2.id))).toMatchObject({
        outcome: "in_progress",
      });
      await run(g, dispatch.id);
      await run(g, dispatch.id);
      expect(outcomeOf(await batch(g, key, 2, v2.id))).toMatchObject({
        outcome: "replay",
      });
      expect(await batch(g, key, 1, v2.id)).toMatchObject({
        ok: false,
        code: "23505",
      });
      expect(await batch(g, key, 2, v1.id)).toMatchObject({
        ok: false,
        code: "23505",
      });
      const keyOfCopy = `${base}/resend/${v2.id}`;
      expect(await logs(g)).toMatchObject([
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
      expect(await logs(g.control)).toEqual([]);
    });
  },
);
