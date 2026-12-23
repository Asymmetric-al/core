import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { laneChannel } from "./notification-lane-harness";
import {
  ADMIN_URL,
  SENDER,
  IN_MIGRATE_JOB,
  receiptClient,
  registerMailGuard,
  MAIL_PART_WAIT_MS,
  accepted,
  holdMailPart,
  mailDeps,
  mailSide,
  noAnswer,
  provider,
  recordsOf,
  releaseMailPart,
  removeMailSides,
  serviceClient,
} from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";
import { evaluateEmailConsentRecord } from "../../../../packages/api/src/email/consent";
import {
  deliverMail,
  mailClient,
} from "../../../../packages/api/src/email/gateway";
import type { MailSubmission } from "../../../../packages/api/src/email/gateway";
import { sendEveNotificationEmail } from "../../../../packages/api/src/eve/notifications/delivery";
import {
  claimEveNotificationRecord,
  listEveNotificationRecipients,
} from "../../../../packages/api/src/eve/notifications/store";
import { prepareEveNotificationEnvelope } from "../../../../packages/api/src/eve/notifications/envelope";
import { finding } from "../../packages/api/eve-notification-test-fixture";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import { readInteger, readRow } from "./postgres-result";

registerMailGuard();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b 3 P3b: a test send and an operator notification each have one delivery record (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const sides: MailSide[] = [];
    const users: string[] = [];

    const side = async (label: string) => {
      const made = await mailSide(db, label);
      sides.push(made);

      return made;
    };

    const mailPart = (deps: ReturnType<typeof mailDeps>) =>
      runMailPart({
        supabaseAdmin: serviceClient(ADMIN_URL),
        deps,
        limit: 200,
      });

    const callsFor = (p: ReturnType<typeof provider>, s: MailSide) =>
      p.calls.filter((c) =>
        (c.options.idempotencyKey ?? "").includes(s.tenant),
      );

    const testSend = async (
      s: MailSide,
      asker: string,
      email = s.email,
    ): Promise<MailSubmission> => {
      const request = randomUUID();
      await login(`asker-${asker}@example.test`, asker);

      const membership = await db.query(
        "INSERT INTO authz.memberships(tenant_id,user_id,role,staff_role,is_tenant_admin) VALUES($1,$2,'staff','finance',true) RETURNING id",
        [s.tenant, asker],
      );

      await expect(
        serviceClient(ADMIN_URL).rpc("mail_prepare_test_request", {
          p_expected_tenant_id: s.tenant,
          p_membership_id: readRow(membership.rows[0]).id,
          p_settings_id: null,
          p_request_id: request,
        }),
      ).resolves.toEqual({ data: { id: request }, error: null });

      return {
        tenantId: s.tenant,
        purpose: "test_send",
        source: { kind: "test_request", id: request },
        stagedGiftId: null,
        recipient: {
          kind: "typed",
          id: asker,
          email,
          name: null,
          donorId: null,
        },
        submissionKey: `test-send/${s.tenant}/${request}`,
        followUp: false,
        metadata: { source: "admin_test_send" },
        content: () => ({
          subject: "Resend connection test",
          html: "<p>Resend integration is active</p>",
          text: "Resend integration is active",
        }),
      };
    };

    const login = async (email: string, user: string = randomUUID()) => {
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

    const linkAccount = async (tenant: string, user: string, donor: string) => {
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         SELECT d.tenant_id, $2, d.party_id, 'account_claim'
           FROM public.donors AS d
          WHERE d.tenant_id = $1 AND d.id = $3`,
        [tenant, user, donor],
      );
    };

    beforeAll(async () => {
      await db.connect();
      await holdMailPart(db);
    }, MAIL_PART_WAIT_MS);

    afterAll(async () => {
      try {
        if (sides.length > 0) {
          const tenants = sides.map((entry) => entry.tenant);
          await db.query(
            "DELETE FROM public.eve_notification_records WHERE tenant_id=ANY($1::uuid[])",
            [tenants],
          );
          await db.query(
            "DELETE FROM authz.memberships WHERE tenant_id=ANY($1::uuid[])",
            [tenants],
          );
          await db.query(
            "DELETE FROM public.eve_notification_channel_configs WHERE tenant_id=ANY($1::uuid[])",
            [tenants],
          );
          await db.query(
            "DELETE FROM public.eve_notification_recipient_configs WHERE tenant_id=ANY($1::uuid[])",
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

    it("a test send's record names the asker as a typed recipient and holds no address; left unanswered, the mail schedule never takes it up, and it expires unknown", async () => {
      const s = await side("TestSend");
      const asker = randomUUID();
      const first = provider([noAnswer()]);

      const outcome = await deliverMail(
        mailClient(serviceClient(ADMIN_URL)),
        await testSend(s, asker),
        mailDeps(ADMIN_URL, first.send),
      );

      expect(outcome).toMatchObject({ called: true, status: "submitting" });
      const [record] = await recordsOf(db, s.tenant);
      expect(record).toMatchObject({
        purpose: "test_send",
        source_kind: "test_request",
        recipient_kind: "typed",
        recipient_id: asker,
        staged_gift_id: null,
      });
      expect(JSON.stringify(record)).not.toContain(s.email);
      await db.query(
        "UPDATE public.email_send_logs SET claimed_at = pg_catalog.clock_timestamp() - INTERVAL '30 minutes' WHERE id = $1",
        [readRow(record).id],
      );
      const part = provider();
      await mailPart(mailDeps(ADMIN_URL, part.send));
      expect(callsFor(part, s)).toHaveLength(0);
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        status: "submitting",
      });
      await db.query(
        "UPDATE public.email_send_logs SET requested_at = pg_catalog.clock_timestamp() - INTERVAL '24 hours' WHERE id = $1",
        [readRow(record).id],
      );
      const later = provider();
      await mailPart(mailDeps(ADMIN_URL, later.send));
      expect(callsFor(later, s)).toHaveLength(0);
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        status: "unknown",
      });
    });

    it("a test send to an address whose donor asked for no contact makes no call and leaves a suppressed record", async () => {
      const s = await side("TestSendRefused");
      await db.query(
        "UPDATE public.donors SET do_not_contact = true WHERE id = $1",
        [s.donor],
      );
      const p = provider();

      const outcome = await deliverMail(
        mailClient(serviceClient(ADMIN_URL)),
        await testSend(s, randomUUID()),
        mailDeps(ADMIN_URL, p.send),
      );

      expect(p.calls).toHaveLength(0);
      expect(outcome).toMatchObject({
        called: false,
        status: "suppressed",
        errorCode: "do_not_contact",
      });
      await expect(recordsOf(db, s.tenant)).resolves.toEqual([
        expect.objectContaining({ purpose: "test_send", status: "suppressed" }),
      ]);
    });

    it("a test send to an address held only on the linked profile of a donor who asked for no contact makes no call (D-18, AL-2678 WP5-Expand: the profile is linked to the donor through the account link WP8b's catch-up gave it, never donors.profile_id alone)", async () => {
      const s = await side("TestSendProfile");
      const user = randomUUID();
      users.push(user);
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, s.email],
      );
      await db.query(
        "INSERT INTO public.profiles (id, email) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
        [user, s.email],
      );
      await db.query(
        "UPDATE public.donors SET email = NULL, profile_id = $2, do_not_contact = true WHERE id = $1",
        [s.donor, user],
      );
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         SELECT d.tenant_id, $2, d.party_id, 'profile_backfill' FROM public.donors d WHERE d.id = $1`,
        [s.donor, user],
      );
      const p = provider();

      const outcome = await deliverMail(
        mailClient(serviceClient(ADMIN_URL)),
        await testSend(s, randomUUID()),
        mailDeps(ADMIN_URL, p.send),
      );

      expect(p.calls).toHaveLength(0);
      expect(outcome).toMatchObject({
        called: false,
        status: "suppressed",
        errorCode: "do_not_contact",
      });
    });

    it("a test send to an address two donors share, the one who asked for no contact holding it on a linked profile, makes no call (D-18, AL-2678 WP5-Expand: the profile is linked to that donor through the account link WP8b's catch-up gave it, never donors.profile_id alone)", async () => {
      const s = await side("TestSendShared");
      const user = randomUUID();
      users.push(user);
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, s.email.toUpperCase()],
      );
      await db.query(
        "INSERT INTO public.profiles (id, email) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
        [user, s.email.toUpperCase()],
      );
      const party = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Giver Shared Two')",
        [party, s.tenant],
      );
      await db.query(
        `INSERT INTO public.donors (tenant_id, party_id, name, profile_id, do_not_contact)
         VALUES ($1, $2, 'Giver Shared Two', $3, true)`,
        [s.tenant, party, user],
      );
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         VALUES ($1, $2, $3, 'profile_backfill')`,
        [s.tenant, user, party],
      );
      const p = provider();

      const outcome = await deliverMail(
        mailClient(serviceClient(ADMIN_URL)),
        await testSend(s, randomUUID()),
        mailDeps(ADMIN_URL, p.send),
      );

      expect(p.calls).toHaveLength(0);
      expect(outcome).toMatchObject({
        called: false,
        status: "suppressed",
        errorCode: "do_not_contact",
      });
    });

    it.each([
      ["surrounding spaces", (email: string) => `  ${email.toUpperCase()} `],
      [
        "full-width letters",
        (email: string) =>
          email.replaceAll(/[!-~]/g, (c) => {
            const point = c.codePointAt(0);
            assert.isDefined(point);

            return String.fromCodePoint(point + 0xfe_e0);
          }),
      ],
    ])(
      "a test send to an address whose donor holds it with %s and asked for no contact makes no call",
      async (_, stored) => {
        const s = await side("TestSendStored");
        await db.query(
          "UPDATE public.donors SET email = $2, do_not_contact = true WHERE id = $1",
          [s.donor, stored(s.email)],
        );
        const p = provider();

        const outcome = await deliverMail(
          mailClient(serviceClient(ADMIN_URL)),
          await testSend(s, randomUUID()),
          mailDeps(ADMIN_URL, p.send),
        );

        expect(p.calls).toHaveLength(0);
        expect(outcome).toMatchObject({
          called: false,
          status: "suppressed",
          errorCode: "do_not_contact",
        });
      },
    );

    it("a test send to a login's address, whose donor has no address of its own and is linked through the login's account link and asked for no contact, makes no call", async () => {
      const s = await side("TestSendLinked");
      const user = await login(s.email);
      await db.query(
        "UPDATE public.donors SET email = NULL, do_not_contact = true WHERE id = $1",
        [s.donor],
      );
      await linkAccount(s.tenant, user, s.donor);
      const p = provider();

      const outcome = await deliverMail(
        mailClient(serviceClient(ADMIN_URL)),
        await testSend(s, randomUUID()),
        mailDeps(ADMIN_URL, p.send),
      );

      expect(p.calls).toHaveLength(0);
      expect(outcome).toMatchObject({
        called: false,
        status: "suppressed",
        errorCode: "do_not_contact",
      });
    });

    it("a test send to a login whose only donor is in another organization is not refused, and its answer and consent record are those of an address with no donor", async () => {
      const s = await side("TestSendHere");
      const elsewhere = await side("TestSendElsewhere");
      const address = `p3-login-${s.tenant.slice(0, 8)}@example.test`;
      const user = await login(address);
      await db.query(
        "UPDATE public.donors SET profile_id = $2, do_not_contact = true, do_not_email = true WHERE id = $1",
        [elsewhere.donor, user],
      );
      await linkAccount(elsewhere.tenant, user, elsewhere.donor);
      const p = provider();

      const send = async (to: string) =>
        await deliverMail(
          mailClient(serviceClient(ADMIN_URL)),
          await testSend(s, randomUUID(), to),
          mailDeps(ADMIN_URL, p.send),
        );

      const answer = (outcome: Awaited<ReturnType<typeof send>>) => ({
        called: outcome.called,
        status: outcome.status,
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
        consent: outcome.consent,
      });

      const linked = answer(await send(address));

      const nobody = answer(
        await send(`p3-nobody-${s.tenant.slice(0, 8)}@example.test`),
      );

      expect(p.calls).toHaveLength(2);
      expect(linked).toEqual(nobody);
      expect(linked).toMatchObject({
        called: true,
        status: "sent",
        consent: {
          allowed: true,
          flags: {
            donor_found: false,
            do_not_contact: false,
            do_not_email: false,
          },
        },
      });
      const records = await recordsOf(db, s.tenant);
      expect(records).toHaveLength(2);
      expect(readRow(records[0]).consent).toEqual(readRow(records[1]).consent);
    });

    it.each([
      [
        "held with surrounding spaces",
        async (s: MailSide) => {
          await db.query(
            "UPDATE public.donors SET email = $2, do_not_email = true WHERE id = $1",
            [s.donor, `  ${s.email.toUpperCase()} `],
          );
        },
      ],
      [
        "linked through the login's account link",
        async (s: MailSide) => {
          const user = await login(s.email);
          await db.query(
            "UPDATE public.donors SET email = NULL, do_not_email = true WHERE id = $1",
            [s.donor],
          );
          await linkAccount(s.tenant, user, s.donor);
        },
      ],
    ])(
      "for marketing, a typed address whose donor is %s and opted out of e-mail is refused for the opt-out",
      async (_, arrange) => {
        const s = await side("Marketing");
        await arrange(s);

        const record = await evaluateEmailConsentRecord({
          supabaseAdmin: receiptClient(serviceClient(ADMIN_URL), "consent"),
          tenantId: s.tenant,
          email: s.email,
          everyDonorAtAddress: true,
          messageType: "marketing",
        });

        expect(record).toMatchObject({
          allowed: false,
          reason: "do_not_email",
          flags: {
            donor_found: true,
            do_not_email: true,
            do_not_contact: false,
          },
        });
      },
    );

    it.each([
      [0, "pending"],
      [1, "retryable_failed"],
    ])(
      "a deferral puts a leased notification with %i attempts back as %s, due after the delay given on the database's clock, with no attempt counted; a stale lease token is refused and changes nothing",
      async (attempts, status) => {
        const s = await side("Deferral");
        const id = randomUUID();
        const lease = randomUUID();
        const delay = 3600;
        await db.query(
          `INSERT INTO public.eve_notification_records
             (id, tenant_id, channel, destination_class, safe_envelope, dedupe_key,
              idempotency_key, status, attempt_count, next_attempt_at,
              delivery_expires_at, lease_token, lease_expires_at,
              retention_category, retention_expires_at)
           VALUES ($1, $2, 'discord', 'engineering', $3::jsonb, $4, $5, 'sending',
              $6, now(), now() + interval '1 day', $7, now() + interval '5 minutes',
              'notification_record', now() + interval '180 days')`,
          [
            id,
            s.tenant,
            JSON.stringify({
              version: "eve-notification-v1",
              sourceKind: "engineering_monitor",
              redactionVersion: "eve-notification-redaction-v1",
            }),
            createHash("sha256").update(id).digest("hex"),
            `eve-notification/${id}`,
            attempts,
            lease,
          ],
        );

        try {
          const row = async () =>
            readRow(
              (
                await db.query(
                  "SELECT status, attempt_count, next_attempt_at, lease_token, lease_expires_at, provider_response_class FROM public.eve_notification_records WHERE id = $1",
                  [id],
                )
              ).rows[0],
            );

          const defer = (token: string) =>
            serviceClient(ADMIN_URL).rpc("defer_eve_notification_attempt", {
              p_notification_id: id,
              p_lease_token: token,
              p_delay_seconds: delay,
              p_provider_response_class: "rate_limited",
            });

          const dbNow = async () => {
            const { t } = readRow(
              (await db.query("SELECT clock_timestamp() AS t")).rows[0],
            );

            assert.instanceOf(t, Date);

            return t.getTime();
          };

          const leased = await row();

          const stale = await defer(randomUUID());
          expect(stale.error?.message).toContain(
            "stale_eve_notification_lease",
          );
          await expect(row()).resolves.toEqual(leased);

          const before = await dbNow();
          expect((await defer(lease)).error).toBeNull();
          const after = await dbNow();
          const deferred = await row();
          expect(deferred).toMatchObject({
            status,
            attempt_count: attempts,
            lease_token: null,
            lease_expires_at: null,
            provider_response_class: "rate_limited",
          });
          assert.instanceOf(deferred.next_attempt_at, Date);
          const dueAt = deferred.next_attempt_at.getTime();
          expect(dueAt).toBeGreaterThanOrEqual(before + delay * 1000);
          expect(dueAt).toBeLessThanOrEqual(after + delay * 1000);
          expect(
            readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM public.eve_notification_attempts WHERE notification_id = $1",
                    [id],
                  )
                ).rows[0],
              ).n,
            ),
          ).toBe(0);
        } finally {
          await db.query(
            "DELETE FROM public.eve_notification_records WHERE id = $1",
            [id],
          );
        }
      },
    );

    it("an operator notification's record names the notification and the recipient's profile, and its key is the notification's", async () => {
      const s = await side("Notice");
      const notification = randomUUID();
      const other = await side("NoticeOther");
      const profile = await login(s.email);
      await db.query(
        "INSERT INTO authz.memberships(tenant_id,user_id,role,staff_role,is_tenant_admin) SELECT org,$1,'staff','finance',true FROM unnest($2::uuid[]) org",
        [profile, [s.tenant, other.tenant]],
      );
      await laneChannel(db, s.tenant, "email");
      await db.query(
        "INSERT INTO public.eve_notification_recipient_configs(tenant_id,profile_id,enabled,opted_out) VALUES($1,$2,true,false)",
        [s.tenant, profile],
      );

      const envelope = prepareEveNotificationEnvelope({
        finding: { ...finding, tenantId: s.tenant, safeEvidence: {} },
        now: new Date().toISOString(),
      });

      const key = `eve-notification/${s.tenant}/${notification}`;
      await db.query(
        `INSERT INTO public.eve_notification_records(id,tenant_id,channel,destination_class,recipient_profile_id,safe_envelope,dedupe_key,idempotency_key,status,next_attempt_at,delivery_expires_at,retention_category,retention_expires_at)
        VALUES($1,$2,'email','owner',$3,$4,$5,$6,'pending',now(),now()+interval '1 day','notification_record',now()+interval '1 week')`,
        [
          notification,
          s.tenant,
          profile,
          envelope,
          createHash("sha256").update(notification).digest("hex"),
          key,
        ],
      );
      const client = receiptClient(serviceClient(ADMIN_URL), "eve");

      const record = await claimEveNotificationRecord({
        notificationId: notification,
        supabaseAdmin: client,
      });

      expect(record).toMatchObject({
        id: notification,
        tenantId: s.tenant,
        recipientProfileId: profile,
        idempotencyKey: key,
      });

      const [recipient] = await listEveNotificationRecipients({
        supabaseAdmin: client,
        tenantId: s.tenant,
      });

      expect(recipient).toMatchObject({
        profileId: profile,
        email: s.email,
        enabled: true,
        optedOut: false,
      });
      const p = provider([accepted()]);

      assert.isNotNull(record);
      assert.isDefined(recipient);

      const send = (tenantId: string, id: string) =>
        sendEveNotificationEmail({
          record: { ...record, tenantId, id },
          recipient,
          sender: SENDER,
          send: p.send,
          supabaseAdmin: client,
        });

      await expect(send(other.tenant, notification)).rejects.toMatchObject({
        code: "42501",
        message: "mail_anchor_not_found",
      });
      await expect(send(other.tenant, randomUUID())).rejects.toMatchObject({
        code: "42501",
        message: "mail_anchor_not_found",
      });
      expect(p.calls).toHaveLength(0);
      await expect(recordsOf(db, other.tenant)).resolves.toEqual([]);
      await expect(send(s.tenant, notification)).resolves.toMatchObject({
        success: true,
      });
      await expect(send(s.tenant, notification)).resolves.toMatchObject({
        success: true,
      });
      expect(p.calls).toHaveLength(1);
      const [call] = p.calls;

      if (!call) {
        throw new TypeError("Expected a provider call");
      }

      expect(call.options.to).toMatchObject({ email: s.email });
      expect(call.options.idempotencyKey).toBe(
        `eve-notification/${s.tenant}/${notification}`,
      );
      await expect(recordsOf(db, s.tenant)).resolves.toEqual([
        expect.objectContaining({
          purpose: "operator_notification",
          source_kind: "operator_notification",
          source_id: notification,
          recipient_kind: "profile",
          recipient_id: profile,
          status: "sent",
        }),
      ]);

      const { rows: history } = await db.query(
        "SELECT kind, recipient_kind, recipient_party_id, recipient_user_id FROM public.communication_events WHERE tenant_id = $1",
        [s.tenant],
      );

      expect(history).toEqual([
        {
          kind: "crm_alert",
          recipient_kind: "login",
          recipient_party_id: null,
          recipient_user_id: profile,
        },
      ]);
    });
  },
);
