import { randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import { deliverTestSend } from "../../../../packages/api/src/email/test-send-mail";
import {
  storedMailLink,
  storedMailInvitation,
  storedMailChange,
} from "./wp8b-3-auth-mail-sources";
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
  receiptClient,
  registerMailGuard,
  guardMailFetch,
  authMailResponse,
  mailRequest,
  MAIL_PART_WAIT_MS,
  accepted,
  holdMailPart,
  mailDeps,
  mailSide,
  noAnswer,
  provider,
  recordsOf,
  refused,
  releaseMailPart,
  removeMailSides,
  serviceClient,
} from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";
import {
  accountClaimMail,
  addressChangeCurrentMail,
  addressChangeNewMail,
  addressChangedMail,
  invitationMail,
  recoveryMail,
} from "../../../../packages/api/src/auth/auth-mail";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import {
  deliverMail,
  mailClient,
} from "../../../../packages/api/src/email/gateway";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import {
  authMailConsent,
  deliverAuthMail,
  refuseAuthMail,
} from "../../../../packages/api/src/identity/auth-mail-store";
import type {
  AuthMailAnchor,
  AuthMailPurpose,
  AuthMailRequest,
} from "../../../../packages/api/src/identity/auth-mail-store";

import type { EmailSendResult } from "@asym/email/types";
import { readRow, readRowId, readRows } from "./postgres-result";

type IssuerFixture = AuthMailRequest & { anchor: AuthMailAnchor };

function deliverIssuedMail(
  { anchor, ...request }: IssuerFixture,
  mail: Parameters<typeof deliverAuthMail>[1],
) {
  return deliverAuthMail(request, mail, anchor);
}

function refuseIssuedMail({ anchor, ...request }: IssuerFixture) {
  return refuseAuthMail(request, anchor);
}

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "auth-mail-service");
  vi.stubEnv("RESEND_BASE_URL", "https://api.resend.com");
});

type Read = { table: string; select: string; filters: unknown[][] };

const ALLOWED_FUNCTIONS = [
  "mail_suppression_key",
  "normalize_email",
  "login_ids_at_address",
  "mail_link_source_id",
  "mail_delivery_open_anchored",
  "mail_delivery_claim_anchored",
  "mail_delivery_settle_anchored",
  "mail_read_tenant_sender",
];

const LINK = "https://staff.example.test/auth/link/selector#v1.verifier";

const SELF_SERVICE: AuthMailPurpose[] = [
  "auth_recovery",
  "auth_registration",
  "auth_address_change_current",
  "auth_address_change_new",
  "auth_address_changed",
  "auth_account_claim",
  "auth_monthly_gift_proof",
  "auth_account_address",
  "auth_account_closure",
];

function recording() {
  const functions: string[] = [];
  const calls: Parameters<ReturnType<typeof serviceClient>["rpc"]>[] = [];
  const reads: Read[] = [];
  const writes: string[] = [];
  const log = { functions, calls, reads, writes };

  const observe = async (request: Request) => {
    const { pathname, searchParams } = new URL(request.url);
    const name = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(pathname)?.[1];

    if (name) {
      functions.push(name);
      calls.push([name, readRow(await request.clone().json())]);

      return;
    }

    const table = pathname.slice("/rest/v1/".length);

    if (request.method !== "GET") {
      writes.push(`${request.method} ${table}`);

      return;
    }

    const read: Read = {
      table,
      select: searchParams.get("select") ?? "",
      filters: [],
    };

    for (const [field, value] of searchParams) {
      const [op, ...parts] = value.split(".");

      if (op && ["eq", "neq", "ilike", "in", "is"].includes(op)) {
        read.filters.push([op, field, parts.join(".")]);
      }
    }

    reads.push(read);
  };

  return { log, observe };
}

registerMailGuard();

afterAll(() => {
  vi.unstubAllEnvs();
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b 3 P3b-2a: auth mail goes through the mail gateway, with one delivery record and no address (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const sides: MailSide[] = [];
    const users: string[] = [];

    const side = async (label: string) => {
      const made = await mailSide(db, label);
      sides.push(made);
      await db.query(
        `INSERT INTO public.tenant_email_settings
           (tenant_id, is_connected, domain_authenticated, default_from_email, default_from_name, resend_api_key_encrypted)
         VALUES ($1, true, true, 'accounts@example.test', $2, $3)`,
        [made.tenant, `Org ${label}`, encryptResendApiKey("fixture-not-a-key")],
      );

      return made;
    };

    const login = async (email: string) => {
      const user = randomUUID();
      users.push(user);
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, email],
      );
      await db.query(
        "INSERT INTO public.profiles (id, email) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
        [user, email],
      );

      return user;
    };

    let recorderForRequests: ReturnType<typeof recording> | undefined;
    let send: ReturnType<typeof provider>["send"] | undefined;

    const useProvider = (
      steps: Parameters<typeof provider>[0] = [accepted()],
    ) => {
      const p = provider(steps);

      send = (apiKey, options) => {
        if (!steps.length) {
          throw new Error("Unplanned auth mail submission");
        }

        return p.send(apiKey, options);
      };

      return p;
    };

    const inviterLogin = () => login(`staff-${randomUUID()}@example.test`);

    const ask = async (
      s: MailSide,
      purpose: "auth_recovery" | "auth_invitation" | "auth_account_claim",
      recipient: Exclude<AuthMailRequest["recipient"], { kind: "link" }>,
    ) => {
      const source =
        purpose === "auth_invitation"
          ? await storedMailInvitation(
              db,
              s.tenant,
              recipient.id,
              recipient.email,
            )
          : await storedMailLink(
              db,
              s.tenant,
              recipient.id,
              recipient.email,
              purpose === "auth_account_claim" ? "account_claim" : "recovery",
            );

      return {
        tenantId: s.tenant,
        purpose,
        requestId: randomUUID(),
        recipient,
        anchor: { selector: source.selector },
        storedSourceId: source.id,
      };
    };

    const appliedChange = async (s: MailSide, user: string) =>
      (
        await storedMailChange(
          db,
          s.tenant,
          user,
          s.email,
          `new-${randomUUID()}@example.test`,
        )
      ).id;

    const suppress = (s: MailSide, email: string, type: string) =>
      db.query(
        "INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source) VALUES ($1, $2, $3, 'resend')",
        [s.tenant, email, type],
      );

    const auditsOf = async (tenant: string) =>
      readRows(
        (
          await db.query(
            "SELECT action, details FROM public.audit_logs WHERE tenant_id = $1",
            [tenant],
          )
        ).rows,
      );

    beforeAll(async () => {
      const client = serviceClient(ADMIN_URL);
      vi.stubGlobal(
        "fetch",
        guardMailFetch(async (input, init) => {
          const request = new Request(input, init);

          if (new URL(request.url).origin === "https://api.resend.com") {
            return await authMailResponse(request, send);
          }

          if (
            request.headers.get("apikey") !== "auth-mail-service" ||
            request.headers.get("authorization") !== "Bearer auth-mail-service"
          ) {
            throw new Error("Unexpected auth mail client");
          }

          await recorderForRequests?.observe(request);

          return await mailRequest(client, "authMail", request);
        }),
      );
      vi.stubEnv(
        "RESEND_ENCRYPTION_KEY",
        randomBytes(32).toString("base64url"),
      );
      await db.connect();
      await holdMailPart(db);
    }, MAIL_PART_WAIT_MS);

    afterEach(() => {
      send = undefined;
    });

    afterAll(async () => {
      try {
        if (sides.length > 0) {
          await db.query(
            "DELETE FROM public.tenant_email_settings WHERE tenant_id = ANY($1::uuid[])",
            [sides.map((s) => s.tenant)],
          );
          const tenants = sides.map((s) => s.tenant);
          await db.query(
            "DELETE FROM private.login_address_changes WHERE tenant_id=ANY($1::uuid[])",
            [tenants],
          );
          await db.query(
            "DELETE FROM public.protected_action_links WHERE tenant_id=ANY($1::uuid[])",
            [tenants],
          );
          await db.query(
            "DELETE FROM public.membership_invitations WHERE tenant_id=ANY($1::uuid[])",
            [tenants],
          );
          await db.query(
            "DELETE FROM authz.memberships WHERE tenant_id=ANY($1::uuid[])",
            [tenants],
          );
          await removeMailSides(db, sides);
        }

        if (users.length > 0) {
          await db.query(
            "DELETE FROM public.profiles WHERE id = ANY($1::uuid[])",
            [users],
          );
          await db.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
            users,
          ]);
        }
      } finally {
        try {
          await releaseMailPart(db);
        } finally {
          await db.end();
        }
      }
    });

    const chosenEmail = "chosen-recipient@example.test";

    const submitTest = (
      client: ReturnType<typeof serviceClient>,
      tenantId: string,
      askerId: string,
      settingsId?: string | null,
    ) =>
      deliverTestSend({
        supabaseAdmin: receiptClient(client, "testSend"),
        tenantId,
        askerId,
        toEmail: chosenEmail,
        settingsId,
        sender: {
          apiKey: "fixture-not-a-key",
          fromName: "Mail test",
          fromEmail: "accounts@example.test",
          replyToEmail: null,
        },
        keyPrefix: `test-send/${tenantId}`,
        metadata: { source: "test" },
        content: { subject: "Test", html: "Test", text: "Test" },
      });

    it("prepares setting and template tests only for the asker's own organization before the provider call", async () => {
      const own = await side("TestSender");
      const other = await side("OtherTestSender");
      const user = await login(own.email);

      const memberships = await db.query(
        "INSERT INTO authz.memberships(user_id,tenant_id,role,staff_role,is_tenant_admin) SELECT $1,org,'staff','finance',true FROM unnest($2::uuid[]) org RETURNING id,tenant_id",
        [user, [own.tenant, other.tenant]],
      );

      const ownMembership = readRowId(
        readRows(memberships.rows).find((r) => r.tenant_id === own.tenant),
      );

      const setting = readRowId(
        (
          await db.query(
            "SELECT id FROM public.tenant_email_settings WHERE tenant_id=$1",
            [other.tenant],
          )
        ).rows[0],
      );

      const recorder = useProvider([accepted(), accepted()]);
      const client = serviceClient(ADMIN_URL);

      const submit = (settingsId?: string | null) =>
        submitTest(client, own.tenant, user, settingsId);

      for (const badId of [setting, randomUUID()]) {
        const response = await submit(badId);
        expect(response.status).toBe(503);
        await expect(response.json()).resolves.not.toHaveProperty(
          "correlationId",
        );
      }

      expect(recorder.calls).toHaveLength(0);
      await expect(recordsOf(db, own.tenant)).resolves.toEqual([]);
      await expect(recordsOf(db, other.tenant)).resolves.toEqual([]);

      const requests = () =>
        db.query(
          "SELECT id,membership_id FROM private.mail_test_requests WHERE tenant_id=$1",
          [own.tenant],
        );

      expect((await requests()).rows).toEqual([]);
      const template = await submit();
      const templateResult: unknown = await template.json();
      expect(templateResult).toMatchObject({ success: true });
      expect(templateResult).toHaveProperty("messageId", expect.any(String));
      expect(
        (
          await db.query(
            "DELETE FROM public.tenant_email_settings WHERE tenant_id=$1 RETURNING id",
            [own.tenant],
          )
        ).rowCount,
      ).toBe(1);
      const before = (await requests()).rows;
      expect(before).toHaveLength(1);
      expect(recorder.calls).toHaveLength(1);
      const missingConnection = await submit();
      expect(missingConnection.status).toBe(503);
      const missingAnswer: unknown = await missingConnection.json();
      expect(missingAnswer).toMatchObject({
        success: false,
        code: "delivery_records_unavailable",
      });
      expect(missingAnswer).not.toHaveProperty("correlationId");
      expect((await requests()).rows).toEqual(before);
      expect(recorder.calls).toHaveLength(1);
      const session = await submit(null);
      const sessionResult: unknown = await session.json();
      expect(sessionResult).toMatchObject({ success: true });
      expect(sessionResult).toHaveProperty("messageId", expect.any(String));
      const stored = (await requests()).rows;
      expect(stored).toHaveLength(2);
      const records = await recordsOf(db, own.tenant);

      for (const r of records) {
        expect(stored).toContainEqual({
          id: r.source_id,
          membership_id: ownMembership,
        });
      }

      expect(
        records
          .map((r) => r.idempotency_key)
          .sort((left, right) => {
            const a = String(left);
            const b = String(right);

            if (a === b) {
              return 0;
            }

            return a < b ? -1 : 1;
          }),
      ).toEqual(recorder.calls.map((c) => c.options.idempotencyKey).sort());
      expect(recorder.calls.map((c) => c.options.to)).toEqual([
        { email: chosenEmail },
        { email: chosenEmail },
      ]);
      await expect(recordsOf(db, other.tenant)).resolves.toEqual([]);
    });

    it("refuses a non-admin staff member and a revoked administrator before preparing a test email", async () => {
      const own = await side("DeniedTest");
      const recorder = useProvider([]);
      const client = serviceClient(ADMIN_URL);
      const rpc = vi.spyOn(client, "rpc");

      for (const [label, admin, active] of [
        ["staff", false, true],
        ["revoked", true, false],
      ] as const) {
        const asker = await login(`${label}-${own.email}`);

        const inserted = await db.query(
          "INSERT INTO authz.memberships(user_id,tenant_id,role,staff_role,is_tenant_admin,is_active,revoked_at) VALUES($1,$2,'staff','finance',$3,$4,CASE WHEN $4 THEN NULL ELSE now() END) RETURNING id",
          [asker, own.tenant, admin, active],
        );

        expect(inserted.rowCount).toBe(1);
        rpc.mockClear();
        const response = await submitTest(client, own.tenant, asker, null);
        expect(response.status, label).toBe(503);
        const body: unknown = await response.json();
        expect(body).toMatchObject({
          success: false,
          code: "delivery_records_unavailable",
        });
        expect(body).not.toHaveProperty("correlationId");
        expect(rpc).toHaveBeenCalledWith(
          "tenant_member_profiles",
          expect.objectContaining({
            p_tenant_id: own.tenant,
            p_profile_ids: [asker],
            p_role: "staff",
            p_tenant_admin: true,
            p_include_revoked: false,
          }),
        );
        expect(rpc).not.toHaveBeenCalledWith(
          "mail_prepare_test_request",
          expect.anything(),
        );
        expect(
          (
            await db.query(
              "SELECT id FROM private.mail_test_requests WHERE tenant_id=$1",
              [own.tenant],
            )
          ).rows,
        ).toEqual([]);
        await expect(recordsOf(db, own.tenant)).resolves.toEqual([]);
        expect(recorder.calls).toHaveLength(0);
      }
    });

    it("a complete sign-in link from the other organization answers like a missing link on both send and refusal", async () => {
      const own = await side("LinkOwner");
      const other = await side("LinkCaller");

      const user = await login(own.email);
      await db.query(
        "INSERT INTO authz.memberships(user_id,tenant_id,role) SELECT $1,org,'donor' FROM unnest($2::uuid[]) org",
        [user, [own.tenant, other.tenant]],
      );

      const source = await storedMailLink(
        db,
        own.tenant,
        user,
        own.email,
        "recovery",
      );

      const requests = [source.selector, "unissued-selector"].map(
        (selector) => ({
          tenantId: other.tenant,
          purpose: "auth_recovery" as const,
          requestId: randomUUID(),
          recipient: { kind: "login" as const, id: user, email: own.email },
          anchor: { selector },
        }),
      );

      const recorder = useProvider([]);

      for (const request of requests) {
        await expect(refuseIssuedMail(request)).resolves.toBeNull();
      }

      for (const request of requests) {
        await expect(
          deliverIssuedMail(request, recoveryMail("Org", LINK)),
        ).rejects.toMatchObject({
          code: "42501",
          message: "mail_anchor_not_found",
        });
      }

      await suppress(other, own.email, "bounce");

      for (const request of requests) {
        await expect(refuseIssuedMail(request)).rejects.toMatchObject({
          code: "42501",
          message: "mail_anchor_not_found",
        });
      }

      expect(recorder.calls).toEqual([]);
      await expect(recordsOf(db, own.tenant)).resolves.toEqual([]);
      await expect(recordsOf(db, other.tenant)).resolves.toEqual([]);
    });

    it("a recovery link makes one auth_recovery record naming the login, holding no address, and one call under the record's key", async () => {
      const s = await side("Recovery");
      const user = await login(s.email);
      const p = useProvider();

      const request = await ask(s, "auth_recovery", {
        kind: "login",
        id: user,
        email: s.email,
      });

      const outcome = await deliverIssuedMail(
        request,
        recoveryMail("Org Recovery", LINK),
      );

      expect(outcome).toMatchObject({ status: "sent", called: true });
      const records = await recordsOf(db, s.tenant);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        purpose: "auth_recovery",
        source_kind: "auth_request",
        source_id: request.storedSourceId,
        recipient_kind: "login",
        recipient_id: user,
        staged_gift_id: null,
        status: "sent",
        idempotency_key: `auth/${s.tenant}/${request.requestId}/auth_recovery`,
      });
      expect(JSON.stringify(records)).not.toContain(s.email);
      expect(JSON.stringify(records)).not.toContain("selector");
      expect(p.calls).toHaveLength(1);
      expect(readRow(p.calls[0]).options).toMatchObject({
        to: { email: s.email },
        idempotencyKey: readRow(records[0]).idempotency_key,
        tags: [{ name: "asym_record", value: "1" }],
      });
    });

    it("AL-2678 WP5 claim B: an account claim's link makes one auth_account_claim record naming the login, from one auth request, holding no address, and one call under the record's key", async () => {
      const s = await side("AccountClaim");
      const user = await login(s.email);
      const p = useProvider();

      const request = await ask(s, "auth_account_claim", {
        kind: "login",
        id: user,
        email: s.email,
      });

      const outcome = await deliverIssuedMail(
        request,
        accountClaimMail("Org Account Claim", LINK),
      );

      expect(outcome).toMatchObject({ status: "sent", called: true });
      const records = await recordsOf(db, s.tenant);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        purpose: "auth_account_claim",
        source_kind: "auth_request",
        source_id: request.storedSourceId,
        recipient_kind: "login",
        recipient_id: user,
        staged_gift_id: null,
        status: "sent",
        idempotency_key: `auth/${s.tenant}/${request.requestId}/auth_account_claim`,
      });
      expect(JSON.stringify(records)).not.toContain(s.email);
      expect(p.calls).toHaveLength(1);
    });

    it.each(["bounce", "spam", "manual"])(
      "a %s suppression refuses the mail a person asks for, before any link, and leaves no record, audit row or address",
      async (type) => {
        const s = await side(`Hard${type}`);
        await suppress(s, s.email.toUpperCase(), type);
        const p = useProvider();

        for (const purpose of SELF_SERVICE) {
          await expect(
            authMailConsent({
              tenantId: s.tenant,
              purpose,
              email: ` ${s.email} `,
            }),
          ).resolves.toMatchObject({
            allowed: false,
            reason: "suppressed",
            suppression_type: type,
          });
        }

        expect(p.calls).toHaveLength(0);
        await expect(recordsOf(db, s.tenant)).resolves.toEqual([]);
        expect(JSON.stringify(await auditsOf(s.tenant))).not.toContain(s.email);
      },
    );

    it("a donor's request for no contact does not refuse the mail a person asks for", async () => {
      const s = await side("NoContactSelf");
      await db.query(
        "UPDATE public.donors SET do_not_contact = true, do_not_email = true WHERE id = $1",
        [s.donor],
      );
      const user = await login(s.email);
      const p = useProvider();

      for (const purpose of SELF_SERVICE) {
        await expect(
          authMailConsent({
            tenantId: s.tenant,
            purpose,
            email: s.email,
          }),
        ).resolves.toMatchObject({ allowed: true });
      }

      const outcome = await deliverIssuedMail(
        await ask(s, "auth_recovery", {
          kind: "login",
          id: user,
          email: s.email,
        }),
        recoveryMail("Org", LINK),
      );

      expect(outcome.status).toBe("sent");
      expect(p.calls).toHaveLength(1);
    });

    it.each([
      ["do_not_contact", "a donor at the address asked for no contact"],
      ["suppressed", "the address bounced"],
    ])(
      "an invitation is refused with reason %s when %s: a suppressed record names the inviting staff member, no address and no call; once the flag is lifted, a new invitation is mailed",
      async (reason) => {
        const s = await side(`Invite${reason}`);

        await (reason === "do_not_contact"
          ? db.query(
              "UPDATE public.donors SET do_not_contact = true WHERE id = $1",
              [s.donor],
            )
          : suppress(s, s.email, "bounce"));

        const inviter = await inviterLogin();
        const p = useProvider();

        const first = await ask(s, "auth_invitation", {
          kind: "typed",
          id: inviter,
          email: s.email,
        });

        const refusal = await refuseIssuedMail(first);
        expect(refusal).toMatchObject({
          status: "suppressed",
          called: false,
          created: true,
          errorCode: reason,
        });
        expect(refusal?.consent.reason).toBe(reason);
        const [record] = await recordsOf(db, s.tenant);
        expect(record).toMatchObject({
          purpose: "auth_invitation",
          source_kind: "auth_request",
          source_id: first.storedSourceId,
          recipient_kind: "typed",
          recipient_id: inviter,
          status: "suppressed",
          error_code: reason,
        });
        expect(JSON.stringify(await recordsOf(db, s.tenant))).not.toContain(
          s.email,
        );
        expect(p.calls).toHaveLength(0);

        await (reason === "do_not_contact"
          ? db.query(
              "UPDATE public.donors SET do_not_contact = false WHERE id = $1",
              [s.donor],
            )
          : db.query(
              "DELETE FROM public.email_suppressions WHERE tenant_id = $1",
              [s.tenant],
            ));

        const again = await ask(s, "auth_invitation", {
          kind: "typed",
          id: inviter,
          email: s.email,
        });

        await expect(refuseIssuedMail(again)).resolves.toBeNull();

        const sent = await deliverIssuedMail(
          again,
          invitationMail("Org", LINK, "staff"),
        );

        expect(sent).toMatchObject({ status: "sent", called: true });
        expect(p.calls).toHaveLength(1);
        await expect(recordsOf(db, s.tenant)).resolves.toHaveLength(2);
      },
    );

    it("an invitation to a login whose only donor is in another organization is not refused, and its consent is that of an address with no donor", async () => {
      const here = await side("InviteHere");
      const elsewhere = await side("InviteElsewhere");
      const address = `p3b2a-${randomUUID().slice(0, 8)}@example.test`;
      const user = await login(address);
      const party = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Elsewhere')",
        [party, elsewhere.tenant],
      );

      const donor = readRowId(
        (
          await db.query(
            `INSERT INTO public.donors (tenant_id, party_id, name, email, profile_id, do_not_contact)
           VALUES ($1, $2, 'Elsewhere', $3, $4, true) RETURNING id`,
            [elsewhere.tenant, party, address, user],
          )
        ).rows[0],
      );

      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         SELECT d.tenant_id, $2, d.party_id, 'account_claim'
           FROM public.donors AS d WHERE d.id = $1`,
        [donor, user],
      );
      useProvider([]);

      const request = await ask(here, "auth_invitation", {
        kind: "typed",
        id: await inviterLogin(),
        email: address,
      });

      await expect(refuseIssuedMail(request)).resolves.toBeNull();

      const withLogin = await authMailConsent({
        tenantId: here.tenant,
        purpose: "auth_invitation",
        email: address,
      });

      const noDonor = await authMailConsent({
        tenantId: here.tenant,
        purpose: "auth_invitation",
        email: `p3b2a-none-${randomUUID().slice(0, 8)}@example.test`,
      });

      expect(withLogin).toEqual(noDonor);
      expect(JSON.stringify(withLogin)).not.toContain(user);
      await expect(recordsOf(db, here.tenant)).resolves.toEqual([]);
    });

    it("fix 1: a recipient that is not one bare mailbox never reaches the provider, typed or login, sign-in or gift, and nothing stored keeps any part of it", async () => {
      const s = await side("Bare");
      const user = await login(s.email);
      const p = useProvider([]);

      const odd = [
        "x<oddone@example.com>",
        "oddtwo@example.com>",
        "odd,three@example.com",
        "odd;four@example.com",
        '"oddfive"@example.com',
        "odd six@example.com",
        "oddseven\u0007@example.com",
        "odd@eight@example.com",
      ];

      for (const email of odd) {
        for (const [purpose, kind] of [
          ["auth_invitation", "typed"],
          ["auth_address_change_new", "typed"],
          ["auth_recovery", "login"],
        ] as const) {
          const request: IssuerFixture = {
            tenantId: s.tenant,
            purpose,
            requestId: randomUUID(),
            recipient: { kind, id: user, email },
            anchor: { selector: "unused" },
          };

          await expect(refuseIssuedMail(request), email).resolves.toMatchObject(
            {
              status: "not_sent",
              called: false,
              recordId: "",
            },
          );
          await expect(
            deliverIssuedMail(request, recoveryMail("Org Bare", LINK)),
            email,
          ).resolves.toMatchObject({
            status: "not_sent",
            called: false,
            recordId: "",
          });
        }

        const gift = await deliverMail(
          mailClient(serviceClient(ADMIN_URL)),
          {
            tenantId: s.tenant,
            purpose: "receipt",
            source: { kind: "staged_gift", id: s.gift },
            stagedGiftId: s.gift,
            recipient: {
              kind: "donor",
              id: s.donor,
              email,
              name: null,
              donorId: s.donor,
            },
            submissionKey: `receipt/${s.tenant}/${s.gift}/${randomUUID()}`,
            followUp: false,
            metadata: { source: "p3b2a_fix" },
            content: () => ({
              subject: "Receipt",
              html: "<p>R</p>",
              text: "R",
            }),
          },
          mailDeps(ADMIN_URL, p.send),
        );

        expect(gift, email).toMatchObject({
          status: "not_sent",
          called: false,
          recordId: "",
        });
      }

      expect(p.calls).toHaveLength(0);

      const stored = JSON.stringify([
        await recordsOf(db, s.tenant),
        await auditsOf(s.tenant),
      ]);

      expect(stored).not.toMatch(/odd/);
    });

    it("a change of e-mail makes two records, the current address naming the login and the new address typed; a suppressed new address leaves its refusal and mails only the current one", async () => {
      const s = await side("Change");
      const user = await login(s.email);
      const fresh = `p3b2a-new-${randomUUID().slice(0, 8)}@example.test`;
      await suppress(s, fresh, "spam");
      const p = useProvider();
      const requestId = randomUUID();

      const membership = readRowId(
        (
          await db.query(
            "INSERT INTO authz.memberships(user_id,tenant_id,role) VALUES($1,$2,'donor') RETURNING id",
            [user, s.tenant],
          )
        ).rows[0],
      );

      const source = await storedMailChange(db, s.tenant, user, s.email, fresh);

      const current: IssuerFixture = {
        tenantId: s.tenant,
        purpose: "auth_address_change_current",
        anchor: { membershipId: membership },
        requestId,
        recipient: { kind: "login", id: user, email: s.email },
      };

      const next: IssuerFixture = {
        tenantId: s.tenant,
        purpose: "auth_address_change_new",
        anchor: { membershipId: membership },
        requestId,
        recipient: { kind: "typed", id: user, email: fresh },
      };

      await expect(refuseIssuedMail(current)).resolves.toBeNull();
      await expect(refuseIssuedMail(next)).resolves.toMatchObject({
        status: "suppressed",
        errorCode: "suppressed",
      });
      await expect(
        deliverIssuedMail(
          { ...current, anchor: { selector: source.current.selector } },
          addressChangeCurrentMail("Org", LINK),
        ),
      ).resolves.toMatchObject({ status: "sent" });
      await expect(
        deliverIssuedMail(next, addressChangeNewMail("Org", LINK)),
      ).resolves.toMatchObject({ status: "suppressed", called: false });
      const records = await recordsOf(db, s.tenant);
      expect(
        records.map((r) => [r.purpose, r.recipient_kind, r.status]),
      ).toEqual(
        expect.arrayContaining([
          ["auth_address_change_current", "login", "sent"],
          ["auth_address_change_new", "typed", "suppressed"],
        ]),
      );
      expect(records).toHaveLength(2);
      expect(JSON.stringify(records)).not.toContain(fresh);
      expect(JSON.stringify(records)).not.toContain(s.email);
      expect(p.calls.map((c) => c.options.to)).toEqual([{ email: s.email }]);
    });

    it("a repeated confirmation reaches the notice's one record: one call, and the second answer is the first record's", async () => {
      const s = await side("Notice");
      const user = await login(s.email);
      const p = useProvider();
      const changeId = await appliedChange(s, user);

      const notice = (): AuthMailRequest<"auth_address_changed"> => ({
        tenantId: s.tenant,
        purpose: "auth_address_changed",
        requestId: changeId,
        recipient: { kind: "login", id: user, email: s.email },
      });

      const first = await deliverAuthMail(notice(), addressChangedMail("Org"));
      const second = await deliverAuthMail(notice(), addressChangedMail("Org"));
      expect(first).toMatchObject({ status: "sent", created: true });
      expect(second).toMatchObject({
        status: "sent",
        created: false,
        called: false,
        recordId: first.recordId,
      });
      expect(p.calls).toHaveLength(1);
      const records = await recordsOf(db, s.tenant);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        source_kind: "address_change",
        source_id: changeId,
      });
    });

    it("fix 8: a notice whose attempt failed is tried once more when the change is confirmed again; a sent notice is answered as it is, and a submitting one gets no call while its claim is under ten minutes old", async () => {
      const s = await side("NoticeAgain");
      const user = await login(s.email);

      const notice = (
        changeId: string,
      ): AuthMailRequest<"auth_address_changed"> => ({
        tenantId: s.tenant,
        purpose: "auth_address_changed",
        requestId: changeId,
        recipient: { kind: "login", id: user, email: s.email },
      });

      const failedOnce = await appliedChange(s, user);
      const unanswered = await appliedChange(s, user);
      const p = useProvider([refused(422), accepted(), noAnswer()]);

      const press = (changeId: string) =>
        deliverAuthMail(notice(changeId), addressChangedMail("Org"));

      const first = await press(failedOnce);
      expect(first).toMatchObject({ status: "failed", called: true });
      const again = await press(failedOnce);
      expect(again).toMatchObject({
        status: "sent",
        created: true,
        called: true,
      });
      expect(again.recordId).not.toBe(first.recordId);
      await expect(press(failedOnce)).resolves.toMatchObject({
        status: "sent",
        called: false,
        recordId: again.recordId,
      });

      await expect(press(unanswered)).resolves.toMatchObject({
        status: "submitting",
        called: true,
      });
      await expect(press(unanswered)).resolves.toMatchObject({
        status: "submitting",
        called: false,
      });

      expect(p.calls).toHaveLength(3);
      const records = await recordsOf(db, s.tenant);
      const ofFailed = records.filter((r) => r.source_id === failedOnce);
      expect(ofFailed.map((r) => r.status)).toEqual(["failed", "sent"]);
      expect(readRow(ofFailed[1]).resend_of).toBe(readRow(ofFailed[0]).id);
      expect(
        records.filter((r) => r.source_id === unanswered).map((r) => r.status),
      ).toEqual(["submitting"]);
    });

    it("PR 2993 review (pin, the ruled behaviour): a notice still submitting gets no call when the change is confirmed again within ten minutes of its claim, and after them exactly one more, under the same key and with the same request, after which its one record ends as the provider answers", async () => {
      const s = await side("NoticeRepeat");
      const user = await login(s.email);
      const changeId = await appliedChange(s, user);
      const p = useProvider([noAnswer(), accepted()]);

      const press = () =>
        deliverAuthMail(
          {
            tenantId: s.tenant,
            purpose: "auth_address_changed",
            requestId: changeId,
            recipient: { kind: "login", id: user, email: s.email },
          },
          addressChangedMail("Org"),
        );

      const first = await press();
      expect(first).toMatchObject({
        status: "submitting",
        created: true,
        called: true,
      });
      await expect(press()).resolves.toMatchObject({
        status: "submitting",
        created: false,
        called: false,
        recordId: first.recordId,
      });
      expect(p.calls).toHaveLength(1);
      const [before] = await recordsOf(db, s.tenant);

      await db.query(
        "UPDATE public.email_send_logs SET claimed_at = pg_catalog.clock_timestamp() - INTERVAL '11 minutes' WHERE id = $1",
        [first.recordId],
      );
      await expect(press()).resolves.toMatchObject({
        status: "sent",
        created: false,
        called: true,
        recordId: first.recordId,
      });
      expect(p.calls).toHaveLength(2);
      const [original, retry] = p.calls;

      if (!original || !retry) {
        throw new TypeError("Expected the original mail call and retry");
      }

      expect(retry.options.idempotencyKey).toBe(
        original.options.idempotencyKey,
      );
      expect(retry.options).toEqual(original.options);
      expect(retry.apiKey).toBe(original.apiKey);

      const after = await recordsOf(db, s.tenant);
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({
        id: first.recordId,
        status: "sent",
        idempotency_key: readRow(before).idempotency_key,
        request_digest: readRow(before).request_digest,
        retry_count: Number(readRow(before).retry_count) + 1,
      });
      await expect(press()).resolves.toMatchObject({
        status: "sent",
        called: false,
      });
      expect(p.calls).toHaveLength(2);
    });

    it("an auth record left unanswered is never taken up by the mail schedule, and expires unknown", async () => {
      const s = await side("NoTakeUp");
      const user = await login(s.email);
      useProvider([noAnswer()]);

      const outcome = await deliverIssuedMail(
        await ask(s, "auth_recovery", {
          kind: "login",
          id: user,
          email: s.email,
        }),
        recoveryMail("Org", LINK),
      );

      expect(outcome).toMatchObject({ called: true, status: "submitting" });
      const [record] = await recordsOf(db, s.tenant);
      await db.query(
        "UPDATE public.email_send_logs SET claimed_at = pg_catalog.clock_timestamp() - INTERVAL '30 minutes' WHERE id = $1",
        [readRow(record).id],
      );
      const part = provider();
      await runMailPart({
        supabaseAdmin: serviceClient(ADMIN_URL),
        deps: mailDeps(ADMIN_URL, part.send),
        limit: 200,
      });
      expect(
        part.calls.filter((c) => c.options.idempotencyKey.includes(s.tenant)),
      ).toHaveLength(0);
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        status: "submitting",
      });
      await db.query(
        "UPDATE public.email_send_logs SET requested_at = pg_catalog.clock_timestamp() - INTERVAL '24 hours' WHERE id = $1",
        [readRow(record).id],
      );
      await runMailPart({
        supabaseAdmin: serviceClient(ADMIN_URL),
        deps: mailDeps(ADMIN_URL, provider().send),
        limit: 200,
      });
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        status: "unknown",
      });
    });

    it.each([
      ["the typed address", (typed: string) => typed],
      ["the address URL-encoded", (typed: string) => encodeURIComponent(typed)],
      [
        "an address with a bracketed domain literal",
        () => "postmaster@[192.0.2.10]",
      ],
      [
        "the new address of a change",
        () => `p3b2a-new.Person+tag@example.test`,
      ],
    ])(
      "a provider error naming %s is stored with no address",
      async (_label, named) => {
        const s = await side("ErrorText");
        const typed = s.email;
        const address = named(typed);

        const answer: EmailSendResult = {
          ...refused(422),
          errors: [
            {
              code: "validation_error",
              message: `Invalid \`to\` field: ${address} cannot receive mail`,
            },
          ],
        };

        useProvider([answer]);

        const outcome = await deliverIssuedMail(
          await ask(s, "auth_invitation", {
            kind: "typed",
            id: await inviterLogin(),
            email: typed,
          }),
          invitationMail("Org", LINK, "missionary"),
        );

        expect(outcome.status).toBe("failed");
        const [record] = await recordsOf(db, s.tenant);
        expect(String(readRow(record).error_message)).toContain("[address]");
        expect(String(readRow(record).error_message)).not.toContain("@");
        expect(String(readRow(record).error_message)).not.toContain("%40");
        expect(JSON.stringify(outcome)).not.toContain(address);
      },
    );

    it("fix 3: a provider error quoting addresses with an apostrophe and a sign-in link is stored with no address, no usable part of one, and neither the link's selector nor its verifier", async () => {
      const s = await side("Apostrophe");
      const selector = `sel${randomUUID().replaceAll("-", "")}`;
      const verifier = `ver${randomUUID().replaceAll("-", "")}`;

      const answer: EmailSendResult = {
        ...refused(422),
        errors: [
          {
            code: "validation_error",
            message: `Refused x'@example.com, 'x@example.com' and o'brien@example.com for https://staff.example.test/auth/link/${selector}#v1.${verifier}`,
          },
        ],
      };

      useProvider([answer]);

      const outcome = await deliverIssuedMail(
        await ask(s, "auth_invitation", {
          kind: "typed",
          id: await inviterLogin(),
          email: s.email,
        }),
        invitationMail("Org", LINK, "missionary"),
      );

      expect(outcome.status).toBe("failed");
      const [record] = await recordsOf(db, s.tenant);
      expect(String(readRow(record).error_message)).toContain("[address]");

      for (const kept of [
        JSON.stringify(await recordsOf(db, s.tenant)),
        JSON.stringify(outcome),
      ]) {
        expect(kept).not.toMatch(/@|example\.com|brien|x'/);
        expect(kept).not.toContain(selector);
        expect(kept).not.toContain(verifier);
      }
    });

    it("a sign-in address changed at the identity provider: the new address finds the login and its donor's refusal, and the old address no longer finds that login, while the profile still holds the old one (D-18, AL-2678 WP5-Expand: the login holds the donor through the account link WP8b's catch-up gave it, never donors.profile_id alone)", async () => {
      const s = await side("Moved");
      const tag = randomUUID().slice(0, 8);
      const before = `p3b2a-before-${tag}@example.test`;
      const after = `p3b2a-after-${tag}@example.test`;
      const user = await login(before);
      await db.query(
        "UPDATE public.donors SET profile_id = $2, do_not_contact = true WHERE id = $1",
        [s.donor, user],
      );
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         SELECT d.tenant_id, $2, d.party_id, 'profile_backfill' FROM public.donors d WHERE d.id = $1`,
        [s.donor, user],
      );
      await db.query("UPDATE auth.users SET email = $2 WHERE id = $1", [
        user,
        after,
      ]);
      expect(
        (
          await db.query("SELECT email FROM public.profiles WHERE id = $1", [
            user,
          ])
        ).rows,
      ).toEqual([{ email: before }]);
      const p = useProvider();

      const consentAt = (email: string) =>
        authMailConsent({
          tenantId: s.tenant,
          purpose: "auth_invitation",
          email,
        });

      const inviter = await inviterLogin();

      const invite = (email: string) =>
        ask(s, "auth_invitation", { kind: "typed", id: inviter, email });

      for (const email of [after, after.toUpperCase()]) {
        await expect(consentAt(email)).resolves.toMatchObject({
          allowed: false,
          reason: "do_not_contact",
          flags: { donor_found: true },
        });
      }

      await expect(
        refuseIssuedMail(await invite(after)),
      ).resolves.toMatchObject({
        status: "suppressed",
        called: false,
        errorCode: "do_not_contact",
      });

      const existingConsent = await consentAt(before);
      const absentConsent = await consentAt(`p3b2a-none-${tag}@example.test`);
      expect(existingConsent).toEqual(absentConsent);
      await expect(refuseIssuedMail(await invite(before))).resolves.toBeNull();
      expect(p.calls).toHaveLength(0);
      expect(JSON.stringify(await recordsOf(db, s.tenant))).not.toContain(user);
    });

    it("the logins at an address come from one owner-run function over the identity provider's records, with an empty search path, answering ids only, that only the service path may execute", async () => {
      const { rows } = await db.query(
        `SELECT p.prosecdef AS definer,
                pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                p.proconfig AS config,
                pg_catalog.pg_get_function_identity_arguments(p.oid) AS arguments,
                pg_catalog.pg_get_function_result(p.oid) AS result,
                ARRAY(SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC'
                                  ELSE pg_catalog.pg_get_userbyid(a.grantee)::TEXT END
                        FROM pg_catalog.aclexplode(p.proacl) AS a
                       WHERE a.privilege_type = 'EXECUTE'
                       ORDER BY 1) AS grantees
           FROM pg_catalog.pg_proc AS p
           JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname = 'login_ids_at_address'`,
      );

      expect(rows).toEqual([
        {
          definer: true,
          owner: "postgres",
          config: ['search_path=""'],
          arguments: "p_email text",
          result: "uuid[]",
          grantees: ["postgres", "service_role"],
        },
      ]);
    });

    it("the store calls only the suppression and identity keys, the logins at the address, the mail hub's sender read and the gateway's open, claim and settle, writes no table, and reads every table and the sender by the server's organization (D-18, AL-2677 WP4b Wave 3: Ruling 3 moves the sender read from a table read of tenant_email_settings to the mail hub's mail_read_tenant_sender, which takes the server's organization)", async () => {
      const s = await side("Bound");
      const user = await login(s.email);
      await db.query("UPDATE public.donors SET profile_id = $2 WHERE id = $1", [
        s.donor,
        user,
      ]);
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         SELECT d.tenant_id, $2, d.party_id, 'account_claim'
           FROM public.donors AS d WHERE d.id = $1`,
        [s.donor, user],
      );
      const recorder = recording();
      recorderForRequests = recorder;

      try {
        const recordedProvider = useProvider([
          accepted(),
          refused(422),
          accepted(),
        ]);

        for (const purpose of [...SELF_SERVICE, "auth_invitation" as const]) {
          await authMailConsent({
            tenantId: s.tenant,
            purpose,
            email: s.email,
          });
        }

        await deliverIssuedMail(
          await ask(s, "auth_recovery", {
            kind: "login",
            id: user,
            email: s.email,
          }),
          recoveryMail("Org", LINK),
        );
        await deliverIssuedMail(
          await ask(s, "auth_invitation", {
            kind: "typed",
            id: await inviterLogin(),
            email: s.email,
          }),
          invitationMail("Org", LINK, "staff"),
        );
        await db.query(
          "UPDATE public.donors SET do_not_contact = true WHERE id = $1",
          [s.donor],
        );

        const refusal = await refuseIssuedMail(
          await ask(s, "auth_invitation", {
            kind: "typed",
            id: await inviterLogin(),
            email: s.email,
          }),
        );

        expect(recordedProvider.calls).toHaveLength(2);
        expect(refusal?.status).toBe("suppressed");
        expect(JSON.stringify(refusal)).not.toContain(user);
      } finally {
        recorderForRequests = undefined;
      }

      const { log } = recorder;
      expect(new Set(log.functions)).toEqual(new Set(ALLOWED_FUNCTIONS));
      expect(log.writes).toEqual([]);

      const senderReads = log.calls.filter(
        ([name]) => name === "mail_read_tenant_sender",
      );

      expect(senderReads.length).toBeGreaterThan(0);
      expect(
        new Set(senderReads.map(([, args]) => JSON.stringify(args))),
      ).toEqual(new Set([JSON.stringify({ p_tenant_id: s.tenant })]));
      const tables = new Set(log.reads.map((read) => read.table));
      expect(tables).toEqual(
        new Set(["email_suppressions", "donors", "account_links"]),
      );

      for (const read of log.reads) {
        expect(read.filters, read.table).toContainEqual([
          "eq",
          "tenant_id",
          s.tenant,
        ]);
      }

      const records = await recordsOf(db, s.tenant);
      expect(JSON.stringify(records)).not.toContain(s.email);
      expect(
        JSON.stringify(records.filter((r) => r.purpose === "auth_invitation")),
      ).not.toContain(user);
    });
  },
);
