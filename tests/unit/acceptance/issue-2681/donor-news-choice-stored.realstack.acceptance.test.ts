import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { evaluateEmailConsent } from "../../../../packages/api/src/email/consent";
import { sendStagedGiftReceipt } from "../../../../packages/api/src/giving/receipts";
import { readRow, readRows } from "./postgres-result";
import { receiptFiles } from "./wp8b-3-mail-file-fixture";
import {
  ADMIN_URL,
  mailDeps,
  provider,
  receiptClient,
  registerMailGuard,
  serviceClient,
} from "./wp8b-3-p3-harness";
import { openMailReplay } from "./wp8b-mail-migration-replay";

const MIGRATION = "20270319020000_al3648_receipt_do_not_email.sql";

registerMailGuard();

describe.skipIf(!ADMIN_URL)(
  "AL-3648: the News and appeals choices stored before the migration",
  () => {
    let replay: Awaited<ReturnType<typeof openMailReplay>>;
    let db: Client;
    let files: ReturnType<typeof receiptFiles>;

    const link = async (donor: string, address: string | null) => {
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, address],
      );
      await db.query(
        "INSERT INTO public.profiles (id, user_id, email) VALUES ($1, $1, $2) ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email",
        [user, `before-${user}@example.test`],
      );
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         SELECT d.tenant_id, $2, d.party_id, 'account_claim' FROM public.donors AS d WHERE d.id = $1`,
        [donor, user],
      );
    };

    const flagged = async (label: string) => {
      const side = await files.side(label);
      await db.query(
        "UPDATE public.donors SET do_not_email = true WHERE id = $1",
        [side.donor],
      );

      return side;
    };

    const withoutAddress = (donor: string) =>
      db.query("UPDATE public.donors SET email = NULL WHERE id = $1", [donor]);

    const suppress = (tenant: string, email: string, type: string) =>
      db.query(
        "INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source) VALUES ($1, $2, $3, 'resend')",
        [tenant, email, type],
      );

    const stateOf = async (side: { tenant: string; donor: string }) => {
      const donor = await db.query(
        "SELECT do_not_email FROM public.donors WHERE id = $1",
        [side.donor],
      );

      const rows = await db.query(
        "SELECT email, suppression_type, source FROM public.email_suppressions WHERE tenant_id = $1 AND group_id IS NULL ORDER BY suppression_type",
        [side.tenant],
      );

      return {
        doNotEmail: readRow(donor.rows[0]).do_not_email,
        rows: readRows(rows.rows),
      };
    };

    const optOut = (email: string, source = "user") => ({
      email,
      suppression_type: "unsubscribe",
      source,
    });

    beforeAll(async () => {
      replay = await openMailReplay(ADMIN_URL, MIGRATION);
      db = new Client({ connectionString: replay.url });
      await db.connect();
      files = receiptFiles(db);
    }, 120_000);

    afterAll(async () => {
      await db?.end();
      await replay?.close();
    });

    it("become opt-outs from news for donors with a login and an address, and no other flagged donor changes", async () => {
      const linked = await flagged("StoredLinked");
      await link(linked.donor, null);
      const byLogin = await flagged("StoredByLogin");
      const loginAddress = `stored-${randomUUID()}@example.test`;
      await withoutAddress(byLogin.donor);
      await link(byLogin.donor, loginAddress);
      const withoutLogin = await flagged("StoredNoLogin");
      const unreachable = await flagged("StoredNoAddress");
      await withoutAddress(unreachable.donor);
      await link(unreachable.donor, null);
      const bounced = await flagged("StoredBounced");
      await link(bounced.donor, null);
      await suppress(bounced.tenant, bounced.email, "bounce");
      const optedOut = await flagged("StoredOptedOut");
      await link(optedOut.donor, null);
      await suppress(optedOut.tenant, optedOut.email, "unsubscribe");
      const unflagged = await files.side("StoredUnflagged");
      await link(unflagged.donor, null);

      replay.apply(MIGRATION);

      await expect(stateOf(linked)).resolves.toEqual({
        doNotEmail: false,
        rows: [optOut(linked.email)],
      });
      await expect(stateOf(byLogin)).resolves.toEqual({
        doNotEmail: false,
        rows: [optOut(loginAddress)],
      });
      await expect(stateOf(withoutLogin)).resolves.toEqual({
        doNotEmail: true,
        rows: [],
      });
      await expect(stateOf(unreachable)).resolves.toEqual({
        doNotEmail: true,
        rows: [],
      });
      await expect(stateOf(bounced)).resolves.toEqual({
        doNotEmail: false,
        rows: [
          {
            email: bounced.email,
            suppression_type: "bounce",
            source: "resend",
          },
          optOut(bounced.email),
        ],
      });
      await expect(stateOf(optedOut)).resolves.toEqual({
        doNotEmail: false,
        rows: [optOut(optedOut.email, "resend")],
      });
      await expect(stateOf(unflagged)).resolves.toEqual({
        doNotEmail: false,
        rows: [],
      });

      const supabaseAdmin = receiptClient({
        ...serviceClient(replay.url),
        storage: files.storage,
      });

      const send = async (side: { tenant: string; gift: string }) => {
        const p = provider();

        const answer = await sendStagedGiftReceipt({
          supabaseAdmin,
          tenantId: side.tenant,
          stagedGiftId: side.gift,
          mail: mailDeps(replay.url, p.send),
        });

        return {
          status: answer.status,
          to: p.calls.map(({ options }) => options.to),
        };
      };

      await expect(send(linked)).resolves.toMatchObject({
        status: "sent",
        to: [{ email: linked.email }],
      });
      await expect(send(byLogin)).resolves.toMatchObject({
        status: "sent",
        to: [{ email: loginAddress }],
      });
      await expect(send(withoutLogin)).resolves.toEqual({
        status: "suppressed",
        to: [],
      });
      await expect(send(bounced)).resolves.toEqual({
        status: "suppressed",
        to: [],
      });

      await expect(
        evaluateEmailConsent({
          supabaseAdmin: receiptClient(serviceClient(replay.url), "consent"),
          tenantId: linked.tenant,
          email: linked.email,
          donorId: linked.donor,
          messageType: "marketing",
        }),
      ).resolves.toEqual({
        allowed: false,
        reason: "suppressed",
        suppressionType: "unsubscribe",
      });
    });
  },
);
