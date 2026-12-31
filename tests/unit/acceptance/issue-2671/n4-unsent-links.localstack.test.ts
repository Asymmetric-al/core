import { readColumn, readRowId, readRows } from "../../../fixtures/pg-results";
import { z } from "zod";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";

import type { Database } from "@asym/database/types";
import { createClient as createSupabase } from "@supabase/supabase-js";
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
import { createAuthRequests } from "../../auth/next-auth-request";

import { protectedLinkFixtures } from "./protected-links-fixtures";

import type * as EmailChangeRequest from "../../../../packages/api/src/auth/email-change-request";
import type * as InvitationLink from "../../../../packages/api/src/auth/invitation-link";
import type * as RecoveryRequest from "../../../../packages/api/src/auth/recovery-request";
import type * as RegistrationRequest from "../../../../packages/api/src/auth/registration-request";
import type * as SignInAnswers from "../../../../packages/api/src/auth/sign-in-answers";
import type * as ServerClient from "@asym/database/supabase/server";

const API = process.env.N4_SIGN_IN_IT_URL ?? "";
const ANON = process.env.N4_SIGN_IN_IT_ANON_KEY ?? "";
const SERVICE = process.env.N4_SIGN_IN_IT_SERVICE_KEY ?? "";
const DB_URL = process.env.N4_SIGN_IN_IT_DATABASE_URL ?? "";

const REQUIRED =
  process.env.N4_SIGN_IN_IT_REQUIRED === "1" ||
  process.env.GITHUB_JOB === "local-supabase";

const READY = Boolean(API && ANON && SERVICE && DB_URL);

test.runIf(REQUIRED && !READY)(
  "the local-supabase job supplies N4_SIGN_IN_IT_* (fails, never skips)",
  () => expect(READY).toBe(true),
);

const requests = createAuthRequests();
const sent: { to: string; text: string }[] = [];
const expectedMail = new Set<string>();
const withdraw = new Set<string>();
const checked = new Set<string>();
const unexpected: string[] = [];
const mailEndpoint = "https://resend.invalid";

type Kind = "invitation" | "recovery" | "registration";

const visitor = () => `198.19.${randomInt(0, 256)}.${randomInt(1, 255)}`;

const SENDER = {
  apiKey: "re_never_used",
  fromEmail: "accounts@unsent.example.test",
  fromName: "Unsent Organization",
  replyTo: null,
  id: "sender",
  organization: "Unsent Organization",
};

async function installMailTransport(
  tenantId: string,
  suppress: (tenant: string, email: string) => Promise<void>,
) {
  const { encryptResendApiKey } =
    await import("../../../../packages/api/src/email/crypto");

  const transport = globalThis.fetch;
  const stack = new URL(API).origin;

  const sender = {
    id: randomUUID(),
    tenant_id: tenantId,
    is_connected: true,
    domain_authenticated: true,
    default_from_email: SENDER.fromEmail,
    default_from_name: SENDER.fromName,
    reply_to_email: SENDER.replyTo,
    resend_api_key_encrypted: encryptResendApiKey(SENDER.apiKey),
  };

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { origin, pathname } = new URL(request.url);

      try {
        if (
          origin === mailEndpoint &&
          pathname === "/emails" &&
          request.method === "POST" &&
          request.headers.get("authorization") === `Bearer ${SENDER.apiKey}`
        ) {
          const {
            to: [to],
            text,
          } = z
            .object({
              to: z.tuple([z.string()]),
              text: z.string(),
            })
            .parse(await request.json());

          if (!expectedMail.delete(to)) {
            throw new Error("Unexpected auth mail recipient");
          }

          sent.push({ to, text });

          return Response.json({ id: `unsent-fixture-${sent.length}` });
        }

        if (origin !== stack || !/^\/(?:rest|auth)\/v1\//.test(pathname)) {
          throw new Error("Unexpected N4 destination");
        }

        if (
          request.method === "POST" &&
          pathname === "/rest/v1/rpc/mail_read_tenant_sender"
        ) {
          z.object({ p_tenant_id: z.literal(tenantId) }).parse(
            await request.json(),
          );

          return Response.json(sender);
        }

        if (
          request.method === "POST" &&
          pathname === "/rest/v1/rpc/mail_suppression_key"
        ) {
          const { raw } = z
            .object({ raw: z.string() })
            .parse(await request.clone().json());

          if (withdraw.has(raw)) {
            checked.add(raw);
          }
        }

        if (
          request.method === "POST" &&
          pathname === "/rest/v1/rpc/mail_link_source_id"
        ) {
          for (const email of withdraw) {
            if (!checked.delete(email)) {
              throw new Error("Expected a consent check before link delivery");
            }

            await suppress(tenantId, email);
            withdraw.delete(email);
          }
        }

        return await transport(request);
      } catch (error) {
        unexpected.push(`${request.method} ${pathname}`);
        throw error;
      }
    },
  );
}

describe.skipIf(!READY)(
  "AL-2671 N4, review of pull request 2993: consent withdrawn between the refusal check and the send leaves no live link record, for each of the three kinds (local stack)",
  () => {
    const f = protectedLinkFixtures(
      DB_URL.replace("postgresql://postgres:", "postgresql://supabase_admin:"),
      "n4-unsent",
    );

    let accountKey: typeof SignInAnswers.signInAccountKey;
    let issueRecovery: typeof RecoveryRequest.issueRecoveryLink;
    let register: typeof RegistrationRequest.POST;
    let registrationSent: typeof RegistrationRequest.REGISTRATION_SENT;
    let mailInvitation: typeof InvitationLink.mailInvitationLink;
    let askChange: typeof EmailChangeRequest.POST;
    let serverClient: typeof ServerClient.createClient;

    beforeAll(async () => {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", API);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", ANON);
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE);
      vi.stubEnv("SUPABASE_SECRET_KEY", SERVICE);
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      vi.stubEnv("CORE_APP_BASE_PATH", "");
      await f.setup();
      vi.stubEnv("RESEND_BASE_URL", mailEndpoint);
      vi.stubEnv("RESEND_ENCRYPTION_KEY", randomBytes(32).toString("hex"));
      await installMailTransport(f.tenantA, async (tenant, email) => {
        await f.admin.query(
          "insert into public.email_suppressions (tenant_id, email, suppression_type, source) values ($1, $2, 'bounce', 'n4-unsent fixture')",
          [tenant, email],
        );
      });

      ({ signInAccountKey: accountKey } =
        await import("../../../../packages/api/src/auth/sign-in-answers"));
      ({ issueRecoveryLink: issueRecovery } =
        await import("../../../../packages/api/src/auth/recovery-request"));
      ({ POST: register, REGISTRATION_SENT: registrationSent } =
        await import("../../../../packages/api/src/auth/registration-request"));
      ({ mailInvitationLink: mailInvitation } =
        await import("../../../../packages/api/src/auth/invitation-link"));
      ({ POST: askChange } =
        await import("../../../../packages/api/src/auth/email-change-request"));
      ({ createClient: serverClient } =
        await import("@asym/database/supabase/server"));
    });

    afterEach(async () => {
      await requests.settle();

      const errors = unexpected.splice(0);
      const withdrawals = checked.size;
      const deliveries = expectedMail.size;
      checked.clear();
      expectedMail.clear();

      if (errors.length || withdrawals || deliveries) {
        throw new Error(
          `N4 transport failures: ${errors.join(", ")}; pending withdrawals: ${withdrawals}; pending mail: ${deliveries}`,
        );
      }
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await f.admin.query(
        "delete from auth.sessions where user_id = any($1::uuid[])",
        [f.users],
      );
      await f.admin.query(
        "delete from public.communication_events where tenant_id = any($1::uuid[])",
        [f.tenants],
      );
      await f.admin.query(
        "delete from public.email_send_logs where tenant_id = any($1::uuid[])",
        [f.tenants],
      );
      await f.admin.query(
        "delete from public.email_suppressions where tenant_id = any($1::uuid[])",
        [f.tenants],
      );
      await f.admin.query(
        "delete from authz.memberships where user_id = any($1::uuid[])",
        [f.users],
      );
      await f.admin.query(
        "delete from public.profiles where id = any($1::uuid[])",
        [f.users],
      );
      await f.teardown();
      vi.unstubAllEnvs();
    });

    async function trackLogin(email: string) {
      const { rows } = await f.admin.query(
        "select id from auth.users where email = $1",
        [email],
      );

      const id = rows[0] === undefined ? undefined : readRowId(rows[0]);

      if (id && !f.users.includes(id)) {
        f.users.push(id);
      }
    }

    async function staffMember(email: string) {
      const admin = createSupabase<Database>(API, SERVICE, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const password = `unsent ${randomBytes(12).toString("base64url")}`;

      const { data, error } = await admin.auth.admin.createUser({
        email,
        email_confirm: true,
        password,
      });

      expect(error).toBeNull();

      if (!data.user) {
        throw new TypeError("Missing staff fixture user");
      }

      f.users.push(data.user.id);
      await f.member({ user: data.user.id, email }, f.tenantA);
      f.trackWindowKey(accountKey(email));
      f.trackLeaseAccount(email);

      return { email, password };
    }

    async function askToChange(
      person: { email: string; password: string },
      newEmail: string,
    ) {
      const address = visitor();
      f.trackWindowKey(address);

      try {
        const answer = await requests.inRequest(
          new Request(`http://${f.core.staff}/admin/api/auth/email-change`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": address,
              "x-asym-front-visitor": address,
              "x-asym-role-class": "staff",
              "x-asym-name-tenant": "core",
            },
            body: JSON.stringify({
              currentPassword: person.password,
              newEmail,
            }),
          }),
          async (request) => {
            const client = await serverClient(null);
            expect(
              (await client.auth.signInWithPassword(person)).error,
            ).toBeNull();
            vi.stubEnv("CORE_APP_BASE_PATH", "/admin");

            return await askChange(request);
          },
          { host: "localhost:3000" },
        );

        expect(answer.status, await answer.clone().text()).toBe(200);

        await requests.settle();
      } finally {
        vi.stubEnv("CORE_APP_BASE_PATH", "");
      }
    }

    async function invitationFor(email: string, invitedBy: string) {
      const selector = randomBytes(24).toString("base64url");
      const verifier = randomBytes(32).toString("base64url");

      const digest = createHash("sha256")
        .update(
          `asym-membership-invitation:v1:${selector}:${verifier}`,
          "utf-8",
        )
        .digest();

      const { rows } = await f.admin.query(
        `insert into public.membership_invitations
           (tenant_id, email, role, staff_role, is_tenant_admin, purpose, delivery_mode,
            selector, verifier_digest, reason, expires_at, invited_by)
         values ($1, $2, 'staff', 'development', false, 'member_invite', 'email', $3, $4,
                 'n4 unsent links', now() + interval '3 days', $5)
         returning expires_at`,
        [f.tenantA, email, selector, digest, invitedBy],
      );

      return {
        selector,
        verifier,
        expiresAt: new Date(
          z
            .union([z.date(), z.string(), z.number()])
            .parse(readColumn(rows[0], "expires_at")),
        ).toISOString(),
      };
    }

    const asks = {
      async invitation(email: string) {
        f.trackLeaseAccount(email);
        const inviter = await f.staff();
        await f.admin.query(
          "insert into public.profiles(id,email) values ($1,$2) on conflict (id) do nothing",
          [inviter.user, inviter.email],
        );

        const profile = await f.admin.query(
          "select id from public.profiles where user_id=$1",
          [inviter.user],
        );

        expect(profile.rowCount).toBe(1);

        const outcome = await mailInvitation({
          tenantId: f.tenantA,
          inviterId: readRowId(profile.rows[0]),
          email,
          role: "staff",
          invitation: await invitationFor(email, inviter.user),
          visitor: null,
          sender: SENDER,
        });

        await trackLogin(email);

        return outcome;
      },
      async recovery(email: string) {
        const site = f.sites[f.tenantA];

        if (!site) {
          throw new Error("the fixture holds no Site for organization A");
        }

        const address = visitor();
        f.trackWindowKey(accountKey(email));
        f.trackWindowKey(address);
        f.trackLeaseAccount(email);

        return await issueRecovery({
          email,
          tenantId: f.tenantA,
          anchor: { site },
          surface: "staff",
          basePath: "",
          address,
          addressTenantId: null,
          visitor: null,
          sender: SENDER,
        });
      },
      async registration(email: string) {
        const address = visitor();
        f.trackWindowKey(accountKey(email));
        f.trackWindowKey(address);
        f.trackLeaseAccount(email);

        const response = await requests.inRequest(
          new Request(`http://${f.core.donor_account}/api/auth/registration`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": address,
              "x-asym-front-visitor": address,
              cookie: `asym-entry-site=v1.${f.sites[f.tenantA]}.`,
              "x-asym-role-class": "donor",
              "x-asym-name-tenant": "core",
            },
            body: JSON.stringify({ email }),
          }),
          register,
          { host: "localhost:3000" },
        );

        expect(response.status).toBe(200);
        const body: unknown = await response.json();

        await requests.settle();

        await trackLogin(email);

        return z
          .looseObject({ ok: z.boolean(), message: z.string() })
          .parse(body);
      },
    };

    const firstAnswer: Record<Kind, () => string | typeof registrationSent> = {
      invitation: () => "suppressed",
      recovery: () => "suppressed",
      registration: () => registrationSent,
    };

    const secondAnswer: Record<Kind, () => string | typeof registrationSent> = {
      invitation: () => "sent",
      recovery: () => "sent",
      registration: () => registrationSent,
    };

    const records = async (kind: string, email: string) =>
      readRows(
        (
          await f.admin.query(
            `select selector, status, sealed_credential is null as unsealed
             from public.protected_action_links
            where tenant_id = $1 and kind = $2 and recipient_email_normalized = $3
            order by created_at`,
            [f.tenantA, kind, email],
          )
        ).rows,
      );

    const mailedSelectors = (email: string) =>
      sent.flatMap((mail) => {
        if (mail.to !== email) {
          return [];
        }

        const link = /open this link: (\S+)/.exec(mail.text)?.[1];

        if (link === undefined) {
          throw new TypeError("Expected an action link in the message");
        }

        return [new URL(link).pathname.split("/").pop()];
      });

    it.each(["invitation", "recovery", "registration"] as const)(
      "%s: the send finds the address suppressed, nothing is mailed, the person is told what they were told before, and the record is not live; a second request then behaves as a first",
      async (kind) => {
        const email = `n4-unsent-${kind}-${randomUUID()}@example.test`;

        if (kind === "recovery") {
          await staffMember(email);
        }

        withdraw.add(email);

        try {
          await expect(asks[kind](email)).resolves.toEqual(firstAnswer[kind]());
        } finally {
          withdraw.delete(email);
        }

        expect(mailedSelectors(email)).toEqual([]);
        const [first, ...none] = await records(kind, email);
        expect(none).toEqual([]);
        expect(first).toMatchObject({ status: "replaced", unsealed: true });

        await f.admin.query(
          "delete from public.email_suppressions where tenant_id = $1 and email = $2",
          [f.tenantA, email],
        );
        expectedMail.add(email);
        await expect(asks[kind](email)).resolves.toEqual(secondAnswer[kind]());
        const mailed = mailedSelectors(email);
        expect(mailed).toHaveLength(1);

        const live = (await records(kind, email)).filter(
          (record) => record.status === "issued",
        );

        expect(live.map((record) => record.selector)).toEqual(mailed);
      },
    );

    it("change of e-mail: the current address's mail finds it suppressed, so the new address is not mailed, both links end, and the new address is free for another member's request at once", async () => {
      const first = await staffMember(
        `n4-unsent-change-a-${randomUUID()}@example.test`,
      );

      const second = await staffMember(
        `n4-unsent-change-b-${randomUUID()}@example.test`,
      );

      const newEmail = `n4-unsent-change-new-${randomUUID()}@example.test`;

      withdraw.add(first.email);

      try {
        await askToChange(first, newEmail);
      } finally {
        withdraw.delete(first.email);
      }

      expect(mailedSelectors(first.email)).toEqual([]);
      expect(mailedSelectors(newEmail)).toEqual([]);

      for (const [kind, email] of [
        ["address_change_current", first.email],
        ["address_change_new", newEmail],
      ] as const) {
        expect(
          (await records(kind, email)).map((record) => record.status),
          kind,
        ).toEqual(["replaced"]);
      }

      expectedMail.add(second.email);
      expectedMail.add(newEmail);
      await askToChange(second, newEmail);
      const mailed = mailedSelectors(newEmail);
      expect(mailed).toHaveLength(1);

      const live = (await records("address_change_new", newEmail)).filter(
        (record) => record.status === "issued",
      );

      expect(live.map((record) => record.selector)).toEqual(mailed);
    });
  },
);
