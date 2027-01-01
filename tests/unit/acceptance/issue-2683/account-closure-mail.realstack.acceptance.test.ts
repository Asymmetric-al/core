import { randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  endClean,
  inTx,
  role,
} from "../issue-2681/wp8a-rest1-harness";
import { openMailReplay } from "../issue-2681/wp8b-mail-migration-replay";
import { createAuthRequests } from "../../auth/next-auth-request";
import {
  asServer,
  donor,
  donorLogin,
  donorLoginZone,
  issueCode,
  login,
  member,
  proveCode,
  session,
  setting,
} from "./identity-harness";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import { closureConnection } from "../../../../packages/api/src/identity/account-closure/connection";
import { createAccountClosure } from "../../../../packages/api/src/identity/account-closure/route";

import type { Side } from "../issue-2681/wp8a-rest1-harness";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.example.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "closure-mail-service");
  vi.stubEnv("RESEND_BASE_URL", "https://api.resend.com");
  vi.stubEnv("ACCOUNT_CLOSURE_ENABLED", "true");
});

const ORIGIN = "https://app.asymmetric.al";
const MIGRATION = "20270357366901_al2683_account_closure_mail.sql";

const VALIDATION =
  "20270357366902_al2683_validate_account_closure_mail_checks.sql";

const PURPOSE = "auth_account_closure";

const args = z.record(z.string().regex(/^(?:p_[a-z_]+|raw)$/), z.unknown());
const rowsOf = z.array(z.object({ r: z.json() }));
const submitted = z.object({ to: z.array(z.string()), text: z.string() });
const answerOf = z.object({ ok: z.boolean(), code: z.string().optional() });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "the closure code goes through the mail gateway (AL-2683, ADR-0239)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const requests = createAuthRequests();
    const mailed: z.infer<typeof submitted>[] = [];
    const logged = vi.fn<(...words: unknown[]) => void>();

    async function command(name: string, body: string) {
      const given = Object.entries(args.parse(JSON.parse(body)));
      const list = given.map(([key], at) => `${key} => $${at + 1}`).join(", ");

      const result = await asServer(
        db,
        `SELECT to_jsonb(public.${name}(${list})) AS r`,
        given.map(([, held]) => held),
      );

      await db.query("SELECT set_config('app.current_tenant_id', '', true)");

      return result.ok
        ? Response.json(rowsOf.parse(result.rows)[0]?.r)
        : Response.json(
            { code: result.code, message: result.message },
            { status: 400 },
          );
    }

    async function suppressions(search: URLSearchParams) {
      const result = await asServer(
        db,
        `SELECT id, suppression_type, group_id FROM public.email_suppressions
          WHERE tenant_id = $1 AND email = $2`,
        ["tenant_id", "email"].map((key) =>
          search.get(key)?.replace(/^eq\./, ""),
        ),
      );

      return Response.json(result.ok ? result.rows : null);
    }

    async function transport(input: RequestInfo | URL, init?: RequestInit) {
      const request = new Request(input, init);
      const { origin, pathname, searchParams } = new URL(request.url);

      if (origin === "https://api.resend.com") {
        mailed.push(submitted.parse(await request.json()));

        return Response.json({ id: `message-${randomUUID()}` });
      }

      const [, name] = /^\/rest\/v1\/rpc\/(\w+)$/.exec(pathname) ?? [];

      if (origin === "https://project.example.test" && name) {
        return await command(name, await request.text());
      }

      if (pathname === "/rest/v1/email_suppressions") {
        return await suppressions(searchParams);
      }

      throw new Error(`Unexpected request: ${request.url}`);
    }

    beforeAll(async () => await db.connect());

    beforeEach(() => {
      vi.stubEnv(
        "RESEND_ENCRYPTION_KEY",
        randomBytes(32).toString("base64url"),
      );
      vi.stubGlobal("fetch", transport);
      logged.mockReset();
      mailed.length = 0;

      for (const method of ["error", "warn", "info", "log"] as const) {
        vi.spyOn(console, method).mockImplementation(logged);
      }
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    afterAll(async () => await endClean(db));

    async function sender(side: Side) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.tenant_email_settings
           (tenant_id, is_connected, domain_authenticated, default_from_email, default_from_name, resend_api_key_encrypted)
         VALUES ($1, true, true, 'accounts@example.test', 'Fixture Mission', $2)
         ON CONFLICT (tenant_id) DO UPDATE SET is_connected = true, domain_authenticated = true,
           default_from_email = excluded.default_from_email, default_from_name = excluded.default_from_name,
           resend_api_key_encrypted = excluded.resend_api_key_encrypted`,
        [side.tenant, encryptResendApiKey("fixture-not-a-key")],
      );
    }

    function browser(
      side: Side,
      user: string,
      held: string,
      at: string,
      suspended = false,
    ) {
      let cookie = "";

      const routes = createAccountClosure({
        connect: closureConnection,
        readOwner: () => Promise.resolve({ userId: user, sessionId: held }),
        readContext: (_request, options) =>
          Promise.resolve({
            assignment:
              suspended && options?.tenantStatus !== "suspended"
                ? null
                : {
                    userId: user,
                    assignmentId: at,
                    tenantId: side.tenant,
                    membershipRole: "donor",
                  },
          }),
      });

      return async (
        route: "sendCode" | "proveCode",
        body: { code?: string },
      ) => {
        const response = await requests.inRequest(
          new Request(`${ORIGIN}/api/auth/account-closure`, {
            method: "POST",
            headers: {
              host: "app.asymmetric.al",
              origin: ORIGIN,
              "content-type": "application/json",
              "x-asym-role-class": "donor",
              cookie,
            },
            body: JSON.stringify(body),
          }),
          routes[route],
        );

        cookie =
          response.headers
            .getSetCookie()
            .find((line) => line.startsWith("__Host-account-closure="))
            ?.split(";", 1)[0] ?? cookie;

        return {
          http: response.status,
          ...answerOf.parse(await response.json()),
        };
      };
    }

    const open = async (
      tenant: string,
      membership: string,
      recipient: string,
      changes: Partial<
        Record<"source_id" | "source_kind" | "recipient_kind", string>
      > & { metadata?: { source: string; anchor_kind?: string } } = {},
    ) => {
      const result = await asServer(
        db,
        "SELECT public.mail_delivery_open_anchored($1, $2, $3) AS r",
        [
          tenant,
          membership,
          {
            purpose: PURPOSE,
            source_kind: "auth_request",
            source_id: membership,
            recipient_kind: "login",
            recipient_id: recipient,
            submission_key: `auth/${tenant}/${randomUUID()}/${PURPOSE}`,
            request_digest: "a".repeat(64),
            consent: { allowed: true },
            sender_ready: true,
            metadata: { source: "auth_mail", anchor_kind: "membership" },
            ...changes,
          },
        ],
      );

      await db.query("SELECT set_config('app.current_tenant_id', '', true)");

      return result.ok ? "opened" : (result.code ?? "failed");
    };

    async function asked(side: Side, as: "donor" | "missionary" | "admin") {
      const { id } = await login(db);
      const membership = await member(db, side, id, as);
      const held = await session(db, id);
      await issueCode(db, id, held, "12345678");

      return { id, membership, held };
    }

    it("mails a donor login's own mailbox once, records it without address or code, and the mailed code works", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        await sender(A);
        await donorLoginZone(db);
        const mailbox = `closure-${randomUUID().slice(0, 8)}@example.test`;
        const held = await donorLogin(db, A, mailbox);
        const { membership, party } = await donor(db, A, { user: held.id });

        const ask = browser(
          A,
          held.id,
          await session(db, held.id),
          membership ?? "",
        );

        await expect(ask("sendCode", {})).resolves.toMatchObject({
          http: 200,
        });
        expect(held.email).not.toBe(mailbox);
        expect(mailed.map(({ to }) => to)).toEqual([[mailbox]]);

        const { rows } = await db.query(
          `SELECT l.purpose, l.status, l.source_kind, l.source_id::text, l.recipient_kind,
                  l.recipient_id::text, e.kind, e.reason, e.status AS history,
                  e.recipient_party_id::text, e.retention_class,
                  to_jsonb(l)::text || to_jsonb(e)::text AS stored
             FROM public.email_send_logs AS l
             JOIN public.communication_events AS e ON e.email_send_log_id = l.id
            WHERE l.tenant_id = $1`,
          [A.tenant],
        );

        const { stored } = z.object({ stored: z.string() }).parse(rows[0]);

        expect(rows).toEqual([
          {
            purpose: PURPOSE,
            status: "sent",
            source_kind: "auth_request",
            source_id: membership,
            recipient_kind: "login",
            recipient_id: held.id,
            kind: "account_access",
            reason: PURPOSE,
            history: "sent",
            recipient_party_id: party,
            retention_class: "operational",
            stored,
          },
        ]);

        const shown =
          /\d{4} \d{4}/.exec(mailed[0]?.text ?? "")?.[0] ?? "no code";

        const code = shown.replace(" ", "");

        for (const secret of [mailbox, held.email, shown, `"${code}"`]) {
          expect(stored).not.toContain(secret);
        }

        expect(logged).not.toHaveBeenCalled();
        await expect(ask("proveCode", { code })).resolves.toMatchObject({
          http: 200,
        });
      }));

    it("lets a suspended organization's donor prove the login through the same mail gateway", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        await sender(A);
        await donorLoginZone(db);
        const mailbox = `closure-${randomUUID().slice(0, 8)}@example.test`;
        const held = await donorLogin(db, A, mailbox);
        const { membership } = await donor(db, A, { user: held.id });
        const live = await session(db, held.id);
        await role(db, null);
        await db.query(
          "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          [A.tenant],
        );

        const ask = browser(A, held.id, live, membership ?? "", true);

        await expect(ask("sendCode", {})).resolves.toMatchObject({ http: 200 });
        expect(mailed.map(({ to }) => to)).toEqual([[mailbox]]);

        const digits = /\d{4} \d{4}/.exec(mailed[0]?.text ?? "")?.[0];

        expect(digits).toBeDefined();
        await expect(
          ask("proveCode", { code: digits?.replace(" ", "") ?? "" }),
        ).resolves.toMatchObject({ http: 200 });
      }));

    it("calls no provider and says so when the mailbox is blocked", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        await sender(A);
        const person = await login(db);
        const { membership } = await donor(db, A, { user: person.id });
        await db.query(
          "INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source) VALUES ($1, $2, 'bounce', 'resend')",
          [A.tenant, person.email],
        );

        const ask = browser(
          A,
          person.id,
          await session(db, person.id),
          membership ?? "",
        );

        await expect(ask("sendCode", {})).resolves.toMatchObject({
          http: 503,
          code: "ACCOUNT_CLOSURE_MAIL_NOT_SENT",
        });
        expect(mailed).toEqual([]);

        const { rows } = await db.query(
          "SELECT purpose, status FROM public.email_send_logs WHERE tenant_id = $1",
          [A.tenant],
        );

        expect(rows).toEqual([{ purpose: PURPOSE, status: "suppressed" }]);
      }));

    it.each(["donor", "missionary", "admin"] as const)(
      "opens for the live %s membership of a login that asked",
      (as) =>
        inTx(db, async () => {
          const { A } = await setting(db);
          const { id, membership } = await asked(A, as);
          await expect(open(A.tenant, membership, id)).resolves.toBe("opened");
        }),
    );

    it("refuses every other source, recipient and organization", () =>
      inTx(db, async () => {
        const { A, B } = await setting(db);
        const own = await asked(A, "donor");
        const other = await asked(A, "donor");

        for (const [label, tenant, membership, recipient, changes] of [
          ["another organization", B.tenant, own.membership, own.id, {}],
          ["another login", A.tenant, own.membership, other.id, {}],
          ["another membership", A.tenant, other.membership, own.id, {}],
          [
            "a typed recipient",
            A.tenant,
            own.membership,
            own.id,
            { recipient_kind: "typed" },
          ],
          [
            "no anchor kind",
            A.tenant,
            own.membership,
            own.id,
            { metadata: { source: "auth_mail" } },
          ],
        ] as const) {
          await expect(
            open(tenant, membership, recipient, changes),
            label,
          ).resolves.toBe("42501");
        }

        await expect(open(A.tenant, own.membership, own.id)).resolves.toBe(
          "opened",
        );
      }));

    it("refuses without an open code: none asked for, entered, ended or expired", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        const never = await login(db);
        const membership = await member(db, A, never.id, "donor");
        await expect(open(A.tenant, membership, never.id)).resolves.toBe(
          "42501",
        );

        const entered = await asked(A, "donor");
        await expect(
          proveCode(db, entered.id, entered.held, "12345678"),
        ).resolves.toBe(true);
        await expect(
          open(A.tenant, entered.membership, entered.id),
        ).resolves.toBe("42501");

        for (const change of [
          "ended_at = now()",
          "created_at = now() - interval '11 minutes'",
        ]) {
          const person = await asked(A, "donor");
          await db.query(
            `UPDATE private.closure_codes SET ${change} WHERE user_id = $1`,
            [person.id],
          );
          await expect(
            open(A.tenant, person.membership, person.id),
            change,
          ).resolves.toBe("42501");
        }
      }));

    it("refuses a membership that ended", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        const person = await asked(A, "donor");
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [person.membership],
        );
        await expect(
          open(A.tenant, person.membership, person.id),
        ).resolves.toBe("42501");
      }));
  },
);

test.skipIf(!ADMIN_URL)(
  "keeps what other mail added through the upgrade, the rollback and the second upgrade",
  async () => {
    const replay = await openMailReplay(ADMIN_URL, MIGRATION);
    const catalog = new Client({ connectionString: replay.url });

    const installed = async () =>
      z
        .array(
          z.object({
            name: z.string(),
            source: z.string(),
            validated: z.boolean(),
          }),
        )
        .parse(
          (
            await catalog.query(
              `SELECT conname AS name, replace(pg_get_constraintdef(oid), ' NOT VALID', '') AS source,
                      convalidated AS validated
                 FROM pg_constraint
                WHERE conname IN ('email_send_logs_purpose_check', 'email_send_logs_gateway_record_check',
                                  'communication_events_reason_check')
               UNION ALL
               SELECT p.oid::regprocedure::text,
                      pg_get_functiondef(p.oid) || p.proowner::regrole::text || COALESCE(p.proacl::text, ''), true
                 FROM pg_proc AS p
                WHERE p.oid IN ('private.require_mail_source(uuid,uuid,jsonb)'::regprocedure,
                                'private.record_mail_communication()'::regprocedure)
               UNION ALL
               SELECT 'view', pg_get_viewdef('tenant_guard.mail_gateway_anchors'::regclass)
                        || (SELECT relacl::text FROM pg_class
                             WHERE oid = 'tenant_guard.mail_gateway_anchors'::regclass), true
               ORDER BY 1`,
            )
          ).rows,
        );

    const isCheck = ({ name }: { name: string }) => name.endsWith("_check");

    try {
      await catalog.connect();
      await catalog.query(
        `ALTER TABLE public.communication_events
           DROP CONSTRAINT communication_events_reason_check,
           ADD CONSTRAINT communication_events_reason_check
             CHECK (reason IN ('auth_recovery', 'another_mail')) NOT VALID`,
      );
      const before = await installed();
      expect(before).toHaveLength(6);

      replay.apply(MIGRATION);
      const applied = await installed();

      for (const { name, source, validated } of applied) {
        expect(source, name).toContain(PURPOSE);
        expect(validated, name).toBe(!name.endsWith("_check"));
      }

      expect(
        applied.find(({ name }) => name === "communication_events_reason_check")
          ?.source,
      ).toContain("'another_mail'");
      expect(() => replay.apply(MIGRATION)).toThrow(/Unexpected definition/);

      replay.apply(VALIDATION);
      const validated = await installed();
      expect(validated.every((entry) => entry.validated)).toBe(true);

      replay.apply(`rollback_${MIGRATION}`);
      const rolledBack = await installed();
      expect(rolledBack.filter((entry) => !isCheck(entry))).toEqual(
        before.filter((entry) => !isCheck(entry)),
      );
      expect(rolledBack.filter(isCheck)).toEqual(validated.filter(isCheck));

      replay.apply(MIGRATION);
      replay.apply(VALIDATION);
      await expect(installed()).resolves.toEqual(validated);
    } finally {
      try {
        await catalog.end();
      } finally {
        await replay.close();
      }
    }
  },
  600_000,
);
