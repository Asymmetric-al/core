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
  "auth_address_change_current",
  "auth_address_change_new",
  "auth_address_changed",
];

const UNRECORDED = [
  "test_send",
  "auth_registration",
  "auth_invitation",
  "auth_account_claim",
];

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
]);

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
        consent: { allowed: true },
        sender_ready: true,
        requested_at: "2026-12-23T10:00:00.123Z",
        request_digest: "a".repeat(64),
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

      expect(allowed).toHaveLength(13);
      expect(new Set([...OFFICIAL, ...TO_A_LOGIN, ...UNRECORDED])).toEqual(
        new Set(allowed),
      );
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
            consent_snapshot: null,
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

    it("records the outcome that is already known when the mail opens", async () => {
      await open(
        a,
        await request(a, "correction_notice", {
          consent: { allowed: false, reason: "do_not_email" },
        }),
      );
      await open(
        b,
        await request(b, "correction_notice", { sender_ready: false }),
      );

      await expect(history(a)).resolves.toEqual([
        expect.objectContaining({ status: "suppressed" }),
      ]);
      await expect(history(b)).resolves.toEqual([
        expect.objectContaining({ status: "not_sent" }),
      ]);
    });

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
            AND (has_function_privilege(r.oid, 'private.record_mail_communication()', 'EXECUTE')
              OR has_table_privilege(r.oid, 'public.communication_events', 'SELECT, INSERT, UPDATE, DELETE')
              OR has_table_privilege(r.oid, 'public.communication_event_relations', 'SELECT, INSERT, UPDATE, DELETE'))`,
      );

      expect(rows).toEqual([]);
    });
  },
);
