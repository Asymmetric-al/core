import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import type { QueryResult } from "pg";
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
  seedTwoTenants,
  staff,
  asCaller,
  blockedBy,
  pidOf,
  worker,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";
import { sendLegacySnapshotReceiptFixture } from "./wp8b-3-legacy-receipt-fixture";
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
  rebuildStagedGiftReceipt,
  sendStagedGiftReceipt,
} from "../../../../packages/api/src/giving/receipts";
import { GET_RECEIPT_FILE_PDF } from "../../../../packages/api/src/receipt-files/staff-route";
import type { PlatformOperationContext } from "../../../../packages/api/src/shared/with-operation";
import { membershipsForRole } from "../../../fixtures/auth-memberships";
import {
  readBlockingPids,
  readCommand,
  readDueReceipts,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

vi.mock("../../../../packages/api/src/shared/with-operation", () => ({
  withPlatformOperation: (handler: unknown) => handler,
}));

const transportFailures: unknown[] = [];

afterEach(() => {
  if (transportFailures.length > 0) {
    throw new AggregateError(
      transportFailures.splice(0),
      "Unexpected Supabase requests",
    );
  }
});

type ReceiptData = {
  from: ReturnType<typeof serviceClient>["from"];
  rpc: (
    name: string,
    args: ReturnType<typeof readRow>,
  ) => Promise<{ data: unknown; error: unknown }>;
  storage?: ReturnType<typeof receiptFiles>["storage"];
};

function receiptClient(client: ReceiptData) {
  return createFakeSupabaseClient(async (input, init) => {
    try {
      const { origin, pathname, searchParams } = postgrestRequestUrl(input);

      if (origin !== FAKE_SUPABASE_URL) {
        throw new Error("Unexpected Supabase origin");
      }

      const object = /^\/storage\/v1\/object\/(info\/)?gift-files\/(.+)$/.exec(
        pathname,
      );

      if (
        object &&
        client.storage &&
        init?.method === "GET" &&
        !searchParams.size
      ) {
        const bucket = client.storage.from("gift-files");
        const key = decodeURIComponent(readText(object[2]));

        if (object[1]) {
          const { data, error } = await bucket.info(key);

          return error
            ? Response.json(error, { status: 404 })
            : Response.json(data);
        }

        const { data } = await bucket.download(key);

        return data
          ? new Response(data)
          : Response.json(
              { statusCode: "404", message: "File not found" },
              { status: 404 },
            );
      }

      if (pathname.startsWith("/rest/v1/rpc/")) {
        const name = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(pathname)?.[1];

        if (
          init?.method !== "POST" ||
          searchParams.size !== 0 ||
          !name ||
          ![
            "mail_receipt_clock",
            "mail_delivery_open_anchored",
            "mail_delivery_claim_anchored",
            "mail_delivery_settle_anchored",
            "mail_delivery_repair_anchored",
            "receipt_resend_authorized",
            "record_mail_suppression_audit",
          ].includes(name)
        ) {
          throw new Error(`Unexpected RPC request ${pathname}`);
        }

        const params = readRow(await new Response(init.body).json());
        const { data, error } = await client.rpc(name, params);

        if (error !== null) {
          return Response.json(error, { status: 400 });
        }

        return Response.json(data);
      }

      const table = /^\/rest\/v1\/([a-z_]+)$/.exec(pathname)?.[1];

      if (
        init?.method !== "GET" ||
        !table ||
        ![
          "staged_gifts",
          "contribution_adjustments",
          "donors",
          "profiles",
          "account_links",
          "posted_gifts",
          "email_send_logs",
          "gift_receipt_facts",
          "gift_receipt_files",
          "funds",
          "missionaries",
          "parties",
          "contribution_receipt_delivery_policies",
        ].includes(table)
      ) {
        throw new Error(`Unexpected receipt request ${pathname}`);
      }

      const query = client
        .from(table)
        .select(readText(searchParams.get("select")));

      for (const [field, value] of searchParams) {
        if (field === "select") {
          continue;
        }

        if (field === "order") {
          for (const term of value.split(",")) {
            if (!/^[a-z_]+\.(asc|desc)$/.test(term)) {
              throw new Error("Expected receipt sort direction");
            }

            query.order(readText(term.split(".")[0]), {
              ascending: term.endsWith(".asc"),
            });
          }
        } else if (field === "limit" && /^\d+$/.test(value)) {
          query.limit(Number.parseInt(value, 10));
        } else if (value.startsWith("eq.")) {
          query.eq(field, value.slice(3));
        } else if (/^in\.\([a-zA-Z0-9_,-]+\)$/.test(value)) {
          query.in(field, value.slice(4, -1).split(","));
        } else {
          throw new Error(`Unexpected receipt filter ${field}`);
        }
      }

      const single =
        new Headers(init.headers).get("accept") ===
        "application/vnd.pgrst.object+json";

      const answer = single ? await query.single() : await query;

      if (answer.error !== null) {
        return Response.json(answer.error, { status: 400 });
      }

      if (table === "gift_receipt_facts" && Array.isArray(answer.data)) {
        return Response.json(
          answer.data.map((value: unknown) => {
            const row = readRow(value);
            const date = row.gift_date;

            if (!(date instanceof Date)) {
              return row;
            }

            const day = [
              date.getFullYear(),
              String(date.getMonth() + 1).padStart(2, "0"),
              String(date.getDate()).padStart(2, "0"),
            ].join("-");

            return { ...row, gift_date: day };
          }),
        );
      }

      return Response.json(answer.data);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  });
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the receipt delivery database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("posted receipt PDF delivery", () => {
  let replay: Awaited<ReturnType<typeof openMailReplay>>;
  let db: Client;
  let world: Awaited<ReturnType<typeof seedTwoTenants>>;
  let files: ReturnType<typeof receiptFiles>;
  beforeAll(async () => {
    vi.stubGlobal("fetch", () => {
      const error = new Error("Unexpected external request");

      transportFailures.push(error);
      throw error;
    });
    replay = await openMailReplay(ADMIN_URL);
    db = new Client({ connectionString: replay.url });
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
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }
  }, 120_000);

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

    return await route({
      supabaseAdmin: receiptClient(client()),
      auth: {
        isAuthenticated: true,
        role: "admin",
        email: null,
        tenantId: gift.tenantId,
        userId: "finance",
        profileId: "finance",
        memberships: membershipsForRole("admin", gift.tenantId),
      },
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
    const a = await posted(world.A);
    const b = await posted(world.B);
    const store = client();
    const sink = provider();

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
      sendStagedGiftReceipt({
        ...a,
        supabaseAdmin: receiptClient(store),
        mail,
      });

    await Promise.all([send(), send()]);
    expect(sink.calls).toHaveLength(1);
    const attachment = must(sink.calls[0]).options.attachments?.[0];
    expect(attachment?.contentType).toBe("application/pdf");
    const download = await currentDownload(a);
    const downloaded = new Uint8Array(await download.arrayBuffer());
    expect(sha(must(attachment).content)).toBe(sha(downloaded));
    expect(download.headers.get("etag")).toBe(
      `"${sha(must(attachment).content)}"`,
    );
    expect(sha(downloaded)).not.toBe(
      sha(must(files.objects.get(`gift-files/${b.key}`))),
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
        supabaseAdmin: receiptClient(store),
        mail,
      }),
    ).rejects.toThrow("Staged gift not found.");
    expect(sink.calls).toHaveLength(1);
  });

  it("withholds unproved bytes and makes zero provider calls without a verified sender or with a hard suppression", async () => {
    const gift = await posted(world.A);
    const store = client();
    const sink = provider();

    const send = (mail: ReturnType<typeof mailDeps>) =>
      sendStagedGiftReceipt({
        ...gift,
        supabaseAdmin: receiptClient(store),
        mail,
      });

    const mail = mailDeps(replay.url, sink.send);
    files.projections.set(
      gift.key,
      sha(new TextEncoder().encode('[[1,"Withdrawn name"]]')),
    );
    await expect(send(mail)).rejects.toMatchObject({
      code: "receipt_awaiting_safe_reissue",
    });
    files.projections.delete(gift.key);
    const objectKey = `gift-files/${gift.key}`;
    const originalBytes = must(files.objects.get(objectKey));
    const changedBytes = new Uint8Array(originalBytes);
    const firstByte = changedBytes.at(0);

    if (firstByte === undefined) {
      throw new Error("the stored receipt file has no byte to change");
    }

    changedBytes[0] = firstByte ^ 1;
    files.objects.set(objectKey, changedBytes);
    await expect(send(mail)).rejects.toMatchObject({
      code: "receipt_file_not_ready",
    });
    files.objects.set(objectKey, originalBytes);
    const senderError: unknown = expect.stringMatching(/verified sender/i);

    await expect(
      send({ ...mail, readSender: async () => null }),
    ).rejects.toMatchObject({
      status: 409,
      message: senderError,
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
        supabaseAdmin: receiptClient(store),
        mail,
      });

    const first = await send();
    expect(first.status).toBe("in_progress");
    expect(must(sink.calls[0]).options.attachments).toHaveLength(1);
    expect(
      (
        await db.query(
          "UPDATE public.email_send_logs SET claimed_at=now()-interval '11 minutes' WHERE id=$1 AND tenant_id=$2 RETURNING id",
          [first.sendLogId, gift.tenantId],
        )
      ).rowCount,
    ).toBe(1);
    const key = `gift-files/${gift.key}`;
    const bytes = must(files.objects.get(key));
    files.objects.delete(key);
    await expect(send()).rejects.toMatchObject({
      status: 409,
      code: "receipt_file_not_ready",
    });
    await expect(recover()).resolves.toMatchObject({
      called: 0,
      sent: 0,
      failures: 1,
    });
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
    await expect(recover()).resolves.toMatchObject({
      called: 0,
      sent: 0,
      failures: 1,
    });
    expect(sink.calls).toHaveLength(1);
    files.projections.delete(gift.key);
    await expect(recover()).resolves.toMatchObject({
      called: 1,
      sent: 1,
      failures: 0,
    });
    expect(sink.calls).toHaveLength(2);
    expect(must(sink.calls[1]).options).toEqual(must(sink.calls[0]).options);
  });

  it.each(["staff", "schedule"])(
    "recovers an old unanswered receipt via %s without a PDF or a second acceptance",
    async (path) => {
      const gift = await posted(world.A);
      const store = client();
      const deps = mailDeps(replay.url, provider().send);

      const { submission } = await rebuildStagedGiftReceipt({
        ...gift,
        supabaseAdmin: receiptClient(store),
      });

      expect(submission).not.toBeNull();
      const original = must(submission);
      const retained = new Map<string, string>();

      const record =
        (send: typeof deps.sendEmail): typeof deps.sendEmail =>
        async (sender, options) => {
          const key = options.idempotencyKey;
          const bytes = JSON.stringify(options);
          const previous = retained.get(key);

          if (previous === undefined) {
            retained.set(key, bytes);

            return await send(sender, options);
          }

          expect(bytes).toBe(previous);

          return await send(sender, options);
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
            donationId: readText(original.metadata.donationId),
            source: "donation_receipt",
            stagedGiftId: gift.stagedGiftId,
          },
        },
        { ...deps, sendEmail: record(sink.send) },
      );

      expect(opened.status).toBe("submitting");
      expect(must(sink.calls[0]).options.attachments).toBeUndefined();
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

      const retryAsStaff = async () => {
        expect(
          (
            await sendStagedGiftReceipt({
              ...gift,
              supabaseAdmin: receiptClient(recovering),
              mail,
            })
          ).status,
        ).toBe("sent");
      };

      const retryOnSchedule = async () => {
        await expect(
          runMailPart({ supabaseAdmin: recovering, deps: mail }),
        ).resolves.toMatchObject({ sent: 1, failures: 0 });
      };

      await (path === "staff" ? retryAsStaff() : retryOnSchedule());

      expect(retry.calls.map((call) => call.options)).toEqual(
        sink.calls.map((call) => call.options),
      );

      const replayed = await sendStagedGiftReceipt({
        ...gift,
        supabaseAdmin: receiptClient(recovering),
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

    const party = readRow(
      (
        await db.query(
          "SELECT party_id FROM public.missionaries WHERE tenant_id=$1 AND id=$2",
          [side.tenant, w],
        )
      ).rows[0],
    ).party_id;

    const fund = readRowId(
      (
        await db.query(
          "INSERT INTO public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility) VALUES($1,$2,'Current public worker',$3,'direct_link_only') RETURNING id",
          [side.tenant, side.entity, w],
        )
      ).rows[0],
    );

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

      const store = client();
      const sink = provider();
      const mail = mailDeps(replay.url, sink.send);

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
        rpc: async (
          name: string,
          args: NonNullable<Parameters<typeof store.rpc>[1]>,
        ) => {
          if (name !== "mail_delivery_claim_anchored") {
            return await store.rpc(name, args);
          }

          if (restrictionFirst) {
            await restrict();
          }

          const claim = await store.rpc(name, args);

          if (!restrictionFirst) {
            await restrict();
          }

          crossed = true;

          return claim;
        },
      };

      const sending = sendStagedGiftReceipt({
        ...gift,
        supabaseAdmin: receiptClient(interleaved),
        mail,
      });

      const verifyRefusal = async () => {
        await expect(sending).rejects.toMatchObject({ status: 409 });
      };

      const verifyDelivery = async () => {
        expect((await sending).status).toBe("sent");
      };

      await (restrictionFirst ? verifyRefusal() : verifyDelivery());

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

      const applyCorrection = async () => {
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
      };

      if (corrected) {
        await applyCorrection();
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
        supabaseAdmin: receiptClient(client()),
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

      for (const row of readRows(successors.rows)) {
        const fileId = readText(row.id);
        const storageKey = readText(row.storage_key);
        const bytes = new TextEncoder().encode(`%PDF-1.7 Project ${fileId}`);
        files.objects.set(`gift-files/${storageKey}`, bytes);
        files.projections.set(
          storageKey,
          sha(new TextEncoder().encode('[[1,"Project"]]')),
        );
        await db.query(
          "UPDATE public.gift_receipt_files SET status='ready',claim_token=NULL,claimed_at=NULL,pending_reason=NULL,rendered_at=now(),sha256=$2,byte_size=$3,prior_delivery_checked_at=coalesce(prior_delivery_checked_at,clock_timestamp()) WHERE id=$1",
          [fileId, sha(bytes), bytes.length],
        );
      }

      const download = await currentDownload(waiting);
      expect(sink.calls).toHaveLength(1);
      const run = () => runMailPart({ supabaseAdmin: client(), deps: mail });
      await run();
      await run();

      const verifyUnprovedCorrection = async () => {
        expect(sink.calls).toHaveLength(1);

        const correctionError: unknown =
          expect.stringMatching(/corrected receipt/i);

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
            error_message: correctionError,
          },
        ]);
        expect(
          readDueReceipts(
            readRow(
              (
                await db.query(
                  "SELECT private.due_receipt_reissues(200) AS due",
                )
              ).rows[0],
            ).due,
          ),
        ).not.toContainEqual(
          expect.objectContaining({ staged_gift_id: waiting.stagedGiftId }),
        );
      };

      if (corrected) {
        await verifyUnprovedCorrection();

        return;
      }

      expect(sink.calls).toHaveLength(2);
      const attachments = must(sink.calls[1]).options.attachments;
      const copy = must(attachments?.[0]);
      expect(sha(copy.content)).toBe(
        sha(new Uint8Array(await download.arrayBuffer())),
      );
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

    for (const row of readRows(successors.rows)) {
      const fileId = readText(row.id);
      const storageKey = readText(row.storage_key);
      factsByGift.set(readText(row.staged_gift_id), readText(row.facts_id));
      const bytes = new TextEncoder().encode(`%PDF-1.7 Project ${fileId}`);
      files.objects.set(`gift-files/${storageKey}`, bytes);
      files.projections.set(
        storageKey,
        sha(new TextEncoder().encode('[[1,"Project"]]')),
      );
      await db.query(
        "UPDATE public.gift_receipt_files SET status='ready',claim_token=NULL,claimed_at=NULL,pending_reason=NULL,rendered_at=now(),sha256=$2,byte_size=$3,prior_delivery_checked_at=coalesce(prior_delivery_checked_at,clock_timestamp()) WHERE id=$1",
        [fileId, sha(bytes), bytes.length],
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
              must(factsByGift.get(normalGift.stagedGiftId)),
              must(factsByGift.get(correctedGift.stagedGiftId)),
            ],
          ],
        )
      ).rows,
    ).toEqual([{ mail_disposition: null }, { mail_disposition: null }]);

    const normalFactsId = must(factsByGift.get(normalGift.stagedGiftId));

    const insertDirectly = async () => {
      try {
        await db.query(
          `INSERT INTO public.email_send_logs
           (tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
            staged_gift_id, recipient_kind, recipient_id, status, error_code, consent,
            request_digest, metadata)
         VALUES ($1, $2, $2, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'not_sent',
                 'sender_missing', '{"allowed":true}'::jsonb, repeat('c', 64),
                 jsonb_build_object('restriction_reissue', $5::text))`,
          [
            side.tenant,
            `receipt-reissue/${normalFactsId}`,
            normalGift.stagedGiftId,
            normalGift.donorId,
            normalFactsId,
          ],
        );

        return { ok: true, code: null };
      } catch (error) {
        return { ok: false, code: readRow(error).code ?? null };
      }
    };

    const directInsert = await insertDirectly();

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

    for (const row of readRows(successors.rows)) {
      const fileId = readText(row.id);
      const storageKey = readText(row.storage_key);
      factsByGift.set(readText(row.staged_gift_id), readText(row.facts_id));
      const bytes = new TextEncoder().encode(`%PDF-1.7 Project ${fileId}`);
      files.objects.set(`gift-files/${storageKey}`, bytes);
      const isCorrupt = row.staged_gift_id === corruptGift.stagedGiftId;
      files.projections.set(
        storageKey,
        sha(
          new TextEncoder().encode(
            isCorrupt ? '[[1,"Project"]]' : '[[1,"Stale"]]',
          ),
        ),
      );
      const storedSha = isCorrupt ? "0".repeat(64) : sha(bytes);
      await db.query(
        "UPDATE public.gift_receipt_files SET status='ready',claim_token=NULL,claimed_at=NULL,pending_reason=NULL,rendered_at=now(),sha256=$2,byte_size=$3,prior_delivery_checked_at=coalesce(prior_delivery_checked_at,clock_timestamp()) WHERE id=$1",
        [fileId, storedSha, bytes.length],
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

    const verificationError: unknown = expect.stringMatching(
      /could not be verified/i,
    );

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
        error_message: verificationError,
      },
    ]);
    expect(
      (
        await db.query(
          `SELECT mail_disposition
             FROM private.receipt_reissues
            WHERE tenant_id=$1 AND successor_facts_id=$2`,
          [side.tenant, must(factsByGift.get(corruptGift.stagedGiftId))],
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
          [side.tenant, must(factsByGift.get(withheldGift.stagedGiftId))],
        )
      ).rows,
    ).toEqual([{ mail_disposition: null }]);

    expect(
      readDueReceipts(
        readRow(
          (await db.query("SELECT private.due_receipt_reissues(200) AS due"))
            .rows[0],
        ).due,
      ),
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
      supabaseAdmin: receiptClient(store),
      mail,
    });

    const x = await rebuildStagedGiftReceipt({
      ...gift,
      supabaseAdmin: receiptClient(store),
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
            ...must(x.submission),
            takeUp: true,
            followUp: false,
            receiptPayload: async () => ({
              existingKey: must(x.submission).submissionKey,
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
      supabaseAdmin: receiptClient(store),
      mail,
    });

    const message = `receipt-${randomUUID()}`;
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
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }

    let wasAccepted = false;

    const interleaved = {
      ...store,
      rpc: async (
        name: string,
        args: NonNullable<Parameters<typeof store.rpc>[1]>,
      ) => {
        if (name === "mail_delivery_claim_anchored" && !wasAccepted) {
          await db.query("SELECT public.mail_delivery_apply_event($1::jsonb)", [
            JSON.stringify({
              event_id: randomUUID(),
              message_id: message,
              type: "email.delivered",
              occurred_at: new Date().toISOString(),
            }),
          ]);
          wasAccepted = true;
        }

        return await store.rpc(name, args);
      },
    };

    const child = await sendStagedGiftReceipt({
      ...gift,
      supabaseAdmin: receiptClient(interleaved),
      mail,
      resendOf: must(old.sendLogId),
    });

    expect(wasAccepted).toBe(true);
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
      supabaseAdmin: receiptClient(client()),
      mail: mailDeps(replay.url, sink.send),
    });

    const message = randomUUID();
    const ref = randomUUID();
    const foreignRef = randomUUID();
    const acceptedRef = randomUUID();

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

      const bAssignment = readRowId(
        (
          await db.query(
            "INSERT INTO authz.memberships(user_id,tenant_id,role,staff_role,is_active) VALUES($1,$2,'staff','finance',true) RETURNING id",
            [finance.user, world.B.tenant],
          )
        ).rows[0],
      );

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
        supabaseAdmin: receiptClient(store),
        mail: mailDeps(replay.url, sink.send),
        resendOf: parent,
      });

    const first = await send();
    const key = must(sink.calls[0]).options.idempotencyKey;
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
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }

    const [a, b] = await Promise.all([
      send(must(first.sendLogId)),
      send(must(first.sendLogId)),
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
          supabaseAdmin: receiptClient({ ...store, rpc }),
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

      const claiming = new Client({ connectionString: replay.url });
      const opening = new Client({ connectionString: replay.url });
      await Promise.all([claiming.connect(), opening.connect()]);

      try {
        for (const session of [claiming, opening]) {
          await session.query(
            "SET ROLE service_role; SET statement_timeout='15s'",
          );
        }

        const openPid = await pidOf(opening);
        const claimPid = await pidOf(claiming);

        const claim = async () => {
          const result = await claiming.query(
            `SELECT public.mail_delivery_claim_anchored(tenant_id,id,source_id,request_digest,consent,NULL,NULL,false) AS answer
           FROM public.email_send_logs WHERE tenant_id=$1 AND id=$2`,
            [gift.tenantId, parent.sendLogId],
          );

          expect(readRow(result.rows[0]).answer).toMatchObject({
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

        const verifyClaimBlocked = async () => {
          await expect(blockedBy(db, claimPid)).resolves.toBe(true);
        };

        if (competing) {
          await verifyClaimBlocked();
        }

        const followUp = Promise.allSettled([
          send(async (name, args = {}) => {
            if (name !== "mail_delivery_open_anchored") {
              return await store.rpc(name, args);
            }

            expect(args.p_request).toMatchObject({
              follow_up: true,
              resend_of: null,
            });

            const result = await opening.query(
              "SELECT public.mail_delivery_open_anchored($1,$2,$3) AS answer",
              [args.p_expected_tenant_id, args.p_source_id, args.p_request],
            );

            return {
              data: readRow(readRow(result.rows[0]).answer),
              error: null,
            };
          }),
        ]);

        const verifyOpenBlockedAndCommit = async () => {
          await expect(blockedBy(db, openPid)).resolves.toBe(true);
          expect(
            readBlockingPids(
              readRow(
                (
                  await db.query("SELECT pg_blocking_pids($1) AS blockers", [
                    openPid,
                  ])
                ).rows[0],
              ).blockers,
            ),
          ).toContain(claimPid);
          await db.query("COMMIT");
        };

        if (competing) {
          await verifyOpenBlockedAndCommit();
        }

        const outcomes = [...(await stale), ...(await followUp)];

        const errors = outcomes.flatMap((result) =>
          result.status === "rejected"
            ? [readRow(result.reason).code ?? readRow(result.reason).message]
            : [],
        );

        expect(errors).toEqual([]);

        const children = (
          await db.query(
            "SELECT id,status FROM public.email_send_logs WHERE tenant_id=$1 AND resend_of=$2",
            [gift.tenantId, parent.sendLogId],
          )
        ).rows;

        const deliveryId: unknown = expect.any(String);

        expect(children).toEqual([{ id: deliveryId, status: "sent" }]);
        expect((await send()).sendLogId).toBe(readRowId(children[0]));
        const keys = sink.calls.map(({ options }) => options.idempotencyKey);
        expect(keys).toEqual([
          keys[0],
          `${keys[0]}/after/${first.sendLogId}`,
          `${keys[0]}/after/${parent.sendLogId}`,
        ]);
      } finally {
        if (competing) {
          await db.query("ROLLBACK");
        }

        await Promise.all([claiming.end(), opening.end()]);
      }
    },
  );

  it("leaves both an older failed leaf and a newer pending leaf unlocked when the follow-up reuses the pending attempt", async () => {
    const gift = await posted(world.B);
    const store = client();
    let request: ReturnType<typeof readRow> = {};

    const first = await sendStagedGiftReceipt({
      ...gift,
      supabaseAdmin: receiptClient({
        ...store,
        rpc: async (
          name: string,
          args: NonNullable<Parameters<typeof store.rpc>[1]>,
        ) => {
          if (name === "mail_delivery_open_anchored") {
            request = readRow(args.p_request);
          }

          return await store.rpc(name, args);
        },
      }),
      mail: mailDeps(replay.url, provider([refused()]).send),
    });

    expect(first.status).toBe("failed");

    const open = (payload: ReturnType<typeof readRow>) =>
      db.query(
        "SELECT public.mail_delivery_open_anchored($1,$2,$3) AS answer",
        [gift.tenantId, gift.stagedGiftId, payload],
      );

    const separate = readRow(
      readRow(
        (
          await open({
            ...request,
            follow_up: false,
            submission_key: randomUUID(),
            requested_at: undefined,
          })
        ).rows[0],
      ).answer,
    );

    expect(separate).toMatchObject({ created: true, status: "pending" });
    const probe = new Client({ connectionString: replay.url });
    await probe.connect();

    try {
      await db.query("BEGIN");
      await db.query("SET LOCAL ROLE service_role");
      expect(readRow((await open(request)).rows[0]).answer).toMatchObject({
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
    const gift = await posted(world.A);
    const store = client();
    const sink = provider([accepted(), noAnswer()]);

    let request: unknown;

    const capturing = {
      ...store,
      rpc: async (
        name: string,
        args: NonNullable<Parameters<typeof store.rpc>[1]>,
      ) => {
        if (name === "mail_delivery_open_anchored") {
          request = args.p_request;
        }

        return await store.rpc(name, args);
      },
    };

    const send = (resendOf?: string) =>
      sendStagedGiftReceipt({
        ...gift,
        supabaseAdmin: receiptClient(capturing),
        mail: mailDeps(replay.url, sink.send),
        resendOf,
      });

    const parent = await send();
    const child = await send(must(parent.sendLogId));

    const opened = new Client({ connectionString: replay.url });
    const settling = new Client({ connectionString: replay.url });

    await Promise.all([opened.connect(), settling.connect()]);
    let settle: Promise<QueryResult> | undefined;

    try {
      const claim = readRow(
        (
          await db.query(
            "SELECT claimed_at::text FROM public.email_send_logs WHERE id=$1 AND tenant_id=$2",
            [child.sendLogId, gift.tenantId],
          )
        ).rows[0],
      ).claimed_at;

      await opened.query("BEGIN");
      await opened.query(
        "SELECT id FROM public.staged_gifts WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
        [gift.tenantId, gift.stagedGiftId],
      );
      await opened.query("SET LOCAL ROLE service_role");

      const pid = readInteger(
        readRow((await settling.query("SELECT pg_backend_pid() AS id")).rows[0])
          .id,
      );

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
      await expect(blockedBy(db, pid)).resolves.toBe(true);

      const repeated = await opened.query(
        "SELECT public.mail_delivery_open_anchored($1,$2,$3::jsonb) AS r",
        [gift.tenantId, gift.stagedGiftId, request],
      );

      expect(readRow(repeated.rows[0]).r).toMatchObject({
        id: child.sendLogId,
        created: false,
      });
      await opened.query("COMMIT");
      expect(readCommand((await settle).rows[0]).status).toBe("sent");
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
        supabaseAdmin: receiptClient(store),
        mail,
        resendOf,
      });

    const first = await send();
    expect(first.status).toBe("sent");
    const address = `changed-${randomUUID()}@example.test`;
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
    await expect(send(must(first.sendLogId))).rejects.toMatchObject({
      code: "receipt_awaiting_safe_reissue",
    });
    expect(sink.calls).toHaveLength(1);
    files.projections.delete(gift.key);

    const [copy] = await Promise.all([
      send(must(first.sendLogId)),
      send(must(first.sendLogId)),
    ]);

    expect(sink.calls).toHaveLength(2);
    const copyPdf = must(sink.calls[1]).options.attachments?.[0];
    expect(copyPdf?.contentType).toBe("application/pdf");
    expect(sha(must(copyPdf).content)).toBe(
      sha(new Uint8Array(await (await currentDownload(gift)).arrayBuffer())),
    );
    expect(must(sink.calls[1]).options.to).toMatchObject({ email: address });
    expect(must(sink.calls[1]).options.idempotencyKey).toBe(
      `${must(sink.calls[0]).options.idempotencyKey}/resend/${first.sendLogId}`,
    );
    expect(
      (
        await db.query(
          "SELECT resend_of,status FROM public.email_send_logs WHERE id=$1",
          [copy.sendLogId],
        )
      ).rows,
    ).toEqual([{ resend_of: first.sendLogId, status: "sent" }]);
    expect((await send(must(first.sendLogId))).sendLogId).toBe(copy.sendLogId);
    expect(
      (
        await db.query(
          "UPDATE public.donors SET do_not_contact=true WHERE id=$1",
          [gift.donorId],
        )
      ).rowCount,
    ).toBe(1);
    expect((await send(must(copy.sendLogId))).status).toBe("suppressed");
    expect(sink.calls).toHaveLength(2);

    const b = await sendStagedGiftReceipt({
      ...other,
      supabaseAdmin: receiptClient(store),
      mail,
    });

    await expect(send(must(b.sendLogId))).rejects.toThrow(
      "Receipt delivery not found.",
    );
    expect(
      (
        await db.query(
          "UPDATE public.email_send_logs SET status='unknown' WHERE id=$1",
          [copy.sendLogId],
        )
      ).rowCount,
    ).toBe(1);
    await expect(send(must(copy.sendLogId))).rejects.toThrow(/review/i);
    expect(sink.calls).toHaveLength(3);

    const bSend = (resendOf: string, overrides: Partial<typeof mail> = {}) =>
      sendStagedGiftReceipt({
        ...other,
        resendOf,
        supabaseAdmin: receiptClient(store),
        mail: { ...mail, ...overrides },
      });

    const newer = await bSend(must(b.sendLogId));

    const terminal = await db.query(
      "UPDATE public.email_send_logs SET status='unknown' WHERE tenant_id=$1 AND id=$2 RETURNING resend_message_id",
      [other.tenantId, newer.sendLogId],
    );

    expect(terminal.rowCount).toBe(1);
    const before = sink.calls.length;
    await expect(bSend(must(b.sendLogId))).rejects.toThrow(/review/i);
    await expect(bSend(must(newer.sendLogId))).rejects.toThrow(/review/i);
    expect(sink.calls).toHaveLength(before);
    await db.query("SELECT public.mail_delivery_apply_event($1::jsonb)", [
      {
        event_id: randomUUID(),
        type: "email.delivered",
        message_id: readRow(terminal.rows[0]).resend_message_id,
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
      bSend(must(newer.sendLogId), { readSender: async () => null }),
    ).rejects.toMatchObject({ code: "receipt_sender_missing" });
    expect(sink.calls).toHaveLength(before);

    const deniedSend = (
      await db.query(
        "SELECT id FROM public.email_send_logs WHERE tenant_id=$1 AND resend_of=$2 AND status='not_sent'",
        [other.tenantId, newer.sendLogId],
      )
    ).rows;

    expect(deniedSend).toHaveLength(1);
    expect(
      (
        await db.query(
          "INSERT INTO public.email_suppressions(tenant_id,email,suppression_type,source) SELECT tenant_id,email,'bounce','webhook' FROM public.donors WHERE tenant_id=$1 AND id=$2 RETURNING id",
          [other.tenantId, other.donorId],
        )
      ).rowCount,
    ).toBe(1);
    expect((await bSend(readRowId(deniedSend[0]))).status).toBe("suppressed");
    expect(sink.calls).toHaveLength(before);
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
      supabaseAdmin: receiptClient(store),
      mail: mailDeps(replay.url, sink.send),
    };

    const parent = await sendLegacySnapshotReceiptFixture(send);

    const updated = await db.query(
      "UPDATE public.email_send_logs SET status='unknown' WHERE id=$1 AND tenant_id=$2 AND purpose='updated_receipt' RETURNING idempotency_key,request_digest,consent",
      [parent.sendLogId, tenantId],
    );

    expect(updated.rowCount).toBe(1);

    const { idempotency_key, request_digest, consent } = readRow(
      updated.rows[0],
    );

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

    const delivered = await sendLegacySnapshotReceiptFixture({
      ...send,
      resendOf: must(parent.sendLogId),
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
    expect(must(sink.calls[1]).options.html).toEqual(
      must(sink.calls[0]).options.html,
    );
  });
});
