import { randomUUID } from "node:crypto";

import { seededRow } from "./foreign-id-organizations";

import type { Organization } from "./foreign-id-organizations";
import type { Json } from "@asym/database/types";
import type pg from "pg";

type Organizations = { north: Organization; south: Organization };

const SECRET = "private.tenant_resend_secret_revisions";
const RECEIVING = "private.tenant_resend_receiving";
const LOOKUP = "private.tenant_resend_lookups";
const MAIL_SERVER = "inbound.example.test";
const DIGEST = "a".repeat(64);

const ADMINISTRATOR_COMMANDS = [
  "mail_receiving_change",
  "mail_receiving_check_context",
  "mail_receiving_domain_context",
  "mail_receiving_key_known",
  "mail_receiving_record_check",
  "mail_receiving_record_domain",
  "mail_receiving_save_key",
  "mail_receiving_status",
];

const ENVIRONMENT_READERS = [
  ...ADMINISTRATOR_COMMANDS.filter(
    (name) => name !== "mail_receiving_key_known",
  ),
  "mail_receiving_apply_event",
  "mail_receiving_door",
  "mail_receiving_key_refused",
  "mail_receiving_read_key",
  "mail_receiving_refused",
  "mail_receiving_store",
];

const text = (organization: Organization, table: string, column = "id") =>
  String(seededRow(organization, table)[column]);

const domainOf = ({ marker }: Organization) =>
  `${marker.toLowerCase()}.example.test`;

const askedAt = () => new Date(Date.now() - 1000).toISOString();

export const RECEIVING_CROSS_ORGANIZATION = {
  "public.expire_support_mail(integer)": {
    touches:
      "Records overdue signed mail that has no custody, delivery or pending review and empties eligible public.email_inbound_messages across all organizations",
    whyCallerCannotChoose:
      "Takes only p_limit (integer); ends expired messages in turns of the organizations with no organization or row argument",
  },
  "public.mail_receiving_due(text, integer)": {
    touches:
      "Ends expired private.tenant_resend_secret_revisions, opens due private.tenant_resend_lookups, releases waiting public.email_inbound_messages, closes private.mail_receiving_origins no key can read, and returns the work of every active organization with its sealed keys",
    whyCallerCannotChoose:
      "Takes only p_environment (deployment name) and p_limit (integer); gives each organization its turn with no organization or row argument",
  },
  "public.mail_receiving_sealed(uuid, integer)": {
    touches:
      "Reads the held private.tenant_resend_secret_revisions of all organizations for the change of the encryption key",
    whyCallerCannotChoose:
      "p_after is only the page cursor (the last secret ID of the page before); p_limit (integer) is the page size",
    allowedUuidOrTenantArgs: ["p_after"],
  },
  "public.support_mail_page(integer, uuid[], timestamp with time zone)": {
    touches:
      "Marks turns in private.support_address_mail and public.support_inbound_routing_reviews and returns due message and organization IDs for active organizations",
    whyCallerCannotChoose:
      "The limit and time cursor bound the scan. p_asked excludes messages already tried. No argument selects a tenant or message.",
    allowedUuidOrTenantArgs: ["p_asked"],
  },
  "public.support_mail_due(integer, uuid[])": {
    touches:
      "Marks the private.support_address_mail and public.support_inbound_routing_reviews rows it looked at, reads them, private.support_address_setups, and public.email_inbound_messages across all active organizations and returns message and organization IDs",
    whyCallerCannotChoose:
      "Takes only p_limit (integer) and p_asked (messages this run asked about already, which it leaves out); has no organization or row argument that selects anything",
    allowedUuidOrTenantArgs: ["p_asked"],
  },
};

export const RECEIVING_TENANT_ANCHORED = {
  "public.mail_receiving_note_lookup": {
    anchor: "p_expected_tenant_id",
    liveCallerTenantSource:
      "Called only via notePlace in packages/api/src/workflows/received-mail-recovery.ts with the tenant_id, generation, and changed_at of a look-up that public.mail_receiving_due returned",
  },
};

export const RECEIVING_UNTENANTED_WRITES = {
  "public.mail_receiving_store": {
    tables: ["private.mail_event_holds"],
    phases: ["body"] as const,
    reason:
      "Parks a message that names only another organization in the untenanted hold staging table without touching any organization's rows",
  },
};

export const RECEIVING_NAMED_ROWS = {
  ...Object.fromEntries(
    ADMINISTRATOR_COMMANDS.flatMap((name) => [
      [`${name}.membership_id`, "staff membership"],
      [`${name}.actor_user_id`, "staff membership:user_id"],
    ]),
  ),
  "issue_reply_mailbox_check.check_id": "private.reply_mailbox_checks",
  "issue_reply_mailbox_check.code_digest": null,
  "issue_reply_route_check.check_id": "private.reply_route_checks",
  "mail_receiving_apply_event.secret_id": SECRET,
  "mail_receiving_change.revision": `${RECEIVING}:revision`,
  "mail_receiving_door.route_id": `${RECEIVING}:route_id`,
  "mail_receiving_key_known.fingerprint": `${SECRET}:fingerprint`,
  "mail_receiving_key_refused.key_id": SECRET,
  "mail_receiving_note_lookup.changed_at": `${LOOKUP}:changed_at`,
  "mail_receiving_note_lookup.generation": `${LOOKUP}:generation`,
  "mail_receiving_record_check.revision": `${RECEIVING}:revision`,
  "mail_receiving_record_origin.key_id": SECRET,
  "mail_receiving_refused.route_id": `${RECEIVING}:route_id`,
  "mail_receiving_reseal.expected": `${SECRET}:sealed`,
  "mail_receiving_reseal.id": SECRET,
  "mail_receiving_save_key.revision": `${RECEIVING}:revision`,
  "mail_receiving_store.secret_id": SECRET,
  "try_reply_mailbox_code.check_id": "private.reply_mailbox_checks",
  "try_reply_mailbox_code.user_id": "staff membership:user_id",
};

export const RECEIVING_SCALARS = {
  ...Object.fromEntries(
    ENVIRONMENT_READERS.map((name) => [`${name}.environment`, "preview"]),
  ),
  "mail_receiving_change.change": "pause",
  "mail_receiving_change.domain": null,
  "mail_receiving_key_refused.outcome": "key_refused",
};

export const RECEIVING_JSON_ARGUMENTS = {
  "issue_reply_mailbox_check.frozen": {
    names: (organization: Organization): Json => ({
      id: randomUUID(),
      environment: "test",
      envelope_version: "sealed_request@1",
      artifact_version: "check@1",
      renderer_version: "message@1",
      request_sha256: DIGEST,
      recipient_ref: `reply_mailbox_check_${text(organization, "private.reply_mailbox_checks")}`,
      profile_ref: "reply_mailbox_check",
      connection_sha256: DIGEST,
      credential_sha256: DIGEST,
      key_id: "sweep",
      sealed: "v1:sweep",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    }),
  },
  "issue_reply_route_check.frozen": {
    namesNoRow:
      "The finished test message, stored only the first time a check is issued",
    value: {},
  },
  "mail_receiving_apply_event.event": {
    names: (organization: Organization): Json => ({
      event_id: `evt_receiving_${randomUUID()}`,
      type: "email.delivered",
      message_id: text(organization, "receipt delivery", "resend_message_id"),
      recipients: [`${organization.marker.toLowerCase()}@example.test`],
    }),
  },
  "mail_receiving_change.impact": {
    namesNoRow:
      "What the administrator read before removing or stopping; a pause ignores it",
    value: null,
  },
  "mail_receiving_record_check.check": {
    names: (organization: Organization): Json => ({
      asked_at: askedAt(),
      key_id: text(organization, SECRET),
      account: {
        outcome: "unavailable",
        sending_verified_at: text(
          organization,
          "public.tenant_email_settings",
          "connection_verified_at",
        ),
        sending_fingerprint: DIGEST,
      },
    }),
  },
  "mail_receiving_record_domain.check": {
    names: (organization: Organization): Json => ({
      asked_at: askedAt(),
      key_id: text(organization, SECRET),
      name: domainOf(organization),
      outcome: "missing",
    }),
  },
  "mail_receiving_record_origin.origin": {
    names: (organization: Organization): Json => ({
      mail_server: MAIL_SERVER,
      address: `help@${domainOf(organization)}`,
      sender_reason: "not_proved",
    }),
  },
  "mail_receiving_save_key.key": {
    names: (organization: Organization): Json => ({
      id: randomUUID(),
      sealed: "v1:sweep",
      key_id: "sweep",
      fingerprint: "b".repeat(64),
      hint: "1a2b",
      compared_with: text(
        organization,
        "public.tenant_email_settings",
        "resend_api_key_encrypted",
      ),
    }),
  },
  "mail_receiving_store.message": {
    names: (organization: Organization): Json => ({
      event_id: `evt_receiving_${randomUUID()}`,
      resend_email_id: `sweep-${randomUUID()}`,
      from_email: "sender@outside.example.test",
      to_recipients: [`help@${domainOf(organization)}`],
    }),
  },
  "try_reply_mailbox_code.digests": {
    namesNoRow: "Digests of the typed code by encryption key label",
    value: { sweep: "01".repeat(32) },
  },
};

async function forBoth(
  { north, south }: Organizations,
  run: (organization: Organization) => Promise<void>,
) {
  await run(north);
  await run(south);
}

async function proveReceivingConnection(
  db: pg.Client,
  organizations: Organizations,
) {
  await db.query(
    "UPDATE private.tenant_resend_evidence SET checked_at = clock_timestamp() - interval '1 minute'",
  );
  await db.query(
    "UPDATE public.tenant_email_settings SET resend_api_key_encrypted = 'v1:sweep'",
  );
  await forBoth(organizations, async ({ side }) => {
    await db.query(
      `INSERT INTO private.tenant_resend_evidence (
         tenant_id, connection_id, environment, generation, kind, outcome, receiving_key_id,
         resend_object_id, sending_verified_at, sending_fingerprint, facts, checked_at)
       SELECT x.tenant_id, x.connection_id, x.environment, x.generation, 'account', 'same', x.id,
              're_sweep', s.connection_verified_at, repeat('a', 64), '{"basis": "message"}',
              clock_timestamp() - interval '1 minute'
         FROM private.tenant_resend_secret_revisions AS x
         JOIN public.tenant_email_settings AS s ON s.tenant_id = x.tenant_id
        WHERE x.tenant_id = $1`,
      [side.tenant],
    );
  });
}

async function signWithSeededSecret(db: pg.Client) {
  await db.query(
    "UPDATE private.tenant_resend_secret_revisions SET purpose = 'signing_secret'",
  );
}

async function trustMailServer(db: pg.Client) {
  await db.query("DELETE FROM private.mail_receiving_origins");
  await db.query(
    `INSERT INTO private.mail_receiving_sources (
       fact, mail_server, written_as, download_host, provenance, exclusivity, absence, ambiguity, recorded_in)
     SELECT 'receiving_address', $1, $1, $1, note, note, note, note, 'sweep'
       FROM repeat('Tested by the sweep. ', 2) AS note`,
    [MAIL_SERVER],
  );
}

export async function releaseKeptMail(db: pg.Client) {
  await db.query(
    "UPDATE private.support_address_mail SET state = 'delivered', reason = NULL",
  );
}

async function readKeptMail(db: pg.Client) {
  await db.query(
    "UPDATE public.email_inbound_messages SET body_retrieval_status = 'available'",
  );
}

async function askForMailboxCode(db: pg.Client) {
  await db.query(
    `UPDATE private.reply_mailbox_checks
        SET started_at = clock_timestamp(), key_id = NULL, code_digest = NULL,
            issued_at = NULL, expires_at = NULL, matched_at = NULL`,
  );
}

async function repeatRouteTest(db: pg.Client, organizations: Organizations) {
  await db.query("SET LOCAL session_replication_role = replica");
  await db.query(
    "UPDATE private.reply_route_checks SET issued_at = clock_timestamp()",
  );
  await forBoth(organizations, async (organization) => {
    await db.query(
      "UPDATE public.email_send_logs SET status = 'pending', idempotency_key = $2 WHERE id = $1",
      [
        text(organization, "receipt delivery"),
        `reply-route-check/${text(organization, "private.reply_route_checks")}`,
      ],
    );
  });
  await db.query("SET LOCAL session_replication_role = origin");
}

async function requestRouteResume(db: pg.Client, organizations: Organizations) {
  await db.query("SET LOCAL session_replication_role = replica");
  await forBoth(organizations, async (organization) => {
    const address = `help@${domainOf(organization)}`;
    const route = text(organization, "public.support_inbound_routes");
    const request = text(organization, "public.workflow_dispatch_requests");
    await db.query(
      "UPDATE public.support_inbound_routes SET match_value = $2 WHERE id = $1",
      [route, address],
    );
    await db.query(
      "UPDATE public.email_inbound_messages SET to_recipients = ARRAY[$2] WHERE id = $1",
      [text(organization, "public.email_inbound_messages"), address],
    );
    await db.query(
      `UPDATE public.workflow_dispatch_requests
          SET workflow_name = 'workflows/chunk.requested', subject_type = 'support_route_resume',
              subject_id = $2, context = jsonb_build_object('planRevision', 1, 'chunk', 1, 'actorId', $3::text)
        WHERE id = $1`,
      [request, route, organization.staff.user],
    );
    await db.query(
      `UPDATE public.workflow_chunk_leases
          SET subject_type = 'support_route_resume', subject_id = $2, plan_revision = 1, chunk_key = 1,
              status = 'leased', lease_expires_at = clock_timestamp() + interval '1 hour'
        WHERE dispatch_request_id = $1`,
      [request, route],
    );
  });
  await db.query("SET LOCAL session_replication_role = origin");
}

const inBothSchemas = <Setup>(name: string, setup: Setup) => ({
  [`public.${name}`]: setup,
  [`tenant_guard.${name}`]: setup,
});

export const RECEIVING_CALL_SETUP = {
  ...inBothSchemas("inbound_email_route_to_support_hub", releaseKeptMail),
  ...inBothSchemas("issue_reply_mailbox_check", askForMailboxCode),
  ...inBothSchemas("issue_reply_route_check", repeatRouteTest),
  ...inBothSchemas("mail_receiving_check_context", proveReceivingConnection),
  ...inBothSchemas("mail_receiving_domain_context", proveReceivingConnection),
  ...inBothSchemas("mail_receiving_read_key", proveReceivingConnection),
  ...inBothSchemas("mail_receiving_record_domain", proveReceivingConnection),
  ...inBothSchemas("mail_receiving_record_origin", trustMailServer),
  ...inBothSchemas("support_resume_route_reviews", requestRouteResume),
  ...inBothSchemas("support_take_inbound_mail", readKeptMail),
  "public.mail_receiving_apply_event": signWithSeededSecret,
  "public.mail_receiving_door": signWithSeededSecret,
  "public.mail_receiving_key_refused": proveReceivingConnection,
  "public.mail_receiving_store": signWithSeededSecret,
};
