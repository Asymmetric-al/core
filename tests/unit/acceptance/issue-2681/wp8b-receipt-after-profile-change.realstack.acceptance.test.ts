import { createHash, randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { leftovers, removeTenantsAndLogins } from "./money-proofs-lane-harness";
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
} from "./wp8a-rest1-harness";
import type { Contact, Fixture, Side, Staff } from "./wp8a-rest1-harness";
import { serviceClient } from "./wp8b-3-p3-harness";
import { fixtureSessionId } from "../shared/provider-session";
import { GET_DONOR_RECEIPT_FILE } from "../../../../packages/api/src/receipt-files/donor-route";
import { runReceiptFileJob } from "../../../../packages/api/src/receipt-files/render-job";
import type {
  ReceiptFileJobClient,
  ReceiptRenderer,
} from "../../../../packages/api/src/receipt-files/render-job";

const h = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getAdminClient: vi.fn(),
  createRequestSessionClient: vi.fn(),
  requestCarriesSupabaseSession: vi.fn(() => true),
}));

vi.mock(import("@asym/auth/context"), async (importOriginal) => ({
  ...(await importOriginal()),
  getAuthContext: h.getAuthContext,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: h.getAdminClient,
}));

vi.mock(
  import("../../../../packages/api/src/shared/request-session-client"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    createRequestSessionClient: h.createRequestSessionClient,
    requestCarriesSupabaseSession: h.requestCarriesSupabaseSession,
  }),
);

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the frozen receipt database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const BEFORE = {
  first: "Ada",
  last: "Before",
  address: {
    line1: "12 Old Road",
    city: "Oldtown",
    state: "TX",
    postal_code: "75001",
    country: "US",
  },
};

const AFTER = {
  name: "Ada Afterward",
  address: {
    line1: "99 New Avenue",
    city: "Newville",
    state: "OK",
    postal_code: "73001",
    country: "US",
  },
};

function memoryBucket(url: string) {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const metadata = new Map<string, Record<string, string>>();

  const storage = {
    from: (bucket: string) => ({
      upload: async (
        key: string,
        bytes: Uint8Array,
        options: { metadata?: Record<string, string> } = {},
      ) => {
        const path = `${bucket}/${key}`;

        if (objects.has(path)) {
          return { data: null, error: { statusCode: "409" } };
        }

        const db = new pg.Client({ connectionString: url });
        await db.connect();

        try {
          await db.query(
            "INSERT INTO storage.objects (bucket_id, name, metadata) VALUES ($1, $2, jsonb_build_object('size', $3::bigint) || $4::jsonb)",
            [
              bucket,
              key,
              bytes.byteLength,
              JSON.stringify(options.metadata ?? {}),
            ],
          );
        } finally {
          await db.end();
        }

        objects.set(path, new Uint8Array(bytes));
        metadata.set(path, options.metadata ?? {});

        return { data: { path: key }, error: null };
      },
      info: async (key: string) => {
        const path = `${bucket}/${key}`;

        return objects.has(path)
          ? { data: { metadata: metadata.get(path) }, error: null }
          : { data: null, error: { statusCode: "404" } };
      },
      download: (key: string) => {
        const bytes = objects.get(`${bucket}/${key}`);
        const data = bytes ? new Blob([bytes]) : null;

        const answer = data
          ? { data, error: null }
          : { data: null, error: { statusCode: "404" } };

        return Object.assign(Promise.resolve(answer), {
          asStream: async () =>
            data
              ? { data: data.stream(), error: null }
              : { data: null, error: { statusCode: "404" } },
        });
      },
    }),
  };

  return { storage, objects };
}

const renderer: ReceiptRenderer = {
  render: async ({ html }) =>
    new TextEncoder().encode(`%PDF-1.7\n${html}\n%%EOF`),
};

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b-3: a stored receipt stays byte-for-byte the same after the donor changes their name and address (plan:1140; real stack, committed fixture; the real render job, the donor's own profile command and the donor receipt route run, and only the PDF provider and Storage are stand-ins; tests/docs/adr/0010)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const bucket = memoryBucket(ADMIN_URL);
    let fx: Fixture | undefined;
    let donorLogin: Staff;
    let postedGiftId: string;
    let fileId: string;
    let donorId: string;
    let partyId: string;
    let otherFileId: string;
    const users: string[] = [];

    const adminClient = () => ({
      ...serviceClient(ADMIN_URL),
      storage: bucket.storage,
    });

    async function download() {
      h.getAdminClient.mockReturnValue({ client: adminClient(), error: null });
      h.requestCarriesSupabaseSession.mockReturnValue(true);
      h.createRequestSessionClient.mockResolvedValue({
        rpc: async (fn: string, args: Record<string, unknown> = {}) => {
          const c = new pg.Client({ connectionString: ADMIN_URL });
          await c.connect();

          try {
            await c.query("BEGIN");

            const sessionId = await fixtureSessionId(
              c,
              "authenticated",
              donorLogin.user,
              donorLogin.tenant,
            );

            await c.query(
              `SELECT set_config('request.jwt.claims', $1, true),
                      set_config('request.jwt.claim.sub', '', true),
                      set_config('request.headers', $2, true),
                      set_config('app.current_tenant_id', '', true)`,
              [
                JSON.stringify({
                  session_id: sessionId,
                  sub: donorLogin.user,
                  role: "authenticated",
                }),
                JSON.stringify({
                  "x-asym-tenant": donorLogin.tenant,
                  "x-asym-assignment": donorLogin.assignment,
                }),
              ],
            );
            await c.query("SET LOCAL ROLE authenticated");
            const entries = Object.entries(args);

            const named = entries
              .map(([key], i) => `${key} => $${i + 1}`)
              .join(", ");

            const res = await c.query(
              `SELECT * FROM public.${fn}(${named})`,
              entries.map(([, value]) => value),
            );

            await c.query("COMMIT");

            return { data: res.rows, error: null };
          } catch (error) {
            await c.query("ROLLBACK").catch(() => undefined);
            const pgErr = error as { code?: string; message?: string };

            return {
              data: null,
              error: {
                code: pgErr.code ?? "P0001",
                message: pgErr.message ?? String(error),
              },
            };
          } finally {
            await c.end();
          }
        },
      });
      h.getAuthContext.mockResolvedValue({
        isAuthenticated: true,
        userId: donorLogin.user,
        email: null,
        tenantId: donorLogin.tenant,
        role: "donor",
        profileId: donorLogin.user,
        assignment: {
          tenantId: donorLogin.tenant,
          assignmentId: donorLogin.assignment,
          role: "donor",
          staffRole: null,
          isTenantAdmin: false,
        },
        memberships: [
          {
            id: donorLogin.assignment,
            tenantId: donorLogin.tenant,
            role: "donor",
            staffRole: null,
            isActive: true,
            isTenantAdmin: false,
          },
        ],
        assignmentDenial: null,
      });

      const response = await GET_DONOR_RECEIPT_FILE(
        new NextRequest(
          `https://donor.example.test/api/donor/receipt-files/${postedGiftId}`,
          { headers: { authorization: "Bearer caller-jwt" } },
        ),
        { params: Promise.resolve({ postedGiftId }) },
      );

      const bytes = new Uint8Array(await response.arrayBuffer());

      return {
        status: response.status,
        etag: response.headers.get("etag"),
        length: response.headers.get("content-length"),
        bytes,
      };
    }

    async function receiptRows() {
      await role(db, null);

      return {
        facts: (
          await db.query(
            "SELECT id, facts_version, donor_legal_name, donor_address FROM public.gift_receipt_facts WHERE posted_gift_id = $1 ORDER BY facts_version",
            [postedGiftId],
          )
        ).rows,
        files: (
          await db.query(
            `SELECT r.id, r.status, r.sha256, r.byte_size::int AS byte_size,
                    public.receipt_file_reissue_pending(r) AS reissue_pending
               FROM public.gift_receipt_files r
               JOIN public.gift_receipt_facts f ON (f.tenant_id, f.id) = (r.tenant_id, r.facts_id)
              WHERE f.posted_gift_id = $1 ORDER BY r.created_at, r.id`,
            [postedGiftId],
          )
        ).rows,
      };
    }

    async function postedReceipt(side: Side, contact: Contact) {
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id='99-0011223' WHERE id=$1",
        [side.entity],
      );
      const finance = await staff(db, side, "finance");
      users.push(finance.user);

      const intake = await giftIntake(db, side, {
        lines: [{ amount: 2500 }],
        contact,
      });

      await pay(db, intake);
      const staged = (await giftOf(db, intake.donationId))!;
      await role(db, null);

      const revision = (
        await db.query(
          "SELECT updated_at::text AS rev FROM public.staged_gifts WHERE id=$1",
          [staged.id],
        )
      ).rows[0].rev;

      const approved = await asCaller(
        db,
        finance,
        "SELECT public.approve_and_post_staged_gift($1,$2,$3::timestamptz,$4,$5) AS r",
        [
          side.tenant,
          staged.id,
          revision,
          randomUUID(),
          "Approve frozen receipt",
        ],
      );

      expect(approved.message).toBeUndefined();
      await role(db, null);

      const posted = (
        await db.query(
          `SELECT g.id AS posted, r.id AS file, d.id AS donor, d.party_id AS party
             FROM public.posted_gifts g
             JOIN public.gift_receipt_facts f ON (f.tenant_id, f.posted_gift_id) = (g.tenant_id, g.id)
             JOIN public.gift_receipt_files r ON (r.tenant_id, r.facts_id) = (f.tenant_id, f.id)
             JOIN public.donors d ON (d.tenant_id, d.id) = (f.tenant_id, f.donor_id)
            WHERE g.tenant_id = $1 AND g.staged_gift_id = $2`,
          [side.tenant, staged.id],
        )
      ).rows;

      expect(posted).toHaveLength(1);

      return posted[0] as {
        posted: string;
        file: string;
        donor: string;
        party: string;
      };
    }

    async function otherFile() {
      await role(db, null);

      return (
        await db.query(
          "SELECT status, attempts, claim_token FROM public.gift_receipt_files WHERE id = $1",
          [otherFileId],
        )
      ).rows;
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");

      try {
        fx = await seedTwoTenants(db);
        const A = fx.A;

        const mine = await postedReceipt(A, {
          email: `frozen-${randomUUID()}@example.test`,
          first: BEFORE.first,
          last: BEFORE.last,
          address: BEFORE.address,
        });

        postedGiftId = mine.posted;
        fileId = mine.file;
        donorId = mine.donor;
        partyId = mine.party;
        expect(partyId).toEqual(expect.any(String));
        otherFileId = (
          await postedReceipt(fx.B, {
            email: `other-organization-${randomUUID()}@example.test`,
          })
        ).file;

        const user = randomUUID();
        users.push(user);
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [user, `frozen-login-${user}@example.test`],
        );
        await db.query(
          `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
           VALUES ($1, $2, $3, 'account_claim')`,
          [A.tenant, user, partyId],
        );

        const assignment = (
          await db.query(
            "INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, 'donor', true) RETURNING id",
            [user, A.tenant],
          )
        ).rows[0].id as string;

        donorLogin = { user, assignment, tenant: A.tenant };

        await db.query(
          "UPDATE public.gift_receipt_files SET created_at = timestamptz '1990-01-01' WHERE id = $1",
          [fileId],
        );
        await db.query(
          "UPDATE public.gift_receipt_files SET created_at = timestamptz '1900-01-01' WHERE id = $1",
          [otherFileId],
        );
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    });

    afterAll(async () => {
      try {
        if (fx) {
          const made = { tenants: [fx.A.tenant, fx.B.tenant], users };
          await removeTenantsAndLogins(db, made);
          await expect(leftovers(db, made)).resolves.toEqual({});
        }
      } finally {
        await db.end();
      }
    });

    it("stores the file once from the facts at posting, then serves the same bytes and hash after the donor renames themself, moves, and the Party is renamed; the job claims only this file, though another organization's older receipt waits in the queue", async () => {
      await expect(otherFile()).resolves.toEqual([
        { status: "pending", attempts: 0, claim_token: null },
      ]);
      const claimed: string[] = [];
      const service = adminClient();

      const client: ReceiptFileJobClient = {
        storage: service.storage as unknown as ReceiptFileJobClient["storage"],
        rpc: async (fn, args) => {
          const answer = await service.rpc(fn, args);

          if (fn === "gift_receipt_file_claim") {
            const rows = (answer.data as { rows?: { id: string }[] })?.rows;

            claimed.push(...(rows ?? []).map((row) => row.id));
          }

          return answer as Awaited<ReturnType<ReceiptFileJobClient["rpc"]>>;
        },
      };

      const holder = new pg.Client({ connectionString: ADMIN_URL });
      await holder.connect();
      let job: Awaited<ReturnType<typeof runReceiptFileJob>>;

      try {
        await holder.query("BEGIN");

        const held = (
          await holder.query(
            "SELECT id FROM public.gift_receipt_files WHERE status <> 'ready' AND id <> $1 FOR KEY SHARE",
            [fileId],
          )
        ).rows.map((row: { id: string }) => row.id);

        expect(held).toContain(otherFileId);
        job = await runReceiptFileJob({
          client,
          resolveRenderer: async () => renderer,
          limit: 1,
        });
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
      }

      expect(claimed).toEqual([fileId]);
      await expect(otherFile()).resolves.toEqual([
        { status: "pending", attempts: 0, claim_token: null },
      ]);
      expect(job).toEqual({
        outcome: "ran",
        claimed: 1,
        ready: 1,
        failed: 0,
        skipped: 0,
      });

      const issued = await receiptRows();
      expect(issued.facts).toEqual([
        {
          id: expect.any(String),
          facts_version: 1,
          donor_legal_name: `${BEFORE.first} ${BEFORE.last}`,
          donor_address: expect.objectContaining({
            line1: BEFORE.address.line1,
          }),
        },
      ]);
      expect(issued.files).toEqual([
        {
          id: fileId,
          status: "ready",
          sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
          byte_size: expect.any(Number),
          reissue_pending: false,
        },
      ]);
      const issuedSha = issued.files[0].sha256 as string;

      const first = await download();
      expect(first.status).toBe(200);
      expect(sha(first.bytes)).toBe(issuedSha);
      expect(first.etag).toBe(`"${issuedSha}"`);
      expect(first).toHaveLength(String(issued.files[0].byte_size));
      expect(text(first.bytes)).toContain(`${BEFORE.first} ${BEFORE.last}`);
      expect(text(first.bytes)).toContain(BEFORE.address.line1);

      await db.query("BEGIN");

      try {
        const changed = await asCaller(
          db,
          donorLogin,
          "SELECT public.update_donor_portal_profile($1, $2::jsonb, $3::jsonb) AS r",
          [
            donorLogin.tenant,
            { first_name: "Ada", last_name: "Afterward" },
            { name: AFTER.name, address: AFTER.address },
          ],
        );

        expect(changed.message).toBeUndefined();
        expect(changed.ok).toBe(true);
        await role(db, "service_role");
        expect(
          (
            await db.query(
              "UPDATE public.parties SET display_name = $3 WHERE tenant_id = $1 AND id = $2",
              [donorLogin.tenant, partyId, AFTER.name],
            )
          ).rowCount,
        ).toBe(1);
        await role(db, null);
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }

      await role(db, null);
      expect(
        (
          await db.query(
            `SELECT d.name, d.address->>'line1' AS line1, p.display_name
               FROM public.donors d JOIN public.parties p ON (p.tenant_id, p.id) = (d.tenant_id, d.party_id)
              WHERE d.id = $1`,
            [donorId],
          )
        ).rows,
      ).toEqual([
        {
          name: AFTER.name,
          line1: AFTER.address.line1,
          display_name: AFTER.name,
        },
      ]);

      const second = await download();
      expect(second.status).toBe(200);
      expect(sha(second.bytes)).toBe(issuedSha);
      expect(Buffer.from(second.bytes).equals(Buffer.from(first.bytes))).toBe(
        true,
      );
      expect(second.etag).toBe(`"${issuedSha}"`);
      expect(text(second.bytes)).toContain(`${BEFORE.first} ${BEFORE.last}`);
      expect(text(second.bytes)).not.toContain(AFTER.name);
      expect(text(second.bytes)).not.toContain(AFTER.address.line1);
      await expect(receiptRows()).resolves.toEqual(issued);
    });
  },
);
