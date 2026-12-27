import { randomBytes, randomUUID } from "node:crypto";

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
  accepted,
  serviceClient,
} from "./wp8b-3-p3-harness";
import { readRow, readText } from "./postgres-result";
import { protectedLinkFixtures } from "../issue-2671/protected-links-fixtures";
import { addressChangeNewMail } from "../../../../packages/api/src/auth/auth-mail";
import { readEmail } from "../../../../packages/api/src/auth/sign-in-answers";
import { typedMailbox } from "../../../../packages/api/src/email/address";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import { deliverAuthMail } from "../../../../packages/api/src/identity/auth-mail-store";

vi.hoisted(() => {
  if (process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL) {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "address-change-test-client");
    vi.stubEnv("RESEND_BASE_URL", "https://api.resend.com");
  }
});

const recipients: string[] = [];
const transportFailures: unknown[] = [];

async function addressChangeRequest(
  input: RequestInfo | URL,
  init?: RequestInit,
) {
  try {
    const { origin, pathname, searchParams } = new URL(
      input instanceof Request ? input.url : input,
    );

    const headers = new Headers(init?.headers);

    if (
      origin === "https://api.resend.com" &&
      pathname === "/emails" &&
      init?.method === "POST" &&
      searchParams.size === 0 &&
      headers.get("authorization") === "Bearer fixture-not-a-key"
    ) {
      const { to } = readRow(await new Response(init.body).json());

      if (!Array.isArray(to) || to.length !== 1) {
        throw new Error("Expected one address-change recipient");
      }

      recipients.push(readText(to[0]));

      return Response.json({ id: accepted().messageId });
    }

    if (
      origin !== "https://example.supabase.co" ||
      headers.get("apikey") !== "address-change-test-client"
    ) {
      throw new Error("Unexpected address-change client");
    }

    const client = serviceClient(ADMIN_URL);

    if (
      pathname === "/rest/v1/email_suppressions" &&
      init?.method === "GET" &&
      searchParams.size === 4
    ) {
      const tenant = readText(searchParams.get("tenant_id"));
      const email = readText(searchParams.get("email"));
      const limit = readText(searchParams.get("limit"));

      if (
        !tenant.startsWith("eq.") ||
        !email.startsWith("eq.") ||
        !/^\d+$/.test(limit)
      ) {
        throw new Error("Expected scoped suppressions");
      }

      const { data, error } = await client
        .from("email_suppressions")
        .select(readText(searchParams.get("select")))
        .eq("tenant_id", tenant.slice(3))
        .eq("email", email.slice(3))
        .limit(Number.parseInt(limit, 10));

      return error === null
        ? Response.json(data)
        : Response.json(error, { status: 400 });
    }

    const name = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(pathname)?.[1];

    if (
      init?.method !== "POST" ||
      searchParams.size !== 0 ||
      !name ||
      ![
        "mail_link_source_id",
        "mail_read_tenant_sender",
        "mail_suppression_key",
        "mail_delivery_open_anchored",
        "mail_delivery_claim_anchored",
        "mail_delivery_settle_anchored",
        "mail_delivery_repair_anchored",
        "record_mail_suppression_audit",
      ].includes(name)
    ) {
      throw new Error(`Unexpected RPC request ${pathname}`);
    }

    const params = readRow(await new Response(init.body).json());
    const { data, error } = await client.rpc(name, params);

    if (error) {
      return Response.json(error, { status: 400 });
    }

    return Response.json(data);
  } catch (error) {
    transportFailures.push(error);
    throw error;
  }
}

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
      vi.stubGlobal("fetch", addressChangeRequest);
      vi.stubEnv(
        "RESEND_ENCRYPTION_KEY",
        randomBytes(32).toString("base64url"),
      );
      await f.setup();
      await f.admin.query(
        `INSERT INTO public.tenant_email_settings
           (tenant_id, is_connected, domain_authenticated, default_from_email, default_from_name, resend_api_key_encrypted)
         VALUES ($1, true, true, 'accounts@example.test', 'Org New', $2)`,
        [f.tenantA, encryptResendApiKey("fixture-not-a-key")],
      );
    });

    afterEach(() => {
      if (transportFailures.length > 0) {
        throw new AggregateError(
          transportFailures.splice(0),
          "Unexpected address-change requests",
        );
      }
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();

      try {
        await f.admin.query(
          "DELETE FROM public.communication_events WHERE tenant_id = $1",
          [f.tenantA],
        );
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

        const storedRow: unknown = (
          await f.admin.query(
            "SELECT new_email_normalized FROM private.login_address_changes WHERE user_id = $1",
            [who.user],
          )
        ).rows[0];

        const stored = readText(readRow(storedRow).new_email_normalized);

        recipients.length = 0;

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
        expect(recipients, spelling).toHaveLength(1);
        seen.push({
          spelling,
          mailed: readText(recipients[0]),
          stored,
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
