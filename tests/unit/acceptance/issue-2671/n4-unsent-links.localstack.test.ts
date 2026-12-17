import { readColumn, readRowId, readRows } from "../../../fixtures/pg-results";
import { z } from "zod";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";

import { createClient as createSupabase } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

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

const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  tasks: [] as (() => Promise<void> | void)[],
  sent: [] as { to: string; text: string }[],
  withdraw: new Set<string>(),
  suppress: async (_tenant: string, _email: string): Promise<void> => {},
  messages: 0,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The address-change flow needs writable session cookies without a Next request store.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({
    getAll: () => Array.from(h.jar, ([name, value]) => ({ name, value })),
    get: (name: string) =>
      h.jar.has(name) ? { name, value: h.jar.get(name) } : undefined,
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      if (!value || options?.maxAge === 0) {
        h.jar.delete(name);
      } else {
        h.jar.set(name, value);
      }
    },
  }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Registration queues after() work that this test must drain before checking consent and live links.
vi.mock("next/server", async (importActual) => ({
  ...(await importActual<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => {
    h.tasks.push(task);
  },
}));

vi.mock(
  "../../../../packages/api/src/auth/auth-mail",
  async (importActual) => ({
    ...(await importActual<
      typeof import("../../../../packages/api/src/auth/auth-mail")
    >()),
    readAuthSender: async () => ({
      apiKey: "re_never_used",
      fromEmail: "accounts@unsent.example.test",
      fromName: "Unsent Organization",
      replyTo: null,
    }),
  }),
);

vi.mock("@asym/email", async (importActual) => ({
  ...(await importActual<typeof import("@asym/email")>()),
  sendEmail: async (
    _apiKey: string,
    options: { to: { email: string }; text: string },
  ) => {
    h.sent.push({ to: options.to.email, text: options.text });
    h.messages += 1;

    return {
      success: true,
      messageId: `unsent-fixture-${h.messages}`,
      correlationId: `unsent-fixture-${h.messages}`,
      recipientCount: 1,
    };
  },
}));

vi.mock(
  "../../../../packages/api/src/identity/auth-mail-store",
  async (importActual) => {
    const actual =
      await importActual<
        typeof import("../../../../packages/api/src/identity/auth-mail-store")
      >();

    return {
      ...actual,
      deliverAuthMail: async (
        ...[request, mail, anchor]: Parameters<typeof actual.deliverAuthMail>
      ) => {
        if (h.withdraw.has(request.recipient.email)) {
          await h.suppress(request.tenantId, request.recipient.email);
        }

        return await actual.deliverAuthMail(request, mail, anchor);
      },
    };
  },
);

type Kind = "invitation" | "recovery" | "registration";

const visitor = () => `198.19.${randomInt(0, 256)}.${randomInt(1, 255)}`;

const SENDER = {
  apiKey: "re_never_used",
  fromEmail: "accounts@unsent.example.test",
  fromName: "Unsent Organization",
  replyTo: null,
};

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
      h.suppress = async (tenant, email) => {
        await f.admin.query(
          "insert into public.email_suppressions (tenant_id, email, suppression_type, source) values ($1, $2, 'bounce', 'n4-unsent fixture')",
          [tenant, email],
        );
      };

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

    afterAll(async () => {
      await f.admin.query(
        "delete from auth.sessions where user_id = any($1::uuid[])",
        [f.users],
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
      const admin = createSupabase(API, SERVICE, {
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
      const jar = new Map<string, string>();
      h.jar = jar;
      const client = await serverClient(null);
      expect((await client.auth.signInWithPassword(person)).error).toBeNull();
      vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
      const address = visitor();
      f.trackWindowKey(address);

      try {
        const answer = await askChange(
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
        );

        expect(answer.status, await answer.clone().text()).toBe(200);

        while (h.tasks.length) {
          const task = h.tasks.shift();

          if (task === undefined) {
            throw new TypeError("Missing task");
          }

          await task();
        }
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
          visitor: null,
          sender: SENDER,
        });
      },
      async registration(email: string) {
        const address = visitor();
        f.trackWindowKey(accountKey(email));
        f.trackWindowKey(address);
        f.trackLeaseAccount(email);

        const response = await register(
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
        );

        expect(response.status).toBe(200);
        const body: unknown = await response.json();

        while (h.tasks.length) {
          const task = h.tasks.shift();

          if (task === undefined) {
            throw new TypeError("Missing task");
          }

          await task();
        }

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
      h.sent
        .filter((mail) => mail.to === email)
        .map((mail) => {
          const link = /open this link: (\S+)/.exec(mail.text)?.[1];

          if (link === undefined) {
            throw new TypeError("Expected an action link in the message");
          }

          return new URL(link).pathname.split("/").pop();
        });

    it.each(["invitation", "recovery", "registration"] as const)(
      "%s: the send finds the address suppressed, nothing is mailed, the person is told what they were told before, and the record is not live; a second request then behaves as a first",
      async (kind) => {
        const email = `n4-unsent-${kind}-${randomUUID()}@example.test`;

        if (kind === "recovery") {
          await staffMember(email);
        }

        h.withdraw.add(email);

        try {
          await expect(asks[kind](email)).resolves.toEqual(firstAnswer[kind]());
        } finally {
          h.withdraw.delete(email);
        }

        expect(mailedSelectors(email)).toEqual([]);
        const [first, ...none] = await records(kind, email);
        expect(none).toEqual([]);
        expect(first).toMatchObject({ status: "replaced", unsealed: true });

        await f.admin.query(
          "delete from public.email_suppressions where tenant_id = $1 and email = $2",
          [f.tenantA, email],
        );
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

      h.withdraw.add(first.email);

      try {
        await askToChange(first, newEmail);
      } finally {
        h.withdraw.delete(first.email);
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
