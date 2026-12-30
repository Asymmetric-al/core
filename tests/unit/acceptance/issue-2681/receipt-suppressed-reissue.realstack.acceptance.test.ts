import { readRow, readRows } from "./postgres-result";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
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
  requiredFixture,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  existingDonor,
  inTx,
  outcomeOf,
  person,
  seedTwoTenants,
  staff,
  worker,
} from "./wp8a-rest2a-harness";
import { receiptFiles, receiptTransport } from "./wp8b-3-mail-file-fixture";
import {
  mailDeps,
  provider,
  recordsOf,
  serviceClient,
} from "./wp8b-3-p3-harness";
import { deferredFixtures } from "./wp8c2-deferred-harness";
import { requestReceiptResendArgs } from "../../../../packages/api/src/admin/contribution-operations/session-command-args";
import { staffReceiptDeliveryStatesArgs } from "../../../../packages/api/src/admin/contribution-shared/receipt-delivery-state";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import { receiptProjectionDigest } from "../../../../packages/api/src/receipt-files/publication";
import { CONTRIBUTION_RECEIPT_RESEND_EVENT } from "../../../../packages/api/src/workflows/events";
import { processReceiptResend } from "../../../../packages/api/src/workflows/functions/mail-schedule";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

type ContactFlag = "do_not_contact" | "do_not_email";

describe.skipIf(!ADMIN_URL)(
  "suppressed receipt reissues after a partial return and label change",
  () => {
    const { receiptClient, verifyTransport } = receiptTransport();
    afterEach(verifyTransport);

    const db = new Client({ connectionString: ADMIN_URL });
    const files = receiptFiles(db);
    const refunds = deferredFixtures(db);
    const client = { ...serviceClient(ADMIN_URL), storage: files.storage };

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch");
      });
      await db.connect();
    });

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

    async function suppressedReissue({
      sendFirst = true,
      flag = "do_not_contact",
    }: { sendFirst?: boolean; flag?: ContactFlag } = {}) {
      const { A, B } = await commit(() => seedTwoTenants(db));
      const finance = await commit(() => staff(db, A, "finance"));
      const missionary = await commit(() => worker(db, A, "standard"));
      const control = await files.posted(B);
      const email = `receipt-${randomUUID()}@example.test`;
      const gift = await files.posted(A, { email, missionary });
      const { tenantId, donationId, stagedGiftId, donorId } = gift;
      const transport = provider();
      const mail = mailDeps(ADMIN_URL, transport.send);
      const logs = () => recordsOf(db, tenantId);

      const contactBlocked = (blocked: boolean) =>
        db.query(
          `update public.donors set ${flag}=$3 where tenant_id=$1 and id=$2`,
          [tenantId, donorId, blocked],
        );

      const read = async (viewer = finance) => {
        const result = await asCaller(
          db,
          viewer,
          "select * from public.staff_receipt_delivery_states($1::uuid[],$2)",
          Object.values(
            staffReceiptDeliveryStatesArgs([donationId, control.donationId]),
          ),
        );

        expect(result.ok, result.message).toBe(true);
        expect(result.rows).toHaveLength(1);

        return result.rows[0];
      };

      const request = (
        resendOf: string | null,
        expectedFactsVersion = 3,
        requestKey = randomUUID(),
      ) =>
        asCaller(
          db,
          finance,
          "select public.request_receipt_resend($1,$2,$3,$4,$5,$6,$7::jsonb) r",
          Object.values(
            requestReceiptResendArgs({
              tenantId,
              donationId,
              stagedGiftId,
              resendOf,
              expectedFactsVersion,
              requestKey,
              surface: "contribution_hub",
            }),
          ),
        );

      const run = (id: string, rpc = client.rpc) =>
        processReceiptResend(
          {
            tenantId,
            workflowName: CONTRIBUTION_RECEIPT_RESEND_EVENT,
            schemaVersion: 1,
            subject: { type: "staged_gift", id: stagedGiftId },
            dispatchRequestId: id,
          },
          `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${id}`,
          { client: receiptClient({ ...client, rpc }, "resend"), mail },
        );

      files.projections.set(
        gift.key,
        receiptProjectionDigest([[1, "Field partner"]]),
      );

      const sendOriginal = async () => {
        const initial = outcomeOf(await commit(() => request(null, 1)));

        return await run(String(initial.dispatch_request_id));
      };

      const initialStatus = sendFirst ? await sendOriginal() : undefined;
      expect(initialStatus).toBe(sendFirst ? "sent" : undefined);

      const [original] = await logs();

      const sent: unknown = expect.objectContaining({
        status: "sent",
        recipient_id: donorId,
      });

      expect(original).toEqual(sendFirst ? sent : undefined);

      await commit(async () => {
        const event = await refunds.defer(A, gift.pi, "refund", {
          amount: 713,
        });

        await refunds.drain(event);
      });
      await db.query(
        `update public.parties p set do_not_publish=true from public.missionaries m
       where (m.tenant_id,m.id)=($1,$2) and (p.tenant_id,p.id)=(m.tenant_id,m.party_id)`,
        [tenantId, missionary],
      );
      await db.query("select private.process_receipt_reissues(200)");

      const { rows } = await db.query(
        `select f.id, f.fact_reason, f.total_amount_cents::int cents from public.gift_receipt_facts f
       join public.posted_gifts g on (g.tenant_id,g.id)=(f.tenant_id,f.posted_gift_id)
       where (g.tenant_id,g.staged_gift_id)=($1,$2) order by f.facts_version`,
        [tenantId, stagedGiftId],
      );

      expect(rows).toMatchObject([
        { fact_reason: "initial", cents: 2500 },
        { fact_reason: "refund", cents: 1787 },
        { fact_reason: "worker_restricted", cents: 1787 },
      ]);
      const factsId = String(readRow(rows[2]).id);
      const file = await files.readyFile(tenantId, stagedGiftId, factsId);
      files.projections.set(
        file.storage_key,
        receiptProjectionDigest([[1, "Project"]]),
      );
      await contactBlocked(true);

      const rpc = async (
        name: string,
        args: NonNullable<Parameters<typeof client.rpc>[1]> = {},
      ) => {
        const answer = await client.rpc(name, args);

        if (name === "mail_delivery_sweep" && !answer.error) {
          const data = readRow(answer.data);

          for (const field of [
            "rows",
            "targets",
            "reissues",
            "receipt_requests",
          ]) {
            const entries: unknown = data[field] ?? [];

            if (!Array.isArray(entries)) {
              throw new TypeError("Expected a list of mail targets");
            }

            data[field] = readRows(entries).filter(
              (row) =>
                row.tenant_id === tenantId &&
                row.staged_gift_id === stagedGiftId,
            );
          }
        }

        return answer;
      };

      const sweep = () =>
        runMailPart({
          supabaseAdmin: { ...client, rpc },
          deps: mail,
          limit: 200,
        });

      await expect(sweep()).resolves.toMatchObject({
        listed: 1,
        failures: 0,
        called: 0,
      });
      const key = `receipt-reissue/${factsId}`;
      const attempts = await logs();
      expect(attempts).toMatchObject([
        ...(sendFirst ? [original] : []),
        {
          status: "suppressed",
          recipient_id: donorId,
          staged_gift_id: stagedGiftId,
          idempotency_key: key,
          resend_of: null,
          consent: { allowed: false, reason: flag },
          metadata: { restriction_reissue: factsId },
        },
      ]);
      expect(transport.calls).toHaveLength(sendFirst ? 1 : 0);
      const parent = String(requiredFixture(attempts.at(-1)).id);

      const useLegacyLog = async () => {
        await db.query(
          "update public.email_send_logs set metadata=metadata-'receipt_facts_id' where tenant_id=$1 and id=$2",
          [tenantId, parent],
        );
        await contactBlocked(false);
      };

      return {
        side: A,
        tenantId,
        stagedGiftId,
        control,
        donorId,
        email,
        transport,
        original,
        factsId,
        file,
        key,
        parent,
        logs,
        read,
        request,
        run,
        sweep,
        contactBlocked,
        useLegacyLog,
      };
    }

    it.each<ContactFlag>(["do_not_contact", "do_not_email"])(
      "allows the verified replacement withheld by %s before the first send only after live contact repair",
      async (flag) => {
        const g = await suppressedReissue({ sendFirst: false, flag });

        const stagedStatus = async () =>
          readRow(
            (
              await db.query(
                "select receipt_status from public.staged_gifts where tenant_id=$1 and id=$2",
                [g.tenantId, g.stagedGiftId],
              )
            ).rows[0],
          ).receipt_status;

        await expect(stagedStatus()).resolves.toBe("suppressed");
        await expect(inTx(db, g.read)).resolves.toMatchObject({
          state: "withheld",
          reason: "contact_blocked",
          receipt_status: "not_sent",
          facts_version: 3,
          attempt_id: g.parent,
          can_retry_suppressed: false,
        });
        await g.useLegacyLog();
        await expect(stagedStatus()).resolves.toBe("suppressed");
        await expect(inTx(db, g.read)).resolves.toMatchObject({
          state: "withheld",
          reason: "contact_blocked",
          receipt_status: "not_sent",
          facts_version: 3,
          attempt_id: g.parent,
          can_retry_suppressed: true,
        });

        await inTx(db, async () => {
          const viewer = await staff(db, g.side, "development");
          await expect(g.read(viewer)).resolves.toMatchObject({
            state: "withheld",
            facts_version: null,
            receipt_number: null,
            reason: null,
            attempted_at: null,
            attempt_id: null,
            can_retry_suppressed: null,
          });
          await db.query(
            `insert into public.contribution_receipt_delivery_policies (tenant_id, pdf_capability)
            values ($1,'contributions.approve_corrections')
            on conflict (tenant_id) do update set pdf_capability=excluded.pdf_capability`,
            [g.tenantId],
          );
          await expect(g.read()).resolves.toMatchObject({
            facts_version: null,
            attempt_id: null,
            can_retry_suppressed: null,
          });
        });

        await inTx(db, async () => {
          const login = await person(db, g.side);
          await db.query(
            `insert into public.account_links (tenant_id,user_id,party_id,linked_via)
            select tenant_id,$3,party_id,'account_claim' from public.donors where tenant_id=$1 and id=$2`,
            [g.tenantId, g.donorId, login.user],
          );

          const suppress = (address: string, kind: string) =>
            db.query(
              "insert into public.email_suppressions (tenant_id,email,suppression_type,source) values ($1,$2,$3,'resend')",
              [g.tenantId, address, kind],
            );

          await suppress(g.email.toUpperCase(), "manual");
          expect((await g.read())?.can_retry_suppressed).toBe(false);
          await db.query(
            "update public.donors set email=null where tenant_id=$1 and id=$2",
            [g.tenantId, g.donorId],
          );
          await suppress(login.email, "unsubscribe");
          expect((await g.read())?.can_retry_suppressed).toBe(true);
          await g.contactBlocked(true);
          expect((await g.read())?.can_retry_suppressed).toBe(false);
          await g.contactBlocked(false);
          expect((await g.read())?.can_retry_suppressed).toBe(true);
          await db.query("savepoint one_opt_out");
          await db.query(
            `with lists as (
             insert into public.email_suppression_groups (tenant_id,name)
             select $1,'List '||n from generate_series(1,149) n returning id)
           insert into public.email_suppressions (tenant_id,email,suppression_type,group_id)
           select $1,$2,'unsubscribe',id from lists`,
            [g.tenantId, login.email],
          );
          expect((await g.read())?.can_retry_suppressed).toBe(true);
          await db.query("rollback to savepoint one_opt_out");
          await suppress(login.email, "bounce");
          expect((await g.read())?.can_retry_suppressed).toBe(false);

          const setLogin = (address: string) =>
            db.query("update auth.users set email=$2 where id=$1", [
              login.user,
              address,
            ]);

          const changed = `changed-${randomUUID()}@example.test`;
          await setLogin(changed);
          expect((await g.read())?.can_retry_suppressed).toBe(true);
          await suppress(changed, "bounce");
          expect((await g.read())?.can_retry_suppressed).toBe(false);
          await setLogin("invalid");
          expect((await g.read())?.can_retry_suppressed).toBe(false);
          await expect(g.request(g.parent)).resolves.toMatchObject({
            ok: false,
            message: "receipt_email_unavailable",
          });
        });

        const queued = outcomeOf(await commit(() => g.request(g.parent)));
        expect(queued.outcome).toBe("queued");
        expect((await inTx(db, g.read))?.can_retry_suppressed).not.toBe(true);
        await expect(g.run(String(queued.dispatch_request_id))).resolves.toBe(
          "sent",
        );
        await expect(g.run(String(queued.dispatch_request_id))).resolves.toBe(
          "already_sent",
        );
        expect(g.transport.calls).toHaveLength(1);
        await expect(g.logs()).resolves.toMatchObject([
          { id: g.parent, status: "suppressed" },
          {
            resend_of: g.parent,
            status: "sent",
            metadata: { receipt_facts_id: g.factsId },
          },
        ]);
      },
    );

    it("pins a newly suppressed label attempt without claiming an attachment and checks consent again on retry", async () => {
      const g = await suppressedReissue();
      const [, blocked] = await g.logs();
      expect(blocked?.metadata).toMatchObject({ receipt_facts_id: g.factsId });
      expect(blocked?.metadata).not.toHaveProperty(
        "receipt_attachment_version",
      );
      await g.contactBlocked(false);
      const queued = outcomeOf(await commit(() => g.request(g.parent)));
      await g.contactBlocked(true);
      await expect(g.run(String(queued.dispatch_request_id))).resolves.toBe(
        "suppressed",
      );
      await expect(g.logs()).resolves.toMatchObject([
        g.original,
        blocked,
        {
          status: "suppressed",
          resend_of: g.parent,
          consent: { allowed: false },
        },
      ]);
      expect(g.transport.calls).toHaveLength(1);
    });

    it("lets staff retry the unpinned suppression once with the current safe PDF after contact repair", async () => {
      const g = await suppressedReissue();
      await g.useLegacyLog();
      const before = await g.logs();
      expect(before[1]?.metadata).not.toHaveProperty("receipt_facts_id");
      await expect(g.sweep()).resolves.toMatchObject({ listed: 0, called: 0 });
      await expect(inTx(db, g.read)).resolves.toMatchObject({
        state: "withheld",
        receipt_status: "not_sent",
        reason: "contact_blocked",
        facts_version: 3,
        attempt_id: g.parent,
      });

      for (const [parent, version] of [
        [null, 3],
        [g.parent, 2],
        [String(requiredFixture(g.original).id), 3],
      ] as const) {
        await expect(
          commit(() => g.request(parent, version)),
        ).resolves.toMatchObject({
          ok: false,
          code: "40001",
        });
      }

      const requestKey = randomUUID();
      const submit = () => commit(() => g.request(g.parent, 3, requestKey));
      const queued = outcomeOf(await submit());
      expect(queued.outcome).toBe("queued");
      const dispatch = String(queued.dispatch_request_id);
      await expect(g.run(dispatch)).resolves.toBe("sent");
      await expect(g.run(dispatch)).resolves.toBe("already_sent");
      expect(outcomeOf(await submit())).toMatchObject({
        outcome: "replay",
        dispatch_request_id: dispatch,
      });
      const childKey = `${g.key}/resend/${g.parent}`;
      const after = await g.logs();
      expect(after).toMatchObject([
        ...before,
        {
          status: "sent",
          resend_of: g.parent,
          idempotency_key: childKey,
          recipient_id: g.donorId,
          metadata: {
            receipt_facts_id: g.factsId,
            receipt_facts_version: 3,
            receipt_file_id: g.file.id,
          },
        },
      ]);
      await expect(inTx(db, g.read)).resolves.toMatchObject({
        state: "sent",
        facts_version: 3,
        attempt_id: after[2]?.id,
      });
      expect(g.transport.calls).toHaveLength(2);
      const filename: unknown = expect.stringMatching(/-v3\.pdf$/);

      expect(g.transport.calls[1]?.options).toMatchObject({
        idempotencyKey: childKey,
        to: { email: g.email },
        attachments: [
          {
            filename,
            content: files.objects.get(`gift-files/${g.file.storage_key}`),
          },
        ],
      });
      await expect(recordsOf(db, g.control.tenantId)).resolves.toEqual([]);
    });

    it("rejects mismatched legacy parents on read and request and rechecks the primary key at child claim", async () => {
      const g = await suppressedReissue();
      await g.useLegacyLog();

      const otherDonor = await commit(() =>
        existingDonor(db, g.side, { name: "Different donor" }),
      );

      for (const mismatch of [
        { key: `${g.key}/other` },
        { metadata: { restriction_reissue: randomUUID() } },
        { metadata: { receipt_facts_id: randomUUID() } },
        { metadata: { receipt_facts_version: 2 } },
        { metadata: { receipt_target: randomUUID() } },
        { status: "failed" },
        { donor: otherDonor },
        { source: g.control.stagedGiftId },
      ]) {
        await inTx(db, async () => {
          await db.query(
            `update public.email_send_logs set metadata=metadata || $3::jsonb,
             idempotency_key=coalesce($4,idempotency_key), recipient_id=coalesce($5,recipient_id),
             source_id=coalesce($6,source_id), status=coalesce($7,status)
           where tenant_id=$1 and id=$2`,
            [
              g.tenantId,
              g.parent,
              mismatch.metadata ?? {},
              mismatch.key,
              mismatch.donor,
              mismatch.source,
              mismatch.status,
            ],
          );
          const current = await g.read();
          expect(current?.attempt_id).toBeNull();
          expect(current?.can_retry_suppressed).not.toBe(true);
          await expect(g.request(g.parent)).resolves.toMatchObject({
            ok: false,
          });
        });
      }

      const queued = outcomeOf(await commit(() => g.request(g.parent)));

      const rpc = async (
        name: string,
        args: NonNullable<Parameters<typeof client.rpc>[1]> = {},
      ) => {
        if (name === "mail_delivery_claim_anchored") {
          await db.query(
            "update public.email_send_logs set idempotency_key=$3 where tenant_id=$1 and id=$2",
            [g.tenantId, g.parent, `${g.key}/other`],
          );
        }

        return await client.rpc(name, args);
      };

      await g.run(String(queued.dispatch_request_id), rpc);
      expect((await g.logs()).at(-1)).toMatchObject({
        status: "not_sent",
        error_code: "receipt_proof_failed",
        resend_of: g.parent,
      });
      expect(g.transport.calls).toHaveLength(1);
    });
  },
);
