import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { Client, escapeIdentifier } from "pg";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test as vitestTest,
  vi,
} from "vitest";

import {
  SENDER,
  ADMIN_URL,
  IN_MIGRATE_JOB,
  mailSide,
  provider,
  removeMailSides,
} from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";
import {
  deliverMail,
  requestDigest,
} from "../../../../packages/api/src/email/gateway";
import type { MailSubmission } from "../../../../packages/api/src/email/gateway";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

vitestTest.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the local database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "stored mail gateway anchors (20261229010000_mail_gateway_anchors.sql)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let a: MailSide;
    let b: MailSide;
    let sharedLogin: string;
    let membershipA: string;
    let membershipB: string;
    beforeAll(() => db.connect());

    beforeEach(async () => {
      await db.query("BEGIN");
      a = await mailSide(db, "AnchorA");
      b = await mailSide(db, "AnchorB");
      sharedLogin = randomUUID();
      await db.query("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [
        sharedLogin,
        a.email,
      ]);
      await db.query(
        "INSERT INTO public.profiles(id,user_id,email) VALUES($1,$1,$2) ON CONFLICT(id) DO NOTHING",
        [sharedLogin, a.email],
      );

      const membership = async (org: string) =>
        String(
          readRow(
            (
              await db.query(
                "INSERT INTO authz.memberships(user_id,tenant_id,role,staff_role,is_tenant_admin) VALUES($1,$2,'staff','finance',true) RETURNING id",
                [sharedLogin, org],
              )
            ).rows[0],
          ).id,
        );

      membershipA = await membership(a.tenant);
      membershipB = await membership(b.tenant);
    });
    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(() => db.end());

    async function rpc(
      fn: string,
      parameters: unknown[] | Record<string, Json | undefined>,
      expectedOrganization = a.tenant,
    ) {
      const args =
        Array.isArray(parameters) &&
        (fn.endsWith("_anchored") || fn === "mail_prepare_test_request")
          ? [expectedOrganization, ...parameters]
          : parameters;

      await db.query("SAVEPOINT rpc");

      try {
        await db.query("SET LOCAL ROLE service_role");

        const sql = Object.keys(args)
          .map((key, i) =>
            Array.isArray(args)
              ? `$${i + 1}`
              : `${escapeIdentifier(key)} => $${i + 1}`,
          )
          .join(",");

        const { rows } = await db.query(
          `SELECT public.${fn}(${sql}) AS result`,
          Object.values(args),
        );

        await db.query("RESET ROLE");
        await db.query("RELEASE SAVEPOINT rpc");

        return { data: readRow(rows[0]).result, error: null };
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT rpc");
        await db.query("RELEASE SAVEPOINT rpc");
        throw error;
      }
    }

    async function call(
      fn: string,
      args: unknown[],
      expectedOrganization = a.tenant,
    ) {
      return readRow((await rpc(fn, args, expectedOrganization)).data);
    }

    async function linkSourceId(kind: string, selector: string) {
      const { data } = await rpc("mail_link_source_id", [kind, selector]);

      return data === null ? null : readText(data);
    }

    const denied = { code: "42501", message: "mail_anchor_not_found" };

    function request(s: MailSide) {
      return {
        purpose: "receipt",
        source_kind: "staged_gift",
        source_id: s.gift,
        staged_gift_id: s.gift,
        recipient_kind: "donor",
        recipient_id: s.donor,
        submission_key: `receipt/${s.gift}`,
        consent: { allowed: true },
        sender_ready: true,
        request_digest: "a".repeat(64),
      };
    }

    const open = (s: MailSide, patch: Record<string, Json | undefined> = {}) =>
      call(
        "mail_delivery_open_anchored",
        [s.gift, { ...request(s), ...patch }],
        s.tenant,
      );

    const claim = (id: string, source: string) =>
      call("mail_delivery_claim_anchored", [
        id,
        source,
        "a".repeat(64),
        null,
        null,
        null,
        false,
      ]);

    const settle = (id: string, source: string, stamp: string) =>
      call("mail_delivery_settle_anchored", [
        id,
        source,
        "sent",
        "provider-message",
        null,
        null,
        stamp,
      ]);

    const repair = (gift: string, src: string) =>
      call("mail_delivery_repair_anchored", [gift, "receipt", src]);

    async function ledger() {
      return readRows(
        (
          await db.query(
            "SELECT id,tenant_id,status,resend_message_id FROM public.email_send_logs WHERE tenant_id=ANY($1::uuid[]) ORDER BY id",
            [[a.tenant, b.tenant]],
          )
        ).rows,
      );
    }

    it.each(["prepare", "open", "claim", "settle", "repair"] as const)(
      "%s refuses a foreign source and refuses a valid request for a different bound organization",
      async (command) => {
        const member = membershipB;

        const settingId = readRowId(
          (
            await db.query(
              "INSERT INTO public.tenant_email_settings(tenant_id) VALUES($1) RETURNING id",
              [b.tenant],
            )
          ).rows[0],
        );

        const valid = await call("mail_delivery_open", [b.tenant, request(b)]);
        const digest = request(b).request_digest;

        const lease =
          command === "settle" || command === "repair"
            ? await call("mail_delivery_claim", [
                b.tenant,
                valid.id,
                digest,
                null,
                null,
                null,
                false,
              ])
            : null;

        const settleAndResetReceipt = async () => {
          await call("mail_delivery_settle", [
            b.tenant,
            valid.id,
            "sent",
            "test-message",
            null,
            null,
            readText(readRow(lease).claimed_at),
          ]);
          expect(
            (
              await db.query(
                "UPDATE public.staged_gifts SET receipt_status='pending',receipt_send_log_id=NULL WHERE id=$1 RETURNING id",
                [b.gift],
              )
            ).rowCount,
          ).toBe(1);
        };

        if (command === "repair") {
          await settleAndResetReceipt();
        }

        const nonce = randomUUID();
        const absent = randomUUID();

        const invoke = (missing: boolean, expected: string) => {
          switch (command) {
            case "prepare": {
              return call(
                "mail_prepare_test_request",
                [missing ? absent : member, settingId, nonce],
                expected,
              );
            }

            case "open": {
              return call(
                "mail_delivery_open_anchored",
                [
                  missing ? absent : b.gift,
                  { ...request(b), submission_key: `new/${b.gift}` },
                ],
                expected,
              );
            }

            case "claim": {
              return call(
                "mail_delivery_claim_anchored",
                [
                  missing ? absent : valid.id,
                  b.gift,
                  digest,
                  null,
                  null,
                  null,
                  false,
                ],
                expected,
              );
            }

            case "settle": {
              return call(
                "mail_delivery_settle_anchored",
                [
                  missing ? absent : valid.id,
                  b.gift,
                  "sent",
                  "new-message",
                  null,
                  null,
                  readText(readRow(lease).claimed_at),
                ],
                expected,
              );
            }

            case "repair": {
              return call(
                "mail_delivery_repair_anchored",
                [missing ? absent : b.gift, "receipt", b.gift],
                expected,
              );
            }

            default: {
              throw new Error(`Unexpected mail command ${String(command)}`);
            }
          }
        };

        const state = async () =>
          readRow(
            (
              await db.query(
                `SELECT
          nullif(current_setting('app.current_tenant_id',true),'') AS bound,
          (SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM public.email_send_logs l WHERE tenant_id=ANY($1::uuid[])) AS ledger,
          (SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM private.mail_test_requests r WHERE tenant_id=ANY($1::uuid[])) AS requests,
          (SELECT jsonb_agg(to_jsonb(g) ORDER BY id) FROM public.staged_gifts g WHERE tenant_id=ANY($1::uuid[])) AS gifts`,
                [[a.tenant, b.tenant]],
              )
            ).rows[0],
          );

        const assertRefusals = async (
          bound: string | null,
          expected: string,
        ) => {
          const before = await state();
          expect(before.bound).toBe(bound);
          await expect(invoke(true, expected)).rejects.toMatchObject(denied);
          await expect(invoke(false, expected)).rejects.toMatchObject(denied);
          await expect(state()).resolves.toEqual(before);
        };

        await assertRefusals(null, a.tenant);
        await db.query("SAVEPOINT unbound_owner");

        const accepted = {
          prepare: { id: nonce },
          open: { created: true },
          claim: { claimed: true },
          settle: { status: "sent" },
          repair: { repaired: true },
        };

        await expect(invoke(false, b.tenant)).resolves.toMatchObject(
          accepted[command],
        );
        await db.query("ROLLBACK TO SAVEPOINT unbound_owner");
        await db.query("RELEASE SAVEPOINT unbound_owner");
        expect((await open(a)).created).toBe(true);
        await assertRefusals(a.tenant, a.tenant);
        await assertRefusals(a.tenant, b.tenant);
      },
    );

    const senderSettings = () =>
      db.query(
        "SELECT id FROM public.tenant_email_settings WHERE tenant_id=$1",
        [a.tenant],
      );

    const preparedRequests = () =>
      db.query(
        "SELECT id FROM private.mail_test_requests WHERE tenant_id=ANY($1::uuid[]) ORDER BY id",
        [[a.tenant, b.tenant]],
      );

    const testRequest = (id: string) => ({
      purpose: "test_send",
      source_kind: "test_request",
      source_id: id,
      recipient_kind: "typed",
      recipient_id: sharedLogin,
      submission_key: `test-send/${a.tenant}/${id}`,
      sender_ready: true,
      consent: { allowed: true },
      request_digest: "a".repeat(64),
    });

    it("allows an administrator to test a sender before saving any mail settings", async () => {
      expect((await senderSettings()).rows).toEqual([]);

      const nonce = randomUUID();

      const legacy = await call("mail_delivery_open", [
        a.tenant,
        testRequest(nonce),
      ]);

      expect(legacy).toMatchObject({ created: true, status: "pending" });

      const legacyClaim = await call("mail_delivery_claim", [
        a.tenant,
        legacy.id,
        testRequest(nonce).request_digest,
        { allowed: true },
        null,
        null,
        false,
      ]);

      expect(legacyClaim.claimed).toBe(true);

      const next = randomUUID();

      const prepared = await call("mail_prepare_test_request", [
        membershipA,
        null,
        next,
      ]);

      expect(prepared).toEqual({ id: next });

      const anchored = await call("mail_delivery_open_anchored", [
        next,
        testRequest(next),
      ]);

      expect(anchored).toMatchObject({ created: true, status: "pending" });
      expect((await claim(readRowId(anchored), next)).claimed).toBe(true);
      expect((await senderSettings()).rows).toEqual([]);
    });

    it("refuses preparation without settings for active staff who are not an organization administrator", async () => {
      expect((await senderSettings()).rows).toEqual([]);

      const staff = await db.query(
        "UPDATE authz.memberships SET is_tenant_admin=false WHERE id=$1 RETURNING is_active,is_tenant_admin",
        [membershipA],
      );

      expect(staff.rows).toEqual([{ is_active: true, is_tenant_admin: false }]);
      const id = randomUUID();
      await expect(
        call("mail_prepare_test_request", [membershipA, null, id]),
      ).rejects.toMatchObject(denied);
      expect((await preparedRequests()).rows).toEqual([]);
      await expect(ledger()).resolves.toEqual([]);
    });

    it("refuses to open a prepared test after its administrator is revoked", async () => {
      expect((await senderSettings()).rows).toEqual([]);
      const id = randomUUID();
      await expect(
        call("mail_prepare_test_request", [membershipA, null, id]),
      ).resolves.toEqual({ id });

      const revoked = await db.query(
        "UPDATE authz.memberships SET revoked_at=now() WHERE id=$1 RETURNING id,is_active,revoked_at IS NOT NULL AS revoked",
        [membershipA],
      );

      expect(revoked.rows).toEqual([
        { id: membershipA, is_active: false, revoked: true },
      ]);
      await expect(
        call("mail_prepare_test_request", [membershipA, null, randomUUID()]),
      ).rejects.toMatchObject(denied);
      await expect(
        call("mail_delivery_open_anchored", [id, testRequest(id)]),
      ).rejects.toMatchObject(denied);
      expect((await preparedRequests()).rows).toEqual([{ id }]);
      await expect(ledger()).resolves.toEqual([]);
    });

    it("timestamps a test request at creation and preserves its creation time on retry", async () => {
      const nonce = randomUUID();
      const staff = membershipA;

      const settingId = readRowId(
        (
          await db.query(
            "INSERT INTO public.tenant_email_settings(tenant_id) VALUES($1) RETURNING id",
            [a.tenant],
          )
        ).rows[0],
      );

      const prepare = () =>
        call("mail_prepare_test_request", [staff, settingId, nonce]);

      await expect(prepare()).resolves.toEqual({ id: nonce });

      const created = () =>
        db.query(
          "SELECT created_at::text AS stamp,created_at=now() AS uses_database_time FROM private.mail_test_requests WHERE id=$1",
          [nonce],
        );

      const first = await created();
      const databaseStamp: unknown = expect.any(String);

      expect(first.rows).toEqual([
        { stamp: databaseStamp, uses_database_time: true },
      ]);

      const aged = await db.query(
        "UPDATE private.mail_test_requests SET created_at=created_at-interval '1 day' WHERE id=$1 RETURNING created_at::text AS stamp",
        [nonce],
      );

      expect(aged.rowCount).toBe(1);
      await expect(prepare()).resolves.toEqual({ id: nonce });
      expect((await created()).rows).toEqual([
        { stamp: readRow(aged.rows[0]).stamp, uses_database_time: false },
      ]);

      const { rows: columns } = await db.query(
        "SELECT attnotnull,atttypid='timestamptz'::regtype AS correct_type FROM pg_attribute WHERE attrelid='private.mail_test_requests'::regclass AND attname='created_at'",
      );

      expect(readRow(columns[0])).toEqual({
        attnotnull: true,
        correct_type: true,
      });
    });

    it("requires a durable purpose-specific source for notices, tests and sign-in mail", async () => {
      async function id(sql: string, args: unknown[]) {
        return String(
          readRow((await db.query(`${sql} RETURNING id`, args)).rows[0]).id,
        );
      }

      const user = sharedLogin;
      const membership = membershipA;

      const settings = (tenant: string) =>
        id("INSERT INTO public.tenant_email_settings(tenant_id) VALUES($1)", [
          tenant,
        ]);

      const setting = await settings(a.tenant);
      const nonce = randomUUID();

      for (const invalidSetting of [await settings(b.tenant), randomUUID()]) {
        await expect(
          call("mail_prepare_test_request", [
            membership,
            invalidSetting,
            nonce,
          ]),
        ).rejects.toMatchObject(denied);
        expect((await preparedRequests()).rows).toEqual([]);
        await expect(ledger()).resolves.toEqual([]);
      }

      const test = readRowId(
        await call("mail_prepare_test_request", [membership, setting, nonce]),
      );

      expect(test).toBe(nonce);
      await expect(
        call("mail_prepare_test_request", [membership, setting, nonce]),
      ).resolves.toEqual({ id: nonce });
      expect(
        (
          await db.query(
            "SELECT count(*)::int AS ct FROM private.mail_test_requests WHERE membership_id=$1",
            [membership],
          )
        ).rows,
      ).toEqual([{ ct: 1 }]);

      const approval = await id(
        "INSERT INTO public.contribution_correction_requests(tenant_id,donation_id,action_type,reason,source_surface) VALUES($1,$2,'amount_correction','review','api')",
        [a.tenant, a.donation],
      );

      await db.query(
        "INSERT INTO public.contribution_approval_notifications(tenant_id,correction_request_id,recipient_profile_id,channel,kind,dedupe_key) VALUES($1,$2,$3,'email','approval_requested','approval')",
        [a.tenant, approval, user],
      );

      const audit = await id(
        "INSERT INTO public.contribution_operation_audit_events(tenant_id,donation_id,donor_id,operation,source_surface) VALUES($1,$2,$3,'amount_correction','api')",
        [a.tenant, a.donation, a.donor],
      );

      const snapshot = await id(
        "INSERT INTO public.contribution_receipt_snapshots(tenant_id,donation_id,kind) VALUES($1,$2,'email')",
        [a.tenant, a.donation],
      );

      const notice = await id(
        `INSERT INTO public.eve_notification_records(id,tenant_id,channel,destination_class,recipient_profile_id,safe_envelope,dedupe_key,idempotency_key,status,next_attempt_at,delivery_expires_at,retention_category,retention_expires_at) VALUES(gen_random_uuid(),$1,'email','owner',$2,'{"version":"eve-notification-v1","sourceKind":"engineering_monitor","redactionVersion":"eve-notification-redaction-v1"}',repeat('c',64),'notice','pending',now(),now()+interval '1 day','notification_record',now()+interval '1 week')`,
        [a.tenant, user],
      );

      const invitation = await id(
        "INSERT INTO public.membership_invitations(tenant_id,email,role,purpose,delivery_mode,selector,verifier_digest,invited_by,reason,expires_at) VALUES($1,$2,'missionary','member_invite','email',replace(gen_random_uuid()::text,'-',''),decode(repeat('00',32),'hex'),$3,'test',now()+interval '1 day')",
        [a.tenant, a.email, user],
      );

      const link = async (kind: string, email = a.email) =>
        await id(
          "INSERT INTO public.protected_action_links(tenant_id,kind,surface,host,name_generation,recipient_user_id,recipient_email_normalized,recipient_epoch,selector,verifier_digest_version,verifier_digest,expires_at,status) VALUES($1,$2,'staff','example.test',0,$3,$4,0,substr(repeat(replace(gen_random_uuid()::text,'-',''),2),1,43),1,decode(repeat('00',32),'hex'),now()+interval '15 minutes','issued')",
          [a.tenant, kind, user, email],
        );

      const recovery = await link("recovery");

      const selectors = readRow(
        (
          await db.query(
            "SELECT i.selector AS invitation,l.selector AS link FROM public.membership_invitations i CROSS JOIN public.protected_action_links l WHERE i.id=$1 AND l.id=$2",
            [invitation, recovery],
          )
        ).rows[0],
      );

      await expect(
        linkSourceId("invitation", readText(selectors.invitation)),
      ).resolves.toBe(invitation);
      await expect(
        linkSourceId("registration", readText(selectors.link)),
      ).resolves.toBeNull();
      expect(
        (
          await db.query(
            "SELECT has_column_privilege('service_role','public.membership_invitations','id','SELECT') AS invitation,has_column_privilege('service_role','public.protected_action_links','id','SELECT') AS link",
          )
        ).rows,
      ).toEqual([{ invitation: false, link: false }]);

      const current = await link("address_change_current");
      const fresh = await link("address_change_new", "new@example.test");

      const changed = await id(
        "INSERT INTO private.login_address_changes(tenant_id,user_id,current_email_normalized,new_email_normalized,recipient_epoch,current_link_id,new_link_id,current_recorded_at,new_recorded_at,recorded_at,finished_at,status) VALUES($1,$2,$3,'new@example.test',0,$4,$5,now(),now(),now(),now(),'applied')",
        [a.tenant, user, a.email, current, fresh],
      );

      const stableKeys = new Map(
        Object.entries({
          receipt: `donation-receipt/${a.tenant}/${a.donation}/${a.gift}`,
          updated_receipt: `contribution-receipt-snapshot/${a.tenant}/${snapshot}/email`,
          correction_notice: `correction-notification/${a.tenant}/${audit}/${a.donor}/amount/default`,
          approval_notice: `approval-notification/${a.tenant}/approval`,
          operator_notification: "notice",
          auth_address_changed: `auth/${a.tenant}/${changed}/auth_address_changed`,
        }),
      );

      await db.query("SET LOCAL ROLE service_role");

      const routing = await db.query(
        "SELECT id,tenant_id,kind,purpose FROM tenant_guard.mail_gateway_anchors WHERE id=ANY($1::uuid[]) ORDER BY kind,purpose",
        [[invitation, recovery, changed, membership]],
      );

      const columns = await db.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema='tenant_guard' AND table_name='mail_gateway_anchors' ORDER BY ordinal_position",
      );

      await db.query("RESET ROLE");
      expect(columns.rows.map((r) => readRow(r).column_name)).toEqual([
        "tenant_id",
        "id",
        "kind",
        "purpose",
      ]);
      expect(routing.rows).toEqual([
        {
          id: changed,
          tenant_id: a.tenant,
          kind: "address_change",
          purpose: "auth_address_changed",
        },
        {
          id: invitation,
          tenant_id: a.tenant,
          kind: "auth_request",
          purpose: "auth_invitation",
        },
        {
          id: recovery,
          tenant_id: a.tenant,
          kind: "auth_request",
          purpose: "auth_recovery",
        },
        {
          id: membership,
          tenant_id: a.tenant,
          kind: "membership",
          purpose: "auth_account_address",
        },
        {
          id: membership,
          tenant_id: a.tenant,
          kind: "membership",
          purpose: "auth_account_closure",
        },
        {
          id: membership,
          tenant_id: a.tenant,
          kind: "membership",
          purpose: "auth_address_change_current",
        },
        {
          id: membership,
          tenant_id: a.tenant,
          kind: "membership",
          purpose: "auth_address_change_new",
        },
      ]);

      const examples = [
        ["receipt", "staged_gift", a.gift, "donor", a.donor],
        ["updated_receipt", "receipt_snapshot", snapshot, "donor", a.donor],
        ["approval_notice", "correction_request", approval, "profile", user],
        ["correction_notice", "operation_audit_event", audit, "donor", a.donor],
        [
          "operator_notification",
          "operator_notification",
          notice,
          "profile",
          user,
        ],
        ["test_send", "test_request", test, "typed", user],
        ["auth_invitation", "auth_request", invitation, "typed", user],
        ["auth_address_changed", "address_change", changed, "login", user],
        ["auth_recovery", "auth_request", recovery, "login", user],
        [
          "auth_registration",
          "auth_request",
          await link("registration"),
          "login",
          user,
        ],
        ["auth_address_change_current", "auth_request", current, "login", user],
        ["auth_address_change_new", "auth_request", fresh, "typed", user],
      ] as const;

      for (const [purpose, kind, source, recipientKind, who] of examples) {
        const req = {
          ...request(a),
          purpose,
          source_kind: kind,
          source_id: source,
          recipient_kind: recipientKind,
          recipient_id: who,
          staged_gift_id:
            purpose === "updated_receipt" || purpose === "receipt"
              ? a.gift
              : null,
          submission_key:
            stableKeys.get(purpose) ?? `${purpose}/${randomUUID()}`,
          follow_up: [
            "receipt",
            "updated_receipt",
            "auth_address_changed",
          ].includes(purpose),
        };

        await db.query("SAVEPOINT caller_cutover");

        const email =
          purpose === "auth_address_change_new" ? "new@example.test" : a.email;

        const content = { subject: purpose, text: purpose, html: purpose };

        const submission: MailSubmission = {
          tenantId: a.tenant,
          purpose,
          source: { kind, id: source },
          stagedGiftId: req.staged_gift_id,
          recipient: {
            kind: recipientKind,
            id: who,
            email,
            name: null,
            donorId: recipientKind === "donor" ? who : null,
          },
          submissionKey: req.submission_key,
          followUp: req.follow_up,
          metadata: {},
          content: () => content,
        };

        const recorder = provider();

        const deliver = (tenantId: string, sourceId: string) =>
          deliverMail(
            { rpc },
            { ...submission, tenantId, source: { kind, id: sourceId } },
            {
              readSender: async (tenant) => {
                expect(tenant).toBe(tenantId);

                return SENDER;
              },
              evaluateConsent: async (input) => {
                expect(input).toMatchObject({ tenantId, email });

                return {
                  allowed: true,
                  reason: null,
                  suppression_type: null,
                  flags: {
                    donor_found: recipientKind === "donor",
                    do_not_email: false,
                    do_not_contact: false,
                  },
                  suppressions: [],
                  message_type: "transactional",
                  rule_version: "fixture",
                };
              },
              sendEmail: recorder.send,
            },
          );

        const before = await ledger();
        await expect(deliver(b.tenant, source), purpose).rejects.toMatchObject(
          denied,
        );
        await expect(
          deliver(b.tenant, randomUUID()),
          purpose,
        ).rejects.toMatchObject(denied);
        await expect(ledger()).resolves.toEqual(before);
        expect(recorder.calls).toHaveLength(0);

        const prior = stableKeys.get(purpose)
          ? await call("mail_delivery_open", [
              a.tenant,
              {
                ...req,
                request_digest: requestDigest(submission, SENDER, content),
              },
            ])
          : null;

        const sent = await deliver(a.tenant, source);

        const verifyDelivery = () => {
          expect(sent, purpose).toMatchObject({
            status: "sent",
            called: true,
            created: prior === null,
          });

          if (prior === null) {
            return;
          }

          expect(sent.recordId).toBe(readRowId(prior));
        };

        verifyDelivery();
        await expect(deliver(a.tenant, source)).resolves.toMatchObject({
          status: "sent",
          called: false,
          recordId: sent.recordId,
        });
        expect(recorder.calls.map((c) => c.options)).toMatchObject([
          { to: { email }, idempotencyKey: req.submission_key },
        ]);
        await expect(ledger()).resolves.toContainEqual({
          id: sent.recordId,
          tenant_id: a.tenant,
          status: "sent",
          resend_message_id: sent.messageId,
        });
        await db.query("ROLLBACK TO SAVEPOINT caller_cutover");
        await db.query("RELEASE SAVEPOINT caller_cutover");
        await expect(
          call("mail_delivery_open_anchored", [
            source,
            { ...req, recipient_id: b.donor },
          ]),
        ).rejects.toMatchObject(denied);

        const replayStableDelivery = async (tenantId: string) => {
          const pendingDelivery = await call("mail_delivery_open", [
            tenantId,
            req,
          ]);

          expect(pendingDelivery).toMatchObject({
            created: true,
            status: "pending",
            submission_key: req.submission_key,
          });

          const replay = await call("mail_delivery_open_anchored", [
            source,
            req,
          ]);

          expect(replay).toMatchObject({
            id: pendingDelivery.id,
            created: false,
            status: "pending",
            submission_key: pendingDelivery.submission_key,
          });

          if (purpose !== "receipt") {
            return;
          }

          const recovered = await call("mail_delivery_open_anchored", [
            source,
            {
              ...req,
              submission_key: pendingDelivery.submission_key,
              follow_up: false,
              resend_of: null,
            },
          ]);

          expect(recovered).toMatchObject({
            id: pendingDelivery.id,
            created: false,
            submission_key: pendingDelivery.submission_key,
          });
        };

        const verifyNewDelivery = async () => {
          await expect(
            call("mail_delivery_open_anchored", [source, req]),
          ).resolves.toMatchObject({ created: true, status: "pending" });
        };

        await (stableKeys.get(purpose)
          ? replayStableDelivery(a.tenant)
          : verifyNewDelivery());
      }

      for (const [purpose, recipientKind] of [
        ["auth_address_change_current", "login"],
        ["auth_address_change_new", "typed"],
      ]) {
        const refused = {
          ...request(a),
          purpose,
          source_kind: "auth_request",
          metadata: { anchor_kind: "membership" },
          source_id: membership,
          recipient_id: user,
          recipient_kind: recipientKind,
          staged_gift_id: null,
          submission_key: `${purpose}/${membership}`,
        };

        await expect(
          call("mail_delivery_open_anchored", [membership, refused]),
        ).rejects.toMatchObject(denied);
        await expect(
          call("mail_delivery_open_anchored", [
            membership,
            { ...refused, consent: { allowed: false, reason: "suppressed" } },
          ]),
        ).resolves.toMatchObject({ created: true, status: "suppressed" });
      }

      expect((await ledger()).map((r) => r.tenant_id)).toEqual(
        Array.from({ length: examples.length + 2 }, () => a.tenant),
      );

      const testDelivery = await db.query(
        "SELECT id,idempotency_key FROM public.email_send_logs WHERE tenant_id=$1 AND purpose='test_send' AND source_id=$2",
        [a.tenant, test],
      );

      expect(testDelivery.rowCount).toBe(1);
      const deliveryId = readRowId(testDelivery.rows[0]);
      const before = await ledger();

      const reopenTest = () =>
        call("mail_delivery_open_anchored", [
          test,
          {
            ...request(a),
            purpose: "test_send",
            source_kind: "test_request",
            source_id: test,
            staged_gift_id: null,
            recipient_kind: "typed",
            recipient_id: user,
            submission_key: readRow(testDelivery.rows[0]).idempotency_key,
          },
        ]);

      await db.query("SAVEPOINT sender_setting");
      expect(
        (
          await db.query(
            "DELETE FROM public.tenant_email_settings WHERE id=$1 RETURNING id",
            [setting],
          )
        ).rowCount,
      ).toBe(1);
      await expect(reopenTest()).resolves.toMatchObject({
        id: deliveryId,
        created: false,
      });
      await expect(ledger()).resolves.toEqual(before);
      await db.query("ROLLBACK TO SAVEPOINT sender_setting");
      expect(
        (
          await db.query(
            "UPDATE authz.memberships SET is_active=false WHERE id=$1 RETURNING id",
            [membership],
          )
        ).rowCount,
      ).toBe(1);
      await expect(reopenTest()).rejects.toMatchObject(denied);
      await expect(ledger()).resolves.toEqual(before);
      await db.query("ROLLBACK TO SAVEPOINT sender_setting");
      const lease = await claim(deliveryId, test);
      expect(lease.claimed).toBe(true);
      expect(
        (
          await db.query(
            "DELETE FROM public.tenant_email_settings WHERE id=$1 RETURNING id",
            [setting],
          )
        ).rowCount,
      ).toBe(1);
      await expect(
        settle(deliveryId, test, readText(lease.claimed_at)),
      ).resolves.toMatchObject({
        status: "sent",
        message_id: "provider-message",
      });
      expect(
        (await ledger()).find((row) => row.id === deliveryId),
      ).toMatchObject({
        status: "sent",
        resend_message_id: "provider-message",
      });
    });

    it("requires the correction notice’s stored gift and correction to belong to the audited donation", async () => {
      const otherDonationId = readRowId(
        (
          await db.query(
            "INSERT INTO public.donations(tenant_id,donor_id,amount,currency,status) VALUES($1,$2,2500,'usd','completed') RETURNING id",
            [a.tenant, a.donor],
          )
        ).rows[0],
      );

      const auditId = readRowId(
        (
          await db.query(
            "INSERT INTO public.contribution_operation_audit_events(tenant_id,donation_id,donor_id,staged_gift_id,operation,source_surface) VALUES($1,$2,$3,$4,'amount_correction','api') RETURNING id",
            [a.tenant, a.donation, a.donor, a.gift],
          )
        ).rows[0],
      );

      const notice = () =>
        call("mail_delivery_open_anchored", [
          auditId,
          {
            ...request(a),
            purpose: "correction_notice",
            source_kind: "operation_audit_event",
            source_id: auditId,
            staged_gift_id: null,
            submission_key: `notice/${auditId}`,
          },
        ]);

      const moveGift = (donation: string) =>
        db.query(
          "UPDATE public.staged_gifts SET donation_id=$2 WHERE id=$1 RETURNING id",
          [a.gift, donation],
        );

      expect((await moveGift(otherDonationId)).rowCount).toBe(1);
      await expect(notice()).rejects.toMatchObject(denied);
      expect((await moveGift(a.donation)).rowCount).toBe(1);

      const correctionId = readRowId(
        (
          await db.query(
            "INSERT INTO public.contribution_corrections(tenant_id,donation_id,correction_type,reason,source_surface) VALUES($1,$2,'amount_correction','correction','api') RETURNING id",
            [a.tenant, a.donation],
          )
        ).rows[0],
      );

      expect(
        (
          await db.query(
            "UPDATE public.contribution_operation_audit_events SET staged_gift_id=$2,correction_id=$3 WHERE id=$1 RETURNING id",
            [auditId, a.gift, correctionId],
          )
        ).rowCount,
      ).toBe(1);
      expect(
        (
          await db.query(
            "UPDATE public.contribution_corrections SET donation_id=$2 WHERE id=$1 RETURNING id",
            [correctionId, otherDonationId],
          )
        ).rowCount,
      ).toBe(1);
      await expect(notice()).rejects.toMatchObject(denied);
      await expect(ledger()).resolves.toEqual([]);
      expect(
        (
          await db.query(
            "UPDATE public.contribution_operation_audit_events SET correction_id=NULL WHERE id=$1 RETURNING id",
            [auditId],
          )
        ).rowCount,
      ).toBe(1);
      await expect(notice()).resolves.toMatchObject({
        created: true,
        status: "pending",
      });
    });

    it("pins the owners, execution modes and exact grants of both halves of every worker entry", async () => {
      const names = [
        "mail_delivery_claim_anchored",
        "mail_delivery_open_anchored",
        "mail_delivery_repair_anchored",
        "mail_delivery_settle_anchored",
        "mail_prepare_test_request",
      ];

      const { rows } = await db.query(
        `SELECT n.nspname AS schema,p.proname AS name,pg_get_userbyid(p.proowner) AS owner,p.prosecdef AS definer,p.proconfig AS settings,
        ARRAY(SELECT CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END
          FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.privilege_type='EXECUTE' ORDER BY 1) AS grantees
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','tenant_guard') AND p.proname=ANY($1::text[]) ORDER BY 1,2`,
        [names],
      );

      expect(rows).toEqual(
        ["public", "tenant_guard"].flatMap((schema) =>
          names.map((name) => ({
            schema,
            name,
            owner: schema === "public" ? "postgres" : "tenant_guard",
            definer: schema === "tenant_guard",
            settings: ['search_path=""'],
            grantees:
              schema === "public"
                ? ["postgres", "service_role"]
                : ["service_role", "tenant_guard"],
          })),
        ),
      );
    });

    it("the database binds a profile to its own login and only the issuer's profile can anchor an invitation", async () => {
      const issuer = randomUUID();
      const other = randomUUID();

      for (const user of [issuer, other]) {
        await db.query("INSERT INTO auth.users(id) VALUES($1)", [user]);
      }

      await db.query("SAVEPOINT unequal_profile");
      await expect(
        db.query("INSERT INTO public.profiles(id,user_id) VALUES($1,$2)", [
          issuer,
          other,
        ]),
      ).rejects.toMatchObject({
        code: "23514",
        constraint: "profiles_user_id_matches_id",
      });
      await db.query("ROLLBACK TO SAVEPOINT unequal_profile");

      for (const user of [issuer, other]) {
        await db.query(
          "INSERT INTO public.profiles(id,user_id) VALUES($1,$1) ON CONFLICT(id) DO NOTHING",
          [user],
        );

        for (const org of [a, b]) {
          await db.query(
            "INSERT INTO authz.memberships(user_id,tenant_id,role,staff_role,is_tenant_admin) VALUES($1,$2,'staff','finance',true)",
            [user, org.tenant],
          );
        }
      }

      const invitationId = readRowId(
        (
          await db.query(
            "INSERT INTO public.membership_invitations(tenant_id,email,role,purpose,delivery_mode,selector,verifier_digest,invited_by,reason,expires_at) VALUES($1,$2,'missionary','member_invite','email',replace(gen_random_uuid()::text,'-',''),decode(repeat('00',32),'hex'),$3,'test',now()+interval '1 day') RETURNING id",
            [a.tenant, a.email, issuer],
          )
        ).rows[0],
      );

      const invite = (profile: string) =>
        call("mail_delivery_open_anchored", [
          invitationId,
          {
            ...request(a),
            purpose: "auth_invitation",
            source_kind: "auth_request",
            source_id: invitationId,
            staged_gift_id: null,
            recipient_kind: "typed",
            recipient_id: profile,
          },
        ]);

      await expect(invite(other)).rejects.toMatchObject(denied);
      await expect(ledger()).resolves.toEqual([]);
      await expect(invite(issuer)).resolves.toMatchObject({ created: true });
    });

    it("returns the legacy gift to its posting isolation after a receipt command", async () => {
      const scope = async () =>
        readRow(
          (
            await db.query(
              "SELECT nullif(current_setting('app.mail_receipt_gift',true),'') AS gift",
            )
          ).rows[0],
        ).gift;

      const result = await open(a);
      expect(result.created).toBe(true);
      await expect(scope()).resolves.toBeNull();
      const lease = await claim(readRowId(result), a.gift);
      expect(lease.claimed).toBe(true);
      await expect(scope()).resolves.toBeNull();
      await expect(
        settle(readRowId(result), a.gift, readText(lease.claimed_at)),
      ).resolves.toMatchObject({
        status: "sent",
      });
      await expect(scope()).resolves.toBeNull();
      await repair(a.gift, a.gift);
      await expect(scope()).resolves.toBeNull();

      await db.query("SET LOCAL ROLE service_role");
      await db.query(
        `DO $test$ BEGIN
          PERFORM public.mail_delivery_repair_anchored('${a.tenant}', '${a.gift}', 'unsupported', '${a.gift}');
          RAISE EXCEPTION 'expected the worker to refuse after setting the gift';
        EXCEPTION WHEN insufficient_privilege THEN
          IF SQLERRM <> 'mail_anchor_not_found' THEN RAISE; END IF;
        END $test$`,
      );
      await expect(scope()).resolves.toBeNull();
      await db.query("RESET ROLE");
      await db.query("SET LOCAL ROLE tenant_guard");
      expect(
        (
          await db.query("SELECT id FROM public.staged_gifts WHERE id=$1", [
            a.gift,
          ])
        ).rows,
      ).toEqual([]);
      await db.query("RESET ROLE");
    });

    it("a correction notice waits for its donation before taking the gift or correction lock", async () => {
      const posting = new Client({ connectionString: ADMIN_URL });
      const notice = new Client({ connectionString: ADMIN_URL });
      await Promise.all([posting.connect(), notice.connect()]);
      let side: MailSide | undefined;
      let opened: Promise<unknown> | undefined;

      try {
        side = await mailSide(posting, "NoticeOrder");

        const correctionId = readRowId(
          (
            await posting.query(
              "INSERT INTO public.contribution_corrections(tenant_id,donation_id,staged_gift_id,correction_type,reason,source_surface) VALUES($1,$2,$3,'amount_correction','fixture','api') RETURNING id",
              [side.tenant, side.donation, side.gift],
            )
          ).rows[0],
        );

        const eventId = readRowId(
          (
            await posting.query(
              "INSERT INTO public.contribution_operation_audit_events(tenant_id,donation_id,donor_id,staged_gift_id,correction_id,operation,source_surface) VALUES($1,$2,$3,$4,$5,'amount_correction','api') RETURNING id",
              [side.tenant, side.donation, side.donor, side.gift, correctionId],
            )
          ).rows[0],
        );

        const req = {
          ...request(side),
          purpose: "correction_notice",
          source_kind: "operation_audit_event",
          source_id: eventId,
          staged_gift_id: null,
        };

        await posting.query("BEGIN");
        await posting.query(
          "SELECT id FROM public.donations WHERE id=$1 FOR UPDATE",
          [side.donation],
        );

        const workerPid = readInteger(
          readRow(
            (await notice.query("SELECT pg_backend_pid() AS worker")).rows[0],
          ).worker,
        );

        await notice.query("BEGIN");
        await notice.query("SET LOCAL ROLE service_role");
        await notice.query("SET LOCAL statement_timeout='15s'");

        const openNotice = async (tenant: string) => {
          let response;

          try {
            response = await notice.query(
              "SELECT public.mail_delivery_open_anchored($1,$2,$3) AS result",
              [tenant, eventId, req],
            );
          } catch (error) {
            return error;
          }

          return readRow(response.rows[0]).result;
        };

        opened = openNotice(side.tenant);
        await vi.waitFor(
          async () => {
            const { rows } = await posting.query(
              "SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS waiting",
              [workerPid],
            );

            expect(readRow(rows[0]).waiting).toBe(true);
          },
          { timeout: 8000 },
        );
        expect(
          (
            await posting.query(
              "SELECT id FROM public.staged_gifts WHERE id=$1 FOR UPDATE NOWAIT",
              [side.gift],
            )
          ).rows,
        ).toHaveLength(1);
        expect(
          (
            await posting.query(
              "SELECT id FROM public.contribution_corrections WHERE id=$1 FOR UPDATE NOWAIT",
              [correctionId],
            )
          ).rows,
        ).toHaveLength(1);
        await posting.query("COMMIT");
        await expect(opened).resolves.toMatchObject({
          created: true,
          status: "pending",
        });
      } finally {
        await posting.query("ROLLBACK");
        await opened;
        await notice.query("ROLLBACK");

        if (side) {
          await posting.query(
            "DELETE FROM public.contribution_operation_audit_events WHERE tenant_id=$1",
            [side.tenant],
          );
          await posting.query(
            "DELETE FROM public.contribution_corrections WHERE tenant_id=$1",
            [side.tenant],
          );
          await removeMailSides(posting, [side]);
        }

        await Promise.all([posting.end(), notice.end()]);
      }

      expect(
        (
          await db.query(
            "SELECT 1 FROM private.donor_email_provenance WHERE tenant_id=$1",
            [side.tenant],
          )
        ).rows,
      ).toEqual([]);
    });

    it("an original and its replacement can both record a refusal while a gift update is waiting", async () => {
      const blocker = new Client({ connectionString: ADMIN_URL });
      const label = `w8t-receipt-${randomUUID()}`;

      const workers = [0, 1].map(
        () =>
          new Client({
            connectionString: ADMIN_URL,
            application_name: label,
          }),
      );

      await Promise.all([blocker, ...workers].map((c) => c.connect()));
      let side: MailSide | undefined;
      let pending: Promise<PromiseSettledResult<unknown>[]> | undefined;

      try {
        side = await mailSide(blocker, "ConcurrentAnchor");

        const snapshotId = readRowId(
          (
            await blocker.query(
              "INSERT INTO public.contribution_receipt_snapshots(tenant_id,donation_id,kind) VALUES($1,$2,'email') RETURNING id",
              [side.tenant, side.donation],
            )
          ).rows[0],
        );

        const receiptTenant = side.tenant;

        const req = {
          ...request(side),
          consent: { allowed: false, reason: "suppressed" },
        };

        const replacement = {
          ...req,
          purpose: "updated_receipt",
          source_kind: "receipt_snapshot",
          source_id: snapshotId,
          submission_key: `updated/${snapshotId}`,
        };

        await blocker.query("BEGIN");
        await blocker.query(
          "SELECT id FROM public.staged_gifts WHERE id=$1 FOR SHARE",
          [side.gift],
        );
        pending = Promise.allSettled(
          [req, replacement].map(async (r, i) => {
            const c = workers[i];
            assert.isDefined(c);
            await c.query("BEGIN");

            try {
              await c.query("SET LOCAL statement_timeout='12s'");
              await c.query("SET LOCAL ROLE service_role");

              const { rows } = await c.query(
                "SELECT public.mail_delivery_open_anchored($1,$2,$3) AS record",
                [receiptTenant, r.source_id, r],
              );

              await c.query("COMMIT");

              return readRow(readRow(rows[0]).record);
            } catch (error) {
              await c.query("ROLLBACK");
              throw error;
            }
          }),
        );
        await vi.waitFor(
          async () => {
            await db.query("SELECT pg_stat_clear_snapshot()");

            const { rows } = await db.query(
              "SELECT count(*)::int n FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'",
              [label],
            );

            expect(readRow(rows[0]).n).toBe(2);
          },
          { timeout: 5000 },
        );
        await blocker.query("COMMIT");

        await expect(pending).resolves.toEqual(
          [0, 1].map(() => {
            const value: unknown = expect.objectContaining({
              created: true,
              status: "suppressed",
            });

            return { status: "fulfilled", value };
          }),
        );
      } finally {
        await blocker.query("ROLLBACK");
        await pending;

        if (side) {
          await removeMailSides(blocker, [side]);
        }

        await Promise.all([blocker, ...workers].map((c) => c.end()));
      }
    });

    it("an implicit follow-up cannot attach a prior delivery for a different donor", async () => {
      const original = await open(a);
      expect(
        (
          await db.query(
            "UPDATE public.email_send_logs SET status='failed' WHERE id=$1 RETURNING id",
            [original.id],
          )
        ).rowCount,
      ).toBe(1);

      const donorId = readRowId(
        (
          await db.query(
            "WITH p AS (INSERT INTO public.parties(tenant_id,display_name) VALUES($1,'New recipient') RETURNING id) INSERT INTO public.donors(tenant_id,party_id,name,email) SELECT $1,p.id,'New recipient','new@example.test' FROM p RETURNING id",
            [a.tenant],
          )
        ).rows[0],
      );

      for (const [table, id] of [
        ["donations", a.donation],
        ["staged_gifts", a.gift],
      ]) {
        const result = await db.query(
          `UPDATE public.${table} SET donor_id=$2 WHERE id=$1 RETURNING id`,
          [id, donorId],
        );

        expect(result.rowCount).toBe(1);
      }

      const before = await ledger();
      await expect(
        open(a, { recipient_id: donorId, follow_up: true }),
      ).rejects.toMatchObject(denied);
      await expect(ledger()).resolves.toEqual(before);
    });

    it("the private source check uses the organization already entered by its worker", async () => {
      await open(a);
      await db.query("SET LOCAL ROLE tenant_guard");

      const check = (s: MailSide) =>
        db.query("SELECT private.require_mail_source($1,$2,$3)", [
          s.tenant,
          s.gift,
          request(s),
        ]);

      await check(a);
      await db.query("SAVEPOINT foreign_source");
      await expect(check(b)).rejects.toMatchObject(denied);
      await db.query("ROLLBACK TO SAVEPOINT foreign_source");
      await db.query("RESET ROLE");
      await expect(ledger()).resolves.toHaveLength(1);
    });

    it("a worker transaction already bound to one organization treats another complete source as absent", async () => {
      await open(a);
      const expected = await ledger();
      await expect(open(b)).rejects.toMatchObject(denied);
      await expect(
        call("mail_delivery_open_anchored", [randomUUID(), request(b)]),
      ).rejects.toMatchObject(denied);
      await expect(ledger()).resolves.toEqual(expected);
    });

    it("the gateway calls the recording provider once only after the stored source authorizes the claim", async () => {
      const recorder = provider();

      const submit = (source: MailSide, recipient = source) =>
        deliverMail(
          { rpc },
          {
            tenantId: a.tenant,
            purpose: "receipt",
            source: { kind: "staged_gift", id: source.gift },
            stagedGiftId: source.gift,
            recipient: {
              kind: "donor",
              id: recipient.donor,
              donorId: recipient.donor,
              email: recipient.email,
              name: null,
            },
            submissionKey: `receipt/${source.gift}`,
            followUp: false,
            metadata: {},
            content: () => ({
              subject: "Receipt",
              html: "receipt",
              text: "receipt",
            }),
          },
          {
            readSender: async (tenant) => {
              expect(tenant).toBe(a.tenant);

              return SENDER;
            },
            sendEmail: recorder.send,
            evaluateConsent: async (input) => {
              expect(input).toMatchObject({
                tenantId: a.tenant,
                email: recipient.email,
              });

              return {
                allowed: true,
                reason: null,
                suppression_type: null,
                flags: {
                  donor_found: true,
                  do_not_email: false,
                  do_not_contact: false,
                },
                suppressions: [],
                message_type: "transactional",
                rule_version: "fixture",
              };
            },
          },
        );

      await expect(submit(b)).rejects.toMatchObject(denied);
      await expect(submit({ ...b, gift: randomUUID() })).rejects.toMatchObject(
        denied,
      );
      await expect(submit(a, b)).rejects.toMatchObject(denied);
      expect(recorder.calls).toHaveLength(0);
      await expect(ledger()).resolves.toEqual([]);
      await expect(submit(a)).resolves.toMatchObject({
        status: "sent",
        called: true,
      });
      await expect(submit(a)).resolves.toMatchObject({
        status: "sent",
        called: false,
      });
      expect(recorder.calls).toHaveLength(1);
      expect(recorder.calls[0]?.options.to).toMatchObject({ email: a.email });
      await expect(ledger()).resolves.toHaveLength(1);
    });

    async function reassignGiftDonor(side: MailSide) {
      const changed = await db.query(
        `WITH party AS (
           INSERT INTO public.parties(tenant_id,display_name) VALUES ($1,'Reassigned') RETURNING id
         ), donor AS (
           INSERT INTO public.donors(tenant_id,party_id,name,email)
           SELECT $1,id,'Reassigned',$3 FROM party RETURNING id
         )
         UPDATE public.staged_gifts SET donor_id=donor.id FROM donor
          WHERE staged_gifts.tenant_id=$1 AND staged_gifts.id=$2 RETURNING staged_gifts.id`,
        [side.tenant, side.gift, "reassigned@example.test"],
      );

      expect(changed.rowCount).toBe(1);
    }

    it("uses the ordinary claim decision when the digest still matches but the donor has changed", async () => {
      const id = readRowId(await open(a));
      await reassignGiftDonor(a);
      await db.query("SAVEPOINT original_decision");

      const legacy = await call("mail_delivery_claim", [
        a.tenant,
        id,
        request(a).request_digest,
        null,
        null,
        null,
        false,
      ]);

      expect(legacy).toMatchObject({
        claimed: false,
        status: "not_sent",
        error_code: "receipt_recipient_changed",
      });
      const expected = await ledger();
      await db.query("ROLLBACK TO SAVEPOINT original_decision");
      await expect(claim(id, a.gift)).resolves.toEqual(legacy);
      await expect(ledger()).resolves.toEqual(expected);
    });

    it("records a late accepted message without an owning claim stamp as the earlier settle does", async () => {
      const id = readRowId(await open(a));
      expect((await claim(id, a.gift)).claimed).toBe(true);
      const report = ["sent", "late-message", null, null, null];
      await db.query("SAVEPOINT original_answer");

      const legacy = await call("mail_delivery_settle", [
        a.tenant,
        id,
        ...report,
      ]);

      expect(legacy).toMatchObject({
        status: "sent",
        message_id: "late-message",
        current_claim: false,
      });
      const expected = await ledger();
      await db.query("ROLLBACK TO SAVEPOINT original_answer");
      await expect(
        call("mail_delivery_settle_anchored", [id, a.gift, ...report]),
      ).resolves.toEqual(legacy);
      await expect(ledger()).resolves.toEqual(expected);
    });

    it("preserves the no-send recovery answer after the stored gift changes donors", async () => {
      const id = readRowId(await open(a));
      await reassignGiftDonor(a);
      await db.query("SAVEPOINT before_recovery");

      const legacy = await call("mail_delivery_claim", [
        a.tenant,
        id,
        "",
        null,
        null,
        null,
        false,
      ]);

      expect(legacy).toMatchObject({ claimed: false, status: "unknown" });
      const expected = await ledger();
      await db.query("ROLLBACK TO SAVEPOINT before_recovery");
      await expect(
        call("mail_delivery_claim_anchored", [
          id,
          a.gift,
          "",
          null,
          null,
          null,
          false,
        ]),
      ).resolves.toMatchObject({ claimed: false, status: "unknown" });
      await expect(ledger()).resolves.toEqual(expected);
    });

    it("records provider acceptance on the claimed delivery when the gift changes donors during submission", async () => {
      const id = readRowId(await open(a));
      const lease = await claim(id, a.gift);
      expect(lease.claimed).toBe(true);
      const recorder = provider();

      const result = await recorder.send("fixture", {
        from: { email: "sender@example.test" },
        to: { email: a.email },
        subject: "Receipt",
        text: "Receipt",
        html: "Receipt",
        idempotencyKey: readText(lease.submission_key),
      });

      expect(result.success).toBe(true);
      expect(recorder.calls).toHaveLength(1);
      await reassignGiftDonor(a);
      await db.query("SAVEPOINT before_settle");
      const reported = ["sent", result.messageId, null, null, lease.claimed_at];

      const legacy = await call("mail_delivery_settle", [
        a.tenant,
        id,
        ...reported,
      ]);

      expect(legacy).toMatchObject({
        status: "sent",
        message_id: result.messageId,
      });
      const expected = await ledger();
      await db.query("ROLLBACK TO SAVEPOINT before_settle");
      await expect(
        call("mail_delivery_settle_anchored", [id, a.gift, ...reported]),
      ).resolves.toMatchObject({
        status: "sent",
        message_id: result.messageId,
      });
      await expect(ledger()).resolves.toEqual(expected);
      expect(recorder.calls).toHaveLength(1);
    });

    it("keeps an old invitation delivery and sends two later calls for the same invitation under separate keys", async () => {
      const login = sharedLogin;

      const inviteId = readRowId(
        (
          await db.query(
            "INSERT INTO public.membership_invitations(tenant_id,email,role,purpose,delivery_mode,selector,verifier_digest,invited_by,reason,expires_at) VALUES($1,$2,'missionary','member_invite','email',replace(gen_random_uuid()::text,'-',''),decode(repeat('00',32),'hex'),$3,'test',now()+interval '1 day') RETURNING id",
            [a.tenant, a.email, login],
          )
        ).rows[0],
      );

      const recorder = provider();
      const expected = [];

      const history = async () =>
        readRows(
          (
            await db.query(
              "SELECT id,source_id,idempotency_key,status,resend_message_id FROM public.email_send_logs WHERE tenant_id=$1 ORDER BY requested_at,id",
              [a.tenant],
            )
          ).rows,
        );

      for (const legacy of [true, false, false]) {
        const nonce = randomUUID();
        const source = legacy ? nonce : inviteId;

        const key = `auth/${a.tenant}/${nonce}/auth_invitation`;

        const req = {
          ...request(a),
          purpose: "auth_invitation",
          source_kind: "auth_request",
          source_id: source,
          staged_gift_id: null,
          recipient_kind: "typed",
          recipient_id: login,
          submission_key: key,
        };

        const opened = legacy
          ? await call("mail_delivery_open", [a.tenant, req])
          : await call("mail_delivery_open_anchored", [source, req]);

        expect(opened.created).toBe(true);

        const lease = legacy
          ? await call("mail_delivery_claim", [
              a.tenant,
              opened.id,
              req.request_digest,
              null,
              null,
              null,
              false,
            ])
          : await claim(readRowId(opened), source);

        expect(lease).toMatchObject({ claimed: true, submission_key: key });

        const sent = await recorder.send("fixture", {
          from: { email: "sender@example.test" },
          to: { email: a.email },
          subject: "Invitation",
          html: "Invitation",
          text: "Invitation",
          idempotencyKey: readText(lease.submission_key),
        });

        expect(sent.success).toBe(true);
        const report = ["sent", sent.messageId, null, null, lease.claimed_at];

        await (legacy
          ? call("mail_delivery_settle", [a.tenant, opened.id, ...report])
          : call("mail_delivery_settle_anchored", [
              opened.id,
              source,
              ...report,
            ]));

        expected.push({
          id: opened.id,
          source_id: source,
          idempotency_key: key,
          status: "sent",
          resend_message_id: sent.messageId,
        });
        await expect(history()).resolves.toEqual(expected);
      }

      expect(recorder.calls.map((c) => c.options.idempotencyKey)).toEqual(
        expected.map((r) => r.idempotency_key),
      );
    });

    it("sends account-claim mail only for the login's protected link in the requested organization", async () => {
      const link = async (tenant: string) => {
        const {
          rows: [row],
        } = await db.query<{ id: string; selector: string }>(
          `INSERT INTO public.protected_action_links
             (tenant_id,kind,surface,host,name_generation,recipient_user_id,recipient_email_normalized,
              recipient_epoch,selector,verifier_digest_version,verifier_digest,expires_at,status)
           VALUES ($1,'account_claim','donor_account','example.test',0,$2,$3,0,
                   substr(replace(gen_random_uuid()::text || gen_random_uuid()::text,'-',''),1,43),
                   1,decode(repeat('00',32),'hex'),now()+interval '1 hour','issued')
           RETURNING id, selector`,
          [tenant, sharedLogin, a.email],
        );

        return {
          id: readRowId(row),
          selector: readText(readRow(row).selector),
        };
      };

      const own = await link(a.tenant);
      const foreign = await link(b.tenant);
      const recorder = provider();

      const send = async (source: string, recipient = sharedLogin) => {
        const key = `auth/${a.tenant}/${randomUUID()}/auth_account_claim`;

        const record = await call("mail_delivery_open_anchored", [
          source,
          {
            ...request(a),
            purpose: "auth_account_claim",
            source_kind: "auth_request",
            source_id: source,
            staged_gift_id: null,
            recipient_kind: "login",
            recipient_id: recipient,
            submission_key: key,
          },
        ]);

        const lease = await claim(readRowId(record), source);
        expect(lease).toMatchObject({ claimed: true, submission_key: key });

        const sent = await recorder.send("fixture", {
          from: { email: "sender@example.test" },
          to: { email: a.email },
          subject: "Account claim",
          html: "Account claim",
          text: "Account claim",
          idempotencyKey: key,
        });

        expect(sent.success).toBe(true);
        await call("mail_delivery_settle_anchored", [
          record.id,
          source,
          "sent",
          sent.messageId,
          null,
          null,
          lease.claimed_at,
        ]);

        return readRowId(record);
      };

      await expect(linkSourceId("account_claim", own.selector)).resolves.toBe(
        own.id,
      );
      await expect(
        linkSourceId("account_claim", randomUUID()),
      ).resolves.toBeNull();
      await expect(send(foreign.id)).rejects.toMatchObject(denied);
      await expect(send(randomUUID())).rejects.toMatchObject(denied);
      await expect(send(own.id, randomUUID())).rejects.toMatchObject(denied);
      await expect(ledger()).resolves.toEqual([]);
      expect(recorder.calls).toHaveLength(0);
      const id = await send(own.id);
      const resendId: unknown = expect.any(String);

      await expect(ledger()).resolves.toEqual([
        {
          id,
          tenant_id: a.tenant,
          status: "sent",
          resend_message_id: resendId,
        },
      ]);
      expect(recorder.calls).toHaveLength(1);
    });

    it("opens only for the stored gift, its donation and donor", async () => {
      for (const patch of [
        { recipient_id: b.donor },
        { staged_gift_id: b.gift },
        { source_id: b.gift },
        { source_id: randomUUID() },
        { resend_of: randomUUID() },
        { artifact_id: randomUUID() },
        { template_version_id: randomUUID() },
      ]) {
        await expect(open(a, patch)).rejects.toMatchObject(denied);
      }

      await expect(ledger()).resolves.toEqual([]);
      const own = await open(a);
      await expect(ledger()).resolves.toEqual([
        {
          id: own.id,
          tenant_id: a.tenant,
          status: "pending",
          resend_message_id: null,
        },
      ]);
    });

    it("claims and settles only the named delivery and its own source, then repairs only the same gift", async () => {
      const r = await open(a);
      const before = await ledger();

      for (const other of [b.gift, randomUUID()]) {
        await expect(claim(readRowId(r), other)).rejects.toMatchObject(denied);
      }

      await expect(ledger()).resolves.toEqual(before);
      const leased = await claim(readRowId(r), a.gift);
      expect(leased.claimed).toBe(true);
      const pending = await ledger();

      for (const other of [b.gift, randomUUID()]) {
        await expect(
          settle(readRowId(r), other, readText(leased.claimed_at)),
        ).rejects.toMatchObject(denied);
      }

      await expect(ledger()).resolves.toEqual(pending);
      await expect(
        settle(readRowId(r), a.gift, readText(leased.claimed_at)),
      ).resolves.toMatchObject({
        status: "sent",
        current_claim: true,
      });
      expect(
        (
          await db.query(
            "UPDATE public.staged_gifts SET receipt_status='pending',receipt_send_log_id=NULL WHERE id=$1 RETURNING id",
            [a.gift],
          )
        ).rowCount,
      ).toBe(1);

      for (const other of [b.gift, randomUUID()]) {
        await expect(repair(a.gift, other)).rejects.toMatchObject(denied);
      }

      await expect(repair(a.gift, a.gift)).resolves.toMatchObject({
        repaired: true,
        id: r.id,
      });
      expect(
        (
          await db.query(
            "SELECT receipt_send_log_id FROM public.staged_gifts WHERE id=$1",
            [b.gift],
          )
        ).rows,
      ).toEqual([{ receipt_send_log_id: null }]);
    });
  },
);
