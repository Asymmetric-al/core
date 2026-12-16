import { randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  provider,
  serviceClient,
} from "./wp8b-3-p3-harness";
import { readRow, readText } from "./postgres-result";
import { protectedLinkFixtures } from "../issue-2671/protected-links-fixtures";
import { addressChangeNewMail } from "../../../../packages/api/src/auth/auth-mail";
import { readEmail } from "../../../../packages/api/src/auth/sign-in-answers";
import { typedMailbox } from "../../../../packages/api/src/email/address";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import { deliverAuthMail } from "../../../../packages/api/src/identity/auth-mail-store";

type Send = ReturnType<typeof provider>["send"];

const wiring = vi.hoisted<{
  client: ReturnType<typeof serviceClient> | null;
  send: Send | null;
}>(() => ({
  client: null,
  send: null,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: wiring.client, error: null }),
}));

vi.mock("@asym/email", async (importActual) => ({
  ...(await importActual<typeof import("@asym/email")>()),
  sendEmail: (...args: Parameters<Send>) => {
    if (!wiring.send) {
      throw new TypeError("Expected a mail provider");
    }

    return wiring.send(...args);
  },
}));

const LINK = "https://staff.example.test/auth/link/selector#v1.verifier";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 P3b-2a fix 2: the new address of a change is mailed as the string the change stores (real stack)",
  () => {
    const f = protectedLinkFixtures(ADMIN_URL, "p3b2a-new");

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in realstack test");
      });
      vi.stubEnv(
        "RESEND_ENCRYPTION_KEY",
        randomBytes(32).toString("base64url"),
      );
      wiring.client = serviceClient(ADMIN_URL);
      await f.setup();
      await f.admin.query(
        `INSERT INTO public.tenant_email_settings
           (tenant_id, is_connected, domain_authenticated, default_from_email, default_from_name, resend_api_key_encrypted)
         VALUES ($1, true, true, 'accounts@example.test', 'Org New', $2)`,
        [f.tenantA, encryptResendApiKey("fixture-not-a-key")],
      );
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();

      try {
        await f.admin.query(
          "DELETE FROM public.email_send_logs WHERE tenant_id = $1",
          [f.tenantA],
        );
        await f.admin.query(
          "DELETE FROM public.tenant_email_settings WHERE tenant_id = $1",
          [f.tenantA],
        );
      } finally {
        await f.teardown();
      }
    });

    it("for a full-width letter, a ligature, mixed case and surrounding spaces, the address the gateway is asked to mail equals new_email_normalized of the issued change, or nothing is mailed or issued", async () => {
      const tag = randomUUID().slice(0, 8);

      const seen: {
        spelling: string;
        mailed: string | null;
        stored: string | null;
      }[] = [];

      for (const spelling of [
        `ｕser-${tag}@example.test`,
        `ﬁle-${tag}@example.test`,
        `MiXed-${tag}@Example.TEST`,
        `  spaced-${tag}@example.test  `,
      ]) {
        const typed = readEmail(spelling);
        const asked = typed === null ? null : typedMailbox(typed);

        if (asked === null) {
          seen.push({ spelling, mailed: null, stored: null });
          continue;
        }

        const who = await f.staff();
        const issued = await f.issueAddressChange(who, asked);
        expect(issued.answer, spelling).toMatchObject({ issued: true });

        const stored = (
          await f.admin.query<{ new_email_normalized: string }>(
            "SELECT new_email_normalized FROM private.login_address_changes WHERE user_id = $1",
            [who.user],
          )
        ).rows[0]?.new_email_normalized;

        const p = provider();
        wiring.send = p.send;

        const outcome = await deliverAuthMail(
          {
            tenantId: f.tenantA,
            purpose: "auth_address_change_new",
            requestId: randomUUID(),
            recipient: { kind: "typed", id: who.user, email: asked },
          },
          addressChangeNewMail("Org New", LINK),
          { selector: issued.fresh.selector },
        );

        expect(outcome.status, spelling).toBe("sent");
        seen.push({
          spelling,
          mailed: readText(readRow(p.calls[0]?.options.to).email),
          stored: stored ?? null,
        });
      }

      for (const row of seen) {
        expect(row.mailed, row.spelling).toBe(row.stored);
      }

      expect(seen.map((row) => row.mailed)).toEqual([
        null,
        null,
        `mixed-${tag}@example.test`,
        `spaced-${tag}@example.test`,
      ]);
    });
  },
);
