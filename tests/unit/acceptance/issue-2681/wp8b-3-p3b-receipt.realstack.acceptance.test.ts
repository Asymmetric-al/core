import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { receiptFiles } from "./wp8b-3-mail-file-fixture";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import {
  sendLegacySnapshotReceiptFixture,
  sendPriorBuildReceipt,
} from "./wp8b-3-legacy-receipt-fixture";
import type { LegacyReceiptSnapshotFixtureContent } from "./wp8b-3-legacy-receipt-fixture";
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
  MAIL_PART_WAIT_MS,
  accepted,
  giftReceipt,
  mailDeps,
  mailSide,
  noAnswer,
  provider,
  recordsOf,
  refused,
  receiptClockClient,
  removeMailSides,
  serviceClient,
  setReceipt,
} from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";
import {
  deliverMail,
  mailClient,
} from "../../../../packages/api/src/email/gateway";
import {
  prepareStagedGiftReceipt,
  rebuildStagedGiftReceipt,
  sendStagedGiftReceipt,
} from "../../../../packages/api/src/giving/receipts";
import { executeContributionAction } from "../../../../packages/api/src/admin/contribution-operations/actions";
import { createContributionActionDependencies } from "../../../../packages/api/src/admin/contribution-operations/dependencies";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import { readInteger, readRow, readRowId, readText } from "./postgres-result";
import type { Tables, Json } from "@asym/database/types";

type RpcParams = NonNullable<
  Parameters<ReturnType<typeof serviceClient>["rpc"]>[1]
>;

function isStructured(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

const correctedReceiptMessage: unknown =
  expect.stringMatching(/corrected receipt/i);

const transportFailures: unknown[] = [];

afterEach(() => {
  if (transportFailures.length > 0) {
    throw new AggregateError(
      transportFailures.splice(0),
      "Unexpected Supabase requests",
    );
  }
});

const beforeFirstClaimPause = new Error("Paused before first claim");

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
            "correction_receipt_latest_attempt",
            "receipt_donor_has_accepted",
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
      if (error !== beforeFirstClaimPause) {
        transportFailures.push(error);
      }

      throw error;
    }
  });
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b 3 P3b: legacy-header receipts across builds: a correction made before the first receipt went replaces it, and the donor gets one mail with the corrected amount (real stack)",
  () => {
    let replay: Awaited<ReturnType<typeof openMailReplay>>;
    let db: Client;
    let files: ReturnType<typeof receiptFiles>;

    const side = async (label: string) => {
      await db.query("BEGIN");
      let made: MailSide;

      try {
        made = await mailSide(db, label);
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }

      return made;
    };

    const observeSettles = () => {
      const client = serviceClient(replay.url);
      const settles: unknown[] = [];

      return {
        settles,
        client: {
          from: client.from,
          rpc: async (name: string, params: RpcParams = {}) => {
            const result = await client.rpc(name, params);

            if (name === "mail_delivery_settle_anchored") {
              settles.push(result.data);
            }

            return result;
          },
        },
      };
    };

    const priorBuildSend = (
      s: MailSide,
      deps: ReturnType<typeof mailDeps>,
      client = serviceClient(replay.url),
    ) =>
      sendPriorBuildReceipt({
        supabaseAdmin: receiptClient(client),
        tenantId: s.tenant,
        stagedGiftId: s.gift,
        mail: deps,
      });

    const currentSend = (
      s: MailSide,
      deps: ReturnType<typeof mailDeps>,
      client = serviceClient(replay.url),
    ) =>
      sendStagedGiftReceipt({
        supabaseAdmin: receiptClient({ ...client, storage: files.storage }),
        tenantId: s.tenant,
        stagedGiftId: s.gift,
        mail: deps,
      });

    const mailPart = (
      deps: ReturnType<typeof mailDeps>,
      client = serviceClient(replay.url),
    ) => {
      const supabaseAdmin = { ...client, storage: files.storage };

      return runMailPart({ supabaseAdmin, deps, limit: 200 });
    };

    const callsFor = (p: ReturnType<typeof provider>, s: MailSide) =>
      p.calls.filter((c) =>
        (c.options.idempotencyKey ?? "").includes(s.tenant),
      );

    const firstReceipts = async (s: MailSide) =>
      (await recordsOf(db, s.tenant)).filter((r) => r.purpose === "receipt");

    const ended = async (s: MailSide, requestedMinutes: number) => {
      const requestedAt = new Date(Date.now() - requestedMinutes * 60_000);
      await priorBuildSend(
        s,
        mailDeps(replay.url, provider([noAnswer()]).send),
        receiptClockClient(replay.url, async () => requestedAt.toISOString()),
      );
      const [record] = await firstReceipts(s);
      expect(record?.status).toBe("submitting");

      return must(record);
    };

    const age = async (
      id: unknown,
      status: "pending" | "submitting",
      claimedMinutes: number | null,
    ) => {
      await db.query(
        `UPDATE public.email_send_logs
            SET status = $2,
                claimed_at = CASE WHEN $3::INTEGER IS NULL THEN NULL
                                  ELSE pg_catalog.clock_timestamp() - pg_catalog.make_interval(mins => $3::INTEGER) END
          WHERE id = $1`,
        [id, status, claimedMinutes],
      );
    };

    const serviceSession = async () => {
      const c = new Client({ connectionString: replay.url });

      try {
        await c.connect();
        await c.query("BEGIN");
        await c.query("SET LOCAL ROLE service_role");
      } catch (error) {
        await c.end().catch(() => undefined);
        throw error;
      }

      return c;
    };

    const rpcIn = async (c: Client, name: string, params: RpcParams) => {
      const entries = Object.entries(params);

      const args = entries
        .map(([key], index) => `${key} => $${index + 1}`)
        .join(", ");

      const values = entries.map(([, value]) =>
        isStructured(value) ? JSON.stringify(value) : value,
      );

      return (
        (
          await c.query<{ res: Json }>(
            `SELECT public.${name}(${args}) AS res`,
            values,
          )
        ).rows[0]?.res ?? null
      );
    };

    const correctIn = async (
      c: Client,
      s: MailSide,
      cents: number,
      choice: "email" | "pdf" | null = null,
    ) =>
      readText(
        readRow(
          (
            await c.query(
              `SELECT adjustment_id FROM public.apply_contribution_adjustment_locked(
             $1::uuid, $2::uuid, 'amount_correction', $3::jsonb,
             'Corrected amount', NULL, 'contribution_hub', 'rev', p_confirmed_receipt_delivery => $4::jsonb
           )`,
              [
                s.tenant,
                s.donation,
                JSON.stringify({ amountCents: cents }),
                choice && JSON.stringify({ choice }),
              ],
            )
          ).rows[0],
        ).adjustment_id,
      );

    const correct = async (s: MailSide, cents: number) => {
      const c = await serviceSession();

      try {
        const id = await correctIn(c, s, cents);
        await c.query("COMMIT");

        return id;
      } finally {
        await c.end();
      }
    };

    const correctedAmount = async (adjustmentId: string) =>
      Number(
        readRow(
          (
            await db.query(
              "SELECT effective_values->>'amountCents' AS cents FROM public.contribution_adjustments WHERE id = $1",
              [adjustmentId],
            )
          ).rows[0],
        ).cents,
      );

    const contentOf = (
      s: MailSide,
      adjustmentId: string,
      cents: number,
    ): LegacyReceiptSnapshotFixtureContent => ({
      version: 1,
      donationId: s.donation,
      donorName: "Giver",
      giftDate: "2026-12-01",
      currencyCode: "USD",
      effective: {
        amountCents: cents,
        fundId: null,
        missionaryId: null,
        paymentStatus: "completed",
      },
      designationLines: [],
      affectedFields: ["amount"],
      adjustmentId,
      generatedAt: new Date().toISOString(),
    });

    const snapshot = async (
      s: MailSide,
      adjustmentId: string,
      kind: "email" | "pdf",
    ) => {
      const cents = await correctedAmount(adjustmentId);
      const c = await serviceSession();

      try {
        const row = readRow(
          (
            await c.query(
              `SELECT outcome, snapshot_id
               FROM public.claim_correction_receipt_snapshot($1::uuid, $2::uuid, $3::uuid, $4::text, $5::jsonb, true, 300000)`,
              [
                s.tenant,
                s.donation,
                adjustmentId,
                kind,
                JSON.stringify(contentOf(s, adjustmentId, cents)),
              ],
            )
          ).rows[0],
        );

        await c.query("COMMIT");

        return {
          outcome: readText(row.outcome),
          snapshot_id:
            row.snapshot_id === null ? null : readText(row.snapshot_id),
        };
      } finally {
        await c.end();
      }
    };

    const storedContent = async (snapshotId: string) =>
      must(
        (
          await db.query<{ content: LegacyReceiptSnapshotFixtureContent }>(
            "SELECT content FROM public.contribution_receipt_snapshots WHERE id = $1",
            [snapshotId],
          )
        ).rows[0],
      ).content;

    const sendCorrected = async (
      s: MailSide,
      adjustmentId: string,
      snapshotId: string,
      deps: ReturnType<typeof mailDeps>,
    ) =>
      await sendLegacySnapshotReceiptFixture({
        supabaseAdmin: receiptClient(serviceClient(replay.url)),
        tenantId: s.tenant,
        stagedGiftId: s.gift,
        snapshotId,
        content: await storedContent(snapshotId),
        mail: deps,
        beforeSend: async () => {
          const { data } = await serviceClient(replay.url).rpc(
            "check_correction_receipt_claim_current",
            {
              p_tenant_id: s.tenant,
              p_donation_id: s.donation,
              p_adjustment_id: adjustmentId,
              p_snapshot_id: snapshotId,
            },
          );

          return data === true;
        },
      });

    const correctWithReceipt = async (s: MailSide, cents: number) => {
      const adjustment = await correct(s, cents);
      const made = await snapshot(s, adjustment, "email");
      expect(made.outcome).toBe("proceed");

      return { adjustment, snapshotId: must(made.snapshot_id) };
    };

    const correctedMail = async (
      s: MailSide,
      corrected: { adjustment: string; snapshotId: string },
    ) => {
      const p = provider([accepted()]);

      const answer = await sendCorrected(
        s,
        corrected.adjustment,
        corrected.snapshotId,
        mailDeps(replay.url, p.send),
      );

      return { answer, calls: callsFor(p, s) };
    };

    const waitersOn = async (c: Client) => {
      const pid = readInteger(
        readRow((await c.query("SELECT pg_backend_pid() AS p")).rows[0]).p,
      );

      for (let i = 0; i < 100; i += 1) {
        const n = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
                [pid],
              )
            ).rows[0],
          ).n,
        );

        if (n > 0) {
          return n;
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 50);
        });
      }

      return 0;
    };

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        const error = new Error("Unexpected external fetch in realstack test");

        transportFailures.push(error);
        throw error;
      });
      replay = await openMailReplay(ADMIN_URL);
      db = new Client({ connectionString: replay.url });
      await db.connect();
      files = receiptFiles(db);
    }, MAIL_PART_WAIT_MS);

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db?.end();
      await replay?.close();
    });

    it("withholds a new legacy-header receipt without a posted file and recovers a previously opened one under its original key", async () => {
      const gift = await side("FilelessLegacy");
      const recorder = provider();
      const mail = mailDeps(replay.url, recorder.send);
      await expect(currentSend(gift, mail)).rejects.toMatchObject({
        status: 409,
        code: "receipt_file_not_ready",
      });
      await expect(firstReceipts(gift)).resolves.toEqual([]);
      expect(recorder.calls).toHaveLength(0);
      const record = await ended(gift, 15);
      await age(record.id, "submitting", 12);
      expect((await currentSend(gift, mail)).status).toBe("sent");
      expect(recorder.calls).toHaveLength(1);
      expect(must(recorder.calls[0]).options.idempotencyKey).toBe(
        record.idempotency_key,
      );
      expect(must(recorder.calls[0]).options.attachments).toBeUndefined();
    });

    it("replays a corrected gift with the retired receipt boundary without claiming legacy snapshots or sending mail", async () => {
      async function bounceSnapshot(s: MailSide, snapshotId: string) {
        expect(
          (
            await db.query(
              "UPDATE public.email_send_logs SET status='bounced',error_code='email.bounced' WHERE tenant_id=$1 AND source_id=$2 RETURNING id",
              [s.tenant, snapshotId],
            )
          ).rowCount,
        ).toBe(1);
      }

      for (const status of ["sent", "bounced"] as const) {
        const s = await side("TerminalReplay");
        const key = `replay-${s.gift}`;

        const { rows } = await db.query(
          "SELECT adjustment_id FROM public.apply_contribution_adjustment_locked($1,$2,'amount_correction',$3::jsonb,'Corrected amount',NULL,'contribution_hub','rev',p_idempotency_key=>$4,p_confirmed_receipt_delivery=>'{\"choice\":\"email\"}'::jsonb)",
          [s.tenant, s.donation, JSON.stringify({ amountCents: 2000 }), key],
        );

        const adjustment = readText(readRow(rows[0]).adjustment_id);
        const claimed = await snapshot(s, adjustment, "email");
        expect(claimed.outcome).toBe("proceed");
        const snapshotId = must(claimed.snapshot_id);
        const setup = await correctedMail(s, { adjustment, snapshotId });
        expect(setup.calls).toHaveLength(1);
        expect(setup.answer.status).toBe("sent");
        await setReceipt(db, s.gift, "pending");
        await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
          receipt_status: "pending",
          receipt_send_log_id: null,
        });

        if (status === "bounced") {
          await bounceSnapshot(s, snapshotId);
        }

        const client = serviceClient(replay.url);
        const rpc = vi.spyOn(client, "rpc");

        const replayCorrection = () =>
          executeContributionAction({
            tenantId: s.tenant,
            actorProfileId: null,
            actorPermissions: ["finance:manage_contributions"],
            actorCapabilities: [
              "contributions.request_corrections",
              "contributions.apply_corrections",
              "contributions.manage_receipts",
            ],
            sourceSurface: "contribution_hub",
            contributionId: s.donation,
            command: {
              type: "amount_correction",
              amount: 2000,
              receiptDelivery: { choice: "email" },
              extras: {},
            },
            reason: "Corrected amount",
            confirmationToken: "confirm",
            idempotencyKey: key,
            dependencies: createContributionActionDependencies(
              receiptClient(client),
            ),
          });

        const send = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () => {
            const error = new Error("unexpected provider send");

            transportFailures.push(error);
            throw error;
          });

        try {
          await expect(replayCorrection()).rejects.toMatchObject({
            status: 410,
          });
          expect(
            rpc.mock.calls.filter(
              ([name]) =>
                name === "claim_correction_receipt_snapshot" ||
                name === "mail_delivery_repair_anchored",
            ),
          ).toEqual([]);
          expect(send).not.toHaveBeenCalled();
        } finally {
          send.mockRestore();
        }
      }
    });

    it("a failed correction and its bounced successor claim the successor regardless of their request clocks", async () => {
      const s = await side("RetryOrder");
      const { adjustment, snapshotId } = await correctWithReceipt(s, 2000);

      const first = await sendCorrected(
        s,
        adjustment,
        snapshotId,
        mailDeps(replay.url, provider([refused()]).send),
      );

      expect(first.status).toBe("failed");

      const successor = await sendCorrected(
        s,
        adjustment,
        snapshotId,
        mailDeps(replay.url, provider([accepted()]).send),
      );

      expect(successor.status).toBe("sent");

      const log = must(
        (await recordsOf(db, s.tenant)).find(
          (row) => row.resend_of === first.sendLogId,
        ),
      );

      expect(log.id).toBe(successor.sendLogId);
      await db.query("SELECT public.mail_delivery_apply_event($1::jsonb)", [
        JSON.stringify({
          type: "email.bounced",
          event_id: `bounce-${readRowId(log)}`,
          message_id: log.resend_message_id,
        }),
      ]);

      for (const predecessorMs of [0, 1]) {
        await db.query(
          `UPDATE public.email_send_logs SET requested_at='2026-01-01'::timestamptz +
         CASE WHEN id=$1 THEN $3::int * interval '1 millisecond' ELSE interval '0' END
         WHERE id IN ($1,$2)`,
          [first.sendLogId, successor.sendLogId, predecessorMs],
        );

        const claim = await db.query(
          "SELECT outcome,last_send_status FROM public.claim_correction_receipt_snapshot($1,$2,$3,'email','{}',true,300000)",
          [s.tenant, s.donation, adjustment],
        );

        const read = await db.query(
          "SELECT status FROM public.correction_receipt_latest_attempt($1,$2)",
          [s.tenant, snapshotId],
        );

        expect(read.rows).toEqual([{ status: "bounced" }]);
        expect(claim.rows[0]).toEqual({
          outcome: "existing_terminal",
          last_send_status: "bounced",
        });
      }
    });

    it("pending: after a correction the mail part makes no call for the first receipt, which reads receipt_superseded, and the donor's one mail carries the corrected amount", async () => {
      const s = await side("Pending");
      const first = await ended(s, 40);
      await age(first.id, "pending", null);
      const corrected = await correctWithReceipt(s, 2000);
      const part = provider();
      await mailPart(mailDeps(replay.url, part.send));
      expect(callsFor(part, s)).toHaveLength(0);
      expect((await firstReceipts(s))[0]).toMatchObject({
        id: first.id,
        status: "not_sent",
        error_code: "receipt_superseded",
      });
      const { answer, calls } = await correctedMail(s, corrected);
      expect(answer.status).toBe("sent");
      expect(calls).toHaveLength(1);
      expect(must(calls[0]).options.text).toContain("$20.00");
      expect(must(calls[0]).options.text).toContain(
        "This updated receipt replaces any earlier receipt for this gift.",
      );
      expect(must(calls[0]).options.html).toContain(
        "This updated receipt replaces any earlier receipt for this gift.",
      );
      expect((await giftReceipt(db, s.gift)).receipt_status).toBe("sent");
      const later = provider();
      await mailPart(mailDeps(replay.url, later.send));
      expect(callsFor(later, s)).toHaveLength(0);
    });

    it("submitting: a first receipt left submitting is not sent again after a correction; it reads unknown under receipt_superseded, and the corrected receipt goes once", async () => {
      const s = await side("Submitting");
      const first = await ended(s, 40);
      await age(first.id, "submitting", 30);
      const corrected = await correctWithReceipt(s, 1800);
      const part = provider();
      await mailPart(mailDeps(replay.url, part.send));
      expect(callsFor(part, s)).toHaveLength(0);
      expect((await firstReceipts(s))[0]).toMatchObject({
        id: first.id,
        status: "unknown",
        error_code: "receipt_superseded",
      });
      const { calls } = await correctedMail(s, corrected);
      expect(calls).toHaveLength(1);
      expect(must(calls[0]).options.text).toContain("$18.00");
    });

    it("no record yet: after a correction the staff send of the first receipt answers 409 with no call, and the corrected receipt is the donor's one mail", async () => {
      const s = await side("NoRecord");
      await expect(recordsOf(db, s.tenant)).resolves.toHaveLength(0);
      const corrected = await correctWithReceipt(s, 2200);
      const staff = provider();
      await expect(
        currentSend(s, mailDeps(replay.url, staff.send)),
      ).rejects.toMatchObject({
        status: 409,
        code: "corrected_receipt_file_unavailable",
      });
      await expect(firstReceipts(s)).resolves.toEqual([]);
      expect(staff.calls).toHaveLength(0);
      await expect(
        priorBuildSend(s, mailDeps(replay.url, staff.send)),
      ).rejects.toMatchObject({
        status: 409,
        message: correctedReceiptMessage,
      });
      expect(staff.calls).toHaveLength(0);
      await expect(firstReceipts(s)).resolves.toEqual([
        expect.objectContaining({
          status: "not_sent",
          error_code: "receipt_superseded",
        }),
      ]);
      expect((await giftReceipt(db, s.gift)).receipt_status).toBe("pending");
      const again = provider();
      await expect(
        priorBuildSend(s, mailDeps(replay.url, again.send)),
      ).rejects.toMatchObject({ status: 409 });
      expect(again.calls).toHaveLength(0);
      const { calls } = await correctedMail(s, corrected);
      expect(calls).toHaveLength(1);
      expect(must(calls[0]).options.text).toContain("$22.00");
    });

    it.each(["mail_delivery_open_anchored", "mail_delivery_claim_anchored"])(
      "requires the current gift donor at %s",
      async (boundary) => {
        const s = await side("DonorRelink");
        const recorder = provider();
        const client = serviceClient(replay.url);

        async function unlinkDonor() {
          expect(
            (
              await db.query(
                "UPDATE public.staged_gifts SET donor_id=NULL WHERE tenant_id=$1 AND id=$2 RETURNING id",
                [s.tenant, s.gift],
              )
            ).rowCount,
          ).toBe(1);
        }

        const run = priorBuildSend(s, mailDeps(replay.url, recorder.send), {
          ...client,
          rpc: async (name, args) => {
            if (name === boundary) {
              await unlinkDonor();
            }

            return await client.rpc(name, args);
          },
        });

        async function checkUnsent() {
          expect((await run).status).toBe("not_sent");
          await expect(firstReceipts(s)).resolves.toMatchObject([
            { status: "not_sent", error_code: "receipt_recipient_changed" },
          ]);
        }

        async function checkOpenRefusal() {
          await expect(run).rejects.toMatchObject({ code: "42501" });
          await expect(firstReceipts(s)).resolves.toEqual([]);
        }

        await (boundary === "mail_delivery_open_anchored"
          ? checkOpenRefusal()
          : checkUnsent());

        expect(recorder.calls).toHaveLength(0);
      },
    );

    it.each(["status", "amount"] as const)(
      "withholds a replacement when only the donation's refund %s is recorded",
      async (signal) => {
        const s = await side("DonationRefund");
        const first = await correctWithReceipt(s, 1800);

        const sql = serviceClient(replay.url);
        const p = provider();

        async function recordRefund() {
          const set =
            signal === "status" ? "status='refunded'" : "refund_amount=amount";

          expect(
            (
              await db.query(
                `UPDATE public.donations SET ${
                  set
                } WHERE tenant_id=$1 AND id=$2 RETURNING id`,
                [s.tenant, s.donation],
              )
            ).rowCount,
          ).toBe(1);
        }

        const reader = {
          ...sql,
          rpc: async (name: string, args?: RpcParams) => {
            if (name === "mail_delivery_claim_anchored") {
              await recordRefund();
            }

            return await sql.rpc(name, args);
          },
        };

        const answer = await sendLegacySnapshotReceiptFixture({
          supabaseAdmin: receiptClient(reader),
          tenantId: s.tenant,
          stagedGiftId: s.gift,
          snapshotId: first.snapshotId,
          content: await storedContent(first.snapshotId),
          mail: mailDeps(replay.url, p.send),
        });

        expect(answer.status).toBe("withheld");
        expect(p.calls).toHaveLength(0);
        expect(
          (
            await db.query(
              "SELECT outcome,last_send_status FROM public.claim_correction_receipt_snapshot($1,$2,$3,'email','{}',true,300000)",
              [s.tenant, s.donation, first.adjustment],
            )
          ).rows,
        ).toEqual([
          { outcome: "existing_not_sent", last_send_status: "withheld" },
        ]);
      },
    );

    it("replays a claim-withheld obsolete snapshot as superseded", async () => {
      const s = await side("RecordedSupersession");

      const first = await correctWithReceipt(s, 1850);
      const p = provider();
      const client = serviceClient(replay.url);

      const reader = {
        ...client,
        rpc: async (name: string, args?: RpcParams) => {
          if (name === "mail_delivery_claim_anchored") {
            await correct(s, 1780);
          }

          return await client.rpc(name, args);
        },
      };

      const answer = await sendLegacySnapshotReceiptFixture({
        supabaseAdmin: receiptClient(reader),
        tenantId: s.tenant,
        stagedGiftId: s.gift,
        snapshotId: first.snapshotId,
        content: await storedContent(first.snapshotId),
        mail: mailDeps(replay.url, p.send),
      });

      expect(answer.status).toBe("superseded");
      expect(
        (
          await db.query(
            "SELECT outcome FROM public.claim_correction_receipt_snapshot($1,$2,$3,'email','{}',true,300000)",
            [s.tenant, s.donation, first.adjustment],
          )
        ).rows,
      ).toEqual([{ outcome: "superseded" }]);
      expect(p.calls).toHaveLength(0);
    });

    it.each(["original", "corrected"] as const)(
      "a stale %s submission superseded after the provider call remains unknown",
      async (kind) => {
        const s = await side("UnknownSuperseded");
        const p = provider([noAnswer()]);

        const first =
          kind === "corrected" ? await correctWithReceipt(s, 1850) : null;

        const send = async () =>
          first
            ? await sendLegacySnapshotReceiptFixture({
                supabaseAdmin: receiptClient(serviceClient(replay.url)),
                tenantId: s.tenant,
                stagedGiftId: s.gift,
                snapshotId: first.snapshotId,
                content: await storedContent(first.snapshotId),
                mail: mailDeps(replay.url, p.send),
              })
            : await priorBuildSend(s, mailDeps(replay.url, p.send));

        const result = await send();
        expect(result.status).toBe("in_progress");
        await age(result.sendLogId, "submitting", 11);
        await correctWithReceipt(s, 1730);
        expect((await send()).status).toBe("unknown");
        expect(
          (await recordsOf(db, s.tenant)).find(
            (r) => r.id === result.sendLogId,
          ),
        ).toMatchObject({
          status: "unknown",
          error_code: "receipt_superseded",
        });
        expect(p.calls).toHaveLength(1);
      },
    );

    it.each(["open", "claim"] as const)(
      "suppression at %s preserves the pointer to a newer corrected attempt",
      async (at) => {
        const s = await side("SuppressedPointer");

        const p = provider();
        const deps = mailDeps(replay.url, p.send);
        const client = serviceClient(replay.url);

        async function pauseAtClaim() {
          await expect(
            priorBuildSend(s, deps, {
              ...client,
              rpc: (name, args) => {
                if (name === "mail_delivery_claim_anchored") {
                  throw beforeFirstClaimPause;
                }

                return client.rpc(name, args);
              },
            }),
          ).rejects.toThrow("Paused before first claim");
        }

        if (at === "claim") {
          await pauseAtClaim();
        }

        const content = { ...contentOf(s, "", 1900), adjustmentId: null };

        const {
          rows: [saved],
        } = await db.query<
          Pick<Tables<"contribution_receipt_snapshots">, "id">
        >(
          "INSERT INTO public.contribution_receipt_snapshots(tenant_id,donation_id,kind,content) VALUES($1,$2,'email',$3) RETURNING id",
          [s.tenant, s.donation, content],
        );

        const failed = await sendLegacySnapshotReceiptFixture({
          supabaseAdmin: receiptClient(client),
          tenantId: s.tenant,
          stagedGiftId: s.gift,
          snapshotId: readRowId(saved),
          content,
          mail: mailDeps(replay.url, provider([refused()]).send),
        });

        const before = await giftReceipt(db, s.gift);
        expect(before.receipt_send_log_id).toBe(failed.sendLogId);

        const denied = await priorBuildSend(s, {
          ...deps,
          evaluateConsent: async (input) => ({
            ...(await deps.evaluateConsent(input)),
            allowed: false,
            reason: "do_not_contact",
          }),
        });

        expect(denied.status).toBe("suppressed");
        await expect(giftReceipt(db, s.gift)).resolves.toEqual(before);
        expect(p.calls).toHaveLength(0);
      },
    );

    it("only reuses the old millisecond cutoff when it reconstructs the stored request digest", async () => {
      const gift = await side("OldClock");
      const second = new Date(Date.now() - 180_000).toISOString().split(".")[0];
      const stamp = (tail: string) => `${second}.${tail}Z`;
      const id = await correct(gift, 1700);
      expect(
        (
          await db.query(
            "UPDATE public.contribution_adjustments SET created_at=$1 WHERE id=$2 RETURNING id",
            [stamp("123900"), id],
          )
        ).rowCount,
      ).toBe(1);
      const store = receiptClockClient(replay.url, async () => stamp("123100"));

      const submission = await prepareStagedGiftReceipt({
        supabaseAdmin: receiptClient(store),
        tenantId: gift.tenant,
        stagedGiftId: gift.gift,
      });

      const first = provider([noAnswer()]);

      const row = await deliverMail(
        mailClient(store),
        {
          ...submission,
          receiptPayload: undefined,
          content: (time) => submission.content(time, stamp("123999")),
        },
        mailDeps(replay.url, first.send),
      );

      expect(first.calls[0]?.options.subject).toContain("$17.00");
      await age(row.recordId, "pending", null);
      const blocked = provider();
      expect(
        (await mailPart(mailDeps(replay.url, blocked.send))).listed,
      ).toBeGreaterThan(0);
      expect(callsFor(blocked, gift)).toHaveLength(0);

      const rebuilt = await rebuildStagedGiftReceipt({
        supabaseAdmin: receiptClient(serviceClient(replay.url)),
        tenantId: gift.tenant,
        stagedGiftId: gift.gift,
      });

      const retry = provider();
      await deliverMail(
        mailClient(serviceClient(replay.url)),
        {
          ...must(rebuilt.submission),
          receiptPayload: undefined,
          followUp: false,
          takeUp: true,
          resendOf: null,
        },
        mailDeps(replay.url, retry.send),
      );
      expect(callsFor(retry, gift).map((c) => c.options)).toEqual(
        first.calls.map((c) => c.options),
      );
    });

    it("replays the amount at the stored cutoff between two corrections in the same millisecond", async () => {
      const s = await side("MicrosecondCutoff");
      const second = new Date(Date.now() - 180_000).toISOString().split(".")[0];
      const stamp = (fraction: string) => `${second}.${fraction}Z`;

      const correctAt = async (cents: number, time: string) => {
        const id = await correct(s, cents);
        expect(
          (
            await db.query(
              "UPDATE public.contribution_adjustments SET created_at=$1 WHERE id=$2 AND tenant_id=$3 RETURNING id",
              [time, id, s.tenant],
            )
          ).rows,
        ).toEqual([{ id }]);
      };

      await correctAt(2100, stamp("123400"));
      const first = provider([noAnswer()]);

      const attempt = await priorBuildSend(
        s,
        mailDeps(replay.url, first.send),
        receiptClockClient(replay.url, async () => stamp("123500")),
      );

      expect(attempt.status).toBe("in_progress");
      const [record] = await firstReceipts(s);
      expect(must(first.calls[0]).options.subject).toBe(
        "Your donation receipt for $21.00",
      );
      await age(must(record).id, "pending", null);
      await correctAt(1700, stamp("123600"));
      const blocked = provider();
      await mailPart(mailDeps(replay.url, blocked.send));
      expect(callsFor(blocked, s)).toHaveLength(0);

      const rebuilt = await rebuildStagedGiftReceipt({
        supabaseAdmin: receiptClient(serviceClient(replay.url)),
        tenantId: s.tenant,
        stagedGiftId: s.gift,
      });

      const retry = provider();
      await deliverMail(
        mailClient(serviceClient(replay.url)),
        {
          ...must(rebuilt.submission),
          submissionKey: String(must(record).idempotency_key),
          receiptPayload: undefined,
          followUp: false,
          takeUp: true,
          resendOf: null,
        },
        mailDeps(replay.url, retry.send),
      );
      expect(
        callsFor(retry, s).map((c) => [
          c.options.subject,
          c.options.idempotencyKey,
        ]),
      ).toEqual([
        ["Your donation receipt for $21.00", must(record).idempotency_key],
      ]);
      await expect(firstReceipts(s)).resolves.toMatchObject([
        { id: must(record).id, status: "sent" },
      ]);
    });

    it.each(["status", "amount"] as const)(
      "withholds the ordinary receipt on the donation's full-refund %s alone",
      async (signal) => {
        const s = await side("OrdinaryDonationRefund");

        const assignment =
          signal === "status" ? "status='refunded'" : "refund_amount=amount";

        expect(
          (
            await db.query(
              `UPDATE public.donations SET ${
                assignment
              } WHERE tenant_id=$1 AND id=$2 RETURNING id`,
              [s.tenant, s.donation],
            )
          ).rows,
        ).toEqual([{ id: s.donation }]);
        expect(
          readRow(
            (
              await db.query(
                "SELECT status FROM public.staged_gifts WHERE tenant_id=$1 AND id=$2",
                [s.tenant, s.gift],
              )
            ).rows[0],
          ).status,
        ).not.toBe("refunded");
        const recorder = provider();
        expect(
          (await priorBuildSend(s, mailDeps(replay.url, recorder.send))).status,
        ).toBe("not_sent");
        await expect(firstReceipts(s)).resolves.toMatchObject([
          { status: "not_sent", error_code: "gift_refunded" },
        ]);
        expect(recorder.calls).toHaveLength(0);
      },
    );

    it("includes an already committed adjustment despite an application clock behind the database", async () => {
      const s = await side("DatabaseClock");
      await correct(s, 1699);
      const p = provider();

      const out = await priorBuildSend(
        s,
        mailDeps(replay.url, p.send, {
          now: () => new Date(Date.now() - 3_600_000),
        }),
      );

      expect(out.status).toBe("sent");
      expect(p.calls[0]?.options.text).toContain("$16.99");
    });

    it("an overtaken replacement choice without a snapshot no longer blocks an ordinary receipt", async () => {
      const s = await side("Overtaken");
      const c = await serviceSession();

      try {
        await correctIn(c, s, 1700, "email");
        await c.query("COMMIT");
      } finally {
        await c.end();
      }

      for (const state of ["processing", "completed"]) {
        await db.query(
          "SELECT public.apply_contribution_adjustment_locked($1,$2,'payment_state_correction',$3,'State changed',NULL,'api','rev')",
          [s.tenant, s.donation, { paymentStatus: state }],
        );
      }

      const p = provider();
      expect(
        (await priorBuildSend(s, mailDeps(replay.url, p.send))).status,
      ).toBe("sent");
      expect(p.calls).toHaveLength(1);
      expect(p.calls[0]?.options.text).toContain("$17.00");
    });

    it("a later payment-only adjustment cannot hide a committed replacement before its snapshot", async () => {
      const gift = await side("MultipleAdjustments");
      const mail = provider();
      const first = await ended(gift, 40);
      await age(first.id, "pending", null);
      const session = await serviceSession();

      try {
        await correctIn(session, gift, 1700, "email");
        await session.query(
          `SELECT adjustment_id FROM public.apply_contribution_adjustment_locked(
          $1, $2, 'payment_state_correction', '{"paymentStatus":"completed"}'::jsonb,
          'Payment completed', NULL, 'contribution_hub', 'rev')`,
          [gift.tenant, gift.donation],
        );
        await session.query("COMMIT");
      } finally {
        await session.end();
      }

      await mailPart(mailDeps(replay.url, mail.send));
      expect(callsFor(mail, gift)).toHaveLength(0);
      await expect(firstReceipts(gift)).resolves.toMatchObject([
        { status: "not_sent", error_code: "receipt_superseded" },
      ]);
    });

    it("a committed replacement decision withholds the first claim before any snapshot, for its own organization only", async () => {
      const gift = await side("Decision");
      const other = await side("Independent");
      const correction = await serviceSession();
      const mail = provider();
      let sending: Promise<unknown> | undefined;

      try {
        const adjustment = await correctIn(correction, gift, 1700, "email");
        sending = priorBuildSend(gift, mailDeps(replay.url, mail.send));
        sending.catch(() => undefined);
        await expect(waitersOn(correction)).resolves.toBeGreaterThan(0);
        await correction.query("COMMIT");
        await expect(sending).rejects.toMatchObject({ status: 409 });
        expect(mail.calls).toHaveLength(0);
        expect(
          (
            await db.query(
              "SELECT receipt_decision, receipt_action FROM public.contribution_adjustments WHERE id=$1 AND tenant_id=$2",
              [adjustment, gift.tenant],
            )
          ).rows,
        ).toEqual([
          { receipt_decision: "replace_first", receipt_action: "email" },
        ]);
        expect(
          (
            await db.query(
              "SELECT id FROM public.contribution_receipt_snapshots WHERE adjustment_id=$1",
              [adjustment],
            )
          ).rows,
        ).toEqual([]);
        await priorBuildSend(other, mailDeps(replay.url, mail.send));
        expect(callsFor(mail, other)).toHaveLength(1);
        const made = await snapshot(gift, adjustment, "email");
        expect(
          (
            await sendCorrected(
              gift,
              adjustment,
              must(made.snapshot_id),
              mailDeps(replay.url, mail.send),
            )
          ).status,
        ).toBe("sent");
        expect(callsFor(mail, gift)).toHaveLength(1);
        expect(callsFor(mail, gift)[0]?.options.text).toContain("$17.00");
      } finally {
        await correction.query("ROLLBACK").catch(() => undefined);
        await correction.end();
        await sending?.catch(() => undefined);
      }
    });

    it.each(["refund", "newer correction"] as const)(
      "a %s after a snapshot's precheck and before its mail claim withholds the obsolete submission",
      async (change) => {
        const gift = await side("ClaimEligibility");
        const first = await correctWithReceipt(gift, 1800);
        const recorder = provider();
        const sql = serviceClient(replay.url);

        const precheck = () =>
          sql.rpc("check_correction_receipt_claim_current", {
            p_tenant_id: gift.tenant,
            p_donation_id: gift.donation,
            p_adjustment_id: first.adjustment,
            p_snapshot_id: first.snapshotId,
          });

        let passed = false;
        let changedBeforeClaim = false;

        async function refundStagedGift() {
          expect(
            (
              await db.query(
                "UPDATE public.staged_gifts SET status='refunded' WHERE id=$1 AND tenant_id=$2 RETURNING id",
                [gift.gift, gift.tenant],
              )
            ).rowCount,
          ).toBe(1);
        }

        async function changeGiftBeforeClaim() {
          expect(passed).toBe(true);
          await (change === "refund"
            ? refundStagedGift()
            : correctWithReceipt(gift, 1500));
          changedBeforeClaim = true;
        }

        const interleaved = {
          ...sql,
          rpc: async (name: string, args?: RpcParams) => {
            if (name === "mail_delivery_claim_anchored") {
              await changeGiftBeforeClaim();
            }

            return await sql.rpc(name, args);
          },
        };

        const answer = await sendLegacySnapshotReceiptFixture({
          supabaseAdmin: receiptClient(interleaved),
          tenantId: gift.tenant,
          stagedGiftId: gift.gift,
          snapshotId: first.snapshotId,
          content: await storedContent(first.snapshotId),
          beforeSend: async () => {
            const check = await precheck();
            expect(check.data).toBe(true);
            passed = true;

            return true;
          },
          mail: mailDeps(replay.url, recorder.send),
        });

        expect(changedBeforeClaim).toBe(true);
        expect(recorder.calls).toHaveLength(0);
        expect(answer.status).toBe(
          change === "refund" ? "withheld" : "superseded",
        );
        await expect(recordsOf(db, gift.tenant)).resolves.toEqual([
          expect.objectContaining({
            status: "not_sent",
            error_code:
              change === "refund" ? "gift_refunded" : "receipt_superseded",
          }),
        ]);
      },
    );

    it.each(["original", "corrected"] as const)(
      "a late accepted %s receipt keeps its provider ID while the gift points to the newer accepted correction",
      async (kind) => {
        const gift = await side("LateAccepted");
        let currentId: unknown;

        const delayed = provider([
          async () => {
            const newer = await correctWithReceipt(gift, 1500);
            const winner = await correctedMail(gift, newer);
            expect(winner.answer.status).toBe("sent");
            currentId = winner.answer.sendLogId;

            return { ...accepted(), messageId: `late-${gift.gift}` };
          },
        ]);

        const deps = mailDeps(replay.url, delayed.send);

        const older =
          kind === "original"
            ? await priorBuildSend(gift, deps)
            : await (async () => {
                const first = await correctWithReceipt(gift, 2000);

                return await sendCorrected(
                  gift,
                  first.adjustment,
                  first.snapshotId,
                  deps,
                );
              })();

        expect(older.status).toBe("sent");
        expect(delayed.calls).toHaveLength(1);
        expect(
          (
            await db.query(
              "SELECT resend_message_id FROM public.email_send_logs WHERE tenant_id=$1 AND id=$2",
              [gift.tenant, older.sendLogId],
            )
          ).rows,
        ).toEqual([{ resend_message_id: `late-${gift.gift}` }]);
        expect(currentId).toEqual(expect.any(String));
        expect((await giftReceipt(db, gift.gift)).receipt_send_log_id).toBe(
          currentId,
        );
      },
    );

    it("allows a follow-up after refund when the original donor accepted a receipt before the latest correction failed", async () => {
      const gift = await side("AcceptedBeforeFailure");
      const sink = provider();
      await priorBuildSend(gift, mailDeps(replay.url, sink.send));
      const first = await correctWithReceipt(gift, 1900);
      expect(
        (
          await db.query(
            "UPDATE public.staged_gifts SET status='refunded',receipt_status='failed' WHERE tenant_id=$1 AND id=$2 RETURNING id",
            [gift.tenant, gift.gift],
          )
        ).rowCount,
      ).toBe(1);
      const next = provider();

      const answer = await sendCorrected(
        gift,
        first.adjustment,
        first.snapshotId,
        mailDeps(replay.url, next.send),
      );

      expect(answer.status).toBe("sent");
      expect(next.calls).toHaveLength(1);
    });

    it("a refund between the receipt choice and first send answers withheld during the snapshot pending window", async () => {
      const gift = await side("RefundReplay");
      const { adjustment, snapshotId } = await correctWithReceipt(gift, 1900);
      expect(
        (
          await db.query(
            "UPDATE public.staged_gifts SET status='refunded' WHERE id=$1 AND tenant_id=$2 RETURNING id",
            [gift.gift, gift.tenant],
          )
        ).rows,
      ).toEqual([{ id: gift.gift }]);

      const replayedClaim = await db.query(
        "SELECT outcome, last_send_status, snapshot_id FROM public.claim_correction_receipt_snapshot($1,$2,$3,'email','{}',true,300000)",
        [gift.tenant, gift.donation, adjustment],
      );

      expect(replayedClaim.rows).toEqual([
        {
          outcome: "existing_not_sent",
          last_send_status: "withheld",
          snapshot_id: snapshotId,
        },
      ]);
      await expect(recordsOf(db, gift.tenant)).resolves.toEqual([]);
    });

    it("dates a new first receipt before a correction commits between its clock and adjustment query", async () => {
      const gift = await side("ReceiptCutoff");
      const sql = serviceClient(replay.url);
      let adjustment: string | undefined;
      const recorder = provider();
      const start = new Date(Date.now() - 10_000);
      const end = new Date(Date.now() + 10_000);

      const result = await priorBuildSend(
        gift,
        mailDeps(replay.url, recorder.send, {
          now: () => (adjustment ? end : start),
        }),
        {
          ...sql,
          rpc: async (name: string, args?: RpcParams) => {
            const answer = await sql.rpc(name, args);

            if (name === "mail_receipt_clock") {
              adjustment ??= await correct(gift, 1500);
            }

            return answer;
          },
        },
      );

      expect(result.status).toBe("sent");
      expect(recorder.calls[0]?.options.subject).toContain("$25.00");
      expect(
        (
          await db.query(
            "SELECT l.requested_at < a.created_at AS opened_before FROM public.email_send_logs l JOIN public.contribution_adjustments a ON a.tenant_id=l.tenant_id AND a.donation_id=$1 WHERE a.id=$2 AND l.id=$3",
            [gift.donation, adjustment, result.sendLogId],
          )
        ).rows,
      ).toEqual([{ opened_before: true }]);
    });

    it("two sessions replay a stored payment decision, and a stale first decision rolls back the adjustment", async () => {
      const gift = await side("DecisionReplay");

      const command = `SELECT * FROM public.apply_contribution_adjustment_locked(
        $1::uuid,$2::uuid,'payment_state_correction','{"paymentStatus":"completed"}','Payment settled',NULL,'contribution_hub','rev',$3,NULL,NULL,NULL,'{"choice":"email"}',$4)`;

      expect(
        (
          await db.query(
            "UPDATE public.donations SET status='processing' WHERE id=$1 RETURNING id",
            [gift.donation],
          )
        ).rowCount,
      ).toBe(1);
      await expect(
        db.query(command, [
          gift.tenant,
          gift.donation,
          "stale",
          "replace_first",
        ]),
      ).rejects.toMatchObject({ code: "40001" });
      expect(
        (
          await db.query(
            "SELECT id FROM public.contribution_adjustments WHERE donation_id=$1",
            [gift.donation],
          )
        ).rowCount,
      ).toBe(0);
      const first = await serviceSession();
      const contender = await serviceSession();
      let retry: Promise<QueryResult> | undefined;

      try {
        const key = [gift.tenant, gift.donation, "paid"];
        const saved = await first.query(command, [...key, "not_due"]);
        retry = contender.query(command, [...key, "follow_up"]);
        retry.catch(() => undefined);
        await expect(waitersOn(first)).resolves.toBeGreaterThan(0);
        await first.query("COMMIT");
        const retried = await retry;
        await contender.query("COMMIT");
        expect(retried.rows).toEqual([
          expect.objectContaining({
            adjustment_id: readRow(saved.rows[0]).adjustment_id,
            reused: true,
            stored_receipt_decision: "not_due",
          }),
        ]);
        const recorder = provider();
        expect(
          (await priorBuildSend(gift, mailDeps(replay.url, recorder.send)))
            .status,
        ).toBe("sent");
        expect((await db.query(command, [...key, "follow_up"])).rows).toEqual([
          expect.objectContaining({
            adjustment_id: readRow(saved.rows[0]).adjustment_id,
            reused: true,
            stored_receipt_decision: "not_due",
          }),
        ]);
        expect(recorder.calls).toHaveLength(1);
      } finally {
        await first.query("ROLLBACK").catch(() => undefined);
        await first.end();
        await retry?.catch(() => undefined);
        await contender.query("ROLLBACK").catch(() => undefined);
        await contender.end();
      }
    });

    it("the last applied correction wins when its transaction began first", async () => {
      const gift = await side("CommitOrder");
      const waiting = await serviceSession();

      try {
        await waiting.query("SELECT transaction_timestamp()");
        const prior = await correctWithReceipt(gift, 1800);
        const last = await correctIn(waiting, gift, 1500, "email");
        await waiting.query("COMMIT");
        const next = await snapshot(gift, last, "email");
        expect(next.outcome).toBe("proceed");
        const recorder = provider();
        expect(
          (
            await sendCorrected(
              gift,
              prior.adjustment,
              prior.snapshotId,
              mailDeps(replay.url, recorder.send),
            )
          ).status,
        ).toBe("superseded");
        expect(
          (
            await sendCorrected(
              gift,
              last,
              must(next.snapshot_id),
              mailDeps(replay.url, recorder.send),
            )
          ).status,
        ).toBe("sent");
        expect(recorder.calls).toHaveLength(1);
        expect(recorder.calls[0]?.options.text).toContain("$15.00");
      } finally {
        await waiting.query("ROLLBACK").catch(() => undefined);
        await waiting.end();
      }
    });

    it.each(["accepted", "unanswered"] as const)(
      "a refund during the corrected provider call preserves its %s outcome on replay",
      async (outcome) => {
        const gift = await side("RefundDuringCorrected");
        const first = await correctWithReceipt(gift, 1800);

        const recorder = provider([
          async () => {
            expect(
              (
                await db.query(
                  "UPDATE public.staged_gifts SET status='refunded' WHERE tenant_id=$1 AND id=$2 RETURNING id",
                  [gift.tenant, gift.gift],
                )
              ).rowCount,
            ).toBe(1);

            return outcome === "accepted" ? accepted() : noAnswer();
          },
        ]);

        const delivery = await sendCorrected(
          gift,
          first.adjustment,
          first.snapshotId,
          mailDeps(replay.url, recorder.send),
        );

        expect(delivery.status).toBe(
          outcome === "accepted" ? "sent" : "in_progress",
        );

        const snapshotReplay = await db.query(
          "SELECT outcome,last_send_status FROM public.claim_correction_receipt_snapshot($1,$2,$3,'email','{}',true,300000)",
          [gift.tenant, gift.donation, first.adjustment],
        );

        expect(snapshotReplay.rows).toEqual([
          outcome === "accepted"
            ? { outcome: "existing_terminal", last_send_status: "sent" }
            : { outcome: "existing_unrecognized", last_send_status: "unknown" },
        ]);
        expect(recorder.calls).toHaveLength(1);
        expect(must((await recordsOf(db, gift.tenant))[0]).status).toBe(
          outcome === "accepted" ? "sent" : "submitting",
        );
      },
    );

    it("a correction that holds the gift while the first receipt is claimed: the claim waits for it and, with no corrected receipt made yet, sends the first receipt once", async () => {
      const s = await side("CorrectionFirst");
      const correction = await serviceSession();
      let settled = false;
      const staff = provider();
      let sending: Promise<unknown> | undefined;

      try {
        await correctIn(correction, s, 1700);
        sending = priorBuildSend(s, mailDeps(replay.url, staff.send)).finally(
          () => {
            settled = true;
          },
        );
        sending.catch(() => undefined);
        await expect(waitersOn(correction)).resolves.toBeGreaterThan(0);
        expect(settled).toBe(false);
        expect(staff.calls).toHaveLength(0);
        await correction.query("COMMIT");
        await expect(sending).resolves.toMatchObject({ status: "sent" });
      } finally {
        await correction.query("ROLLBACK").catch(() => undefined);
        await correction.end();
        await sending?.catch(() => undefined);
      }

      expect(staff.calls).toHaveLength(1);
      await expect(firstReceipts(s)).resolves.toEqual([
        expect.objectContaining({ status: "sent", error_code: null }),
      ]);
    });

    it("a correction with no receipt_action after snapshot retirement refuses take-up of the stale pending plain-text first receipt so the old amount is never emailed", async () => {
      const s = await side("NoCorrectedReceipt");

      try {
        const first = await ended(s, 3);
        await age(first.id, "pending", null);
        await correct(s, 2000);
        const part = provider();
        await mailPart(mailDeps(replay.url, part.send));
        expect(callsFor(part, s)).toHaveLength(0);
        expect((await firstReceipts(s))[0]).toMatchObject({
          id: first.id,
          status: "pending",
          resend_message_id: null,
        });
        expect((await giftReceipt(db, s.gift)).receipt_status).not.toBe("sent");
      } finally {
        await removeMailSides(db, [s]);
      }
    });

    it("a correction made while the payment is processing, which makes no corrected receipt, mails nothing; once the payment completes the first receipt goes once, with the corrected amount", async () => {
      const s = await side("Processing");
      await db.query(
        "UPDATE public.donations SET status = 'processing' WHERE id = $1",
        [s.donation],
      );
      await correct(s, 1900);
      const part = provider();
      await mailPart(mailDeps(replay.url, part.send));
      expect(callsFor(part, s)).toHaveLength(0);
      await expect(recordsOf(db, s.tenant)).resolves.toHaveLength(0);
      await db.query(
        "UPDATE public.donations SET status = 'completed' WHERE id = $1",
        [s.donation],
      );
      const staff = provider();
      const answer = await priorBuildSend(s, mailDeps(replay.url, staff.send));
      expect(answer.status).toBe("sent");
      const calls = callsFor(staff, s);
      expect(calls).toHaveLength(1);
      expect(must(calls[0]).options.text).toContain("$19.00");
      expect(must(calls[0]).options.text).not.toContain("$25.00");
      expect(must(calls[0]).options.subject).toBe(
        "Your donation receipt for $19.00",
      );

      const { rows: history } = await db.query(
        `SELECT e.kind, e.recipient_kind, e.recipient_party_id = d.party_id AS names_donor
           FROM public.communication_events e
           JOIN public.donors d ON d.id = $2
          WHERE e.tenant_id = $1`,
        [s.tenant, s.donor],
      );

      expect(history).toEqual([
        { kind: "receipt", recipient_kind: "party", names_donor: true },
      ]);
    });

    it("a payment-state correction from processing to completed, after an amount correction made while processing, makes no corrected receipt and withholds nothing: the staff send of the first receipt goes once, with the corrected amount", async () => {
      const s = await side("CompletedByCorrection");
      await db.query(
        "UPDATE public.donations SET status = 'processing' WHERE id = $1",
        [s.donation],
      );
      await correct(s, 1800);
      const c = await serviceSession();

      try {
        await c.query(
          `SELECT public.apply_contribution_adjustment_locked(
             $1::uuid, $2::uuid, 'payment_state_correction', $3::jsonb,
             'Stripe state reconciled', NULL, 'contribution_hub', 'rev', NULL
           )`,
          [
            s.tenant,
            s.donation,
            JSON.stringify({ paymentStatus: "completed" }),
          ],
        );
        await c.query("COMMIT");
      } finally {
        await c.end();
      }

      const staff = provider();
      const answer = await priorBuildSend(s, mailDeps(replay.url, staff.send));
      expect(answer.status).toBe("sent");
      const calls = callsFor(staff, s);
      expect(calls).toHaveLength(1);
      expect(must(calls[0]).options.subject).toBe(
        "Your donation receipt for $18.00",
      );
      expect((await firstReceipts(s))[0]).toMatchObject({
        status: "sent",
        error_code: null,
      });
    });

    it("a claim that holds the gift while a correction arrives: the correction waits for the claim; once the claim's lock is released its call goes once, with the amount the record was opened with, and its settle waits for the correction to commit before the gift reads sent", async () => {
      const s = await side("ClaimFirst");
      const first = await ended(s, 40);
      await age(first.id, "pending", null);
      const p = provider();

      const { promise: released, resolve: release } =
        Promise.withResolvers<undefined>();

      const { promise: claimHeld, resolve: held } =
        Promise.withResolvers<undefined>();

      const claim = await serviceSession();

      try {
        const correction = await serviceSession();
        let sending: Promise<unknown> | undefined;

        try {
          const base = serviceClient(replay.url);

          const client = {
            from: base.from,
            rpc: async (name: string, params: RpcParams = {}) => {
              if (name !== "mail_delivery_claim_anchored") {
                return await base.rpc(name, params);
              }

              const res = await rpcIn(claim, name, params);
              held(undefined);
              await released;
              await claim.query("COMMIT");

              return { data: res, error: null };
            },
          };

          sending = sendStagedGiftReceipt({
            supabaseAdmin: receiptClient(client),
            tenantId: s.tenant,
            stagedGiftId: s.gift,
            mail: mailDeps(replay.url, p.send),
          });
          sending.catch(() => undefined);
          await claimHeld;
          let applied = false;

          const correcting = correctIn(correction, s, 1600).then((id) => {
            applied = true;

            return id;
          });

          correcting.catch(() => undefined);
          await expect(waitersOn(claim)).resolves.toBeGreaterThan(0);
          expect(applied).toBe(false);
          expect(callsFor(p, s)).toHaveLength(0);
          release(undefined);
          await correcting;
          await expect(waitersOn(correction)).resolves.toBeGreaterThan(0);
          expect(callsFor(p, s)).toHaveLength(1);
          expect(must(callsFor(p, s)[0]).options.subject).toBe(
            "Your donation receipt for $25.00",
          );
          expect((await giftReceipt(db, s.gift)).receipt_status).toBe(
            "pending",
          );
          await correction.query("COMMIT");
          await expect(sending).resolves.toMatchObject({ status: "sent" });
        } finally {
          release(undefined);
          await correction.query("ROLLBACK").catch(() => undefined);
          await correction.end();
          await sending?.catch(() => undefined);
        }
      } finally {
        await claim.query("ROLLBACK").catch(() => undefined);
        await claim.end();
      }

      expect(callsFor(p, s)).toHaveLength(1);
      expect((await firstReceipts(s))[0]).toMatchObject({
        id: first.id,
        status: "sent",
      });
      expect((await giftReceipt(db, s.gift)).receipt_status).toBe("sent");
    });

    it.each(["submitting", "pending"] as const)(
      "two corrections by email before any mail went, the first one's mail left %s: the provider double accepts one mail, the second correction's, and the amount it shows is the one the database holds for that correction",
      async (left) => {
        const s = await side(`TwoEmails${left}`);
        const first = await ended(s, 40);
        await age(first.id, "pending", null);
        const older = await correctWithReceipt(s, 2100);
        const unanswered = provider([noAnswer()]);
        const olderAt = new Date(Date.now() - 40 * 60_000);
        await sendCorrected(
          s,
          older.adjustment,
          older.snapshotId,
          mailDeps(replay.url, unanswered.send, { now: () => olderAt }),
        );

        const olderMail = (await recordsOf(db, s.tenant)).find(
          (r) => r.purpose === "updated_receipt",
        );

        expect(olderMail).toMatchObject({ status: "submitting" });

        if (left === "pending") {
          await age(must(olderMail).id, "pending", null);
        }

        const newer = await correctWithReceipt(s, 1500);
        const sent = provider([accepted()]);

        const answer = await sendCorrected(
          s,
          newer.adjustment,
          newer.snapshotId,
          mailDeps(replay.url, sent.send),
        );

        const retry = provider();
        await sendCorrected(
          s,
          older.adjustment,
          older.snapshotId,
          mailDeps(replay.url, retry.send),
        );
        const part = provider();
        await mailPart(mailDeps(replay.url, part.send));
        const staff = provider();
        await expect(
          currentSend(s, mailDeps(replay.url, staff.send)),
        ).rejects.toMatchObject({ status: 409 });

        expect(answer.status).toBe("sent");
        expect(callsFor(unanswered, s)).toHaveLength(1);

        const acceptedMails = [
          ...callsFor(sent, s),
          ...callsFor(retry, s),
          ...callsFor(part, s),
          ...callsFor(staff, s),
        ];

        expect(acceptedMails).toHaveLength(1);

        const shown = /\$(\d+\.\d{2})/.exec(
          must(acceptedMails[0]).options.subject,
        )?.[1];

        expect(Math.round(Number(shown) * 100)).toBe(1500);
        await expect(correctedAmount(newer.adjustment)).resolves.toBe(1500);
        expect(
          (await storedContent(newer.snapshotId)).effective.amountCents,
        ).toBe(1500);
        await expect(correctedAmount(older.adjustment)).resolves.toBe(2100);
        expect(must(acceptedMails[0]).options.text).toContain(
          "This updated receipt replaces any earlier receipt for this gift.",
        );
        expect((await firstReceipts(s))[0]).toMatchObject({
          id: first.id,
          status: "not_sent",
          error_code: "receipt_superseded",
        });
      },
    );

    it("two corrections before any mail has gone, the first by PDF and the second by email, still end in one mail, with the last amount", async () => {
      const s = await side("TwoCorrections");
      const first = await ended(s, 40);
      await age(first.id, "pending", null);
      const older = await correct(s, 2100);
      const pdf = await snapshot(s, older, "pdf");
      expect(pdf.outcome).toBe("proceed");
      const newer = await correct(s, 1500);
      const stale = await snapshot(s, older, "email");
      expect(stale.outcome).toBe("superseded");
      const part = provider();
      await mailPart(mailDeps(replay.url, part.send));
      expect(callsFor(part, s)).toHaveLength(0);
      const made = await snapshot(s, newer, "email");
      expect(made.outcome).toBe("proceed");

      const { calls } = await correctedMail(s, {
        adjustment: newer,
        snapshotId: must(made.snapshot_id),
      });

      const staff = provider();
      await expect(
        priorBuildSend(s, mailDeps(replay.url, staff.send)),
      ).rejects.toMatchObject({ status: 409 });
      const later = provider();
      await mailPart(mailDeps(replay.url, later.send));
      const all = [...callsFor(part, s), ...calls, ...staff.calls];
      expect([...all, ...callsFor(later, s)]).toHaveLength(1);
      expect(must(calls[0]).options.text).toContain("$15.00");
      expect(must(calls[0]).options.text).not.toContain("$21.00");
      expect((await firstReceipts(s))[0]).toMatchObject({
        id: first.id,
        status: "not_sent",
        error_code: "receipt_superseded",
      });
    });

    describe("a refund before the corrected receipt is sent", () => {
      it("a refund committed between the choice and the send, while the first receipt has not gone: the corrected receipt makes no call and opens no record", async () => {
        const s = await side("RefundBeforeCorrected");
        const first = await ended(s, 3);
        await age(first.id, "pending", null);
        const corrected = await correctWithReceipt(s, 2000);
        await db.query(
          "UPDATE public.staged_gifts SET status = 'refunded' WHERE id = $1",
          [s.gift],
        );
        const { answer, calls } = await correctedMail(s, corrected);
        expect(answer.status).toBe("withheld");
        expect(calls).toHaveLength(0);
        expect(
          (await recordsOf(db, s.tenant)).filter(
            (r) => r.purpose === "updated_receipt",
          ),
        ).toHaveLength(0);
      });

      it("a gift whose first receipt was sent keeps the corrected receipt: a refund before its send does not stop it", async () => {
        const s = await side("RefundAfterSent");

        const sent = await priorBuildSend(
          s,
          mailDeps(replay.url, provider([accepted()]).send),
        );

        expect(sent.status).toBe("sent");
        const corrected = await correctWithReceipt(s, 2000);
        await db.query(
          "UPDATE public.staged_gifts SET status = 'refunded' WHERE id = $1",
          [s.gift],
        );
        const { answer, calls } = await correctedMail(s, corrected);
        expect(answer.status).toBe("sent");
        expect(calls).toHaveLength(1);
        expect(must(calls[0]).options.text).toContain("$20.00");
      });
    });

    describe("the claim and the settle", () => {
      const refundGift = (client: Client, s: MailSide) =>
        client.query(
          "UPDATE public.staged_gifts SET status = 'refunded' WHERE id = $1",
          [s.gift],
        );

      it("serializes two consent refusals for distinct records of one gift", async () => {
        const s = await side("ConcurrentRefusals");
        const first = await ended(s, 1);
        await age(first.id, "pending", null);

        const copy = await db.query(
          `INSERT INTO public.email_send_logs SELECT
          (jsonb_populate_record(NULL::public.email_send_logs,to_jsonb(l) ||
           jsonb_build_object('id',gen_random_uuid(),'idempotency_key',gen_random_uuid()::text))).*
          FROM public.email_send_logs l WHERE id=$1 RETURNING id,request_digest`,
          [first.id],
        );

        const ids = [first.id, readRow(copy.rows[0]).id];
        const clients = await Promise.all([serviceSession(), serviceSession()]);
        const claims: Promise<unknown>[] = [];

        try {
          const pids = await Promise.all(
            clients.map(async (c) =>
              readInteger(
                readRow(
                  (await c.query("SELECT pg_backend_pid() AS pid")).rows[0],
                ).pid,
              ),
            ),
          );

          await db.query("BEGIN");
          await db.query(
            "SELECT id FROM public.staged_gifts WHERE id=$1 FOR SHARE",
            [s.gift],
          );

          for (const [i, c] of clients.entries()) {
            claims.push(
              (async () => {
                try {
                  const answer = await rpcIn(
                    c,
                    "mail_delivery_claim_anchored",
                    {
                      p_expected_tenant_id: s.tenant,
                      p_source_id: s.gift,
                      p_withhold: null,
                      p_take_up: false,
                      p_refusal_message: null,
                      p_id: ids[i],
                      p_request_digest: readRow(copy.rows[0]).request_digest,
                      p_consent: { allowed: false, reason: "suppressed" },
                    },
                  );

                  await c.query("COMMIT");

                  return answer;
                } catch (error) {
                  await c.query("ROLLBACK");

                  return readRow(error).code;
                }
              })(),
            );
          }

          await vi.waitFor(
            async () => {
              const waiting = await db.query(
                "SELECT count(distinct pid)::int AS n FROM pg_locks WHERE pid=ANY($1) AND NOT granted",
                [pids],
              );

              expect(readRow(waiting.rows[0]).n).toBe(2);
            },
            { interval: 10 },
          );
          await db.query("COMMIT");
          const expectedClaims: unknown[] = [];

          for (const id of ids) {
            expectedClaims.push(
              expect.objectContaining({
                id,
                status: "suppressed",
                refused: true,
              }),
            );
          }

          await expect(Promise.all(claims)).resolves.toEqual(expectedClaims);
          expect((await giftReceipt(db, s.gift)).receipt_status).toBe(
            "suppressed",
          );
        } finally {
          await db.query("ROLLBACK");
          await Promise.allSettled(claims);
          await Promise.all(clients.map((c) => c.end()));
        }
      });

      it("a first claim waits for a refund already updating the gift and withholds the receipt", async () => {
        const s = await side("FirstClaimRefund");
        const base = serviceClient(replay.url);
        const refund = await serviceSession();
        const p = provider();
        let waited = false;

        try {
          const client = {
            from: base.from,
            rpc: async (name: string, args?: RpcParams) => {
              if (name !== "mail_delivery_claim_anchored") {
                return await base.rpc(name, args);
              }

              await refundGift(refund, s);
              const claiming = base.rpc(name, args);
              waited = (await waitersOn(refund)) > 0;
              await refund.query("COMMIT");

              return await claiming;
            },
          };

          const result = await sendPriorBuildReceipt({
            supabaseAdmin: receiptClient(client),
            tenantId: s.tenant,
            stagedGiftId: s.gift,
            mail: mailDeps(replay.url, p.send),
          });

          expect({
            wait: waited,
            status: result.status,
            calls: p.calls.length,
          }).toEqual({ wait: true, status: "not_sent", calls: 0 });
          await expect(firstReceipts(s)).resolves.toEqual([
            expect.objectContaining({
              status: "not_sent",
              error_code: "gift_refunded",
            }),
          ]);
          await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
            receipt_status: "pending",
            receipt_send_log_id: null,
          });
        } finally {
          await refund.end();
        }
      });

      it.each(["accepted", "lost"] as const)(
        "when the answer is %s, a refund during the call leaves the same receipt as a later refund",
        async (answer) => {
          async function sendAt(timing: string) {
            const s = await side("RefundAfterClaim");
            const response = answer === "accepted" ? accepted() : noAnswer();

            const p = provider([
              async () => {
                const [intent] = await firstReceipts(s);
                expect(intent?.status).toBe("submitting");

                if (timing === "during") {
                  await refundGift(db, s);
                }

                return response;
              },
            ]);

            await priorBuildSend(s, mailDeps(replay.url, p.send));

            if (timing === "after") {
              await refundGift(db, s);
            }

            const sent = answer === "accepted";
            const logs = await recordsOf(db, s.tenant);
            expect(logs).toEqual([
              expect.objectContaining({
                status: sent ? "sent" : "submitting",
                resend_message_id: response.messageId ?? null,
                retry_count: 0,
              }),
            ]);
            const gift = await giftReceipt(db, s.gift);
            expect(gift).toMatchObject({
              receipt_status: sent ? "sent" : "pending",
              receipt_send_log_id: sent ? must(logs[0]).id : null,
            });

            if (!sent) {
              await age(must(logs[0]).id, "submitting", 30);
            }

            await mailPart(mailDeps(replay.url, p.send));
            await expect(recordsOf(db, s.tenant)).resolves.toEqual([
              expect.objectContaining({
                status: sent ? "sent" : "unknown",
                error_code: sent ? null : "gift_refunded",
              }),
            ]);
            await expect(giftReceipt(db, s.gift)).resolves.toEqual(gift);
            expect(callsFor(p, s)).toHaveLength(1);
          }

          for (const timing of ["after", "during"]) {
            await sendAt(timing);
          }
        },
      );

      it("a refund that lands after the take-up's check and before its claim is seen in the claim: no call, and the record reads not_sent under gift_refunded", async () => {
        const s = await side("RefundLate");
        const first = await ended(s, 40);
        await age(first.id, "pending", null);
        const part = provider();
        const deps = mailDeps(replay.url, part.send);
        await mailPart({
          ...deps,
          evaluateConsent: async (input) => {
            if (input.tenantId === s.tenant) {
              await db.query(
                "UPDATE public.staged_gifts SET status = 'refunded' WHERE id = $1",
                [s.gift],
              );
            }

            return await deps.evaluateConsent(input);
          },
        });
        expect(callsFor(part, s)).toHaveLength(0);
        expect((await firstReceipts(s))[0]).toMatchObject({
          id: first.id,
          status: "not_sent",
          error_code: "gift_refunded",
        });
      });

      it("a settle answers only for the claim that made its call: a refusal that comes back after the take-up called again does not end the record", async () => {
        const s = await files.side("Bound");
        const observed = observeSettles();
        const taken = provider([noAnswer()]);

        const late = provider([
          async () => {
            const [record] = await firstReceipts(s);
            await db.query(
              "UPDATE public.email_send_logs SET claimed_at = pg_catalog.clock_timestamp() - INTERVAL '30 minutes' WHERE id = $1",
              [must(record).id],
            );
            await mailPart(mailDeps(replay.url, taken.send), observed.client);

            return refused(422);
          },
        ]);

        const answer = await currentSend(
          s,
          mailDeps(replay.url, late.send),
          observed.client,
        );

        expect(observed.settles).toEqual([
          expect.objectContaining({ current_claim: true }),
          expect.objectContaining({ current_claim: false }),
        ]);
        expect(callsFor(late, s)).toHaveLength(1);
        expect(callsFor(taken, s)).toHaveLength(1);
        expect(answer.status).toBe("in_progress");
        await expect(firstReceipts(s)).resolves.toEqual([
          expect.objectContaining({ status: "submitting", retry_count: 1 }),
        ]);
        expect((await giftReceipt(db, s.gift)).receipt_status).toBe("pending");
      });

      it.each([
        "refusal",
        "lost answer",
        "same message id",
        "different message id",
      ] as const)(
        "after a late success is kept, the newer claim's %s preserves the delivery and gift",
        async (reply) => {
          const s = await files.side("LateSuccess");
          const first = accepted();
          const observed = observeSettles();
          const entered = Promise.withResolvers<undefined>();
          const release = Promise.withResolvers<ReturnType<typeof accepted>>();

          const newer = provider([
            async () => {
              entered.resolve(undefined);

              return await release.promise;
            },
          ]);

          let takeUp: ReturnType<typeof mailPart> | undefined;

          const older = provider([
            async () => {
              const [record] = await firstReceipts(s);
              await age(must(record).id, "submitting", 30);
              takeUp = mailPart(
                mailDeps(replay.url, newer.send),
                observed.client,
              );
              await Promise.race([
                entered.promise,
                takeUp.then(() => {
                  throw new Error("Take-up ended before calling the provider");
                }),
              ]);

              return first;
            },
          ]);

          try {
            await currentSend(
              s,
              mailDeps(replay.url, older.send),
              observed.client,
            );
            const delivery = await firstReceipts(s);
            const gift = await giftReceipt(db, s.gift);
            expect(delivery).toEqual([
              expect.objectContaining({
                status: "sent",
                resend_message_id: first.messageId,
                retry_count: 1,
              }),
            ]);
            expect(gift).toMatchObject({
              receipt_status: "sent",
              receipt_send_log_id: must(delivery[0]).id,
            });

            const lateReply = () => {
              if (reply === "refusal") {
                return refused();
              }

              if (reply === "lost answer") {
                return noAnswer();
              }

              return reply === "same message id" ? first : accepted();
            };

            release.resolve(lateReply());
            await takeUp;
            expect(observed.settles).toEqual([
              expect.objectContaining({ current_claim: false, status: "sent" }),
              expect.objectContaining({ current_claim: true, status: "sent" }),
            ]);
            await expect(firstReceipts(s)).resolves.toEqual(delivery);
            await expect(giftReceipt(db, s.gift)).resolves.toEqual(gift);
            expect(callsFor(newer, s)).toHaveLength(1);
          } finally {
            release.resolve(noAnswer());
            await takeUp;
          }
        },
      );

      it("a late success keeps the different message id already recorded by the current claim", async () => {
        const s = await files.side("EarlierMessage");
        const observed = observeSettles();
        const first = accepted();
        const taken = provider([first]);

        const late = provider([
          async () => {
            const [record] = await firstReceipts(s);
            await age(must(record).id, "submitting", 30);
            await mailPart(mailDeps(replay.url, taken.send), observed.client);

            return accepted();
          },
        ]);

        await currentSend(s, mailDeps(replay.url, late.send), observed.client);
        expect(observed.settles).toEqual([
          expect.objectContaining({
            current_claim: true,
            message_id: first.messageId,
          }),
          expect.objectContaining({
            current_claim: false,
            message_id: first.messageId,
          }),
        ]);
        await expect(firstReceipts(s)).resolves.toEqual([
          expect.objectContaining({
            status: "sent",
            resend_message_id: first.messageId,
          }),
        ]);
      });

      it("a settle that reports the mail sent is kept even after a take-up claimed the record again", async () => {
        const s = await files.side("BoundSent");
        const observed = observeSettles();
        const taken = provider([noAnswer()]);

        const late = provider([
          async () => {
            const [record] = await firstReceipts(s);
            await db.query(
              "UPDATE public.email_send_logs SET claimed_at = pg_catalog.clock_timestamp() - INTERVAL '30 minutes' WHERE id = $1",
              [must(record).id],
            );
            await mailPart(mailDeps(replay.url, taken.send), observed.client);

            return accepted();
          },
        ]);

        const answer = await currentSend(
          s,
          mailDeps(replay.url, late.send),
          observed.client,
        );

        expect(observed.settles).toEqual([
          expect.objectContaining({ current_claim: true }),
          expect.objectContaining({ current_claim: false }),
        ]);
        expect(answer.status).toBe("sent");
        await expect(firstReceipts(s)).resolves.toEqual([
          expect.objectContaining({ status: "sent", retry_count: 1 }),
        ]);
        expect((await giftReceipt(db, s.gift)).receipt_status).toBe("sent");
      });
    });
  },
);
