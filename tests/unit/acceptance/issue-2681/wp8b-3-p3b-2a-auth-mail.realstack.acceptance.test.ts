import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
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
  type MailSide,
} from "./wp8b-3-p3-harness";
import {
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
  type AuthMailPurpose,
  type AuthMailRequest,
} from "../../../../packages/api/src/identity/auth-mail-store";

import type { EmailSendResult } from "@asym/email/types";

const wiring = vi.hoisted(() => ({
  client: null as unknown,
  send: null as unknown as (...args: unknown[]) => Promise<unknown>,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: wiring.client, error: null }),
}));

vi.mock("@asym/email", async (importActual) => ({
  ...(await importActual<typeof import("@asym/email")>()),
  sendEmail: (...args: unknown[]) => wiring.send(...args),
}));

type Read = { table: string; select: string; filters: unknown[][] };

const ALLOWED_FUNCTIONS = [
  "mail_suppression_key",
  "normalize_email",
  "login_ids_at_address",
  "mail_delivery_open",
  "mail_delivery_claim",
  "mail_delivery_settle",
];
const LINK = "https://staff.example.test/auth/link/selector#v1.verifier";
const SELF_SERVICE: AuthMailPurpose[] = [
  "auth_recovery",
  "auth_registration",
  "auth_address_change_current",
  "auth_address_change_new",
  "auth_address_changed",
  "auth_account_claim",
];

function recording(inner: ReturnType<typeof serviceClient>) {
  const log = {
    functions: [] as string[],
    reads: [] as Read[],
    writes: [] as string[],
  };
  const client = {
    rpc: (name: string, args: Record<string, unknown>) => {
      log.functions.push(name);
      return inner.rpc(name, args);
    },
    from: (table: string) => {
      const target = inner.from(table) as unknown as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      const read: Read = { table, select: "", filters: [] };
      log.reads.push(read);
      const proxy: Record<string, unknown> = new Proxy(target, {
        get(chain, prop: string) {
          const value = chain[prop];
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            if (["insert", "update", "upsert", "delete"].includes(prop))
              log.writes.push(`${prop} ${table}`);
            if (prop === "select") read.select = String(args[0]);
            if (["eq", "neq", "ilike", "in", "is"].includes(prop))
              read.filters.push([prop, ...args]);
            const out = value.apply(chain, args);
            return out === chain ? proxy : out;
          };
        },
      });
      return proxy;
    },
  };
  return { log, client };
}

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b 3 P3b-2a: auth mail goes through the mail gateway, with one delivery record and no address (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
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
    const useProvider = (steps: Parameters<typeof provider>[0] = []) => {
      const p = provider(steps);
      wiring.send = p.send as (...args: unknown[]) => Promise<unknown>;
      return p;
    };
    const ask = (
      s: MailSide,
      purpose: AuthMailPurpose,
      recipient: AuthMailRequest["recipient"],
    ): AuthMailRequest => ({
      tenantId: s.tenant,
      purpose,
      requestId: randomUUID(),
      recipient,
    });
    const suppress = (s: MailSide, email: string, type: string) =>
      db.query(
        "INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source) VALUES ($1, $2, $3, 'resend')",
        [s.tenant, email, type],
      );
    const auditsOf = async (tenant: string) =>
      (
        await db.query(
          "SELECT action, details FROM public.audit_logs WHERE tenant_id = $1",
          [tenant],
        )
      ).rows as Array<Record<string, unknown>>;

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in realstack test");
      });
      vi.stubEnv(
        "RESEND_ENCRYPTION_KEY",
        randomBytes(32).toString("base64url"),
      );
      wiring.client = serviceClient(ADMIN_URL);
      await db.connect();
      await holdMailPart(db);
    }, MAIL_PART_WAIT_MS);

    afterAll(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      try {
        if (sides.length > 0) {
          await db.query(
            "DELETE FROM public.tenant_email_settings WHERE tenant_id = ANY($1::uuid[])",
            [sides.map((s) => s.tenant)],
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

    it("a recovery link makes one auth_recovery record naming the login, holding no address, and one call under the record's key", async () => {
      const s = await side("Recovery");
      const user = await login(s.email);
      const p = useProvider();
      const request = ask(s, "auth_recovery", {
        kind: "login",
        id: user,
        email: s.email,
      });
      const outcome = await deliverAuthMail(
        request,
        recoveryMail("Org Recovery", LINK),
      );
      expect(outcome).toMatchObject({ status: "sent", called: true });
      const records = await recordsOf(db, s.tenant);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        purpose: "auth_recovery",
        source_kind: "auth_request",
        source_id: request.requestId,
        recipient_kind: "login",
        recipient_id: user,
        staged_gift_id: null,
        status: "sent",
        idempotency_key: `auth/${s.tenant}/${request.requestId}/auth_recovery`,
      });
      expect(JSON.stringify(records)).not.toContain(s.email);
      expect(JSON.stringify(records)).not.toContain("selector");
      expect(p.calls).toHaveLength(1);
      expect(p.calls[0]!.options).toMatchObject({
        to: { email: s.email },
        idempotencyKey: records[0]!.idempotency_key,
        tags: [{ name: "asym_record", value: "1" }],
      });
    });

    it("AL-2678 WP5 claim B: an account claim's link makes one auth_account_claim record naming the login, from one auth request, holding no address, and one call under the record's key", async () => {
      const s = await side("AccountClaim");
      const user = await login(s.email);
      const p = useProvider();
      const request = ask(s, "auth_account_claim", {
        kind: "login",
        id: user,
        email: s.email,
      });
      const outcome = await deliverAuthMail(
        request,
        recoveryMail("Org Account Claim", LINK),
      );
      expect(outcome).toMatchObject({ status: "sent", called: true });
      const records = await recordsOf(db, s.tenant);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        purpose: "auth_account_claim",
        source_kind: "auth_request",
        source_id: request.requestId,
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
          expect(
            await authMailConsent({
              tenantId: s.tenant,
              purpose,
              email: ` ${s.email} `,
            }),
          ).toMatchObject({
            allowed: false,
            reason: "suppressed",
            suppression_type: type,
          });
        }
        expect(p.calls).toHaveLength(0);
        expect(await recordsOf(db, s.tenant)).toEqual([]);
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
        expect(
          await authMailConsent({
            tenantId: s.tenant,
            purpose,
            email: s.email,
          }),
        ).toMatchObject({ allowed: true });
      }
      const outcome = await deliverAuthMail(
        ask(s, "auth_recovery", { kind: "login", id: user, email: s.email }),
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
        if (reason === "do_not_contact") {
          await db.query(
            "UPDATE public.donors SET do_not_contact = true WHERE id = $1",
            [s.donor],
          );
        } else {
          await suppress(s, s.email, "bounce");
        }
        const inviter = randomUUID();
        const p = useProvider();
        const first = ask(s, "auth_invitation", {
          kind: "typed",
          id: inviter,
          email: s.email,
        });
        const refusal = await refuseAuthMail(first);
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
          source_id: first.requestId,
          recipient_kind: "typed",
          recipient_id: inviter,
          status: "suppressed",
          error_code: reason,
        });
        expect(JSON.stringify(await recordsOf(db, s.tenant))).not.toContain(
          s.email,
        );
        expect(p.calls).toHaveLength(0);

        if (reason === "do_not_contact") {
          await db.query(
            "UPDATE public.donors SET do_not_contact = false WHERE id = $1",
            [s.donor],
          );
        } else {
          await db.query(
            "DELETE FROM public.email_suppressions WHERE tenant_id = $1",
            [s.tenant],
          );
        }
        const again = ask(s, "auth_invitation", {
          kind: "typed",
          id: inviter,
          email: s.email,
        });
        expect(await refuseAuthMail(again)).toBeNull();
        const sent = await deliverAuthMail(
          again,
          invitationMail("Org", LINK, "staff"),
        );
        expect(sent).toMatchObject({ status: "sent", called: true });
        expect(p.calls).toHaveLength(1);
        expect(await recordsOf(db, s.tenant)).toHaveLength(2);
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
      const donor = (
        await db.query(
          `INSERT INTO public.donors (tenant_id, party_id, name, email, profile_id, do_not_contact)
           VALUES ($1, $2, 'Elsewhere', $3, $4, true) RETURNING id`,
          [elsewhere.tenant, party, address, user],
        )
      ).rows[0].id as string;
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         SELECT d.tenant_id, $2, d.party_id, 'account_claim'
           FROM public.donors AS d WHERE d.id = $1`,
        [donor, user],
      );
      useProvider();
      const request = ask(here, "auth_invitation", {
        kind: "typed",
        id: randomUUID(),
        email: address,
      });
      expect(await refuseAuthMail(request)).toBeNull();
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
      expect(await recordsOf(db, here.tenant)).toEqual([]);
    });

    it("fix 1: a recipient that is not one bare mailbox never reaches the provider, typed or login, sign-in or gift, and nothing stored keeps any part of it", async () => {
      const s = await side("Bare");
      const user = await login(s.email);
      const p = useProvider();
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
          const request = ask(s, purpose, { kind, id: user, email });
          expect(await refuseAuthMail(request), email).toMatchObject({
            status: "not_sent",
            called: false,
            recordId: "",
          });
          expect(
            await deliverAuthMail(request, recoveryMail("Org Bare", LINK)),
            email,
          ).toMatchObject({ status: "not_sent", called: false, recordId: "" });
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
      const current: AuthMailRequest = {
        tenantId: s.tenant,
        purpose: "auth_address_change_current",
        requestId,
        recipient: { kind: "login", id: user, email: s.email },
      };
      const next: AuthMailRequest = {
        tenantId: s.tenant,
        purpose: "auth_address_change_new",
        requestId,
        recipient: { kind: "typed", id: user, email: fresh },
      };
      expect(await refuseAuthMail(current)).toBeNull();
      expect(await refuseAuthMail(next)).toMatchObject({
        status: "suppressed",
        errorCode: "suppressed",
      });
      expect(
        await deliverAuthMail(current, addressChangeCurrentMail("Org", LINK)),
      ).toMatchObject({ status: "sent" });
      expect(
        await deliverAuthMail(next, addressChangeNewMail("Org", LINK)),
      ).toMatchObject({ status: "suppressed", called: false });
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
      const changeId = randomUUID();
      const notice = (): AuthMailRequest => ({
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
      const notice = (changeId: string): AuthMailRequest => ({
        tenantId: s.tenant,
        purpose: "auth_address_changed",
        requestId: changeId,
        recipient: { kind: "login", id: user, email: s.email },
      });
      const failedOnce = randomUUID();
      const unanswered = randomUUID();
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
      expect(await press(failedOnce)).toMatchObject({
        status: "sent",
        called: false,
        recordId: again.recordId,
      });

      expect(await press(unanswered)).toMatchObject({
        status: "submitting",
        called: true,
      });
      expect(await press(unanswered)).toMatchObject({
        status: "submitting",
        called: false,
      });

      expect(p.calls).toHaveLength(3);
      const records = await recordsOf(db, s.tenant);
      const ofFailed = records.filter((r) => r.source_id === failedOnce);
      expect(ofFailed.map((r) => r.status)).toEqual(["failed", "sent"]);
      expect(ofFailed[1]!.resend_of).toBe(ofFailed[0]!.id);
      expect(
        records.filter((r) => r.source_id === unanswered).map((r) => r.status),
      ).toEqual(["submitting"]);
    });

    it("PR 2993 review (pin, the ruled behaviour): a notice still submitting gets no call when the change is confirmed again within ten minutes of its claim, and after them exactly one more, under the same key and with the same request, after which its one record ends as the provider answers", async () => {
      const s = await side("NoticeRepeat");
      const user = await login(s.email);
      const changeId = randomUUID();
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
      expect(await press()).toMatchObject({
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
      expect(await press()).toMatchObject({
        status: "sent",
        created: false,
        called: true,
        recordId: first.recordId,
      });
      expect(p.calls).toHaveLength(2);
      expect(p.calls[1]!.options.idempotencyKey).toBe(
        p.calls[0]!.options.idempotencyKey,
      );
      expect(p.calls[1]!.options).toEqual(p.calls[0]!.options);
      expect(p.calls[1]!.apiKey).toBe(p.calls[0]!.apiKey);

      const after = await recordsOf(db, s.tenant);
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({
        id: first.recordId,
        status: "sent",
        idempotency_key: before!.idempotency_key,
        request_digest: before!.request_digest,
        retry_count: Number(before!.retry_count) + 1,
      });
      expect(await press()).toMatchObject({ status: "sent", called: false });
      expect(p.calls).toHaveLength(2);
    });

    it("an auth record left unanswered is never taken up by the mail schedule, and expires unknown", async () => {
      const s = await side("NoTakeUp");
      const user = await login(s.email);
      useProvider([noAnswer()]);
      const outcome = await deliverAuthMail(
        ask(s, "auth_recovery", { kind: "login", id: user, email: s.email }),
        recoveryMail("Org", LINK),
      );
      expect(outcome).toMatchObject({ called: true, status: "submitting" });
      const [record] = await recordsOf(db, s.tenant);
      await db.query(
        "UPDATE public.email_send_logs SET claimed_at = pg_catalog.clock_timestamp() - INTERVAL '30 minutes' WHERE id = $1",
        [record!.id],
      );
      const part = provider();
      await runMailPart({
        supabaseAdmin: serviceClient(ADMIN_URL) as never,
        deps: mailDeps(ADMIN_URL, part.send),
        limit: 200,
      });
      expect(
        part.calls.filter((c) =>
          String(c.options.idempotencyKey).includes(s.tenant),
        ),
      ).toHaveLength(0);
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        status: "submitting",
      });
      await db.query(
        "UPDATE public.email_send_logs SET requested_at = pg_catalog.clock_timestamp() - INTERVAL '24 hours' WHERE id = $1",
        [record!.id],
      );
      await runMailPart({
        supabaseAdmin: serviceClient(ADMIN_URL) as never,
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
        const outcome = await deliverAuthMail(
          ask(s, "auth_invitation", {
            kind: "typed",
            id: randomUUID(),
            email: typed,
          }),
          invitationMail("Org", LINK, "missionary"),
        );
        expect(outcome.status).toBe("failed");
        const [record] = await recordsOf(db, s.tenant);
        expect(String(record!.error_message)).toContain("[address]");
        expect(String(record!.error_message)).not.toContain("@");
        expect(String(record!.error_message)).not.toContain("%40");
        expect(JSON.stringify(outcome)).not.toContain(address);
      },
    );

    it("fix 3: a provider error quoting addresses with an apostrophe and a sign-in link is stored with no address, no usable part of one, and neither the link's selector nor its verifier", async () => {
      const s = await side("Apostrophe");
      const selector = `sel${randomUUID().replace(/-/g, "")}`;
      const verifier = `ver${randomUUID().replace(/-/g, "")}`;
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
      const outcome = await deliverAuthMail(
        ask(s, "auth_invitation", {
          kind: "typed",
          id: randomUUID(),
          email: s.email,
        }),
        invitationMail("Org", LINK, "missionary"),
      );
      expect(outcome.status).toBe("failed");
      const [record] = await recordsOf(db, s.tenant);
      expect(String(record!.error_message)).toContain("[address]");
      for (const kept of [
        JSON.stringify(await recordsOf(db, s.tenant)),
        JSON.stringify(outcome),
      ]) {
        expect(kept).not.toMatch(/@|example\.com|brien|x'/);
        expect(kept).not.toContain(selector);
        expect(kept).not.toContain(verifier);
      }
    });

    it("a sign-in address changed at the identity provider: the new address finds the login and its donor's refusal, and the old address no longer finds that login, while the profile still holds the old one", async () => {
      const s = await side("Moved");
      const tag = randomUUID().slice(0, 8);
      const before = `p3b2a-before-${tag}@example.test`;
      const after = `p3b2a-after-${tag}@example.test`;
      const user = await login(before);
      await db.query(
        "UPDATE public.donors SET profile_id = $2, do_not_contact = true WHERE id = $1",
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
      const invite = (email: string) =>
        ask(s, "auth_invitation", { kind: "typed", id: randomUUID(), email });

      for (const email of [after, after.toUpperCase()])
        expect(await consentAt(email)).toMatchObject({
          allowed: false,
          reason: "do_not_contact",
          flags: { donor_found: true },
        });
      expect(await refuseAuthMail(invite(after))).toMatchObject({
        status: "suppressed",
        called: false,
        errorCode: "do_not_contact",
      });

      expect(await consentAt(before)).toEqual(
        await consentAt(`p3b2a-none-${tag}@example.test`),
      );
      expect(await refuseAuthMail(invite(before))).toBeNull();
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

    it("the store calls only the suppression and identity keys, the logins at the address and the gateway's open, claim and settle, writes no table, and reads every table by the server's organization", async () => {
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
      const recorder = recording(serviceClient(ADMIN_URL));
      wiring.client = recorder.client;
      try {
        useProvider([accepted(), refused(422), accepted()]);
        for (const purpose of [...SELF_SERVICE, "auth_invitation" as const])
          await authMailConsent({
            tenantId: s.tenant,
            purpose,
            email: s.email,
          });
        await deliverAuthMail(
          ask(s, "auth_recovery", { kind: "login", id: user, email: s.email }),
          recoveryMail("Org", LINK),
        );
        await deliverAuthMail(
          ask(s, "auth_invitation", {
            kind: "typed",
            id: randomUUID(),
            email: s.email,
          }),
          invitationMail("Org", LINK, "staff"),
        );
        await db.query(
          "UPDATE public.donors SET do_not_contact = true WHERE id = $1",
          [s.donor],
        );
        const refusal = await refuseAuthMail(
          ask(s, "auth_invitation", {
            kind: "typed",
            id: randomUUID(),
            email: s.email,
          }),
        );
        expect(refusal?.status).toBe("suppressed");
        expect(JSON.stringify(refusal)).not.toContain(user);
      } finally {
        wiring.client = serviceClient(ADMIN_URL);
      }
      const { log } = recorder;
      expect(new Set(log.functions)).toEqual(new Set(ALLOWED_FUNCTIONS));
      expect(log.writes).toEqual([]);
      const tables = new Set(log.reads.map((read) => read.table));
      expect(tables).toEqual(
        new Set([
          "tenant_email_settings",
          "email_suppressions",
          "donors",
          "account_links",
        ]),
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
