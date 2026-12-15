import { createHash, randomUUID } from "node:crypto";
import { expect } from "vitest";
import type pg from "pg";
import {
  asCaller,
  giftIntake,
  giftOf,
  pay,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";
import { readRow, readStagedGift, readText } from "./postgres-result";

export const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

export function receiptFiles(db: pg.Client) {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const projections = new Map<string, string>();
  const organizations = new Map<string, Side>();

  const storage = {
    from: (bucket: string) => ({
      info: async (key: string) =>
        objects.has(`${bucket}/${key}`)
          ? {
              data: {
                metadata: {
                  receiptProjection:
                    projections.get(key) ?? sha(new TextEncoder().encode("[]")),
                },
              },
              error: null,
            }
          : { data: null, error: { statusCode: "404" } },
      download: (key: string) => {
        const bytes = objects.get(`${bucket}/${key}`);
        const data = bytes ? new Blob([bytes]) : null;

        return Object.assign(Promise.resolve({ data, error: null }), {
          asStream: async () => ({
            data: data?.stream() ?? null,
            error: null,
          }),
        });
      },
    }),
  };

  async function readyFile(tenantId: string, stagedGiftId: string) {
    const result = (
      await db.query(
        `SELECT r.id,r.storage_key,f.donor_id FROM public.gift_receipt_files r
        JOIN public.gift_receipt_facts f ON (f.tenant_id,f.id)=(r.tenant_id,r.facts_id)
        JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(f.tenant_id,f.posted_gift_id)
        WHERE g.tenant_id=$1 AND g.staged_gift_id=$2`,
        [tenantId, stagedGiftId],
      )
    ).rows;

    expect(result[0]).toBeDefined();
    const row = readRow(result[0]);

    const file = {
      id: readText(row.id),
      storage_key: readText(row.storage_key),
      donor_id: readText(row.donor_id),
    };

    const bytes = new TextEncoder().encode(`%PDF-1.7\n${file.id}\n%%EOF`);
    objects.set(`gift-files/${file.storage_key}`, bytes);
    expect(
      (
        await db.query(
          "UPDATE public.gift_receipt_files SET status='ready',pending_reason=NULL,rendered_at=now(),sha256=$2,byte_size=$3,prior_delivery_checked_at=coalesce(prior_delivery_checked_at,clock_timestamp()) WHERE id=$1 RETURNING id",
          [file.id, sha(bytes), bytes.length],
        )
      ).rowCount,
    ).toBe(1);

    return file;
  }

  async function posted(org: Side, email?: string) {
    await db.query("BEGIN");

    try {
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id='12-3456789' WHERE id=$1 AND tenant_id=$2",
        [org.entity, org.tenant],
      );
      const finance = await staff(db, org, "finance");

      const intake = await giftIntake(db, org, {
        lines: [{ fund: org.fund, amount: 2500 }],
        ...(email && { contact: { email, first: "Mail", last: "Donor" } }),
      });

      await pay(db, intake);
      const staged = await giftOf(db, intake.donationId);
      await role(db, null);
      const stagedId = readRow(staged).id;

      const revision = readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text FROM public.staged_gifts WHERE id=$1",
              [stagedId],
            )
          ).rows[0],
        ).updated_at,
      );

      const approved = await asCaller(
        db,
        finance,
        "SELECT public.approve_and_post_staged_gift($1,$2,$3::timestamptz,$4,$5) AS r",
        [
          org.tenant,
          stagedId,
          revision,
          randomUUID(),
          "Approve posted receipt",
        ],
      );

      expect(approved.message).toBeUndefined();
      expect(approved.ok).toBe(true);
      const file = await readyFile(org.tenant, String(stagedId));
      await db.query("COMMIT");

      return {
        tenantId: org.tenant,
        donationId: intake.donationId,
        stagedGiftId: readStagedGift(staged).id,
        donorId: file.donor_id,
        fileId: file.id,
        key: file.storage_key,
      };
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }
  }

  async function side(label: string) {
    await db.query("BEGIN");
    let org: Side;

    try {
      org = (await seedTwoTenants(db)).A;
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }

    organizations.set(org.tenant, org);

    const email = `p5b-${label.toLowerCase()}-${randomUUID()}@example.test`;

    const result = await posted(org, email);

    return {
      tenant: org.tenant,
      donor: result.donorId,
      email,
      donation: result.donationId,
      gift: result.stagedGiftId,
    };
  }

  async function nextGift(first: {
    tenant: string;
    donor: string;
    email: string;
  }) {
    const org = organizations.get(first.tenant);

    if (!org) {
      throw new Error("Missing receipt fixture organization.");
    }

    const result = await posted(org, first.email);
    expect(result.donorId).toBe(first.donor);

    return { gift: result.stagedGiftId, donation: result.donationId };
  }

  return { objects, projections, storage, side, nextGift, posted, readyFile };
}
