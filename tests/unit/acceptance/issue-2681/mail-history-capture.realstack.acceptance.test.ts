import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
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
} from "vitest";

import type { EmailConsentRecord } from "../../../../packages/api/src/email/consent";
import { leftovers, removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { ADMIN_URL, IN_MIGRATE_JOB, mailSide } from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";

type Request = Record<string, Json | undefined>;

const OFFICIAL = ["receipt", "updated_receipt", "correction_notice"];
const ALERTS = ["approval_notice", "operator_notification"];

const ACCOUNT_ACCESS = [
  "auth_recovery",
  "auth_monthly_gift_proof",
  "auth_account_address",
  "auth_account_closure",
  "auth_address_change_current",
  "auth_address_change_new",
  "auth_address_changed",
];

const UNRECORDED = [
  "test_send",
  "auth_registration",
  "auth_invitation",
  "auth_account_claim",
  "auth_sign_in",
];

const FROZEN_WITHOUT_HISTORY = [
  ["newsletter_test", "newsletter_test", "login"],
  ["newsletter_confirmation", "newsletter_signup", "signup"],
  ["newsletter_reply_check", "newsletter_reply_check", "typed"],
  ["reply_mailbox_check", "reply_mailbox_check", "typed"],
  ["reply_route_check", "reply_route_check", "typed"],
];

const HISTORY_NOT_DECIDED_YET = [
  ["newsletter", "newsletter_recipient", "membership"],
];

const SUPPORT_REPLY = ["support_reply", "support_reply", "conversation"];

const TO_A_LOGIN = [...ALERTS, ...ACCOUNT_ACCESS];

const SOURCE_KINDS = new Map([
  ["receipt", "staged_gift"],
  ["updated_receipt", "receipt_snapshot"],
  ["correction_notice", "operation_audit_event"],
  ["approval_notice", "correction_request"],
  ["operator_notification", "operator_notification"],
  ["test_send", "test_request"],
  ["auth_address_changed", "address_change"],
]);

const RECIPIENT_KINDS = new Map([
  ["receipt", "donor"],
  ["updated_receipt", "donor"],
  ["correction_notice", "donor"],
  ["approval_notice", "profile"],
  ["operator_notification", "profile"],
  ["test_send", "typed"],
  ["auth_invitation", "typed"],
  ["auth_address_change_new", "typed"],
  ["auth_sign_in", "typed"],
]);

const DIGEST = "a".repeat(64);

const ALLOWED = {
  allowed: true,
  reason: null,
  suppression_type: null,
  flags: { donor_found: true, do_not_contact: false, do_not_email: false },
  suppressions: [],
  message_type: "transactional",
  rule_version: "2026-12-23",
} satisfies EmailConsentRecord;

const OPTED_OUT = {
  ...ALLOWED,
  flags: { ...ALLOWED.flags, do_not_email: true },
} satisfies EmailConsentRecord;

const REFUSED = {
  ...ALLOWED,
  allowed: false,
  reason: "do_not_contact",
  flags: { ...ALLOWED.flags, do_not_contact: true },
} satisfies EmailConsentRecord;

const TO_DONOR = { snapshot_version: 1, preferred_language: "en" };
const TO_LOGIN = { snapshot_version: 1, preferred_language: null };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-554 one history row for each business email",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let a: MailSide;
    let b: MailSide;

    beforeAll(() => db.connect());
    beforeEach(async () => {
      await db.query("BEGIN");
      a = await mailSide(db, "HistoryA");
      b = await mailSide(db, "HistoryB");
    });
    afterEach(() => db.query("ROLLBACK"));

    afterAll(() => db.end());

    async function login() {
      const user = randomUUID();
      const email = `history-${user}@example.test`;
      await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
        user,
        email,
      ]);
      await db.query(
        "INSERT INTO public.profiles (id, user_id, email) VALUES ($1, $1, $2) ON CONFLICT (id) DO NOTHING",
        [user, email],
      );

      return user;
    }

    async function join(user: string, side: MailSide) {
      await db.query(
        "INSERT INTO authz.memberships (user_id, tenant_id, role) VALUES ($1, $2, 'donor')",
        [user, side.tenant],
      );
    }

    async function partyOf(side: MailSide) {
      return readText(
        readRow(
          (
            await db.query("SELECT party_id FROM public.donors WHERE id = $1", [
              side.donor,
            ])
          ).rows[0],
        ).party_id,
      );
    }

    async function link(user: string, side: MailSide) {
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         VALUES ($1, $2, $3, 'account_claim')`,
        [side.tenant, user, await partyOf(side)],
      );
    }

    async function snapshot(side: MailSide) {
      return readRowId(
        (
          await db.query(
            `INSERT INTO public.contribution_receipt_snapshots (tenant_id, donation_id, kind)
             SELECT tenant_id, donation_id, 'email' FROM public.staged_gifts WHERE id = $1 RETURNING id`,
            [side.gift],
          )
        ).rows[0],
      );
    }

    async function request(
      side: MailSide,
      purpose: string,
      change: Request = {},
    ): Promise<Request> {
      const isReceipt = ["receipt", "updated_receipt"].includes(purpose);
      let source: string = randomUUID();

      if (purpose === "receipt") {
        source = side.gift;
      } else if (purpose === "updated_receipt") {
        source = await snapshot(side);
      }

      return {
        purpose,
        source_kind: SOURCE_KINDS.get(purpose) ?? "auth_request",
        source_id: source,
        staged_gift_id: isReceipt ? side.gift : null,
        recipient_kind: RECIPIENT_KINDS.get(purpose) ?? "login",
        recipient_id: side.donor,
        submission_key: `${purpose}/${source}`,
        consent: ALLOWED,
        sender_ready: true,
        requested_at: "2026-12-23T10:00:00.123Z",
        request_digest: DIGEST,
        ...change,
      };
    }

    async function call(sql: string, args: unknown[]) {
      await db.query("SET LOCAL ROLE service_role");
      const { rows } = await db.query(`SELECT ${sql} AS result`, args);
      await db.query("RESET ROLE");

      return readRow(readRow(rows[0]).result);
    }

    const open = (side: MailSide, body: Request) =>
      call("public.mail_delivery_open($1, $2)", [
        side.tenant,
        JSON.stringify(body),
      ]);

    const openNow = (side: MailSide, purpose: string, change: Request = {}) =>
      request(side, purpose, {
        requested_at: new Date().toISOString(),
        ...change,
      }).then((body) => open(side, body));

    const claim = (side: MailSide, id: unknown, consent: Json) =>
      call("public.mail_delivery_claim($1, $2, $3, $4)", [
        side.tenant,
        id,
        DIGEST,
        JSON.stringify(consent),
      ]);

    async function mailRecord(id: unknown) {
      return readRow(
        (
          await db.query(
            "SELECT status, consent FROM public.email_send_logs WHERE id = $1",
            [id],
          )
        ).rows[0],
      );
    }

    async function history(side: MailSide) {
      return readRows(
        (
          await db.query(
            "SELECT * FROM public.communication_events WHERE tenant_id = $1 ORDER BY created_at, id",
            [side.tenant],
          )
        ).rows,
      );
    }

    async function relations(side: MailSide) {
      return readRows(
        (
          await db.query(
            `SELECT related_type, related_id FROM public.communication_event_relations
              WHERE tenant_id = $1 ORDER BY related_type`,
            [side.tenant],
          )
        ).rows,
      );
    }

    it("decides for every purpose the mail record allows", async () => {
      const { rows } = await db.query(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
          WHERE conname = 'email_send_logs_purpose_check'`,
      );

      const allowed = [
        ...readText(readRow(rows[0]).definition).matchAll(/'([a-z_]+)'::text/g),
      ].map((match) => match[1]);

      expect(allowed).toHaveLength(24);
      expect(
        new Set([
          ...OFFICIAL,
          ...TO_A_LOGIN,
          ...UNRECORDED,
          ...FROZEN_WITHOUT_HISTORY.map(([purpose]) => purpose),
          ...HISTORY_NOT_DECIDED_YET.map(([purpose]) => purpose),
          SUPPORT_REPLY[0],
        ]),
      ).toEqual(new Set(allowed));
    });

    it.each(OFFICIAL)(
      "records %s for the donor's Party as an official message",
      async (purpose) => {
        const body = await request(a, purpose);
        const opened = await open(a, body);

        const log = readRow(
          (
            await db.query(
              "SELECT correlation_id FROM public.email_send_logs WHERE id = $1",
              [opened.id],
            )
          ).rows[0],
        );

        await expect(history(a)).resolves.toEqual([
          expect.objectContaining({
            tenant_id: a.tenant,
            recipient_kind: "party",
            recipient_party_id: await partyOf(a),
            recipient_user_id: null,
            direction: "outbound",
            channel: "email",
            kind: purpose,
            reason: purpose,
            status: "queued",
            occurred_at: new Date("2026-12-23T10:00:00.123Z"),
            email_send_log_id: opened.id,
            consent_snapshot: { ...TO_DONOR, ...ALLOWED },
            visibility: "staff_only",
            retention_class: "official",
            actor_kind: "system",
            actor_user_id: null,
            site_id: null,
            rendered_locale: null,
            correlation_id: log.correlation_id,
            idempotency_key: `email/${readText(opened.id)}`,
          }),
        ]);
        await expect(relations(a)).resolves.toEqual(
          purpose === "correction_notice"
            ? []
            : [{ related_type: "gift", related_id: a.gift }],
        );
        await expect(history(b)).resolves.toEqual([]);
      },
    );

    it.each(ACCOUNT_ACCESS)(
      "records %s for the login's Party in this organization",
      async (purpose) => {
        const user = await login();
        await join(user, a);
        await link(user, a);
        await link(user, b);
        await open(a, await request(a, purpose, { recipient_id: user }));

        await expect(history(a)).resolves.toEqual([
          expect.objectContaining({
            recipient_kind: "party",
            recipient_party_id: await partyOf(a),
            recipient_user_id: null,
            kind: "account_access",
            reason: purpose,
            retention_class: "operational",
            actor_kind: "system",
            consent_snapshot: { ...TO_LOGIN, ...ALLOWED },
          }),
        ]);
        await expect(relations(a)).resolves.toEqual([]);
        await expect(history(b)).resolves.toEqual([]);
      },
    );

    it.each(ALERTS)(
      "records %s for the login even though a Party is linked",
      async (purpose) => {
        const user = await login();
        await join(user, a);
        await link(user, a);
        await open(a, await request(a, purpose, { recipient_id: user }));

        await expect(history(a)).resolves.toEqual([
          expect.objectContaining({
            recipient_kind: "login",
            recipient_party_id: null,
            recipient_user_id: user,
            kind: "crm_alert",
            reason: purpose,
            retention_class: "operational",
            actor_kind: "system",
            consent_snapshot: { ...TO_LOGIN, ...ALLOWED },
          }),
        ]);
        await expect(relations(a)).resolves.toEqual([]);
      },
    );

    it.each(ALERTS)(
      "opens %s without history for a login with a Party but no live membership",
      async (purpose) => {
        const user = await login();
        await link(user, a);

        await expect(
          open(a, await request(a, purpose, { recipient_id: user })),
        ).resolves.toMatchObject({ created: true, status: "pending" });
        await expect(history(a)).resolves.toEqual([]);
      },
    );

    it.each(TO_A_LOGIN)(
      "records %s for a member login that has no Party here",
      async (purpose) => {
        const user = await login();
        await join(user, a);
        await link(user, b);
        await open(a, await request(a, purpose, { recipient_id: user }));

        await expect(history(a)).resolves.toEqual([
          expect.objectContaining({
            recipient_kind: "login",
            recipient_party_id: null,
            recipient_user_id: user,
            reason: purpose,
          }),
        ]);
      },
    );

    it.each(TO_A_LOGIN)(
      "opens %s without history for a login whose only live tie is to another organization",
      async (purpose) => {
        const user = await login();
        await join(user, a);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE user_id = $1",
          [user],
        );
        await join(user, b);
        await link(user, b);

        await expect(
          open(a, await request(a, purpose, { recipient_id: user })),
        ).resolves.toMatchObject({ created: true, status: "pending" });
        await expect(history(a)).resolves.toEqual([]);
        await expect(history(b)).resolves.toEqual([]);
      },
    );

    it.each(UNRECORDED)("opens %s without history", async (purpose) => {
      const user = await login();
      await join(user, a);
      await link(user, a);

      await expect(
        open(a, await request(a, purpose, { recipient_id: user })),
      ).resolves.toMatchObject({ created: true, status: "pending" });
      await expect(history(a)).resolves.toEqual([]);
    });

    async function copyAs(kinds: string[]) {
      const user = await login();
      await join(user, a);

      const opened = await open(
        a,
        await request(a, "test_send", { recipient_id: user }),
      );

      return await db.query(
        `INSERT INTO public.email_send_logs
         SELECT copied.* FROM public.email_send_logs AS l,
           LATERAL jsonb_populate_record(l, jsonb_build_object(
             'id', gen_random_uuid(), 'idempotency_key', 'copy/' || l.id,
             'purpose', $2::text, 'source_kind', $3::text, 'recipient_kind', $4::text)) AS copied
          WHERE l.id = $1`,
        [opened.id, ...kinds],
      );
    }

    it.each(FROZEN_WITHOUT_HISTORY)(
      "keeps %s out of the history",
      async (...kinds) => {
        await expect(copyAs(kinds)).resolves.toMatchObject({ rowCount: 1 });
        await expect(history(a)).resolves.toEqual([]);
      },
    );

    it.each(HISTORY_NOT_DECIDED_YET)(
      "stores no %s before its history line is decided",
      async (...kinds) => {
        await expect(copyAs(kinds)).rejects.toThrow("case not found");
      },
    );

    it("stores no reply that Support Hub did not take for sending", async () => {
      await expect(copyAs(SUPPORT_REPLY)).rejects.toThrow(
        "support_reply_not_found",
      );
    });

    it("records the outcome that is already known when the mail opens", async () => {
      await open(
        a,
        await request(a, "correction_notice", {
          consent: REFUSED,
        }),
      );
      await open(
        b,
        await request(b, "correction_notice", { sender_ready: false }),
      );

      await expect(history(a)).resolves.toEqual([
        expect.objectContaining({
          status: "suppressed",
          consent_snapshot: { ...TO_DONOR, ...REFUSED },
        }),
      ]);
      await expect(history(b)).resolves.toEqual([
        expect.objectContaining({
          status: "not_sent",
          consent_snapshot: { ...TO_DONOR, ...ALLOWED },
        }),
      ]);
    });

    it("turns a mail refused at a later attempt into suppressed with both answers", async () => {
      const opened = await openNow(a, "correction_notice");
      await openNow(b, "correction_notice");
      const others = await history(b);

      await expect(claim(a, opened.id, REFUSED)).resolves.toMatchObject({
        refused: true,
        status: "suppressed",
      });

      const consent = { ...REFUSED, at_open: ALLOWED };
      await expect(mailRecord(opened.id)).resolves.toEqual({
        status: "suppressed",
        consent,
      });
      await expect(history(a)).resolves.toEqual([
        expect.objectContaining({
          status: "suppressed",
          consent_snapshot: { ...TO_DONOR, ...consent },
        }),
      ]);
      await expect(history(b)).resolves.toEqual(others);
    });

    it("keeps the evaluation that allowed a later attempt", async () => {
      const opened = await openNow(a, "correction_notice");

      await expect(claim(a, opened.id, OPTED_OUT)).resolves.toMatchObject({
        claimed: true,
        status: "submitting",
      });

      const consent = { ...OPTED_OUT, at_open: ALLOWED };
      await expect(mailRecord(opened.id)).resolves.toEqual({
        status: "submitting",
        consent,
      });
      await expect(history(a)).resolves.toEqual([
        expect.objectContaining({
          status: "queued",
          consent_snapshot: { ...TO_DONOR, ...consent },
        }),
      ]);
    });

    it("changes nothing when the later attempt gets the same answer", async () => {
      const opened = await openNow(a, "correction_notice");
      const before = await history(a);

      await expect(claim(a, opened.id, ALLOWED)).resolves.toMatchObject({
        claimed: true,
      });
      await expect(mailRecord(opened.id)).resolves.toMatchObject({
        consent: ALLOWED,
      });
      await expect(history(a)).resolves.toEqual(before);
    });

    it.each([
      ["refused", REFUSED, "suppressed"],
      ["allowed", ALLOWED, "submitting"],
    ])(
      "keeps the first answer unnested when the third attempt is %s",
      async (_case, third, status) => {
        const opened = await openNow(a, "receipt");
        const claimed = await claim(a, opened.id, OPTED_OUT);
        expect(claimed).toMatchObject({ claimed: true });
        await expect(
          call(
            "public.mail_delivery_settle($1, $2, 'preflight_failed', NULL, NULL, NULL, $3)",
            [a.tenant, opened.id, claimed.claimed_at],
          ),
        ).resolves.toMatchObject({ status: "pending" });
        await claim(a, opened.id, third);

        const consent = { ...third, at_open: ALLOWED };
        await expect(mailRecord(opened.id)).resolves.toEqual({
          status,
          consent,
        });
        await expect(history(a)).resolves.toEqual([
          expect.objectContaining({
            consent_snapshot: { ...TO_DONOR, ...consent },
          }),
        ]);
      },
    );

    it.each([
      ["refused", REFUSED, "unknown", "unknown"],
      ["allowed", OPTED_OUT, "submitting", "queued"],
    ])(
      "keeps the first snapshot when a mail that may have gone out is then %s",
      async (_case, later, status, reads) => {
        const opened = await openNow(a, "correction_notice");
        await claim(a, opened.id, ALLOWED);
        await db.query(
          "UPDATE public.email_send_logs SET claimed_at = now() - interval '11 minutes' WHERE id = $1",
          [opened.id],
        );
        const [before] = await history(a);
        await claim(a, opened.id, later);

        await expect(mailRecord(opened.id)).resolves.toEqual({
          status,
          consent: { ...later, at_open: ALLOWED },
        });
        await expect(history(a)).resolves.toEqual([
          { ...before, status: reads },
        ]);
      },
    );

    it.each(UNRECORDED)(
      "still leaves no history when %s is refused later",
      async (purpose) => {
        const user = await login();
        await join(user, a);
        await link(user, a);
        const opened = await openNow(a, purpose, { recipient_id: user });

        await expect(claim(a, opened.id, REFUSED)).resolves.toMatchObject({
          status: "suppressed",
        });
        await expect(history(a)).resolves.toEqual([]);
      },
    );

    it.each([
      ["refused", REFUSED, "suppressed"],
      ["allowed", OPTED_OUT, "submitting"],
    ])(
      "claims a mail record that has no history row when it is %s",
      async (_case, consent, status) => {
        const opened = await openNow(a, "correction_notice");
        await db.query(
          "DELETE FROM public.communication_events WHERE tenant_id = $1",
          [a.tenant],
        );

        await expect(claim(a, opened.id, consent)).resolves.toMatchObject({
          status,
        });
        await expect(history(a)).resolves.toEqual([]);
      },
    );

    it.each([
      ["Español (MX)", null],
      ["", null],
      ["en\n", null],
      ["Spanish", null],
      ["555-123-4567", null],
      ["es-MX", "es-MX"],
      ["en_US", "en_US"],
    ])(
      "opens and claims a mail to a donor whose language is %j",
      async (typed, kept) => {
        await db.query(
          "UPDATE public.donors SET preferred_language = $2 WHERE id = $1",
          [a.donor, typed],
        );
        const opened = await openNow(a, "correction_notice");
        await expect(history(a)).resolves.toEqual([
          expect.objectContaining({
            consent_snapshot: {
              ...ALLOWED,
              snapshot_version: 1,
              preferred_language: kept,
            },
          }),
        ]);
        await expect(claim(a, opened.id, OPTED_OUT)).resolves.toMatchObject({
          claimed: true,
        });
      },
    );

    it("names an unreadable suppression type other, in both answers", async () => {
      const id = randomUUID();

      const odd = (type: string) => ({
        suppression_type: type,
        suppressions: [
          { id, type },
          { id: null, type: "bounce", group_id: id },
        ],
      });

      const opened = await openNow(a, "correction_notice", {
        consent: { ...ALLOWED, ...odd("left by hand") },
      });

      await claim(a, opened.id, { ...OPTED_OUT, ...odd("très spam") });

      await expect(history(a)).resolves.toEqual([
        expect.objectContaining({
          consent_snapshot: {
            ...TO_DONOR,
            ...OPTED_OUT,
            ...odd("other"),
            at_open: { ...ALLOWED, ...odd("other") },
          },
        }),
      ]);
    });

    it("claims a mail whose later answer names a suppression with an address", async () => {
      const opened = await openNow(a, "correction_notice");
      const before = await history(a);

      const later = {
        ...OPTED_OUT,
        suppressions: [{ id: null, type: "asked by jo@parish" }],
      };

      await expect(claim(a, opened.id, later)).resolves.toMatchObject({
        claimed: true,
      });
      await expect(mailRecord(opened.id)).resolves.toEqual({
        status: "submitting",
        consent: ALLOWED,
      });
      await expect(history(a)).resolves.toEqual(before);
    });

    it.each<[string, Json, Json]>([
      ["only its verdict", { allowed: true }, { allowed: true }],
      [
        "150 suppressions",
        {
          ...ALLOWED,
          suppressions: Array.from({ length: 150 }, () => ({
            id: null,
            type: "unsubscribe",
          })),
        },
        {
          ...ALLOWED,
          suppressions: Array.from({ length: 150 }, () => ({
            id: null,
            type: "unsubscribe",
          })),
        },
      ],
      [
        "fields that version 1 does not name",
        {
          ...ALLOWED,
          note: "free text",
          flags: { ...ALLOWED.flags, "Free Key": "free text" },
          suppressions: [{ id: null, type: "bounce", note: "free text" }],
        },
        { ...ALLOWED, suppressions: [{ id: null, type: "bounce" }] },
      ],
      [
        "values of another shape",
        {
          allowed: true,
          reason: "free text",
          suppression_type: ["free text"],
          flags: "free text",
          suppressions: ["free text", { type: null }],
          suppression_group_id: { id: "free text" },
          rule_version: 7,
          at_open: "free text",
        },
        {
          allowed: true,
          reason: null,
          suppression_type: null,
          flags: null,
          suppressions: [null, { type: null }],
          suppression_group_id: null,
          rule_version: 7,
          at_open: null,
        },
      ],
    ])(
      "opens and claims a mail whose answer has %s",
      async (_case, consent, kept) => {
        const opened = await openNow(a, "correction_notice", { consent });
        const rows = await history(a);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.consent_snapshot).toEqual({
          ...TO_DONOR,
          ...readRow(kept),
        });
        await expect(claim(a, opened.id, consent)).resolves.toMatchObject({
          claimed: true,
        });
      },
    );

    it.each([
      ["refused", REFUSED],
      ["allowed", OPTED_OUT],
    ])(
      "leaves the claim undone when the history refuses the %s answer",
      async (_case, consent) => {
        const opened = await openNow(a, "correction_notice");
        const before = await history(a);
        await db.query(
          "ALTER TABLE public.communication_events ADD CONSTRAINT forced_failure CHECK (false) NOT VALID",
        );
        await db.query("SAVEPOINT refused");
        await expect(claim(a, opened.id, consent)).rejects.toMatchObject({
          constraint: "forced_failure",
        });
        await db.query("ROLLBACK TO SAVEPOINT refused");

        await expect(mailRecord(opened.id)).resolves.toEqual({
          status: "pending",
          consent: ALLOWED,
        });
        await expect(history(a)).resolves.toEqual(before);
      },
    );

    it("answers a repeat from the first record and writes nothing", async () => {
      const body = await request(a, "receipt");
      const first = await open(a, body);
      const before = await history(a);

      await expect(open(a, body)).resolves.toEqual({
        ...first,
        created: false,
      });
      await expect(
        open(a, { ...body, follow_up: true }),
      ).resolves.toMatchObject({ id: first.id, created: false });
      await expect(history(a)).resolves.toEqual(before);
      await expect(relations(a)).resolves.toHaveLength(1);
    });

    it("gives a new attempt after a failed one its own row", async () => {
      const body = await request(a, "correction_notice", { follow_up: true });
      const first = await open(a, body);
      await db.query(
        "UPDATE public.email_send_logs SET status = 'failed' WHERE id = $1",
        [first.id],
      );
      const second = await open(a, body);

      const logs = (await history(a)).map((row) => row.email_send_log_id);
      expect(new Set(logs)).toEqual(new Set([first.id, second.id]));
      expect(logs).toHaveLength(2);
    });

    it.each(["communication_events", "communication_event_relations"])(
      "leaves no mail record when %s refuses its row",
      async (table) => {
        await db.query(
          `ALTER TABLE public.${table} ADD CONSTRAINT forced_failure CHECK (false) NOT VALID`,
        );
        const body = await request(a, "receipt");
        await db.query("SAVEPOINT refused");
        await expect(open(a, body)).rejects.toMatchObject({
          constraint: "forced_failure",
        });
        await db.query("ROLLBACK TO SAVEPOINT refused");

        const { rows } = await db.query(
          "SELECT id FROM public.email_send_logs WHERE tenant_id = $1",
          [a.tenant],
        );

        expect(rows).toEqual([]);
        await expect(history(a)).resolves.toEqual([]);
      },
    );

    it("accepts the longest key and characters the history key refuses", async () => {
      const key = `é "?#%+,;=`.padEnd(256, "ü");

      const opened = await open(
        a,
        await request(a, "correction_notice", { submission_key: key }),
      );

      expect(opened).toMatchObject({ created: true, submission_key: key });
      await expect(history(a)).resolves.toHaveLength(1);
    });

    it.each(["restricted", "high_risk"])(
      "records a receipt to a donor whose Party is %s",
      async (level) => {
        await db.query(
          "UPDATE public.parties SET security_level = $2, do_not_publish = true, public_alias = 'Field worker' WHERE id = $1",
          [await partyOf(a), level],
        );
        await open(a, await request(a, "receipt"));

        await expect(history(a)).resolves.toHaveLength(1);
      },
    );

    it("records a receipt to a donor merged into another", async () => {
      const party = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Survivor')",
        [party, a.tenant],
      );

      const survivor = readRowId(
        (
          await db.query(
            `INSERT INTO public.donors (tenant_id, party_id, name, email)
             VALUES ($1, $2, 'Survivor', 'survivor@example.test') RETURNING id`,
            [a.tenant, party],
          )
        ).rows[0],
      );

      await db.query(
        `update public.parties set party_kind = 'person', party_kind_source = 'staff'
          where id in ($1, $2) and party_kind is null`,
        [await partyOf(a), party],
      );
      await db.query(
        `INSERT INTO public.donor_merge_redirects (tenant_id, merged_donor_id, surviving_donor_id)
         VALUES ($1, $2, $3)`,
        [a.tenant, a.donor, survivor],
      );
      await open(a, await request(a, "receipt"));

      await expect(history(a)).resolves.toEqual([
        expect.objectContaining({ recipient_party_id: await partyOf(a) }),
      ]);
    });

    it("records a receipt opened through the anchored command", async () => {
      const opened = await call(
        "public.mail_delivery_open_anchored($1, $2, $3)",
        [
          a.tenant,
          a.gift,
          JSON.stringify(
            await request(a, "receipt", {
              metadata: { stagedGiftId: a.gift, address_format: 2 },
            }),
          ),
        ],
      );

      expect(opened).toMatchObject({ created: true });
      await expect(history(a)).resolves.toEqual([
        expect.objectContaining({ email_send_log_id: opened.id }),
      ]);
    });

    it("still opens the mail when the last membership ends at the same moment", async () => {
      const user = await login();
      await join(user, a);
      const committed = { tenants: [a.tenant, b.tenant], users: [user] };
      await db.query("COMMIT");
      const other = new Client({ connectionString: ADMIN_URL });
      await other.connect();

      try {
        const { rows } = await db.query("SELECT pg_backend_pid() AS pid");
        const { pid } = readRow(rows[0]);
        await other.query("BEGIN");
        await other.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE user_id = $1",
          [user],
        );
        await db.query("BEGIN");

        const opening = open(
          a,
          await request(a, "auth_recovery", { recipient_id: user }),
        );

        await expect
          .poll(async () =>
            readRows(
              (
                await other.query(
                  "SELECT cardinality(pg_blocking_pids($1)) AS blockers",
                  [pid],
                )
              ).rows,
            ),
          )
          .toEqual([{ blockers: 1 }]);
        await other.query("COMMIT");

        await expect(opening).resolves.toMatchObject({ created: true });
        await expect(history(a)).resolves.toEqual([]);
      } finally {
        await other.query("ROLLBACK");
        await db.query("ROLLBACK");
        await removeTenantsAndLogins(db, committed);
        await other.end();
      }

      await expect(leftovers(db, committed)).resolves.toEqual({});
      await expect(foreignKeyOrphans(db)).resolves.toMatchObject({
        orphans: [],
      });
    });

    it("matches mail records one to one for the recorded purposes and holds no address", async () => {
      const user = await login();
      await join(user, a);

      for (const purpose of [...OFFICIAL, ...TO_A_LOGIN, ...UNRECORDED]) {
        await open(
          a,
          await request(
            a,
            purpose,
            OFFICIAL.includes(purpose) ? {} : { recipient_id: user },
          ),
        );
      }

      const { rows } = await db.query(
        `SELECT l.purpose, count(e.id)::int AS events
           FROM public.email_send_logs l
           LEFT JOIN public.communication_events e ON (e.tenant_id, e.email_send_log_id) = (l.tenant_id, l.id)
          WHERE l.tenant_id = $1 GROUP BY l.id, l.purpose`,
        [a.tenant],
      );

      expect(
        Object.fromEntries(
          readRows(rows).map((row) => [readText(row.purpose), row.events]),
        ),
      ).toEqual(
        Object.fromEntries([
          ...[...OFFICIAL, ...TO_A_LOGIN].map((purpose) => [purpose, 1]),
          ...UNRECORDED.map((purpose) => [purpose, 0]),
        ]),
      );
      expect(
        JSON.stringify([await history(a), await relations(a)]),
      ).not.toContain("@");
    });

    it("lets no request role call the writer or touch the history", async () => {
      const { rows } = await db.query(
        `SELECT r.rolname
           FROM pg_roles r
          WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'tenant_guard')
            AND (EXISTS (SELECT FROM pg_proc p
                          WHERE p.pronamespace = 'private'::regnamespace
                            AND p.proname IN ('record_mail_communication', 'refresh_mail_communication',
                              'mail_consent_fields', 'mail_consent_snapshot')
                            AND has_function_privilege(r.oid, p.oid, 'EXECUTE'))
              OR has_table_privilege(r.oid, 'public.communication_events', 'SELECT, INSERT, UPDATE, DELETE')
              OR has_table_privilege(r.oid, 'public.communication_event_relations', 'SELECT, INSERT, UPDATE, DELETE'))`,
      );

      expect(rows).toEqual([]);
    });
  },
);
