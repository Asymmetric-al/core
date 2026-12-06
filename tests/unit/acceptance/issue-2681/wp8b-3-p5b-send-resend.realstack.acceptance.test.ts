import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  giftIntake,
  giftOf,
  pay,
  role,
  seedTwoTenants,
  staff,
  type Side,
} from "./wp8a-rest2a-harness";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import {
  accepted,
  mailDeps,
  noAnswer,
  provider,
  serviceClient,
} from "./wp8b-3-p3-harness";
import { deliverMail } from "../../../../packages/api/src/email/gateway";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import {
  rebuildStagedGiftReceipt,
  sendStagedGiftReceipt,
} from "../../../../packages/api/src/giving/receipts";
import { openReceiptFileStream } from "../../../../packages/api/src/storage/receipt-file-store";

const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the receipt delivery database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("posted receipt PDF delivery", () => {
  let replay: Awaited<ReturnType<typeof openMailReplay>>;
  let db: pg.Client;
  let world: Awaited<ReturnType<typeof seedTwoTenants>>;
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  beforeAll(async () => {
    vi.stubGlobal("fetch", () => {
      throw new Error("Unexpected external request");
    });
    replay = await openMailReplay(ADMIN_URL);
    db = new pg.Client({ connectionString: replay.url });
    await db.connect();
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
    storage: {
      from: (bucket: string) => ({
        info: async (key: string) =>
          objects.has(bucket + "/" + key)
            ? {
                data: {
                  metadata: {
                    receiptProjection: sha(new TextEncoder().encode("[]")),
                  },
                },
                error: null,
              }
            : { data: null, error: { statusCode: "404" } },
        download: (key: string) => {
          const bytes = objects.get(bucket + "/" + key);
          const data = bytes ? new Blob([bytes]) : null;
          return Object.assign(Promise.resolve({ data, error: null }), {
            asStream: async () => ({
              data: data?.stream() ?? null,
              error: null,
            }),
          });
        },
      }),
    },
  });
  async function posted(side: Side) {
    await db.query("BEGIN");
    try {
      const finance = await staff(db, side, "finance");
      const intake = await giftIntake(db, side, {
        lines: [{ fund: side.fund, amount: 2500 }],
      });
      await pay(db, intake);
      const staged = (await giftOf(db, intake.donationId))!;
      await role(db, null);
      const revision = (
        await db.query(
          "SELECT updated_at::text FROM public.staged_gifts WHERE id=$1",
          [staged.id],
        )
      ).rows[0].updated_at;
      const approved = await asCaller(
        db,
        finance,
        "SELECT public.approve_and_post_staged_gift($1,$2,$3::timestamptz,$4,$5) AS r",
        [
          side.tenant,
          staged.id,
          revision,
          randomUUID(),
          "Approve posted receipt",
        ],
      );
      expect(approved.message).toBeUndefined();
      expect(approved.ok).toBe(true);
      const file = (
        await db.query(
          `SELECT r.id,r.storage_key,f.donor_id FROM public.gift_receipt_files r
        JOIN public.gift_receipt_facts f ON (f.tenant_id,f.id)=(r.tenant_id,r.facts_id)
        JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(f.tenant_id,f.posted_gift_id)
        WHERE g.tenant_id=$1 AND g.staged_gift_id=$2`,
          [side.tenant, staged.id],
        )
      ).rows[0];
      expect(file).toBeDefined();
      const bytes = new TextEncoder().encode(
        "%PDF-1.7\n" + file.id + "\n%%EOF",
      );
      objects.set("gift-files/" + file.storage_key, bytes);
      expect(
        (
          await db.query(
            "UPDATE public.gift_receipt_files SET status='ready',pending_reason=NULL,rendered_at=now(),sha256=$2,byte_size=$3 WHERE id=$1 RETURNING id",
            [file.id, sha(bytes), bytes.length],
          )
        ).rowCount,
      ).toBe(1);
      await db.query("COMMIT");
      return {
        tenantId: side.tenant,
        stagedGiftId: staged.id as string,
        donorId: file.donor_id as string,
        fileId: file.id as string,
        key: file.storage_key as string,
      };
    } catch (err) {
      await db.query("ROLLBACK");
      throw err;
    }
  }
  it("two simultaneous sends attach the exact current download bytes once; the other organization's distinct file never leaves", async () => {
    const a = await posted(world.A),
      b = await posted(world.B),
      store = client(),
      sink = provider();
    const mail = mailDeps(replay.url, sink.send);
    const send = () =>
      sendStagedGiftReceipt({ ...a, supabaseAdmin: store as never, mail });
    await Promise.all([send(), send()]);
    expect(sink.calls).toHaveLength(1);
    const attachment = sink.calls[0]!.options.attachments?.[0];
    expect(attachment?.contentType).toBe("application/pdf");
    const download = await openReceiptFileStream(store as never, a.key);
    expect(download).not.toBeNull();
    const downloaded = new Uint8Array(
      await new Response(download).arrayBuffer(),
    );
    expect(sha(attachment!.content)).toBe(sha(downloaded));
    expect(sha(downloaded)).not.toBe(sha(objects.get("gift-files/" + b.key)!));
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
      objects.delete("gift-files/" + gift.key);
      const retry = provider([accepted()]);
      const mail = { ...deps, sendEmail: record(retry.send) };
      if (path === "staff") {
        expect(
          (
            await sendStagedGiftReceipt({
              ...gift,
              supabaseAdmin: store as never,
              mail,
            })
          ).status,
        ).toBe("sent");
      } else {
        expect(
          await runMailPart({ supabaseAdmin: store, deps: mail }),
        ).toMatchObject({ sent: 1, failures: 0 });
      }
      expect(retry.calls.map((call) => call.options)).toEqual(
        sink.calls.map((call) => call.options),
      );
      const replayed = await sendStagedGiftReceipt({
        ...gift,
        supabaseAdmin: store as never,
        mail,
      });
      expect(replayed.status).toBe("already_sent");
      expect(retry.calls).toHaveLength(1);
      expect(retained.size).toBe(1);
    },
  );
});
