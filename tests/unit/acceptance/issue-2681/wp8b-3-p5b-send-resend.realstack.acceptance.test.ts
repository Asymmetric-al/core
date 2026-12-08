import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  seedTwoTenants,
  staff,
  asCaller,
  blockedBy,
  pidOf,
  worker,
  type Side,
} from "./wp8a-rest2a-harness";
import { receiptFiles, sha } from "./wp8b-3-mail-file-fixture";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import {
  accepted,
  refused,
  mailDeps,
  mailGift,
  noAnswer,
  provider,
  serviceClient,
} from "./wp8b-3-p3-harness";
import { deliverMail } from "../../../../packages/api/src/email/gateway";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import {
  buildUpdatedDonationReceiptEmail,
  sendUpdatedReceiptSnapshotEmail,
  rebuildStagedGiftReceipt,
  sendStagedGiftReceipt,
} from "../../../../packages/api/src/giving/receipts";
import { GET_RECEIPT_FILE_PDF } from "../../../../packages/api/src/receipt-files/staff-route";
import type { PlatformOperationContext } from "../../../../packages/api/src/shared/with-operation";
import { membershipsForRole } from "../../../fixtures/auth-memberships";
vi.mock("../../../../packages/api/src/shared/with-operation", () => ({
  withPlatformOperation: (handler: unknown) => handler,
}));

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the receipt delivery database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("posted receipt PDF delivery", () => {
  let replay: Awaited<ReturnType<typeof openMailReplay>>;
  let db: pg.Client;
  let world: Awaited<ReturnType<typeof seedTwoTenants>>;
  let files: ReturnType<typeof receiptFiles>;
  beforeAll(async () => {
    vi.stubGlobal("fetch", () => {
      throw new Error("Unexpected external request");
    });
    replay = await openMailReplay(ADMIN_URL);
    db = new pg.Client({ connectionString: replay.url });
    await db.connect();
    files = receiptFiles(db);
    await db.query("BEGIN");
    try {
      world = await seedTwoTenants(db);
      await db.query(
        "UPDATE public.legal_entities SET tax_id='12-3456789' WHERE id=ANY($1::uuid[])",
        [[world.A.entity, world.B.entity]],
      );
      await db.query("COMMIT");
    } catch (err) {
      await db.query("ROLLBACK");
      throw err;
    }
  }, 120000);
  afterAll(async () => {
    await db?.end();
    await replay?.close();
    vi.unstubAllGlobals();
  });

  const client = () => ({
    ...serviceClient(replay.url),
    storage: files.storage,
  });
  const posted = (side: Side) => files.posted(side);
  async function downloadResponse(gift: {
    tenantId: string;
    donationId: string;
  }) {
    const route = GET_RECEIPT_FILE_PDF as unknown as (
      context: Partial<PlatformOperationContext>,
    ) => Promise<Response>;
    return route({
      supabaseAdmin: client() as never,
      auth: {
        isAuthenticated: true,
        role: "admin",
        tenantId: gift.tenantId,
        userId: "finance",
        profileId: "finance",
        memberships: membershipsForRole("admin", gift.tenantId),
      } as never,
      requestId: "receipt-download",
      routeContext: {
        params: Promise.resolve({ contributionId: gift.donationId }),
      },
    });
  }
  async function currentDownload(gift: {
    tenantId: string;
    donationId: string;
  }) {
    const download = await downloadResponse(gift);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("application/pdf");
    return download;
  }
  it("two simultaneous sends attach the exact current download bytes once; the other organization's distinct file never leaves", async () => {
    const a = await posted(world.A),
      b = await posted(world.B),
      store = client(),
      sink = provider();
    expect(
      (
        await db.query(
          "UPDATE public.donors SET do_not_email=true WHERE tenant_id=$1 AND id=$2 RETURNING id",
          [a.tenantId, a.donorId],
        )
      ).rowCount,
    ).toBe(1);
    const mail = mailDeps(replay.url, sink.send);
    const send = () =>
      sendStagedGiftReceipt({ ...a, supabaseAdmin: store as never, mail });
    await Promise.all([send(), send()]);
    expect(sink.calls).toHaveLength(1);
    const attachment = sink.calls[0]!.options.attachments?.[0];
    expect(attachment?.contentType).toBe("application/pdf");
    const download = await currentDownload(a);
    const downloaded = new Uint8Array(await download.arrayBuffer());
    expect(sha(attachment!.content)).toBe(sha(downloaded));
    expect(download.headers.get("etag")).toBe(`"${sha(attachment!.content)}"`);
    expect(sha(downloaded)).not.toBe(
      sha(files.objects.get("gift-files/" + b.key)!),
    );
    expect(
      (
        await db.query(
          "SELECT status, metadata->>'receipt_attachment_version' AS format, length(request_digest) AS digest_length FROM public.email_send_logs WHERE tenant_id=$1 AND source_id=$2",
          [a.tenantId, a.stagedGiftId],
        )
      ).rows,
    ).toEqual([{ status: "sent", format: "1", digest_length: 64 }]);
    await expect(
      sendStagedGiftReceipt({
        ...a,
        tenantId: b.tenantId,
        supabaseAdmin: store as never,
        mail,
      }),
    ).rejects.toThrow();
    expect(sink.calls).toHaveLength(1);
  });

  it("withholds unproved bytes and makes zero provider calls without a verified sender or with a hard suppression", async () => {
    const gift = await posted(world.A);
    const store = client();
    const sink = provider();
    const send = (mail: ReturnType<typeof mailDeps>) =>
      sendStagedGiftReceipt({ ...gift, supabaseAdmin: store as never, mail });
    const mail = mailDeps(replay.url, sink.send);
    files.projections.set(
      gift.key,
      sha(new TextEncoder().encode('[[1,"Withdrawn name"]]')),
    );
    await expect(send(mail)).rejects.toMatchObject({
      code: "receipt_awaiting_safe_reissue",
    });
    files.projections.delete(gift.key);
    const objectKey = "gift-files/" + gift.key;
    const originalBytes = files.objects.get(objectKey)!;
    const changedBytes = originalBytes.slice();
    changedBytes[0] = changedBytes[0]! ^ 1;
    files.objects.set(objectKey, changedBytes);
    await expect(send(mail)).rejects.toMatchObject({
      code: "receipt_file_not_ready",
    });
    files.objects.set(objectKey, originalBytes);
    await expect(
      send({ ...mail, readSender: async () => null }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/verified sender/i),
    });
    expect(
      (
        await db.query(
          "INSERT INTO public.email_suppressions(tenant_id,email,suppression_type,source) SELECT tenant_id,email,'bounce','webhook' FROM public.donors WHERE id=$1",
          [gift.donorId],
        )
      ).rowCount,
    ).toBe(1);
    expect((await send(mail)).status).toBe("suppressed");
    expect(sink.calls).toHaveLength(0);
  });

  it("keeps an unanswered PDF attempt off the provider while the stored file is unavailable", async () => {
    const gift = await posted(world.B);
    const store = client();
    const sink = provider([noAnswer()]);
    const mail = mailDeps(replay.url, sink.send);
    const recover = () => runMailPart({ supabaseAdmin: store, deps: mail });
    const send = () =>
      sendStagedGiftReceipt({
        ...gift,
        supabaseAdmin: store as never,
        mail,
      });
    const first = await send();
    expect(first.status).toBe("in_progress");
    expect(sink.calls[0]!.options.attachments).toHaveLength(1);
    expect(
      (
        await db.query(
          "UPDATE public.email_send_logs SET claimed_at=now()-interval '11 minutes' WHERE id=$1 AND tenant_id=$2 RETURNING id",
          [first.sendLogId, gift.tenantId],
        )
      ).rowCount,
    ).toBe(1);
    const key = "gift-files/" + gift.key;
    const bytes = files.objects.get(key)!;
    files.objects.delete(key);
    await expect(send()).rejects.toMatchObject({
      status: 409,
      code: "receipt_file_not_ready",
    });
    expect(await recover()).toMatchObject({ called: 0, sent: 0, failures: 1 });
    expect(sink.calls).toHaveLength(1);
    expect(
      (
        await db.query(
          "SELECT status FROM public.email_send_logs WHERE id=$1 AND tenant_id=$2",
          [first.sendLogId, gift.tenantId],
        )
      ).rows,
    ).toEqual([{ status: "submitting" }]);
    files.objects.set(key, bytes);
    files.projections.set(
      gift.key,
      sha(new TextEncoder().encode('[[1,"Withdrawn name"]]')),
    );
    expect(await recover()).toMatchObject({ called: 0, sent: 0, failures: 1 });
    expect(sink.calls).toHaveLength(1);
    files.projections.delete(gift.key);
    expect(await recover()).toMatchObject({ called: 1, sent: 1, failures: 0 });
    expect(sink.calls).toHaveLength(2);
    expect(sink.calls[1]!.options).toEqual(sink.calls[0]!.options);
  });
  it.each(["staff", "schedule"])(
    "recovers an old unanswered receipt via %s without a PDF or a second acceptance",
    async (path) => {
      const gift = await posted(world.A);
      const store = client();
      const deps = mailDeps(replay.url, provider().send);
      const { submission } = await rebuildStagedGiftReceipt({
        ...gift,
        supabaseAdmin: store as never,
      });
      expect(submission).not.toBeNull();
      const original = submission!;
      const retained = new Map<string, string>();
      const record =
        (send: typeof deps.sendEmail): typeof deps.sendEmail =>
        async (sender, options) => {
          const key = options.idempotencyKey!;
          const bytes = JSON.stringify(options);
          const previous = retained.get(key);
          if (previous !== undefined) expect(bytes).toBe(previous);
          else retained.set(key, bytes);
          return send(sender, options);
        };
      const sink = provider([noAnswer()]);
      const opened = await deliverMail(
        store,
        {
          ...original,
          receiptPayload: undefined,
          content(at, timestamp) {
            const { subject, html, text } = original.content(at, timestamp);
            return { subject, html, text };
          },
          metadata: {
            donationId: original.metadata.donationId,
            source: "donation_receipt",
            stagedGiftId: gift.stagedGiftId,
          },
        },
        { ...deps, sendEmail: record(sink.send) },
      );
      expect(opened.status).toBe("submitting");
      expect(sink.calls[0]!.options.attachments).toBeUndefined();
      expect(
        (
          await db.query(
            "UPDATE public.email_send_logs SET claimed_at=now()-interval '11 minutes' WHERE id=$1",
            [opened.recordId],
          )
        ).rowCount,
      ).toBe(1);
      const recovering = {
        ...store,
        storage: {
          from: () => {
            throw new Error(
              "An attachment-free attempt must not depend on file storage.",
            );
          },
        },
      };
      const retry = provider([accepted()]);
      const mail = { ...deps, sendEmail: record(retry.send) };
      if (path === "staff") {
        expect(
          (
            await sendStagedGiftReceipt({
              ...gift,
              supabaseAdmin: recovering as never,
              mail,
            })
          ).status,
        ).toBe("sent");
      } else {
        expect(
          await runMailPart({ supabaseAdmin: recovering, deps: mail }),
        ).toMatchObject({ sent: 1, failures: 0 });
      }
      expect(retry.calls.map((call) => call.options)).toEqual(
        sink.calls.map((call) => call.options),
      );
      const replayed = await sendStagedGiftReceipt({
        ...gift,
        supabaseAdmin: recovering as never,
        mail,
      });
      expect(replayed.status).toBe("already_sent");
      expect(retry.calls).toHaveLength(1);
      expect(retained.size).toBe(1);
    },
  );
  async function workerFundForDelivery() {
    const side = world.A;
    const w = await worker(db, side, "standard");
    const party = (
      await db.query(
        "SELECT party_id FROM public.missionaries WHERE tenant_id=$1 AND id=$2",
        [side.tenant, w],
      )
    ).rows[0].party_id;
    const fund = (
      await db.query(
        "INSERT INTO public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility) VALUES($1,$2,'Current public worker',$3,'direct_link_only') RETURNING id",
        [side.tenant, side.entity, w],
      )
    ).rows[0].id;
    expect(
      (
        await db.query(
          "UPDATE public.parties SET public_alias='Current public worker' WHERE id=$1 RETURNING id",
          [party],
        )
      ).rowCount,
    ).toBe(1);
    return { side, fund, party };
  }

  it("keeps a publishable worker’s frozen PDF available after a public rename, without a reissue", async () => {
    const { side, fund, party } = await workerFundForDelivery();
    const gift = await files.posted({ ...side, fund });
    const projection = sha(
      new TextEncoder().encode('[[1,"Current public worker"]]'),
    );
    files.projections.set(gift.key, projection);
    await db.query(
      "INSERT INTO storage.objects(bucket_id,name,metadata) VALUES ('gift-files',$1,jsonb_build_object('receiptProjection',$2::text))",
      [gift.key, projection],
    );
    expect((await downloadResponse(gift)).status).toBe(200);
    expect(
      (
        await db.query(
          "UPDATE public.parties SET display_name='New public name', public_alias='New public name' WHERE tenant_id=$1 AND id=$2 RETURNING id",
          [side.tenant, party],
        )
      ).rowCount,
    ).toBe(1);
    expect((await downloadResponse(gift)).status).toBe(200);
    await db.query("SELECT public.gift_receipt_file_claim(25)");
    expect(
      (
        await db.query(
          `SELECT f.lines_snapshot->0->>'label' AS label FROM public.gift_receipt_facts f JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(f.tenant_id,f.posted_gift_id) WHERE g.tenant_id=$1 AND g.staged_gift_id=$2`,
          [side.tenant, gift.stagedGiftId],
        )
      ).rows,
    ).toEqual([{ label: "Current public worker" }]);
  });

  it.each([true, false])(
    "restriction and the first PDF claim, restriction first %s",
    async (restrictionFirst) => {
      const { side, fund, party } = await workerFundForDelivery();
      const gift = await files.posted({ ...side, fund });
      files.projections.set(
        gift.key,
        sha(new TextEncoder().encode('[[1,"Current public worker"]]')),
      );
      const store = client(),
        sink = provider(),
        mail = mailDeps(replay.url, sink.send);
      const restrict = async () =>
        expect(
          (
            await db.query(
              "UPDATE public.parties SET do_not_publish=true WHERE tenant_id=$1 AND id=$2 RETURNING id",
              [side.tenant, party],
            )
          ).rows,
        ).toEqual([{ id: party }]);
      let crossed = false;
      const interleaved = {
        ...store,
        rpc: async (name: string, args: Record<string, unknown>) => {
          if (name !== "mail_delivery_claim_anchored")
            return store.rpc(name, args);
          if (restrictionFirst) await restrict();
          const claim = await store.rpc(name, args);
          if (!restrictionFirst) await restrict();
          crossed = true;
          return claim;
        },
      };
      const sending = sendStagedGiftReceipt({
        ...gift,
        supabaseAdmin: interleaved as never,
        mail,
      });
      if (restrictionFirst)
        await expect(sending).rejects.toMatchObject({ status: 409 });
      else expect((await sending).status).toBe("sent");
      expect(crossed).toBe(true);
      expect(sink.calls).toHaveLength(restrictionFirst ? 0 : 1);
      expect((await downloadResponse(gift)).status).toBe(409);
      expect(
        (
          await db.query(
            "SELECT status,error_code FROM public.email_send_logs WHERE tenant_id=$1 AND staged_gift_id=$2",
            [side.tenant, gift.stagedGiftId],
          )
        ).rows,
      ).toEqual([
        restrictionFirst
          ? { status: "not_sent", error_code: "receipt_superseded" }
          : { status: "sent", error_code: null },
      ]);
    },
  );

  it.each([false, true])(
    "only the mail sweep sends one ready restriction reissue or records a terminal reason for an unproved correction (corrected %s)",
    async (corrected) => {
      const { side, fund, party } = await workerFundForDelivery();
      const waiting = await files.posted({ ...side, fund });
      if (corrected) {
        expect(
          (
            await db.query(
              `INSERT INTO public.contribution_adjustments
          (tenant_id,donation_id,adjustment_type,status,effective_values,reason,source_surface)
         VALUES ($1,$2,'amount_correction','applied','{"amountCents":1700}','Corrected gift amount','contribution_hub') RETURNING id`,
              [side.tenant, waiting.donationId],
            )
          ).rowCount,
        ).toBe(1);
      }
      const delivered = await files.posted({ ...side, fund });
      files.projections.set(
        delivered.key,
        sha(new TextEncoder().encode('[[1,"Current public worker"]]')),
      );
      const sink = provider();
      const mail = mailDeps(replay.url, sink.send);
      await sendStagedGiftReceipt({
        ...delivered,
        supabaseAdmin: client() as never,
        mail,
      });
      expect(sink.calls).toHaveLength(1);
      expect(
        (
          await db.query(
            "UPDATE public.parties SET do_not_publish=true WHERE id=$1 RETURNING id",
            [party],
          )
        ).rowCount,
      ).toBe(1);
      files.projections.set(
        waiting.key,
        sha(new TextEncoder().encode('[[1,"Project"]]')),
      );
      expect((await downloadResponse(waiting)).status).toBe(409);
      await db.query("SELECT public.gift_receipt_file_claim(25)");
      const successors = await db.query(
        `SELECT r.id,r.storage_key FROM public.gift_receipt_files r JOIN public.gift_receipt_facts f ON (f.tenant_id,f.id)=(r.tenant_id,r.facts_id)
      JOIN public.posted_gifts p ON (p.tenant_id,p.id)=(f.tenant_id,f.posted_gift_id)
      WHERE f.fact_reason='worker_restricted' AND p.staged_gift_id=ANY($1::uuid[])`,
        [[waiting.stagedGiftId, delivered.stagedGiftId]],
      );
      expect(successors.rowCount).toBe(2);
      for (const row of successors.rows) {
        const bytes = new TextEncoder().encode("%PDF-1.7 Project " + row.id);
        files.objects.set("gift-files/" + row.storage_key, bytes);
        files.projections.set(
          row.storage_key,
          sha(new TextEncoder().encode('[[1,"Project"]]')),
        );
        await db.query(
          "UPDATE public.gift_receipt_files SET status='ready',claim_token=NULL,claimed_at=NULL,pending_reason=NULL,rendered_at=now(),sha256=$2,byte_size=$3 WHERE id=$1",
          [row.id, sha(bytes), bytes.length],
        );
      }
      const download = await currentDownload(waiting);
      expect(sink.calls).toHaveLength(1);
      const run = () => runMailPart({ supabaseAdmin: client(), deps: mail });
      await run();
      await run();
      if (corrected) {
        expect(sink.calls).toHaveLength(1);
        expect(
          (
            await db.query(
              `SELECT status,error_code,error_message FROM public.email_send_logs
         WHERE tenant_id=$1 AND staged_gift_id=$2 AND metadata ? 'restriction_reissue'`,
              [side.tenant, waiting.stagedGiftId],
            )
          ).rows,
        ).toEqual([
          {
            status: "not_sent",
            error_code: "corrected_receipt_file_unavailable",
            error_message: expect.stringMatching(/corrected receipt/i),
          },
        ]);
        expect(
          (await db.query("SELECT private.due_receipt_reissues(200) AS due"))
            .rows[0].due,
        ).not.toContainEqual(
          expect.objectContaining({ staged_gift_id: waiting.stagedGiftId }),
        );
        return;
      }
      expect(sink.calls).toHaveLength(2);
      expect(
        sha(sink.calls[1]!.options.attachments![0]!.content as Uint8Array),
      ).toBe(sha(new Uint8Array(await download.arrayBuffer())));
    },
  );

  it("leaves a ready restriction reissue unconsumed while the sender is disconnected, sends or refuses after reconnect, and still suppresses denied consent", async () => {
    const { side, fund, party } = await workerFundForDelivery();
    const normalGift = await files.posted({ ...side, fund });
    const correctedGift = await files.posted({ ...side, fund });
    const deniedGift = await files.posted({ ...side, fund });
    await db.query(
      `INSERT INTO public.contribution_adjustments
         (tenant_id,donation_id,adjustment_type,status,effective_values,reason,source_surface)
       VALUES ($1,$2,'amount_correction','applied','{"amountCents":1700}','Corrected gift amount','contribution_hub')`,
      [side.tenant, correctedGift.donationId],
    );
    await db.query(
      "UPDATE public.donors SET do_not_contact=true WHERE tenant_id=$1 AND id=$2",
      [side.tenant, deniedGift.donorId],
    );
    await db.query(
      "UPDATE public.parties SET do_not_publish=true WHERE id=$1",
      [party],
    );
    await db.query("SELECT public.gift_receipt_file_claim(25)");
    const successors = await db.query(
      `SELECT r.id, r.storage_key, r.facts_id, p.staged_gift_id
         FROM public.gift_receipt_files r
         JOIN public.gift_receipt_facts f ON (f.tenant_id,f.id)=(r.tenant_id,r.facts_id)
         JOIN public.posted_gifts p ON (p.tenant_id,p.id)=(f.tenant_id,f.posted_gift_id)
        WHERE f.fact_reason='worker_restricted' AND p.staged_gift_id=ANY($1::uuid[])`,
      [
        [
          normalGift.stagedGiftId,
          correctedGift.stagedGiftId,
          deniedGift.stagedGiftId,
        ],
      ],
    );
    expect(successors.rowCount).toBe(3);
    const factsByGift = new Map<string, string>();
    for (const row of successors.rows) {
      factsByGift.set(row.staged_gift_id, row.facts_id);
      const bytes = new TextEncoder().encode("%PDF-1.7 Project " + row.id);
      files.objects.set("gift-files/" + row.storage_key, bytes);
      files.projections.set(
        row.storage_key,
        sha(new TextEncoder().encode('[[1,"Project"]]')),
      );
      await db.query(
        "UPDATE public.gift_receipt_files SET status='ready',claim_token=NULL,claimed_at=NULL,pending_reason=NULL,rendered_at=now(),sha256=$2,byte_size=$3 WHERE id=$1",
        [row.id, sha(bytes), bytes.length],
      );
    }

    const sink = provider();
    const connectedMail = mailDeps(replay.url, sink.send);
    const disconnectedMail = {
      ...connectedMail,
      readSender: async () => null,
    };

    const disconnectedRun = await runMailPart({
      supabaseAdmin: client(),
      deps: disconnectedMail,
    });
    expect(disconnectedRun.failures).toBe(0);
    expect(sink.calls).toHaveLength(0);

    expect(
      (
        await db.query(
          `SELECT staged_gift_id, status, error_code
             FROM public.email_send_logs
            WHERE tenant_id=$1 AND staged_gift_id=ANY($2::uuid[])
              AND metadata ? 'restriction_reissue'`,
          [side.tenant, [normalGift.stagedGiftId, correctedGift.stagedGiftId]],
        )
      ).rows,
    ).toEqual([]);
    expect(
      (
        await db.query(
          `SELECT status, error_code
             FROM public.email_send_logs
            WHERE tenant_id=$1 AND staged_gift_id=$2
              AND metadata ? 'restriction_reissue'`,
          [side.tenant, deniedGift.stagedGiftId],
        )
      ).rows,
    ).toEqual([{ status: "suppressed", error_code: "do_not_contact" }]);
    expect(
      (
        await db.query(
          `SELECT q.mail_disposition
             FROM private.receipt_reissues q
            WHERE q.tenant_id=$1 AND q.successor_facts_id=ANY($2::uuid[])`,
          [
            side.tenant,
            [
              factsByGift.get(normalGift.stagedGiftId)!,
              factsByGift.get(correctedGift.stagedGiftId)!,
            ],
          ],
        )
      ).rows,
    ).toEqual([{ mail_disposition: null }, { mail_disposition: null }]);

    const normalFactsId = factsByGift.get(normalGift.stagedGiftId)!;
    const directInsert = await db
      .query(
        `INSERT INTO public.email_send_logs
           (tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
            staged_gift_id, recipient_kind, recipient_id, status, error_code, consent,
            request_digest, metadata)
         VALUES ($1, $2, $2, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'not_sent',
                 'sender_missing', '{"allowed":true}'::jsonb, repeat('c', 64),
                 jsonb_build_object('restriction_reissue', $5::text))`,
        [
          side.tenant,
          "receipt-reissue/" + normalFactsId,
          normalGift.stagedGiftId,
          normalGift.donorId,
          normalFactsId,
        ],
      )
      .then(
        () => ({ ok: true as const, code: null as string | null }),
        (err: { code?: string }) => ({
          ok: false as const,
          code: err.code ?? null,
        }),
      );
    expect(directInsert).toEqual({ ok: false, code: "40001" });

    const reconnectedRun = await runMailPart({
      supabaseAdmin: client(),
      deps: connectedMail,
    });
    expect(reconnectedRun.failures).toBe(0);
    expect(sink.calls).toHaveLength(1);
    expect(
      (
        await db.query(
          `SELECT status, error_code
             FROM public.email_send_logs
            WHERE tenant_id=$1 AND staged_gift_id=$2 AND metadata ? 'restriction_reissue'`,
          [side.tenant, normalGift.stagedGiftId],
        )
      ).rows,
    ).toEqual([{ status: "sent", error_code: null }]);
    expect(
      (
        await db.query(
          `SELECT status, error_code
             FROM public.email_send_logs
            WHERE tenant_id=$1 AND staged_gift_id=$2 AND metadata ? 'restriction_reissue'`,
          [side.tenant, correctedGift.stagedGiftId],
        )
      ).rows,
    ).toEqual([
      { status: "not_sent", error_code: "corrected_receipt_file_unavailable" },
    ]);
  });

  it("records one terminal unsent delivery when a ready restriction reissue PDF fails verification and stops looping", async () => {
    const { side, fund, party } = await workerFundForDelivery();
    const corruptGift = await files.posted({ ...side, fund });
    const withheldGift = await files.posted({ ...side, fund });
    await db.query(
      "UPDATE public.parties SET do_not_publish=true WHERE id=$1",
      [party],
    );
    await db.query("SELECT public.gift_receipt_file_claim(25)");
    const successors = await db.query(
      `SELECT r.id, r.storage_key, r.facts_id, p.staged_gift_id
         FROM public.gift_receipt_files r
         JOIN public.gift_receipt_facts f ON (f.tenant_id,f.id)=(r.tenant_id,r.facts_id)
         JOIN public.posted_gifts p ON (p.tenant_id,p.id)=(f.tenant_id,f.posted_gift_id)
        WHERE f.fact_reason='worker_restricted' AND p.staged_gift_id=ANY($1::uuid[])`,
      [[corruptGift.stagedGiftId, withheldGift.stagedGiftId]],
    );
    expect(successors.rowCount).toBe(2);
    const factsByGift = new Map<string, string>();
    for (const row of successors.rows) {
      factsByGift.set(row.staged_gift_id, row.facts_id);
      const bytes = new TextEncoder().encode("%PDF-1.7 Project " + row.id);
      files.objects.set("gift-files/" + row.storage_key, bytes);
      const isCorrupt = row.staged_gift_id === corruptGift.stagedGiftId;
      files.projections.set(
        row.storage_key,
        sha(
          new TextEncoder().encode(
            isCorrupt ? '[[1,"Project"]]' : '[[1,"Stale"]]',
          ),
        ),
      );
      const storedSha = isCorrupt ? "0".repeat(64) : sha(bytes);
      await db.query(
        "UPDATE public.gift_receipt_files SET status='ready',claim_token=NULL,claimed_at=NULL,pending_reason=NULL,rendered_at=now(),sha256=$2,byte_size=$3 WHERE id=$1",
        [row.id, storedSha, bytes.length],
      );
    }

    const sink = provider();
    const mail = mailDeps(replay.url, sink.send);

    const firstRun = await runMailPart({
      supabaseAdmin: client(),
      deps: mail,
    });
    expect(sink.calls).toHaveLength(0);
    expect(firstRun.failures).toBe(1);

    expect(
      (
        await db.query(
          `SELECT status, error_code, error_message
             FROM public.email_send_logs
            WHERE tenant_id=$1 AND staged_gift_id=$2 AND metadata ? 'restriction_reissue'`,
          [side.tenant, corruptGift.stagedGiftId],
        )
      ).rows,
    ).toEqual([
      {
        status: "not_sent",
        error_code: "receipt_file_not_ready",
        error_message: expect.stringMatching(/could not be verified/i),
      },
    ]);
    expect(
      (
        await db.query(
          `SELECT mail_disposition
             FROM private.receipt_reissues
            WHERE tenant_id=$1 AND successor_facts_id=$2`,
          [side.tenant, factsByGift.get(corruptGift.stagedGiftId)!],
        )
      ).rows,
    ).toEqual([{ mail_disposition: "opened" }]);

    expect(
      (
        await db.query(
          `SELECT status, error_code
             FROM public.email_send_logs
            WHERE tenant_id=$1 AND staged_gift_id=$2 AND metadata ? 'restriction_reissue'`,
          [side.tenant, withheldGift.stagedGiftId],
        )
      ).rows,
    ).toEqual([]);
    expect(
      (
        await db.query(
          `SELECT mail_disposition
             FROM private.receipt_reissues
            WHERE tenant_id=$1 AND successor_facts_id=$2`,
          [side.tenant, factsByGift.get(withheldGift.stagedGiftId)!],
        )
      ).rows,
    ).toEqual([{ mail_disposition: null }]);

    expect(
      (await db.query("SELECT private.due_receipt_reissues(200) AS due"))
        .rows[0].due,
    ).not.toContainEqual(
      expect.objectContaining({ staged_gift_id: corruptGift.stagedGiftId }),
    );
  });

  it("keeps a deferred PDF failure pending only when the current claim has never reached the provider", async () => {
    const gift = await posted(world.B);
    const store = client();
    const sink = provider([noAnswer()]);
    const mail = mailDeps(replay.url, sink.send);
    const first = await sendStagedGiftReceipt({
      ...gift,
      supabaseAdmin: store as never,
      mail,
    });
    const x = await rebuildStagedGiftReceipt({
      ...gift,
      supabaseAdmin: store as never,
    });
    expect(x.submission).toBeTruthy();
    for (const status of ["pending", "submitting"]) {
      await db.query(
        "UPDATE public.email_send_logs SET status=$2,claimed_at=CASE WHEN $2='submitting' THEN now()-interval '11 minutes' ELSE NULL END,retry_count=0 WHERE id=$1",
        [first.sendLogId, status],
      );
      await expect(
        deliverMail(
          store,
          {
            ...x.submission!,
            takeUp: true,
            followUp: false,
            receiptPayload: async () => ({
              existingKey: x.submission!.submissionKey,
              loadClaimedAttachment: async () => {
                throw new Error("Private object missing");
              },
            }),
          },
          mail,
        ),
      ).rejects.toThrow("Private object missing");
      expect(
        (
          await db.query(
            "SELECT status FROM public.email_send_logs WHERE id=$1",
            [first.sendLogId],
          )
        ).rows,
      ).toEqual([{ status }]);
      expect(sink.calls).toHaveLength(1);
    }
  });

  it("cancels an authorized child if the provider accepts the parent before the child claims", async () => {
    const gift = await posted(world.B);
    const store = client();
    const sink = provider([noAnswer()]);
    const mail = mailDeps(replay.url, sink.send);
    const old = await sendStagedGiftReceipt({
      ...gift,
      supabaseAdmin: store as never,
      mail,
    });
    const message = "receipt-" + randomUUID();
    await db.query(
      "UPDATE public.email_send_logs SET status='unknown',resend_message_id=$2 WHERE id=$1",
      [old.sendLogId, message],
    );
    await db.query("BEGIN");
    try {
      const manager = await staff(db, world.B, "finance");
      const approved = await asCaller(
        db,
        manager,
        "SELECT public.authorize_receipt_resend($1,$2,$3,'provider_case','case-212')",
        [gift.tenantId, old.sendLogId, message],
      );
      expect(approved.ok, approved.message).toBe(true);
      await db.query("COMMIT");
    } catch (e) {
      await db.query("ROLLBACK");
      throw e;
    }
    let accepted = false;
    const interleaved = {
      ...store,
      rpc: async (name: string, args: Record<string, unknown>) => {
        if (name === "mail_delivery_claim_anchored" && !accepted) {
          await db.query("SELECT public.mail_delivery_apply_event($1::jsonb)", [
            JSON.stringify({
              event_id: randomUUID(),
              message_id: message,
              type: "email.delivered",
              occurred_at: new Date().toISOString(),
            }),
          ]);
          accepted = true;
        }
        return store.rpc(name, args);
      },
    };
    const child = await sendStagedGiftReceipt({
      ...gift,
      supabaseAdmin: interleaved as never,
      mail,
      resendOf: old.sendLogId!,
    });
    expect(accepted).toBe(true);
    expect(sink.calls).toHaveLength(1);
    expect(
      (
        await db.query(
          "SELECT status,error_code FROM public.email_send_logs WHERE id=$1",
          [child.sendLogId],
        )
      ).rows,
    ).toEqual([{ status: "not_sent", error_code: "receipt_already_accepted" }]);
  });

  it("a stored failed event authorizes only its message and selected tenant assignment", async () => {
    const gift = await posted(world.A);
    const sink = provider([noAnswer()]);
    const first = await sendStagedGiftReceipt({
      ...gift,
      supabaseAdmin: client() as never,
      mail: mailDeps(replay.url, sink.send),
    });
    const message = randomUUID(),
      ref = randomUUID(),
      foreignRef = randomUUID(),
      acceptedRef = randomUUID();
    await db.query("BEGIN");
    try {
      expect(
        (
          await db.query(
            "UPDATE public.email_send_logs SET status='unknown',resend_message_id=$3 WHERE tenant_id=$1 AND id=$2 RETURNING id",
            [gift.tenantId, first.sendLogId, message],
          )
        ).rows,
      ).toEqual([{ id: first.sendLogId }]);
      const finance = await staff(db, world.A, "finance");
      const denied = await staff(db, world.A, "development");
      const bAssignment = (
        await db.query(
          "INSERT INTO authz.memberships(user_id,tenant_id,role,staff_role,is_active) VALUES($1,$2,'staff','finance',true) RETURNING id",
          [finance.user, world.B.tenant],
        )
      ).rows[0].id;
      for (const [tenant, event, type] of [
        [world.A.tenant, ref, "email.failed"],
        [world.B.tenant, foreignRef, "email.failed"],
        [world.A.tenant, acceptedRef, "email.delivered"],
      ]) {
        await db.query(
          "INSERT INTO public.email_events(tenant_id,resend_event_id,resend_message_id,event_type,recipient_email,occurred_at) VALUES($1,$2,$3,$4,'donor@example.test',clock_timestamp())",
          [tenant, event, message, type],
        );
      }
      const sql =
        "SELECT public.authorize_receipt_resend($1,$2,$3,'provider_event',$4) AS authorized";
      const args = [world.A.tenant, first.sendLogId, message, ref];
      expect(
        (
          await asCaller(
            db,
            { ...finance, tenant: world.B.tenant, assignment: bAssignment },
            sql,
            args,
          )
        ).ok,
      ).toBe(false);
      expect((await asCaller(db, denied, sql, args)).ok).toBe(false);
      for (const bad of [foreignRef, acceptedRef, randomUUID()]) {
        expect(
          (await asCaller(db, finance, sql, [...args.slice(0, 3), bad])).ok,
        ).toBe(false);
      }
      const ok = await asCaller(db, finance, sql, args);
      expect(ok.ok, ok.message).toBe(true);
      await db.query("RESET ROLE");
      expect(
        (
          await db.query(
            "SELECT actor_id,assignment_id,evidence_kind,evidence_ref,provider_identifier,authorized_at IS NOT NULL AS timed,child_id FROM private.receipt_resend_authorizations WHERE parent_id=$1",
            [first.sendLogId],
          )
        ).rows,
      ).toEqual([
        {
          actor_id: finance.user,
          assignment_id: finance.assignment,
          evidence_kind: "provider_event",
          evidence_ref: ref,
          provider_identifier: message,
          timed: true,
          child_id: null,
        },
      ]);
      expect(sink.calls).toHaveLength(1);
    } finally {
      await db.query("ROLLBACK");
    }
  });

  it("a manager can reconcile one unknown receipt against its exact provider case and open only one linked copy", async () => {
    const gift = await posted(world.A);
    const store = client();
    const sink = provider([noAnswer()]);
    const send = (parent?: string) =>
      sendStagedGiftReceipt({
        ...gift,
        supabaseAdmin: store as never,
        mail: mailDeps(replay.url, sink.send),
        resendOf: parent,
      });
    const first = await send();
    const key = String(sink.calls[0]!.options.idempotencyKey);
    expect(
      (
        await db.query(
          "UPDATE public.email_send_logs SET status='unknown' WHERE tenant_id=$1 AND id=$2 RETURNING id",
          [gift.tenantId, first.sendLogId],
        )
      ).rows,
    ).toEqual([{ id: first.sendLogId }]);
    const sql = "SELECT public.authorize_receipt_resend($1,$2,$3,$4,$5) AS r";
    await db.query("BEGIN");
    try {
      const finance = await staff(db, world.A, "finance");
      const foreign = await staff(db, world.B, "finance");
      const args = [
        gift.tenantId,
        first.sendLogId,
        key,
        "provider_case",
        "case-84",
      ];
      expect((await asCaller(db, foreign, sql, args)).ok).toBe(false);
      expect(
        (
          await asCaller(db, finance, sql, [
            ...args.slice(0, 3),
            "donor_report",
            "no email",
          ])
        ).ok,
      ).toBe(false);
      expect(
        (
          await asCaller(db, finance, sql, [
            gift.tenantId,
            first.sendLogId,
            "wrong-key",
            "provider_case",
            "case-84",
          ])
        ).ok,
      ).toBe(false);
      for (const _ of [1, 2]) {
        const ok = await asCaller(db, finance, sql, args);
        expect(ok.ok, ok.message).toBe(true);
      }
      await db.query("COMMIT");
    } catch (e) {
      await db.query("ROLLBACK");
      throw e;
    }
    const [a, b] = await Promise.all([
      send(first.sendLogId!),
      send(first.sendLogId!),
    ]);
    expect(a.sendLogId).toBe(b.sendLogId);
    expect(sink.calls).toHaveLength(2);
    expect(
      (
        await db.query(
          "SELECT id FROM public.email_send_logs WHERE tenant_id=$1 AND resend_of=$2",
          [gift.tenantId, first.sendLogId],
        )
      ).rows,
    ).toEqual([{ id: a.sendLogId }]);
    expect(
      (
        await db.query(
          "SELECT status FROM public.email_send_logs WHERE id=$1",
          [first.sendLogId],
        )
      ).rows,
    ).toEqual([{ status: "unknown" }]);
  });

  it.each([false, true])(
    "opens one implicit follow-up on a failed receipt, competing stale claim %s",
    async (competing) => {
      const gift = await posted(world.A);
      const sink = provider([refused(), refused(), accepted()]);
      const store = client();
      const send = (rpc = store.rpc) =>
        sendStagedGiftReceipt({
          ...gift,
          supabaseAdmin: { ...store, rpc } as never,
          mail: mailDeps(replay.url, sink.send),
        });
      const first = await send();
      const parent = await send();
      expect([first.status, parent.status]).toEqual(["failed", "failed"]);
      expect(
        (
          await db.query(
            "SELECT resend_of FROM public.email_send_logs WHERE tenant_id=$1 AND id=$2",
            [gift.tenantId, parent.sendLogId],
          )
        ).rows,
      ).toEqual([{ resend_of: first.sendLogId }]);

      const claiming = new pg.Client({ connectionString: replay.url });
      const opening = new pg.Client({ connectionString: replay.url });
      await Promise.all([claiming.connect(), opening.connect()]);
      try {
        for (const session of [claiming, opening])
          await session.query(
            "SET ROLE service_role; SET statement_timeout='15s'",
          );
        const openPid = await pidOf(opening);
        const claimPid = await pidOf(claiming);
        const claim = async () => {
          const result = await claiming.query(
            `SELECT public.mail_delivery_claim_anchored(tenant_id,id,source_id,request_digest,consent,NULL,NULL,false) AS answer
           FROM public.email_send_logs WHERE tenant_id=$1 AND id=$2`,
            [gift.tenantId, parent.sendLogId],
          );
          expect(result.rows[0].answer).toMatchObject({
            id: parent.sendLogId,
            claimed: false,
            status: "failed",
          });
        };
        if (competing) {
          await db.query("BEGIN");
          await db.query(
            "LOCK TABLE private.receipt_resend_authorizations IN ACCESS EXCLUSIVE MODE",
          );
        }
        const stale = Promise.allSettled(competing ? [claim()] : []);
        if (competing) expect(await blockedBy(db, claimPid)).toBe(true);
        const followUp = Promise.allSettled([
          send(async (name, args = {}) => {
            if (name !== "mail_delivery_open_anchored")
              return store.rpc(name, args);
            expect(args.p_request).toMatchObject({
              follow_up: true,
              resend_of: null,
            });
            const result = await opening.query(
              "SELECT public.mail_delivery_open_anchored($1,$2,$3) AS answer",
              [args.p_expected_tenant_id, args.p_source_id, args.p_request],
            );
            return { data: result.rows[0].answer, error: null };
          }),
        ]);
        if (competing) {
          expect(await blockedBy(db, openPid)).toBe(true);
          expect(
            (
              await db.query("SELECT pg_blocking_pids($1) AS blockers", [
                openPid,
              ])
            ).rows[0].blockers,
          ).toContain(claimPid);
          await db.query("COMMIT");
        }
        const outcomes = [...(await stale), ...(await followUp)];
        const errors = outcomes.flatMap((result) =>
          result.status === "rejected"
            ? [result.reason.code ?? result.reason.message]
            : [],
        );
        expect(errors).toEqual([]);
        const children = (
          await db.query(
            "SELECT id,status FROM public.email_send_logs WHERE tenant_id=$1 AND resend_of=$2",
            [gift.tenantId, parent.sendLogId],
          )
        ).rows;
        expect(children).toEqual([{ id: expect.any(String), status: "sent" }]);
        expect((await send()).sendLogId).toBe(children[0].id);
        const keys = sink.calls.map(({ options }) => options.idempotencyKey);
        expect(keys).toEqual([
          keys[0],
          keys[0] + "/after/" + first.sendLogId,
          keys[0] + "/after/" + parent.sendLogId,
        ]);
      } finally {
        if (competing) await db.query("ROLLBACK");
        await Promise.all([claiming.end(), opening.end()]);
      }
    },
  );

  it("leaves both an older failed leaf and a newer pending leaf unlocked when the follow-up reuses the pending attempt", async () => {
    const gift = await posted(world.B);
    const store = client();
    let request: Record<string, unknown> = {};
    const first = await sendStagedGiftReceipt({
      ...gift,
      supabaseAdmin: {
        ...store,
        rpc: async (name: string, args: Record<string, unknown>) => {
          if (name === "mail_delivery_open_anchored")
            request = args.p_request as Record<string, unknown>;
          return store.rpc(name, args);
        },
      } as never,
      mail: mailDeps(replay.url, provider([refused()]).send),
    });
    expect(first.status).toBe("failed");
    const open = (payload: Record<string, unknown>) =>
      db.query(
        "SELECT public.mail_delivery_open_anchored($1,$2,$3) AS answer",
        [gift.tenantId, gift.stagedGiftId, payload],
      );
    const separate = (
      await open({
        ...request,
        follow_up: false,
        submission_key: randomUUID(),
        requested_at: undefined,
      })
    ).rows[0].answer;
    expect(separate).toMatchObject({ created: true, status: "pending" });
    const probe = new pg.Client({ connectionString: replay.url });
    await probe.connect();
    try {
      await db.query("BEGIN");
      await db.query("SET LOCAL ROLE service_role");
      expect((await open(request)).rows[0].answer).toMatchObject({
        id: separate.id,
        created: false,
      });
      const available = await probe.query(
        "SELECT id FROM public.email_send_logs WHERE tenant_id=$1 AND id=ANY($2::uuid[]) FOR UPDATE NOWAIT",
        [gift.tenantId, [first.sendLogId, separate.id]],
      );
      expect(available.rowCount).toBe(2);
    } finally {
      await db.query("ROLLBACK");
      await probe.end();
    }
  });

  it("reopens the same linked receipt while its settle is waiting for the gift", async () => {
    const gift = await posted(world.A),
      store = client(),
      sink = provider([accepted(), noAnswer()]);
    let request: unknown;
    const capturing = {
      ...store,
      rpc: async (name: string, args: Record<string, unknown>) => {
        if (name === "mail_delivery_open_anchored") request = args.p_request;
        return store.rpc(name, args);
      },
    };
    const send = (resendOf?: string) =>
      sendStagedGiftReceipt({
        ...gift,
        supabaseAdmin: capturing as never,
        mail: mailDeps(replay.url, sink.send),
        resendOf,
      });
    const parent = await send(),
      child = await send(parent.sendLogId!);
    const opened = new pg.Client({ connectionString: replay.url }),
      settling = new pg.Client({ connectionString: replay.url });
    await Promise.all([opened.connect(), settling.connect()]);
    let settle: Promise<pg.QueryResult> | undefined;
    try {
      const claim = (
        await db.query(
          "SELECT claimed_at::text FROM public.email_send_logs WHERE id=$1 AND tenant_id=$2",
          [child.sendLogId, gift.tenantId],
        )
      ).rows[0].claimed_at;
      await opened.query("BEGIN");
      await opened.query(
        "SELECT id FROM public.staged_gifts WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
        [gift.tenantId, gift.stagedGiftId],
      );
      await opened.query("SET LOCAL ROLE service_role");
      const pid = (await settling.query("SELECT pg_backend_pid() AS id"))
        .rows[0].id;
      settle = settling.query(
        "SELECT public.mail_delivery_settle_anchored($1,$2,$3,'sent',$4,NULL,NULL,$5) AS r",
        [
          gift.tenantId,
          child.sendLogId,
          gift.stagedGiftId,
          randomUUID(),
          claim,
        ],
      );
      void settle.catch(() => undefined);
      expect(await blockedBy(db, pid)).toBe(true);
      const repeated = await opened.query(
        "SELECT public.mail_delivery_open_anchored($1,$2,$3::jsonb) AS r",
        [gift.tenantId, gift.stagedGiftId, request],
      );
      expect(repeated.rows[0].r).toMatchObject({
        id: child.sendLogId,
        created: false,
      });
      await opened.query("COMMIT");
      expect((await settle).rows[0].r.status).toBe("sent");
      expect(sink.calls).toHaveLength(2);
    } finally {
      await opened.query("ROLLBACK");
      await settle?.catch(() => undefined);
      await Promise.all([opened.end(), settling.end()]);
    }
  });

  it("links an explicit resend to the reviewed attempt, reads the current address and consent, and refuses unresolved or foreign attempts", async () => {
    const gift = await posted(world.A);
    const other = await posted(world.B);
    const store = client();
    const sink = provider();
    const mail = mailDeps(replay.url, sink.send);
    const send = (resendOf?: string) =>
      sendStagedGiftReceipt({
        ...gift,
        supabaseAdmin: store as never,
        mail,
        resendOf,
      });
    const first = await send();
    expect(first.status).toBe("sent");
    const address = "changed-" + randomUUID() + "@example.test";
    expect(
      (
        await db.query(
          "UPDATE public.donors SET email=$2,do_not_email=true WHERE id=$1",
          [gift.donorId, address],
        )
      ).rowCount,
    ).toBe(1);
    files.projections.set(
      gift.key,
      sha(new TextEncoder().encode('[[1,"Withdrawn"]]')),
    );
    await expect(send(first.sendLogId!)).rejects.toMatchObject({
      code: "receipt_awaiting_safe_reissue",
    });
    expect(sink.calls).toHaveLength(1);
    files.projections.delete(gift.key);
    const [copy] = await Promise.all([
      send(first.sendLogId!),
      send(first.sendLogId!),
    ]);
    expect(sink.calls).toHaveLength(2);
    const copyPdf = sink.calls[1]!.options.attachments?.[0];
    expect(copyPdf?.contentType).toBe("application/pdf");
    expect(sha(copyPdf!.content)).toBe(
      sha(new Uint8Array(await (await currentDownload(gift)).arrayBuffer())),
    );
    expect(sink.calls[1]!.options.to).toMatchObject({ email: address });
    expect(sink.calls[1]!.options.idempotencyKey).toBe(
      sink.calls[0]!.options.idempotencyKey + "/resend/" + first.sendLogId,
    );
    expect(
      (
        await db.query(
          "SELECT resend_of,status FROM public.email_send_logs WHERE id=$1",
          [copy.sendLogId],
        )
      ).rows,
    ).toEqual([{ resend_of: first.sendLogId, status: "sent" }]);
    expect((await send(first.sendLogId!)).sendLogId).toBe(copy.sendLogId);
    expect(
      (
        await db.query(
          "UPDATE public.donors SET do_not_contact=true WHERE id=$1",
          [gift.donorId],
        )
      ).rowCount,
    ).toBe(1);
    expect((await send(copy.sendLogId!)).status).toBe("suppressed");
    expect(sink.calls).toHaveLength(2);
    const b = await sendStagedGiftReceipt({
      ...other,
      supabaseAdmin: store as never,
      mail,
    });
    await expect(send(b.sendLogId!)).rejects.toThrow();
    expect(
      (
        await db.query(
          "UPDATE public.email_send_logs SET status='unknown' WHERE id=$1",
          [copy.sendLogId],
        )
      ).rowCount,
    ).toBe(1);
    await expect(send(copy.sendLogId!)).rejects.toThrow(/review/i);
    expect(sink.calls).toHaveLength(3);
    const bSend = (resendOf: string, overrides: Partial<typeof mail> = {}) =>
      sendStagedGiftReceipt({
        ...other,
        resendOf,
        supabaseAdmin: store as never,
        mail: { ...mail, ...overrides },
      });
    const newer = await bSend(b.sendLogId!);
    const terminal = await db.query(
      "UPDATE public.email_send_logs SET status='unknown' WHERE tenant_id=$1 AND id=$2 RETURNING resend_message_id",
      [other.tenantId, newer.sendLogId],
    );
    expect(terminal.rowCount).toBe(1);
    const before = sink.calls.length;
    await expect(bSend(b.sendLogId!)).rejects.toThrow(/review/i);
    await expect(bSend(newer.sendLogId!)).rejects.toThrow(/review/i);
    expect(sink.calls).toHaveLength(before);
    await db.query("SELECT public.mail_delivery_apply_event($1::jsonb)", [
      {
        event_id: randomUUID(),
        type: "email.delivered",
        message_id: terminal.rows[0].resend_message_id,
        occurred_at: new Date().toISOString(),
      },
    ]);
    expect(
      (
        await db.query(
          "SELECT status FROM public.email_send_logs WHERE id=$1",
          [newer.sendLogId],
        )
      ).rows,
    ).toEqual([{ status: "sent" }]);
    await expect(
      bSend(newer.sendLogId!, { readSender: async () => null }),
    ).rejects.toMatchObject({ code: "receipt_sender_missing" });
    expect(sink.calls).toHaveLength(before);
    const refused = (
      await db.query(
        "SELECT id FROM public.email_send_logs WHERE tenant_id=$1 AND resend_of=$2 AND status='not_sent'",
        [other.tenantId, newer.sendLogId],
      )
    ).rows;
    expect(refused).toHaveLength(1);
    expect(
      (
        await db.query(
          "INSERT INTO public.email_suppressions(tenant_id,email,suppression_type,source) SELECT tenant_id,email,'bounce','webhook' FROM public.donors WHERE tenant_id=$1 AND id=$2 RETURNING id",
          [other.tenantId, other.donorId],
        )
      ).rowCount,
    ).toBe(1);
    expect((await bSend(refused[0].id)).status).toBe("suppressed");
    expect(sink.calls).toHaveLength(before);
  });
  it("withholds legacy correction mail when its saved fund name no longer has publication evidence", async () => {
    const gift = await posted(world.A);
    const store = client();
    const sink = provider([noAnswer()]);
    const mail = mailDeps(replay.url, sink.send);
    const snapshotId = randomUUID();
    const content = {
      version: 1 as const,
      donationId: gift.donationId,
      donorName: "Donor",
      giftDate: "2026-05-01",
      currencyCode: "USD",
      effective: {
        amountCents: 2500,
        fundId: world.A.fund,
        missionaryId: null,
        paymentStatus: "completed",
      },
      designationLines: [
        {
          id: "line",
          amountCents: 2500,
          fundId: world.A.fund,
          fundName: "Former private fund name",
          missionaryId: null,
          missionaryName: null,
          memo: null,
        },
      ],
      affectedFields: ["designation"],
      adjustmentId: null,
      generatedAt: new Date().toISOString(),
    };
    expect(
      (
        await db.query(
          "INSERT INTO public.contribution_receipt_snapshots(id,tenant_id,donation_id,kind,content) VALUES ($1,$2,$3,'email',$4)",
          [snapshotId, gift.tenantId, gift.donationId, content],
        )
      ).rowCount,
    ).toBe(1);
    await expect(
      sendUpdatedReceiptSnapshotEmail({
        ...gift,
        snapshotId,
        content,
        supabaseAdmin: store as never,
        mail,
      }),
    ).rejects.toMatchObject({ code: "corrected_receipt_file_unavailable" });
    expect(sink.calls).toHaveLength(0);
    const { submission } = await rebuildStagedGiftReceipt({
      ...gift,
      supabaseAdmin: store as never,
    });
    const { idempotencyKey, html, text, subject } =
      buildUpdatedDonationReceiptEmail({
        tenantId: gift.tenantId,
        snapshotId,
        content,
      });
    const opened = await deliverMail(
      store,
      {
        ...submission!,
        purpose: "updated_receipt",
        receiptPayload: undefined,
        source: { kind: "receipt_snapshot", id: snapshotId },
        metadata: {
          donationId: gift.donationId,
          receiptSnapshotId: snapshotId,
        },
        submissionKey: idempotencyKey,
        content: () => ({ html, text, subject }),
      },
      mail,
    );
    expect(opened.status).toBe("submitting");
    expect(
      (
        await db.query(
          "UPDATE public.email_send_logs SET claimed_at=now()-interval '11 minutes' WHERE id=$1",
          [opened.recordId],
        )
      ).rowCount,
    ).toBe(1);
    await expect(
      sendUpdatedReceiptSnapshotEmail({
        ...gift,
        snapshotId,
        content,
        supabaseAdmin: store as never,
        mail,
      }),
    ).rejects.toMatchObject({ code: "receipt_awaiting_safe_reissue" });
    expect(sink.calls).toHaveLength(1);
  });

  it("sends a legacy-header HTML correction with current public names, preserving its financial snapshot", async () => {
    const postedGift = await posted(world.A);
    const legacy = await mailGift(db, {
      tenant: world.A.tenant,
      donor: postedGift.donorId,
    });
    const restricted = await worker(db, world.A, "restricted");
    expect(
      (
        await db.query(
          "UPDATE public.parties SET do_not_publish=true WHERE id=(SELECT party_id FROM public.missionaries WHERE id=$1 AND tenant_id=$2) RETURNING id",
          [restricted, world.A.tenant],
        )
      ).rowCount,
    ).toBe(1);
    const snapshotId = randomUUID();
    const content = {
      version: 1 as const,
      donationId: legacy.donation,
      donorName: "Donor",
      giftDate: "2026-05-01",
      currencyCode: "USD",
      effective: {
        amountCents: 2500,
        fundId: world.A.fund,
        missionaryId: restricted,
        paymentStatus: "completed",
      },
      designationLines: [
        {
          id: "line",
          amountCents: 2500,
          fundId: world.A.fund,
          fundName: "Staff-only fund label",
          missionaryId: restricted,
          missionaryName: "Withdrawn name",
          memo: null,
        },
      ],
      affectedFields: ["designation"],
      adjustmentId: null,
      generatedAt: new Date().toISOString(),
    };
    await db.query(
      "INSERT INTO public.contribution_receipt_snapshots(id,tenant_id,donation_id,kind,content) VALUES($1,$2,$3,'email',$4)",
      [snapshotId, world.A.tenant, legacy.donation, content],
    );
    const sink = provider();
    const sent = await sendUpdatedReceiptSnapshotEmail({
      tenantId: world.A.tenant,
      stagedGiftId: legacy.gift,
      snapshotId,
      content,
      supabaseAdmin: client() as never,
      mail: mailDeps(replay.url, sink.send),
    });
    expect(sent.status).toBe("sent");
    expect(sink.calls).toHaveLength(1);
    expect(sink.calls[0]!.options.attachments).toBeUndefined();
    for (const body of [
      sink.calls[0]!.options.html,
      sink.calls[0]!.options.text,
    ]) {
      expect(body).toContain("$25.00");
      expect(body).toContain("Project");
      expect(body).not.toMatch(/Staff-only fund label|Withdrawn name/);
    }
    expect(
      (
        await db.query(
          "SELECT content FROM public.contribution_receipt_snapshots WHERE tenant_id=$1 AND id=$2",
          [world.A.tenant, snapshotId],
        )
      ).rows[0].content,
    ).toEqual(content);
  });
  it("opens one reconciled updated_receipt from its stored legacy snapshot only with live authorization", async () => {
    const { donorId } = await posted(world.A);
    const tenantId = world.A.tenant;
    const gift = await mailGift(db, { tenant: tenantId, donor: donorId });
    const snapshotId = randomUUID();
    const content = {
      version: 1 as const,
      donationId: gift.donation,
      donorName: "Donor",
      giftDate: "2026-05-01",
      currencyCode: "USD",
      effective: {
        amountCents: 2500,
        fundId: null,
        missionaryId: null,
        paymentStatus: "completed",
      },
      designationLines: [],
      affectedFields: ["amount"],
      adjustmentId: null,
      generatedAt: new Date().toISOString(),
    };
    await db.query(
      "INSERT INTO public.contribution_receipt_snapshots(id,tenant_id,donation_id,kind,content) VALUES($1,$2,$3,'email',$4)",
      [snapshotId, tenantId, gift.donation, content],
    );
    const store = client();
    const sink = provider([noAnswer()]);
    const send = {
      tenantId,
      stagedGiftId: gift.gift,
      snapshotId,
      content,
      supabaseAdmin: store as never,
      mail: mailDeps(replay.url, sink.send),
    };
    const parent = await sendUpdatedReceiptSnapshotEmail(send);
    const updated = await db.query(
      "UPDATE public.email_send_logs SET status='unknown' WHERE id=$1 AND tenant_id=$2 AND purpose='updated_receipt' RETURNING idempotency_key,request_digest,consent",
      [parent.sendLogId, tenantId],
    );
    expect(updated.rowCount).toBe(1);
    const { idempotency_key, request_digest, consent } = updated.rows[0];
    const args = {
      p_expected_tenant_id: tenantId,
      p_source_id: snapshotId,
      p_request: {
        purpose: "updated_receipt",
        source_kind: "receipt_snapshot",
        source_id: snapshotId,
        staged_gift_id: gift.gift,
        recipient_kind: "donor",
        recipient_id: donorId,
        submission_key: idempotency_key,
        request_digest,
        consent,
        sender_ready: true,
        resend_of: parent.sendLogId,
        reconciled: true,
        metadata: {
          donationId: gift.donation,
          receiptSnapshotId: snapshotId,
          reviewed_receipt: true,
        },
      },
    };
    const denied = await store.rpc("mail_delivery_open_anchored", args);
    expect(denied.error).toMatchObject({ code: "40001" });
    await db.query("BEGIN");
    try {
      const reviewer = await staff(db, world.A, "finance");
      const authorized = await asCaller(
        db,
        reviewer,
        "SELECT public.authorize_receipt_resend($1,$2,$3,'provider_case',$4) AS authorized",
        [tenantId, parent.sendLogId, idempotency_key, "case-327"],
      );
      expect(authorized.rows, authorized.message).toEqual([
        { authorized: true },
      ]);
      await db.query("COMMIT");
    } finally {
      await db.query("ROLLBACK");
    }
    const delivered = await sendUpdatedReceiptSnapshotEmail({
      ...send,
      resendOf: parent.sendLogId!,
      reconciled: true,
    });
    expect(delivered.status).toBe("sent");
    const child = delivered.sendLogId;
    expect(
      (
        await db.query(
          "select purpose,resend_of,source_id,status from public.email_send_logs where tenant_id=$1 and id=$2",
          [tenantId, child],
        )
      ).rows,
    ).toEqual([
      {
        purpose: "updated_receipt",
        resend_of: parent.sendLogId,
        source_id: snapshotId,
        status: "sent",
      },
    ]);
    expect(
      (
        await db.query(
          "SELECT child_id FROM private.receipt_resend_authorizations WHERE tenant_id=$1 AND parent_id=$2",
          [tenantId, parent.sendLogId],
        )
      ).rows,
    ).toEqual([{ child_id: child }]);
    expect(sink.calls).toHaveLength(2);
    expect(sink.calls[1]!.options.html).toEqual(sink.calls[0]!.options.html);
  });
});
